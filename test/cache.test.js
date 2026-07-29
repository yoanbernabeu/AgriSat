import test from 'node:test';
import assert from 'node:assert/strict';
import { createCache, geometryHash } from '../src/cache.js';

test('cache : lecture/écriture et éviction LRU au-delà de max', () => {
  const c = createCache({ max: 2 });
  c.set('a', 1);
  c.set('b', 2);
  c.get('a'); // « a » redevient récent
  c.set('c', 3); // évince « b », le plus ancien
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('c'), 3);
  assert.equal(c.size, 2);
});

test('cache : expiration TTL', async () => {
  const c = createCache({ max: 10, ttlMs: 20 });
  c.set('k', 'v');
  assert.equal(c.get('k'), 'v');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(c.get('k'), undefined);
});

test('geometryHash : stable pour une même géométrie, distinct sinon', () => {
  const g1 = { type: 'Polygon', coordinates: [[[3.1, 48.2], [3.2, 48.2], [3.2, 48.3], [3.1, 48.2]]] };
  const g2 = { type: 'Polygon', coordinates: [[[3.1, 48.2], [3.2, 48.2], [3.2, 48.31], [3.1, 48.2]]] };
  assert.equal(geometryHash(g1), geometryHash(g1));
  assert.notEqual(geometryHash(g1), geometryHash(g2));
});
