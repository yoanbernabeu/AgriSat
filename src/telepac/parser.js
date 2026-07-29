// Parser d'export « dossier complet » télépac (XML + géométries GML).
//
// Le schéma télépac n'étant pas publié formellement et variant selon les
// campagnes, le parser est volontairement tolérant : il travaille sur les
// noms locaux d'éléments (sans préfixe de namespace), accepte GML 2
// (outerBoundaryIs/coordinates) comme GML 3 (exterior/posList), et une
// parcelle invalide n'empêche jamais de traiter les autres (PRD §4.5).
//
// RGPD (PRD §8.3) : seuls les éléments <ilot> et <parcelle> sont visités.
// Le bloc d'identification (nom, email, associés, effectifs…) n'est ni lu,
// ni extrait, ni renvoyé. Ce module tourne dans le navigateur : en production
// le dossier PAC n'est jamais transmis à un serveur.

import { lambert93ToWgs84, ringAreaHa } from '../geo/reproject.js';
import {
  validateRingWgs84,
  inMetropole,
  looksLonLat,
  looksLatLon,
  looksLambert93,
} from '../geo/validate.js';
import { libelleCulture } from './cultures.js';

export class TelepacError extends Error {}

// Le navigateur fournit DOMParser nativement ; Node ne l'implémente pas et
// s'appuie sur @xmldom/xmldom (utilisé uniquement par les tests et le serveur
// de développement). L'import dynamique n'est jamais évalué côté client.
const XmlParser = globalThis.DOMParser ?? (await import('@xmldom/xmldom')).DOMParser;

// ---------------------------------------------------------------------------
// Utilitaires DOM (agnostiques aux namespaces)
// ---------------------------------------------------------------------------

const localName = (el) => (el.localName || el.nodeName.split(':').pop() || '').toLowerCase();

function* descendants(node) {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) {
      yield child;
      yield* descendants(child);
    }
  }
}

const findAll = (root, pred) => [...descendants(root)].filter(pred);
const findFirst = (root, pred) => {
  for (const el of descendants(root)) if (pred(el)) return el;
  return null;
};

const textOf = (el) => (el?.textContent ?? '').trim();

function attrLike(el, regex) {
  if (!el.attributes) return null;
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes.item(i);
    if (regex.test(a.localName || a.name)) return a.value;
  }
  return null;
}

function parseNumberFr(str) {
  if (!str) return null;
  const n = parseFloat(str.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// GML → anneaux de coordonnées
// ---------------------------------------------------------------------------

function parseCoordText(el) {
  const name = localName(el);
  if (name === 'poslist' || name === 'pos') {
    const dim = parseInt(el.getAttribute?.('srsDimension') || '2', 10) || 2;
    const nums = textOf(el).split(/\s+/).filter(Boolean).map(Number);
    const pts = [];
    for (let i = 0; i + 1 < nums.length; i += dim) pts.push([nums[i], nums[i + 1]]);
    return pts;
  }
  if (name === 'coordinates') {
    const cs = el.getAttribute?.('cs') || ',';
    const tuples = textOf(el).split(/\s+/).filter(Boolean);
    return tuples.map((t) => t.split(cs).map(Number).slice(0, 2));
  }
  return null;
}

function ringPoints(ringContainer) {
  const coordEl = findFirst(ringContainer, (e) =>
    ['poslist', 'coordinates'].includes(localName(e))
  );
  if (coordEl) return parseCoordText(coordEl);
  const posEls = findAll(ringContainer, (e) => localName(e) === 'pos');
  if (posEls.length) return posEls.map((p) => parseCoordText(p)[0]);
  return null;
}

function srsNameOf(el) {
  for (let node = el; node && node.nodeType === 1; node = node.parentNode) {
    const srs = node.getAttribute?.('srsName');
    if (srs) return srs;
  }
  return null;
}

/**
 * Convertit un anneau vers WGS84 [lon, lat] selon le CRS déclaré (srsName),
 * ou par heuristique sur l'ordre de grandeur des coordonnées.
 * Retourne { ring, areaHa } — l'aire est calculée en Lambert-93 quand possible.
 */
function ringToWgs84(points, srsName) {
  const srs = srsName || '';
  const isL93 = /2154|LAMB/i.test(srs);
  const isGeo = /4326|CRS84|WGS\s?84/i.test(srs);

  if (isL93 || (!isGeo && points.every(looksLambert93))) {
    return { ring: points.map(lambert93ToWgs84), areaHa: ringAreaHa([...points, points[0]]) };
  }
  if (isGeo || points.every(looksLonLat) || points.every(looksLatLon)) {
    // GML en urn EPSG:4326 → ordre lat/lon ; on remet en lon/lat si besoin.
    const swapped = points.every(looksLatLon) && !points.every(looksLonLat);
    return { ring: swapped ? points.map(([a, b]) => [b, a]) : points, areaHa: null };
  }
  throw new TelepacError('système de coordonnées non reconnu (ni Lambert-93, ni WGS84)');
}

/** Élément <gml:Polygon> → { rings: [[lon,lat],…], areaHa } en WGS84, validé. */
function parseGmlPolygon(polyEl) {
  const srs = srsNameOf(polyEl);
  const extEl = findFirst(polyEl, (e) => ['exterior', 'outerboundaryis'].includes(localName(e)));
  const extPoints = ringPoints(extEl || polyEl);
  if (!extPoints || extPoints.length < 3) {
    throw new TelepacError('contour extérieur introuvable ou incomplet');
  }

  const { ring: extWgs, areaHa } = ringToWgs84(extPoints, srs);
  const check = validateRingWgs84(extWgs);
  if (!check.ok) throw new TelepacError(check.raison);
  if (!check.ring.every(inMetropole)) {
    throw new TelepacError('coordonnées hors France métropolitaine (CRS erroné ?)');
  }

  const rings = [check.ring];
  for (const intEl of findAll(polyEl, (e) => ['interior', 'innerboundaryis'].includes(localName(e)))) {
    const pts = ringPoints(intEl);
    if (!pts || pts.length < 3) continue; // trou invalide : ignoré, le contour reste exploitable
    const intCheck = validateRingWgs84(ringToWgs84(pts, srs).ring);
    if (intCheck.ok) rings.push(intCheck.ring);
  }
  return { rings, areaHa };
}

/** Toutes les géométries GML d'un élément → geometry GeoJSON (Polygon ou MultiPolygon). */
function extractGeometry(el) {
  const polyEls = findAll(el, (e) => localName(e) === 'polygon');
  if (polyEls.length === 0) throw new TelepacError('aucune géométrie GML trouvée');
  const polys = polyEls.map(parseGmlPolygon);
  const areaHa = polys.reduce((s, p) => s + (p.areaHa ?? 0), 0) || null;
  const geometry =
    polys.length === 1
      ? { type: 'Polygon', coordinates: polys[0].rings }
      : { type: 'MultiPolygon', coordinates: polys.map((p) => p.rings) };
  return { geometry, areaHa };
}

// ---------------------------------------------------------------------------
// Extraction des attributs métier
// ---------------------------------------------------------------------------

function numeroOf(el, kind) {
  const rx = new RegExp(`numero[-_]?${kind}`, 'i');
  const own = attrLike(el, rx) ?? attrLike(el, /^numero$/i);
  if (own) return own;
  // le numéro peut être porté par un descendant, en attribut
  // (ex. <descriptif-parcelle numero-parcelle="1">) ou en élément
  for (const e of descendants(el)) {
    const attr = attrLike(e, rx);
    if (attr) return attr;
    if (rx.test(localName(e)) || localName(e) === 'numero') {
      const t = textOf(e);
      if (t) return t;
    }
  }
  return null;
}

function codeCultureOf(parcelleEl) {
  // priorité à la culture principale si le bloc existe
  const principale = findFirst(parcelleEl, (e) => /culture[-_]?principale/.test(localName(e)));
  const scope = principale ?? parcelleEl;
  const codeEl = findFirst(scope, (e) => /code[-_]?culture/.test(localName(e)));
  if (codeEl) return textOf(codeEl).toUpperCase() || null;
  const cultureEl = findFirst(scope, (e) => localName(e) === 'culture');
  const txt = textOf(cultureEl);
  return /^[A-Z0-9]{3}$/i.test(txt) ? txt.toUpperCase() : null;
}

/**
 * Selon le schéma, la surface déclarée est en hectares (surface-graphique
 * « 12,03 ») ou en ares (surface-admissible « 1203 », schéma 2025).
 * On tranche en comparant à l'aire géométrique calculée.
 */
function normaliseSurface(v, areaHa) {
  if (v == null) return null;
  if (areaHa && areaHa > 0.005) {
    return Math.abs(v - areaHa) <= Math.abs(v / 100 - areaHa) ? v : Math.round(v) / 100;
  }
  return v;
}

function surfaceOf(parcelleEl) {
  // premier élément « surface* » directement porteur d'une valeur numérique,
  // hors sous-blocs de géométrie
  const el = findFirst(
    parcelleEl,
    (e) => /^surface/.test(localName(e)) && parseNumberFr(textOf(e)) !== null && !findFirst(e, () => true)
  );
  return el ? parseNumberFr(textOf(el)) : null;
}

// ---------------------------------------------------------------------------
// Point d'entrée
// ---------------------------------------------------------------------------

export function parseTelepac(xmlString) {
  if (typeof xmlString !== 'string' || !xmlString.trim().startsWith('<')) {
    throw new TelepacError('Le fichier fourni n’est pas un document XML.');
  }

  let doc;
  try {
    doc = new XmlParser({ onError: () => {} }).parseFromString(xmlString, 'text/xml');
  } catch (err) {
    throw new TelepacError(`XML illisible : ${err.message}`);
  }
  if (!doc?.documentElement) throw new TelepacError('XML illisible ou vide.');
  // DOMParser natif ne lève pas : il renvoie un document <parsererror>.
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new TelepacError('XML illisible : le fichier est malformé.');
  }

  const root = doc.documentElement;
  const isContainer = (name) => name.endsWith('s');
  const parcelleEls = findAll(
    root,
    (e) => /^parcelle([-_].*)?$/.test(localName(e)) && !isContainer(localName(e))
  );
  const ilotEls = findAll(
    root,
    (e) => /^ilot([-_].*)?$/.test(localName(e)) && !isContainer(localName(e))
  );

  if (parcelleEls.length === 0) {
    throw new TelepacError(
      'Aucune parcelle trouvée dans ce fichier. Est-ce bien un export « dossier complet (XML) » de télépac ?'
    );
  }

  // Îlots (contexte cartographique) — une géométrie invalide est ignorée sans bruit.
  const ilots = [];
  for (const el of ilotEls) {
    try {
      const numero = numeroOf(el, 'ilot');
      // Géométrie propre de l'îlot uniquement : on écarte les polygones
      // appartenant à ses parcelles filles.
      const ownPolys = findAll(el, (e) => localName(e) === 'polygon').filter((p) => {
        for (let n = p.parentNode; n && n !== el; n = n.parentNode) {
          if (/^parcelle/.test(localName(n))) return false;
        }
        return true;
      });
      if (ownPolys.length === 0) continue;
      const polys = ownPolys.map(parseGmlPolygon);
      const geometry =
        polys.length === 1
          ? { type: 'Polygon', coordinates: polys[0].rings }
          : { type: 'MultiPolygon', coordinates: polys.map((p) => p.rings) };
      ilots.push({
        type: 'Feature',
        properties: { numeroIlot: numero },
        geometry,
      });
    } catch {
      /* îlot sans géométrie exploitable : simple contexte, on continue */
    }
  }

  const parcelles = [];
  const ignorees = [];
  parcelleEls.forEach((el, index) => {
    const numeroParcelle = numeroOf(el, 'parcelle') ?? String(index + 1);
    // îlot de rattachement : ancêtre <ilot> ou champ numero-ilot local
    let numeroIlot = numeroOf(el, 'ilot');
    if (!numeroIlot) {
      for (let n = el.parentNode; n && n.nodeType === 1; n = n.parentNode) {
        if (/^ilot([-_].*)?$/.test(localName(n))) {
          numeroIlot = numeroOf(n, 'ilot');
          break;
        }
      }
    }
    const id = numeroIlot ? `${numeroIlot}.${numeroParcelle}` : `${numeroParcelle}`;

    try {
      const { geometry, areaHa } = extractGeometry(el);
      const codeCulture = codeCultureOf(el);
      const surfaceDeclareeHa = normaliseSurface(surfaceOf(el), areaHa);
      parcelles.push({
        type: 'Feature',
        id,
        properties: {
          id,
          numeroIlot: numeroIlot ?? null,
          numeroParcelle,
          codeCulture,
          libelleCulture: libelleCulture(codeCulture),
          surfaceHa: surfaceDeclareeHa ?? (areaHa ? Math.round(areaHa * 100) / 100 : null),
          surfaceSource: surfaceDeclareeHa != null ? 'declaree' : 'calculee',
        },
        geometry,
      });
    } catch (err) {
      ignorees.push({ id, raison: err instanceof TelepacError ? err.message : 'géométrie invalide' });
    }
  });

  if (parcelles.length === 0) {
    throw new TelepacError(
      `Aucune parcelle exploitable (${ignorees.length} ignorée(s) : ${ignorees
        .map((i) => `${i.id} — ${i.raison}`)
        .join(' ; ')})`
    );
  }

  return {
    parcelles: { type: 'FeatureCollection', features: parcelles },
    ilots: { type: 'FeatureCollection', features: ilots },
    ignorees,
    stats: {
      nbParcelles: parcelles.length,
      nbIlots: ilots.length,
      nbIgnorees: ignorees.length,
      surfaceTotaleHa:
        Math.round(parcelles.reduce((s, f) => s + (f.properties.surfaceHa ?? 0), 0) * 100) / 100,
    },
  };
}
