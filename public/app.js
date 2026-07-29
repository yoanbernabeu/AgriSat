/* AgriSat POC — logique front : import télépac, carte, courbe NDVI, tour de plaine.
   Tout vit en mémoire de page : aucune persistance (RGPD, PRD §8.3).

   Le dossier PAC est analysé ici même, dans le navigateur : il n'est jamais
   transmis à un serveur. Seules les géométries des parcelles sélectionnées
   partent vers l'API satellite. */

import { parseTelepac, TelepacError } from './lib/telepac/parser.js';

/* Base de l'API : vide en local (le serveur Express sert tout), URL du Worker
   Cloudflare en production — voir config.js. */
const API = (window.AGRISAT_API_BASE || '').replace(/\/$/, '');

const $ = (id) => document.getElementById(id);

const state = {
  parcelles: null,        // FeatureCollection
  selected: null,         // Feature sélectionnée
  series: new Map(),      // id parcelle → points NDVI (cache de session)
  alertes: new Map(),     // id parcelle → { pct, de, a }
  seuilNuages: 20,        // % — S3 : écartement des dates trop nuageuses
  imageKey: null,         // « idParcelle|date » de l'image « tour de plaine » affichée
  imageChoisie: null,     // date choisie par l'utilisateur (sinon : dernière exploitable)
  modeImage: 'ndvi',      // 'ndvi' (colorisé, découpé) ou 'couleur' (photo naturelle)
  derniereImage: null,    // { dataUrl, date, mode, bounds } — image courante, réutilisée sur la carte
  mock: false,
};

const SEUIL_ALERTE = 0.2; // chute relative de NDVI déclenchant l'alerte (F7)

const fmtDate = (iso, opts = { day: 'numeric', month: 'long', year: 'numeric' }) =>
  new Intl.DateTimeFormat('fr-FR', opts).format(new Date(`${iso}T12:00:00Z`));
const fmtNdvi = (v) => (v == null ? '—' : v.toFixed(2).replace('.', ','));

// ---------------------------------------------------------------------------
// Configuration (mode simulé ou réel)
// ---------------------------------------------------------------------------

fetch(`${API}/api/config`)
  .then((r) => r.json())
  .then((cfg) => {
    state.mock = cfg.mock;
    const badge = $('mode-badge');
    badge.hidden = false;
    badge.textContent = cfg.mock ? '◌ données simulées' : `● ${cfg.providerLabel}`;
    badge.classList.toggle('mock', cfg.mock);
    badge.title = cfg.mock
      ? 'Aucun identifiant satellite configuré : les indices affichés sont simulés (voir .env.example).'
      : 'Données Sentinel-2 réelles.';
  })
  .catch(() => {});

// ---------------------------------------------------------------------------
// F1 — Import du fichier télépac
// ---------------------------------------------------------------------------

const dropzone = $('dropzone');

dropzone.addEventListener('click', () => $('file-input').click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') $('file-input').click();
});
$('btn-browse').addEventListener('click', (e) => e.stopPropagation() || $('file-input').click());
$('file-input').addEventListener('change', (e) => {
  if (e.target.files[0]) importFile(e.target.files[0]);
});

['dragover', 'dragenter'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  })
);
['dragleave', 'drop'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
  })
);
dropzone.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files?.[0];
  if (file) importFile(file);
});

$('btn-demo').addEventListener('click', async (e) => {
  e.preventDefault();
  const nom = 'Dossier-PAC-2026_dossier_089123456_20260415102233.xml';
  try {
    const res = await fetch(`examples/${nom}`);
    processXml(await res.text(), nom);
  } catch {
    showImportError('Impossible de charger le dossier d’exemple.');
  }
});

$('btn-reset').addEventListener('click', () => {
  sessionStorage.removeItem(CLE_DOSSIER);
  location.reload();
});

// guide d'interprétation (fenêtre modale)
$('btn-aide').addEventListener('click', () => $('dialog-aide').showModal());
$('btn-aide-fermer').addEventListener('click', () => $('dialog-aide').close());
$('dialog-aide').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close(); // clic sur le fond
});

async function importFile(file) {
  if (!/\.xml$/i.test(file.name)) {
    return showImportError(
      `« ${file.name} » n’est pas un fichier .xml. Dans télépac : Import/Export → Export du dossier complet (XML).`
    );
  }
  processXml(await decodeXmlFile(file), file.name);
}

/** Les exports télépac réels sont souvent en ISO-8859-1 : on respecte le prologue XML. */
async function decodeXmlFile(file) {
  const buf = await file.arrayBuffer();
  const head = new TextDecoder('latin1').decode(buf.slice(0, 200));
  const m = /encoding=["']([\w-]+)["']/i.exec(head);
  try {
    return new TextDecoder(m ? m[1].toLowerCase() : 'utf-8').decode(buf);
  } catch {
    return new TextDecoder().decode(buf);
  }
}

function showImportError(msg) {
  $('import-progress').hidden = true;
  const box = $('import-error');
  box.textContent = msg;
  box.hidden = false;
}

// ---------------------------------------------------------------------------
// F2 — Parsing local (navigateur) → GeoJSON, puis affichage
// ---------------------------------------------------------------------------

const CLE_DOSSIER = 'agrisat-dossier';

async function processXml(xmlText, filename) {
  $('import-error').hidden = true;
  $('import-progress').hidden = false;
  // laisse le navigateur peindre l'indicateur avant l'analyse, qui est synchrone.
  // setTimeout et non requestAnimationFrame : ce dernier est gelé dans un
  // onglet en arrière-plan et l'import ne démarrerait jamais.
  await new Promise((r) => setTimeout(r, 16));

  let data;
  try {
    data = parseTelepac(xmlText);
  } catch (err) {
    return showImportError(
      err instanceof TelepacError ? err.message : 'Erreur pendant l’analyse du fichier.'
    );
  } finally {
    $('import-progress').hidden = true;
  }

  appliqueDossier(data, filename);
  // mémoire de session uniquement (onglet) : survit au rechargement,
  // disparaît à la fermeture — pas de persistance (RGPD)
  try {
    sessionStorage.setItem(CLE_DOSSIER, JSON.stringify({ filename, data }));
  } catch {
    /* dossier trop volumineux pour sessionStorage : on vit sans restauration */
  }
}

function appliqueDossier(data, filename) {
  // nouvel import : on repart d'un état propre (sélection, caches, panneau détail)
  state.parcelles = data.parcelles;
  state.selected = null;
  state.imageChoisie = null;
  state.imageKey = null;
  state.pairsIds = null;
  state.series.clear();
  state.alertes.clear();
  $('detail').hidden = true;
  $('detail-vide').hidden = false;
  initDates(campagneFromFilename(filename));

  $('hero').hidden = true;
  $('workspace').hidden = false;
  renderResume(data.stats);
  renderListe();
  renderIgnorees(data.ignorees);
  renderMap(data.parcelles, data.ilots);
}

/** Campagne PAC déduite du nom de fichier (Dossier-PAC-2026_…), sinon année en cours. */
function campagneFromFilename(name) {
  const m = /PAC[-_]?(\d{4})/i.exec(name ?? '');
  return m ? parseInt(m[1], 10) : null;
}

/** Plage par défaut : 1er novembre précédant la campagne → aujourd'hui (bornée à la campagne). */
function initDates(campagne) {
  const today = new Date();
  const annee = campagne ?? (today.getMonth() >= 10 ? today.getFullYear() + 1 : today.getFullYear());
  const from = `${annee - 1}-11-01`;
  const finCampagne = new Date(`${annee}-10-31`);
  const to = (today < finCampagne ? today : finCampagne).toISOString().slice(0, 10);
  $('date-from').value = from;
  $('date-to').value = to < from ? `${annee}-10-31` : to;
}

function renderResume(stats) {
  $('resume').textContent =
    `${stats.nbParcelles} parcelle${stats.nbParcelles > 1 ? 's' : ''} · ` +
    `${String(stats.surfaceTotaleHa).replace('.', ',')} ha`;
}

function renderListe() {
  const ul = $('liste-parcelles');
  ul.innerHTML = '';
  for (const f of state.parcelles.features) {
    const p = f.properties;
    const li = document.createElement('li');
    li.dataset.id = p.id;
    li.innerHTML =
      `<div class="lp-top"><span class="lp-id">Îlot ${p.numeroIlot ?? '?'} · P${p.numeroParcelle}` +
      `<span class="lp-alerte" hidden title="Chute de NDVI détectée">▼</span></span>` +
      `<span class="lp-surface">${p.surfaceHa != null ? String(p.surfaceHa).replace('.', ',') + ' ha' : ''}</span></div>` +
      `<div class="lp-culture">${p.libelleCulture}</div>`;
    li.addEventListener('click', () => selectParcelle(f));
    ul.appendChild(li);
  }
}

function renderIgnorees(ignorees) {
  const box = $('ignorees');
  if (!ignorees?.length) return (box.hidden = true);
  box.hidden = false;
  box.innerHTML =
    `<strong>${ignorees.length} parcelle${ignorees.length > 1 ? 's' : ''} ignorée${ignorees.length > 1 ? 's' : ''} :</strong><br>` +
    ignorees.map((i) => `– P${i.id} : ${i.raison}`).join('<br>');
}

// ---------------------------------------------------------------------------
// F3 — Carte du parcellaire
// ---------------------------------------------------------------------------

let map, parcellesLayer;
const layersById = new Map();

const STYLE_DEFAUT = { color: '#fcf9f0', weight: 2, fillColor: '#3e7c42', fillOpacity: 0.3 };
const STYLE_ACTIF = { color: '#ffc94d', weight: 3, fillColor: '#3e7c42', fillOpacity: 0.12 };

function renderMap(parcelles, ilots) {
  // un conteneur Leaflet ne se réinitialise pas : on détruit la carte précédente
  if (map) {
    map.remove();
    map = null;
  }
  layersById.clear();
  ndviOverlay = null;
  state.derniereImage = null;
  map = L.map('map', { zoomControl: true });
  // calque NDVI entre les tuiles (200) et les contours vectoriels (400)
  map.createPane('ndvi').style.zIndex = 350;

  const ign = L.tileLayer(
    'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
      '&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/jpeg' +
      '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
    { maxZoom: 19, attribution: '© IGN — Géoplateforme' }
  ).addTo(map);
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap',
  });
  L.control.layers({ 'Photo aérienne (IGN)': ign, 'Plan (OSM)': osm }).addTo(map);

  if (ilots?.features?.length) {
    L.geoJSON(ilots, {
      style: { color: '#fcf9f0', weight: 1.5, dashArray: '6 5', fill: false, opacity: 0.75 },
      interactive: false,
    }).addTo(map);
  }

  parcellesLayer = L.geoJSON(parcelles, {
    style: STYLE_DEFAUT,
    onEachFeature: (feature, layer) => {
      layersById.set(feature.properties.id, layer);
      layer.bindTooltip(
        `Îlot ${feature.properties.numeroIlot ?? '?'} · P${feature.properties.numeroParcelle} — ${feature.properties.libelleCulture}`,
        { sticky: true }
      );
      layer.on('click', () => selectParcelle(feature));
    },
  }).addTo(map);

  map.fitBounds(parcellesLayer.getBounds().pad(0.15));
}

// ---------------------------------------------------------------------------
// Sélection d'une parcelle → F4/F5/F6/F7
// ---------------------------------------------------------------------------

async function selectParcelle(feature) {
  state.selected = feature;
  state.imageChoisie = null; // nouvelle parcelle → retour à la dernière image exploitable
  const p = feature.properties;

  document.querySelectorAll('#liste-parcelles li').forEach((li) =>
    li.classList.toggle('active', li.dataset.id === p.id)
  );
  parcellesLayer.setStyle(STYLE_DEFAUT);
  layersById.get(p.id)?.setStyle(STYLE_ACTIF);
  map.fitBounds(layersById.get(p.id).getBounds().pad(0.6));

  $('detail').hidden = false;
  $('detail-vide').hidden = true;
  $('detail-titre').textContent = `Îlot ${p.numeroIlot ?? '?'} — Parcelle ${p.numeroParcelle}`;
  $('chip-culture').textContent = `${p.codeCulture ?? '???'} · ${p.libelleCulture}`;
  $('chip-surface').textContent =
    p.surfaceHa != null
      ? `${String(p.surfaceHa).replace('.', ',')} ha${p.surfaceSource === 'calculee' ? ' (calculée)' : ''}`
      : 'surface inconnue';
  // en tableau de bord (desktop), tout est déjà visible : pas de défilement
  if (window.innerWidth < 1100) {
    $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  await Promise.all([loadSeries(), loadMeteo(), loadRotation()]);
}

// --- Rotation culturale (RPG anonymisé, API Carto IGN) ------------------------

const rotationCache = new Map();

function centroideOf(geometry) {
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates[0][0];
  const n = ring.length - 1; // dernier point = premier
  let lon = 0, lat = 0;
  for (let i = 0; i < n; i++) { lon += ring[i][0]; lat += ring[i][1]; }
  return [lon / n, lat / n];
}

async function loadRotation() {
  const el = $('rotation');
  el.textContent = '';
  if (!state.selected) return;
  const [lon, lat] = centroideOf(state.selected.geometry);
  const key = `${lon.toFixed(4)}|${lat.toFixed(4)}`;

  if (!rotationCache.has(key)) {
    el.textContent = 'Recherche de la rotation dans le RPG public…';
    try {
      const res = await fetch(`${API}/api/rotation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lon }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.erreur ?? 'erreur');
      rotationCache.set(key, data);
    } catch {
      el.textContent = 'Rotation RPG indisponible pour le moment.';
      return;
    }
  }

  const { rotation } = rotationCache.get(key);
  el.innerHTML = rotation.length
    ? 'Rotation (RPG public) : ' +
      rotation.map((r) => `<b>${r.annee}</b> ${r.libelleCulture}`).join(' · ')
    : 'Rotation RPG : aucune parcelle déclarée à ce point les années passées.';
}

$('btn-refresh').addEventListener('click', () => {
  state.series.delete(seriesKey());
  loadSeries();
  loadMeteo();
});

$('seuil-nuages').addEventListener('input', (e) => {
  state.seuilNuages = Number(e.target.value);
  $('seuil-out').textContent = `${state.seuilNuages} %`;
  if (state.selected && state.series.has(seriesKey())) refreshFromCache();
});

const seriesKey = () =>
  `${state.selected.properties.id}|${$('date-from').value}|${$('date-to').value}`;

/** Récupère (avec cache) la série NDVI d'une parcelle quelconque du dossier. */
async function fetchSerie(feature) {
  const key = `${feature.properties.id}|${$('date-from').value}|${$('date-to').value}`;
  if (state.series.has(key)) return state.series.get(key);
  const res = await fetch(`${API}/api/ndvi`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      geometry: feature.geometry,
      from: $('date-from').value,
      to: $('date-to').value,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.erreur ?? 'Erreur satellite');
  state.series.set(key, data.points);
  return data.points;
}

/** Parcelles de même culture (comparaison intra-exploitation), les plus grandes d'abord. */
function pairsDe(feature) {
  const code = feature.properties.codeCulture;
  if (!code) return [];
  return state.parcelles.features
    .filter((f) => f.properties.codeCulture === code && f.properties.id !== feature.properties.id)
    .sort((a, b) => (b.properties.surfaceHa ?? 0) - (a.properties.surfaceHa ?? 0))
    .slice(0, 6);
}

async function loadSeries() {
  if (!state.selected) return;
  const selected = state.selected;

  if (!state.series.has(seriesKey())) {
    $('chart-loading').hidden = false;
    $('detail-error').hidden = true;
    try {
      await fetchSerie(selected);
    } catch (err) {
      $('chart-loading').hidden = true;
      const box = $('detail-error');
      box.textContent = `Récupération satellite impossible : ${err.message}`;
      box.hidden = false;
      return;
    }
    $('chart-loading').hidden = true;
  }
  state.pairsIds = null;
  refreshFromCache();

  // comparaison aux autres parcelles de même culture, chargée en arrière-plan
  const pairs = pairsDe(selected);
  if (!pairs.length) return;
  const etat = $('pairs-etat');
  etat.hidden = false;
  etat.textContent = `Chargement de ${pairs.length} parcelle${pairs.length > 1 ? 's' : ''} de comparaison (${selected.properties.libelleCulture})…`;
  const chargees = (
    await Promise.all(
      pairs.map((f) => fetchSerie(f).then(() => f.properties.id).catch(() => null))
    )
  ).filter(Boolean);
  etat.hidden = true;
  if (state.selected !== selected) return; // l'utilisateur a changé de parcelle entre-temps
  state.pairsIds = chargees;
  refreshFromCache();
}

/** Applique le seuil de nuages sur la série en cache : courbe, dernière obs, alerte, image. */
function refreshFromCache() {
  const points = state.series.get(seriesKey()) ?? [];
  const exploitables = points.filter((p) => p.ndviMean != null && p.cloudPct <= state.seuilNuages);
  const ecartes = points.filter((p) => p.ndviMean != null && p.cloudPct > state.seuilNuages);

  // la date choisie ne survit que si elle reste exploitable au seuil courant
  if (state.imageChoisie && !exploitables.some((p) => p.date === state.imageChoisie)) {
    state.imageChoisie = null;
  }
  const last = exploitables[exploitables.length - 1];
  const dateImage = state.imageChoisie ?? last?.date ?? null;
  const moyenne = moyennePairs();

  renderChart(exploitables, ecartes, dateImage, moyenne);
  renderDerniereObs(exploitables, points.length);
  renderLecture(exploitables, moyenne);
  renderAlerte(exploitables);
  majSelectDates(exploitables, dateImage);

  // clé parcelle+date+mode : deux parcelles voisines partagent les mêmes dates
  // d'acquisition, la date seule ne suffit pas à identifier l'image
  const key = cleImage(dateImage);
  if (key !== state.imageKey) loadImage(dateImage, key);
}

const cleImage = (date) =>
  `${state.selected.properties.id}|${date ?? 'aucune'}|${state.modeImage}`;

/** Moyenne, date par date, des parcelles de même culture (seuil de nuages courant). */
function moyennePairs() {
  if (!state.pairsIds?.length) return null;
  const from = $('date-from').value;
  const to = $('date-to').value;
  const parDate = new Map();
  for (const id of state.pairsIds) {
    for (const p of state.series.get(`${id}|${from}|${to}`) ?? []) {
      if (p.ndviMean == null || p.cloudPct > state.seuilNuages) continue;
      if (!parDate.has(p.date)) parDate.set(p.date, []);
      parDate.get(p.date).push(p.ndviMean);
    }
  }
  const points = [...parDate]
    .map(([date, vals]) => ({
      date,
      ndviMean: Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 1000) / 1000,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return points.length ? { points, nb: state.pairsIds.length } : null;
}

// --- F6 : choix du jour de l'image (sélecteur + clic sur la courbe) ---------

function majSelectDates(exploitables, dateImage) {
  const sel = $('plaine-date-select');
  sel.innerHTML = '';
  sel.disabled = exploitables.length === 0;
  for (const p of [...exploitables].reverse()) {
    const opt = document.createElement('option');
    opt.value = p.date;
    opt.textContent = `${fmtDate(p.date, { day: 'numeric', month: 'short', year: 'numeric' })} — NDVI ${fmtNdvi(p.ndviMean)}`;
    sel.appendChild(opt);
  }
  if (dateImage) sel.value = dateImage;
}

$('plaine-date-select').addEventListener('change', (e) => choisirDateImage(e.target.value));

function choisirDateImage(date) {
  if (!date || !state.selected) return;
  state.imageChoisie = date;
  $('plaine-date-select').value = date;
  if (chart) {
    chart.options.plugins.lastObs.imageDate = date;
    chart.update('none');
  }
  const key = cleImage(date);
  if (key !== state.imageKey) loadImage(date, key);
}

// --- F6 : bascule NDVI / photo en couleurs naturelles ------------------------

$('mode-ndvi').addEventListener('click', () => setModeImage('ndvi'));
$('mode-photo').addEventListener('click', () => setModeImage('couleur'));

function setModeImage(mode) {
  if (state.modeImage === mode) return;
  state.modeImage = mode;
  $('mode-ndvi').classList.toggle('actif', mode === 'ndvi');
  $('mode-photo').classList.toggle('actif', mode === 'couleur');
  $('legende-ndvi').hidden = mode === 'couleur';
  $('legende-photo').hidden = mode !== 'couleur';
  const date = state.selected ? $('plaine-date-select').value || null : null;
  if (date) {
    const key = cleImage(date);
    if (key !== state.imageKey) loadImage(date, key);
  }
}

// --- F5 : courbe NDVI ------------------------------------------------------

let chart;

/** Traits verticaux : dernière observation exploitable (vert, S4) et image affichée (ambre). */
const lastObsPlugin = {
  id: 'lastObs',
  afterDatasetsDraw(c, _args, opts) {
    const vline = (date, couleur) => {
      if (!date) return;
      const x = c.scales.x.getPixelForValue(new Date(`${date}T12:00:00Z`).getTime());
      if (!Number.isFinite(x)) return;
      const { top, bottom } = c.chartArea;
      const ctx = c.ctx;
      ctx.save();
      ctx.strokeStyle = couleur;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.restore();
    };
    vline(opts.date, '#3e7c42');
    if (opts.imageDate && opts.imageDate !== opts.date) vline(opts.imageDate, '#c4641d');
  },
};

function renderChart(exploitables, ecartes, dateImage, moyenne) {
  const toXY = (p) => ({ x: `${p.date}T12:00:00Z`, y: p.ndviMean, meta: p });
  const lastDate = exploitables[exploitables.length - 1]?.date ?? null;

  const datasets = [
    {
      label: 'NDVI moyen (exploitable)',
      data: exploitables.map(toXY),
      borderColor: '#3e7c42',
      backgroundColor: 'rgba(62, 124, 66, 0.10)',
      pointBackgroundColor: '#3e7c42',
      borderWidth: 2,
      pointRadius: 3.5,
      pointHoverRadius: 6,
      pointHitRadius: 10,
      tension: 0.25,
      fill: true,
    },
    {
      label: `Écarté (nuages > ${state.seuilNuages} %)`,
      data: ecartes.map(toXY),
      type: 'scatter',
      pointStyle: 'crossRot',
      borderColor: '#8a8578',
      pointRadius: 4.5,
      pointHoverRadius: 6,
      pointHitRadius: 10,
      borderWidth: 1.5,
    },
  ];
  if (moyenne) {
    datasets.push({
      label: `Moyenne de vos ${moyenne.nb} autres parcelles (${state.selected.properties.codeCulture})`,
      data: moyenne.points.map(toXY),
      borderColor: '#3a6ea5',
      borderDash: [6, 4],
      borderWidth: 1.5,
      pointRadius: 0,
      pointHoverRadius: 4,
      pointHitRadius: 8,
      tension: 0.25,
      fill: false,
    });
  }

  chart?.destroy();
  chart = new Chart($('chart-ndvi'), {
    type: 'line',
    data: { datasets },
    options: {
      maintainAspectRatio: false,
      animation: { duration: 250 },
      onClick: (_evt, elements) => {
        const pt = elements.find((e) => e.datasetIndex === 0);
        if (pt) choisirDateImage(chart.data.datasets[0].data[pt.index].meta.date);
      },
      onHover: (evt, elements) => {
        evt.native.target.style.cursor = elements.some((e) => e.datasetIndex === 0) ? 'pointer' : 'default';
      },
      scales: {
        x: {
          type: 'time',
          time: { unit: 'month' },
          ticks: {
            color: '#5a634f',
            font: { family: 'Spline Sans Mono', size: 11 },
            callback: (v) =>
              new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit' }).format(v),
          },
          grid: { color: 'rgba(90, 99, 79, 0.08)' },
        },
        y: {
          min: 0,
          max: 1,
          title: { display: true, text: 'NDVI', color: '#5a634f', font: { size: 11 } },
          ticks: { color: '#5a634f', font: { family: 'Spline Sans Mono', size: 11 } },
          grid: { color: 'rgba(90, 99, 79, 0.08)' },
        },
      },
      plugins: {
        legend: {
          labels: { color: '#20291d', font: { family: 'Archivo', size: 12 }, boxWidth: 18, boxHeight: 3 },
        },
        tooltip: {
          backgroundColor: '#20291d',
          titleFont: { family: 'Archivo', weight: '600' },
          bodyFont: { family: 'Spline Sans Mono', size: 12 },
          callbacks: {
            title: (items) => fmtDate(items[0].raw.meta.date, { weekday: 'long', day: 'numeric', month: 'long' }),
            label: (item) => {
              const m = item.raw.meta;
              if (item.datasetIndex === 2) return ` moyenne ${fmtNdvi(m.ndviMean)} (autres parcelles)`;
              const lignes = [` NDVI ${fmtNdvi(m.ndviMean)} · nuages ${m.cloudPct} %`];
              if (m.ndviMin != null) lignes.push(` min ${fmtNdvi(m.ndviMin)} · max ${fmtNdvi(m.ndviMax)}`);
              return lignes;
            },
          },
        },
        lastObs: { date: lastDate, imageDate: dateImage },
      },
    },
    plugins: [lastObsPlugin],
  });
}

// --- S4 : dernière observation exploitable, toujours datée -------------------

function renderDerniereObs(exploitables, total) {
  const el = $('derniere-obs');
  if (!exploitables.length) {
    el.innerHTML = `Aucune date exploitable sur la période (${total} acquisition${total > 1 ? 's' : ''}, toutes trop nuageuses). Élargissez la plage ou le seuil.`;
    return;
  }
  const last = exploitables[exploitables.length - 1];
  const jours = Math.round((Date.now() - new Date(`${last.date}T12:00:00Z`)) / 86400000);
  el.innerHTML =
    `Dernière observation exploitable : <strong>${fmtDate(last.date)}</strong>` +
    ` <span class="mono">(il y a ${jours} j)</span> — NDVI <strong>${fmtNdvi(last.ndviMean)}</strong>` +
    ` · ${exploitables.length}/${total} dates retenues`;
}

// --- Météo de la parcelle (Open-Meteo) : 3 mini-graphiques alignés -----------

const meteoCharts = { temp: null, pluie: null, vent: null, bilan: null };
const meteoCache = new Map();

async function loadMeteo() {
  if (!state.selected) return;
  const [[latMin, lonMin], [latMax, lonMax]] = boundsOf(state.selected.geometry);
  const lat = (latMin + latMax) / 2;
  const lon = (lonMin + lonMax) / 2;
  const from = $('date-from').value;
  const to = $('date-to').value;
  // ~1 km de maille : toutes les parcelles d'une exploitation partagent l'appel
  const key = `${lat.toFixed(2)}|${lon.toFixed(2)}|${from}|${to}`;

  if (!meteoCache.has(key)) {
    $('meteo-loading').hidden = false;
    $('meteo-info').textContent = '';
    try {
      const res = await fetch(`${API}/api/meteo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lon, from, to }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.erreur ?? 'Erreur météo');
      meteoCache.set(key, data);
    } catch (err) {
      $('meteo-loading').hidden = true;
      $('meteo-info').textContent = `Météo indisponible : ${err.message}`;
      return;
    }
    $('meteo-loading').hidden = true;
  }

  const data = meteoCache.get(key);
  $('meteo-info').innerHTML =
    `Calculée au centre de la parcelle (maille ~1 km) · ` +
    `cumul de pluie sur la période : <strong>${data.cumulPluieMm} mm</strong> · ${data.source}`;
  renderMeteo(data.jours, from, to);
}

/** Options communes : axe du temps aligné sur la courbe NDVI. */
function axesMeteo(from, to, yOpts = {}) {
  return {
    x: {
      type: 'time',
      min: `${from}T00:00:00Z`,
      max: `${to}T23:59:59Z`,
      time: { unit: 'month' },
      ticks: {
        color: '#5a634f',
        font: { family: 'Spline Sans Mono', size: 10 },
        callback: (v) => new Intl.DateTimeFormat('fr-FR', { month: 'short' }).format(v),
      },
      grid: { color: 'rgba(90, 99, 79, 0.08)' },
    },
    y: {
      ticks: { color: '#5a634f', font: { family: 'Spline Sans Mono', size: 10 } },
      grid: { color: 'rgba(90, 99, 79, 0.08)' },
      ...yOpts,
    },
  };
}

function optionsMeteo(from, to, yOpts, unite) {
  return {
    maintainAspectRatio: false,
    animation: false,
    scales: axesMeteo(from, to, yOpts),
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: '#20291d',
        titleFont: { family: 'Archivo', weight: '600' },
        bodyFont: { family: 'Spline Sans Mono', size: 12 },
        callbacks: {
          title: (items) =>
            new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'long' }).format(items[0].parsed.x),
          label: (item) => ` ${item.dataset.label} : ${item.parsed.y.toLocaleString('fr-FR')} ${unite}`,
        },
      },
    },
  };
}

function renderMeteo(jours, from, to) {
  const x = (j) => `${j.date}T12:00:00Z`;
  Object.values(meteoCharts).forEach((c) => c?.destroy());

  meteoCharts.temp = new Chart($('chart-temp'), {
    type: 'line',
    data: {
      datasets: [
        { label: 'T° max', data: jours.map((j) => ({ x: x(j), y: j.tMax })), borderColor: '#c4641d', borderWidth: 1.5, pointRadius: 0, pointHitRadius: 8, tension: 0.3 },
        { label: 'T° min', data: jours.map((j) => ({ x: x(j), y: j.tMin })), borderColor: '#3a6ea5', borderWidth: 1.5, pointRadius: 0, pointHitRadius: 8, tension: 0.3 },
      ],
    },
    options: optionsMeteo(from, to, {}, '°C'),
  });

  meteoCharts.pluie = new Chart($('chart-pluie'), {
    type: 'bar',
    data: {
      datasets: [
        { label: 'Pluie', data: jours.map((j) => ({ x: x(j), y: j.pluie ?? 0 })), backgroundColor: '#3a6ea5', barPercentage: 1, categoryPercentage: 1 },
      ],
    },
    options: optionsMeteo(from, to, { beginAtZero: true }, 'mm'),
  });

  meteoCharts.vent = new Chart($('chart-vent'), {
    type: 'line',
    data: {
      datasets: [
        { label: 'Vent max', data: jours.map((j) => ({ x: x(j), y: j.ventMax })), borderColor: '#5a634f', borderWidth: 1.2, pointRadius: 0, pointHitRadius: 8, tension: 0.2 },
      ],
    },
    options: optionsMeteo(from, to, { beginAtZero: true }, 'km/h'),
  });

  // bilan hydrique : cumul glissant 30 jours de (pluie − ET0)
  const avecEt0 = jours.filter((j) => j.et0 != null);
  const bilan = [];
  let debut = 0;
  let somme = 0;
  for (let i = 0; i < avecEt0.length; i++) {
    somme += (avecEt0[i].pluie ?? 0) - avecEt0[i].et0;
    const tI = new Date(`${avecEt0[i].date}T12:00:00Z`).getTime();
    while (tI - new Date(`${avecEt0[debut].date}T12:00:00Z`).getTime() >= 30 * 86400_000) {
      somme -= (avecEt0[debut].pluie ?? 0) - avecEt0[debut].et0;
      debut++;
    }
    bilan.push({ x: x(avecEt0[i]), y: Math.round(somme * 10) / 10 });
  }
  meteoCharts.bilan = new Chart($('chart-bilan'), {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'Bilan 30 j',
          data: bilan,
          borderColor: '#5a634f',
          borderWidth: 1.2,
          pointRadius: 0,
          pointHitRadius: 8,
          tension: 0.2,
          fill: {
            target: { value: 0 },
            above: 'rgba(58, 110, 165, 0.18)',  // excédent : bleu
            below: 'rgba(196, 100, 29, 0.20)',  // déficit : ambre
          },
        },
      ],
    },
    options: optionsMeteo(from, to, {}, 'mm'),
  });
}

// --- Aide à l'interprétation : niveau de couvert + tendance sur un mois ------

function libelleNiveau(v) {
  if (v < 0.2) return 'sol quasi nu ou végétation très faible';
  if (v < 0.4) return 'couvert clairsemé';
  if (v < 0.6) return 'végétation en croissance';
  if (v < 0.8) return 'couvert dense et vigoureux';
  return 'couvert très dense (indice proche de la saturation)';
}

function renderLecture(exploitables, moyenne) {
  const el = $('lecture');
  if (!exploitables.length) return (el.textContent = '');
  const last = exploitables[exploitables.length - 1];
  const refTs = new Date(`${last.date}T12:00:00Z`).getTime() - 30 * 86400_000;
  const anciens = exploitables.filter((p) => new Date(`${p.date}T12:00:00Z`).getTime() <= refTs);
  let tendance = '';
  if (anciens.length) {
    const diff = last.ndviMean - anciens[anciens.length - 1].ndviMean;
    tendance =
      diff > 0.08 ? ', en progression sur le dernier mois'
      : diff < -0.08 ? ', en recul sur le dernier mois'
      : ', stable sur le dernier mois';
  }
  // position par rapport aux autres parcelles de même culture, à la même date
  let comparaison = '';
  const ref = moyenne?.points.find((p) => p.date === last.date);
  if (ref && ref.ndviMean >= 0.15) {
    const ecart = (last.ndviMean - ref.ndviMean) / ref.ndviMean;
    if (ecart <= -0.15) {
      comparaison = ` <strong>Nettement sous la moyenne de vos autres parcelles de même culture (${Math.round(ecart * 100)} %)</strong> — à surveiller.`;
    } else if (ecart >= 0.15) {
      comparaison = ` Au-dessus de la moyenne de vos autres parcelles de même culture (+${Math.round(ecart * 100)} %).`;
    } else {
      comparaison = ' Dans la moyenne de vos autres parcelles de même culture.';
    }
  }
  el.innerHTML = `Lecture : <strong>${libelleNiveau(last.ndviMean)}</strong>${tendance}.${comparaison} <span class="lecture-detail">(repères dans « Comment lire ces données ? » ci-dessous)</span>`;
}

// --- F7 (stretch) : détection d'anomalie -------------------------------------

function renderAlerte(exploitables) {
  const badge = $('badge-alerte');
  const id = state.selected.properties.id;
  badge.hidden = true;
  state.alertes.delete(id);

  if (exploitables.length >= 2) {
    const [avant, apres] = exploitables.slice(-2);
    const chute = (avant.ndviMean - apres.ndviMean) / avant.ndviMean;
    if (avant.ndviMean >= 0.25 && chute >= SEUIL_ALERTE) {
      const pct = Math.round(chute * 100);
      state.alertes.set(id, pct);
      badge.hidden = false;
      badge.textContent = `▼ chute de ${pct} % entre le ${fmtDate(avant.date, { day: 'numeric', month: 'short' })} et le ${fmtDate(apres.date, { day: 'numeric', month: 'short' })}`;
      badge.title = 'Baisse brutale du NDVI : dégât possible (gibier, excès d’eau, maladie…). À vérifier au champ.';
    }
  }
  // report du marqueur dans la liste
  const li = document.querySelector(`#liste-parcelles li[data-id="${CSS.escape(id)}"] .lp-alerte`);
  if (li) li.hidden = !state.alertes.has(id);
}

// --- Superposition du NDVI sur la carte (synchronisée avec le tour de plaine) --

let ndviOverlay = null;

function boundsOf(geometry) {
  let lonMin = Infinity, lonMax = -Infinity, latMin = Infinity, latMax = -Infinity;
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const rings of polys) {
    for (const [lon, lat] of rings[0]) {
      lonMin = Math.min(lonMin, lon); lonMax = Math.max(lonMax, lon);
      latMin = Math.min(latMin, lat); latMax = Math.max(latMax, lat);
    }
  }
  return [[latMin, lonMin], [latMax, lonMax]];
}

function majOverlayCarte() {
  if (ndviOverlay) {
    ndviOverlay.remove();
    ndviOverlay = null;
  }
  const im = state.derniereImage;
  $('overlay-libelle').textContent = im?.date
    ? `${im.mode === 'couleur' ? 'Photo' : 'NDVI'} du ${fmtDate(im.date, { day: 'numeric', month: 'short' })}`
    : 'Satellite sur la carte';
  if (!im || !map || !$('toggle-overlay').checked) return;
  ndviOverlay = L.imageOverlay(im.dataUrl, im.bounds, {
    opacity: 0.88,
    interactive: false,
    pane: 'ndvi',
  }).addTo(map);
}

$('toggle-overlay').addEventListener('change', majOverlayCarte);

// --- F6 : tour de plaine ------------------------------------------------------

async function loadImage(date, key) {
  state.imageKey = key;
  const img = $('img-plaine');
  img.hidden = true;
  $('plaine-vide').hidden = true;
  $('plaine-info').textContent = '';
  state.derniereImage = null;
  majOverlayCarte();

  if (!date) {
    $('plaine-vide').textContent = 'Aucune image exploitable sur la période.';
    $('plaine-vide').hidden = false;
    return;
  }
  $('plaine-loading').hidden = false;
  try {
    const res = await fetch(`${API}/api/tour-de-plaine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ geometry: state.selected.geometry, date, mode: state.modeImage }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.erreur ?? 'Erreur satellite');
    if (key !== state.imageKey) return; // une sélection plus récente a pris la main
    img.src = data.imageDataUrl;
    img.hidden = false;
    state.derniereImage = {
      dataUrl: data.imageDataUrl,
      date,
      mode: data.mode ?? 'ndvi',
      bounds: data.bounds ?? boundsOf(state.selected.geometry),
    };
    majOverlayCarte();
    const pt = (state.series.get(seriesKey()) ?? []).find((p) => p.date === date);
    $('plaine-info').innerHTML = pt
      ? `NDVI moyen <strong>${fmtNdvi(pt.ndviMean)}</strong> · nuages ${pt.cloudPct} %${state.mock ? ' · image simulée' : ''}`
      : state.mock ? 'image simulée' : '';
  } catch (err) {
    $('plaine-vide').textContent = `Image indisponible : ${err.message}`;
    $('plaine-vide').hidden = false;
  } finally {
    $('plaine-loading').hidden = true;
  }
}

// ---------------------------------------------------------------------------
// Restauration de session : un rechargement d'onglet retrouve le dossier
// sans redemander le fichier (sessionStorage : vidé à la fermeture de l'onglet)
// ---------------------------------------------------------------------------

try {
  const sauvegarde = JSON.parse(sessionStorage.getItem(CLE_DOSSIER) ?? 'null');
  if (sauvegarde?.data?.parcelles) appliqueDossier(sauvegarde.data, sauvegarde.filename);
} catch {
  sessionStorage.removeItem(CLE_DOSSIER);
}
