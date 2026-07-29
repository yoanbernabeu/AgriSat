// Evalscripts Sentinel Hub (V3) pour Sentinel-2 L2A.
//
// Masquage nuages via la bande SCL (Scene Classification Layer) — PRD §8.1 :
// classes écartées : 0 no-data, 1 saturé/défectueux, 3 ombre de nuage,
// 8 nuage (proba moyenne), 9 nuage (proba haute), 10 cirrus, 11 neige/glace.

const SCL_CLOUDY = 'scl === 0 || scl === 1 || scl === 3 || scl === 8 || scl === 9 || scl === 10 || scl === 11';

/**
 * Statistical API : trois sorties par acquisition.
 *  - ndvi   : NDVI des seuls pixels clairs (NaN = pixel exclu des statistiques)
 *  - clouds : indicateur 0/1 par pixel → la moyenne donne le % de nuages/ombres
 *             SUR la parcelle (dataMask restreint déjà au polygone)
 *  - dataMask : emprise du polygone
 */
export const STATS_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B04", "B08", "SCL", "dataMask"] }],
    output: [
      { id: "ndvi", bands: 1, sampleType: "FLOAT32" },
      { id: "clouds", bands: 1, sampleType: "FLOAT32" },
      { id: "dataMask", bands: 1 }
    ]
  };
}

function isCloudy(scl) {
  return ${SCL_CLOUDY};
}

function evaluatePixel(s) {
  var cloudy = isCloudy(s.SCL) ? 1 : 0;
  var denom = s.B08 + s.B04;
  var ndvi = denom === 0 ? NaN : (s.B08 - s.B04) / denom;
  return {
    ndvi: [cloudy === 1 ? NaN : ndvi],
    clouds: [cloudy],
    dataMask: [s.dataMask]
  };
}
`;

/**
 * Process API : image en couleurs naturelles (vraie photo vue du ciel),
 * bandes B04/B03/B02 avec gain d'affichage standard. Pas de masquage :
 * on montre la scène telle quelle, nuages compris.
 */
export const TRUE_COLOR_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B02", "B03", "B04", "dataMask"] }],
    output: { bands: 4 }
  };
}

function evaluatePixel(s) {
  var g = 2.5;
  return [Math.min(1, g * s.B04), Math.min(1, g * s.B03), Math.min(1, g * s.B02), s.dataMask];
}
`;

/**
 * Process API : image NDVI colorisée (rouge → vert), découpée sur le polygone
 * (transparent hors parcelle), pixels nuageux en gris neutre.
 */
export const IMAGE_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: [{ bands: ["B04", "B08", "SCL", "dataMask"] }],
    output: { bands: 4 }
  };
}

function isCloudy(scl) {
  return ${SCL_CLOUDY};
}

// Rampe rouge → orange → jaune → vert clair → vert foncé sur NDVI [0 ; 0.9]
var STOPS = [
  [0.0,  [0.78, 0.20, 0.13]],
  [0.2,  [0.90, 0.47, 0.16]],
  [0.4,  [0.93, 0.78, 0.25]],
  [0.6,  [0.55, 0.74, 0.25]],
  [0.75, [0.24, 0.55, 0.25]],
  [0.9,  [0.09, 0.35, 0.15]]
];

function colorize(v) {
  if (v <= STOPS[0][0]) return STOPS[0][1];
  for (var i = 1; i < STOPS.length; i++) {
    if (v <= STOPS[i][0]) {
      var t = (v - STOPS[i - 1][0]) / (STOPS[i][0] - STOPS[i - 1][0]);
      var a = STOPS[i - 1][1], b = STOPS[i][1];
      return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
    }
  }
  return STOPS[STOPS.length - 1][1];
}

function evaluatePixel(s) {
  if (s.dataMask === 0) return [0, 0, 0, 0];
  if (isCloudy(s.SCL)) return [0.63, 0.63, 0.60, 1];
  var denom = s.B08 + s.B04;
  var ndvi = denom === 0 ? 0 : (s.B08 - s.B04) / denom;
  var c = colorize(Math.max(0, ndvi));
  return [c[0], c[1], c[2], 1];
}
`;
