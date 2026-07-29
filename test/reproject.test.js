// Test de non-régression CRS (PRD §8.2) : une erreur de reprojection
// place les parcelles au mauvais endroit → NDVI aberrant.

import test from 'node:test';
import assert from 'node:assert/strict';
import { lambert93ToWgs84, ringAreaHa } from '../src/geo/reproject.js';

test('origine de la grille Lambert-93 → exactement (3°E, 46.5°N)', () => {
  const [lon, lat] = lambert93ToWgs84([700000, 6600000]);
  assert.ok(Math.abs(lon - 3.0) < 1e-6, `lon=${lon}`);
  assert.ok(Math.abs(lat - 46.5) < 1e-6, `lat=${lat}`);
});

test('point connu région parisienne', () => {
  // Paris centre ≈ (652470, 6862040) en L93 ≈ (2.3488°E, 48.8534°N)
  const [lon, lat] = lambert93ToWgs84([652470, 6862040]);
  assert.ok(Math.abs(lon - 2.3488) < 0.005, `lon=${lon}`);
  assert.ok(Math.abs(lat - 48.8534) < 0.005, `lat=${lat}`);
});

test('les coordonnées reprojetées restent dans la métropole', () => {
  for (const [x, y] of [[150000, 6150000], [1200000, 6800000], [700000, 7100000]]) {
    const [lon, lat] = lambert93ToWgs84([x, y]);
    assert.ok(lon > -6 && lon < 11 && lat > 40 && lat < 52, `(${x},${y}) → (${lon},${lat})`);
  }
});

test('aire shoelace : rectangle 400 m × 300 m = 12 ha', () => {
  const ring = [
    [721000, 6788000], [721400, 6788000], [721400, 6788300], [721000, 6788300], [721000, 6788000],
  ];
  assert.equal(ringAreaHa(ring), 12);
});
