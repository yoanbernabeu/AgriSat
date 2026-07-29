// Reprojection Lambert-93 (EPSG:2154) → WGS84 (EPSG:4326).
//
// Implémentation directe de la projection conique conforme de Lambert à deux
// parallèles (LCC 2SP), sans dépendance : le même fichier tourne dans Node
// (tests, serveur de dev) et dans le navigateur, où le dossier PAC est
// désormais analysé sans jamais quitter le poste (PRD §8.3).
//
// RGF93 et WGS84 partagent l'ellipsoïde GRS80 et, à l'échelle du POC, le même
// datum : aucune transformation à sept paramètres n'est nécessaire.
//
// Paramètres officiels EPSG:2154 : lat_1=44° lat_2=49° lat_0=46.5° lon_0=3°
// x_0=700000 y_0=6600000, ellipsoïde GRS80.

const DEG = Math.PI / 180;

const A = 6378137.0; // demi-grand axe GRS80 (m)
const APLAT = 1 / 298.257222101; // aplatissement GRS80
const E = Math.sqrt(2 * APLAT - APLAT * APLAT); // première excentricité

const LAT_1 = 44 * DEG;
const LAT_2 = 49 * DEG;
const LAT_0 = 46.5 * DEG;
const LON_0 = 3 * DEG;
const X_0 = 700000;
const Y_0 = 6600000;

/** Facteur d'échelle du parallèle (Snyder 14-15). */
const m = (lat) => Math.cos(lat) / Math.sqrt(1 - E * E * Math.sin(lat) ** 2);

/** Fonction isométrique t (Snyder 15-9). */
function t(lat) {
  const s = E * Math.sin(lat);
  return Math.tan(Math.PI / 4 - lat / 2) / ((1 - s) / (1 + s)) ** (E / 2);
}

// Constantes de la projection, calculées une seule fois au chargement.
const N = Math.log(m(LAT_1) / m(LAT_2)) / Math.log(t(LAT_1) / t(LAT_2));
const F = m(LAT_1) / (N * t(LAT_1) ** N);
const RHO_0 = A * F * t(LAT_0) ** N;

const round7 = (n) => Math.round(n * 1e7) / 1e7;

/** [x, y] Lambert-93 (mètres) → [lon, lat] WGS84 (degrés). */
export function lambert93ToWgs84([x, y]) {
  const dx = x - X_0;
  const dy = RHO_0 - (y - Y_0);
  const rho = Math.sign(N) * Math.hypot(dx, dy);
  const theta = Math.atan2(dx, dy);

  const tPrime = (rho / (A * F)) ** (1 / N);

  // Inversion itérative de t(lat) (Snyder 7-9) — converge en 4 ou 5 tours.
  let lat = Math.PI / 2 - 2 * Math.atan(tPrime);
  for (let i = 0; i < 15; i++) {
    const s = E * Math.sin(lat);
    const suivant = Math.PI / 2 - 2 * Math.atan(tPrime * ((1 - s) / (1 + s)) ** (E / 2));
    const stable = Math.abs(suivant - lat) < 1e-12;
    lat = suivant;
    if (stable) break;
  }

  return [round7((theta / N + LON_0) / DEG), round7(lat / DEG)];
}

/** Reprojette un anneau complet Lambert-93 → WGS84. */
export function reprojectRingL93(ring) {
  return ring.map(lambert93ToWgs84);
}

/** Aire d'un anneau en coordonnées planes métriques (shoelace), en hectares. */
export function ringAreaHa(ringMeters) {
  let sum = 0;
  for (let i = 0; i < ringMeters.length - 1; i++) {
    const [x1, y1] = ringMeters[i];
    const [x2, y2] = ringMeters[i + 1];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum / 2) / 10000;
}
