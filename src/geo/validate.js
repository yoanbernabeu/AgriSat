// Validation géométrique des anneaux de polygones avant envoi à l'API satellite
// (PRD §4.5 : fermeture, auto-intersections, cohérence CRS).

/** Ferme l'anneau si le dernier point diffère du premier. */
export function closeRing(ring) {
  if (ring.length === 0) return ring;
  const [first] = ring;
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return [...ring, [...first]];
  }
  return ring;
}

function orient(p, q, r) {
  const v = (q[1] - p[1]) * (r[0] - q[0]) - (q[0] - p[0]) * (r[1] - q[1]);
  if (Math.abs(v) < 1e-12) return 0;
  return v > 0 ? 1 : 2;
}

// Croisement STRICT uniquement (les deux segments se traversent franchement).
// Les cas tangents/colinéaires sont volontairement acceptés : les contours RPG
// réels contiennent des « spikes » et des sommets quasi-alignés qui ne gênent
// pas le calcul statistique, alors qu'un vrai nœud papillon fausserait tout.
function properIntersect(p1, q1, p2, q2) {
  const o1 = orient(p1, q1, p2);
  const o2 = orient(p1, q1, q2);
  const o3 = orient(p2, q2, p1);
  const o4 = orient(p2, q2, q1);
  return o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0 && o1 !== o2 && o3 !== o4;
}

/** Détecte un croisement franc sur un anneau fermé (O(n²), suffisant à l'échelle d'une parcelle). */
export function ringSelfIntersects(ring) {
  const n = ring.length - 1; // dernier point = premier
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // segments adjacents (partagent un sommet) : ignorés
      if (j === i || j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (properIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) return true;
    }
  }
  return false;
}

// Les exports RPG/télépac contiennent des sommets distants de quelques
// millimètres ; après reprojection ils deviennent des doublons (segments de
// longueur nulle) qui font échouer à tort le test d'auto-intersection.
// Tolérance ~1,5 cm en degrés.
const TOL_DEG = 1.5e-7;

export function dedupeRing(ring, tol = TOL_DEG) {
  const out = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    const prev = out[out.length - 1];
    if (Math.abs(ring[i][0] - prev[0]) > tol || Math.abs(ring[i][1] - prev[1]) > tol) {
      out.push(ring[i]);
    }
  }
  // fermeture quasi exacte : on aligne le dernier point sur le premier
  const first = out[0];
  const last = out[out.length - 1];
  if (
    out.length > 1 &&
    Math.abs(last[0] - first[0]) <= tol &&
    Math.abs(last[1] - first[1]) <= tol
  ) {
    out[out.length - 1] = [...first];
  }
  return out;
}

/**
 * Valide un anneau en WGS84. Retourne { ok: true, ring } (anneau fermé)
 * ou { ok: false, raison }.
 */
export function validateRingWgs84(ring) {
  if (!Array.isArray(ring) || ring.length < 3) {
    return { ok: false, raison: 'anneau incomplet (moins de 3 sommets)' };
  }
  for (const pt of ring) {
    if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      return { ok: false, raison: 'coordonnée non numérique' };
    }
  }
  const closed = closeRing(dedupeRing(ring));
  if (closed.length < 4) {
    return { ok: false, raison: 'anneau incomplet (moins de 3 sommets distincts)' };
  }
  if (ringSelfIntersects(closed)) {
    return { ok: false, raison: 'auto-intersection du contour' };
  }
  return { ok: true, ring: closed };
}

// Emprise France métropolitaine élargie (POC : métropole uniquement, PRD §2.3).
const FR = { lonMin: -5.8, lonMax: 10.5, latMin: 41.0, latMax: 51.6 };

export function inMetropole([lon, lat]) {
  return lon >= FR.lonMin && lon <= FR.lonMax && lat >= FR.latMin && lat <= FR.latMax;
}

export function looksLonLat([a, b]) {
  return a >= FR.lonMin && a <= FR.lonMax && b >= FR.latMin && b <= FR.latMax;
}

export function looksLatLon([a, b]) {
  return a >= FR.latMin && a <= FR.latMax && b >= FR.lonMin && b <= FR.lonMax && !looksLonLat([a, b]);
}

export function looksLambert93([x, y]) {
  return x > 10000 && x < 1400000 && y > 6000000 && y < 7300000;
}
