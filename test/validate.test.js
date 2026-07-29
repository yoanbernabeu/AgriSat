import test from 'node:test';
import assert from 'node:assert/strict';
import { closeRing, dedupeRing, ringSelfIntersects, validateRingWgs84 } from '../src/geo/validate.js';

const square = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
const bowtie = [[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]];

test('closeRing ferme un anneau ouvert', () => {
  const open = [[0, 0], [1, 0], [1, 1]];
  const closed = closeRing(open);
  assert.equal(closed.length, 4);
  assert.deepEqual(closed[3], [0, 0]);
  assert.equal(closeRing(square).length, 5); // déjà fermé : inchangé
});

test('détection d’auto-intersection', () => {
  assert.equal(ringSelfIntersects(square), false);
  assert.equal(ringSelfIntersects(bowtie), true);
});

test('les sommets quasi-confondus des exports RPG réels ne créent pas de faux positif', () => {
  // motif observé dans un vrai dossier télépac : points distants de ~1 mm,
  // identiques après reprojection/arrondi → segments nuls
  const zigzag = [
    [3.0, 48.0],
    [3.001, 48.0],
    [3.001, 48.0000000005], // quasi-doublon du précédent
    [3.001, 48.001],
    [3.0009999999, 48.001], // quasi-doublon
    [3.0, 48.001],
    [3.0000000004, 48.0000000003], // fermeture quasi exacte
  ];
  const deduped = dedupeRing(zigzag);
  assert.equal(deduped.length, 5);
  assert.deepEqual(deduped[deduped.length - 1], deduped[0]); // fermeture alignée
  const check = validateRingWgs84(zigzag);
  assert.equal(check.ok, true, check.raison);
  assert.equal(ringSelfIntersects(check.ring), false);
});

test('validateRingWgs84 rejette les anneaux dégénérés', () => {
  assert.equal(validateRingWgs84([[0, 0], [1, 1]]).ok, false);
  assert.equal(validateRingWgs84([[0, 0], [1, NaN], [1, 1], [0, 0]]).ok, false);
  assert.equal(validateRingWgs84(bowtie).ok, false);
  assert.equal(validateRingWgs84(square).ok, true);
});
