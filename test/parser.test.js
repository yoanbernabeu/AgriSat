import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTelepac, TelepacError } from '../src/telepac/parser.js';

const xml = readFileSync(new URL('./fixtures/telepac-mini.xml', import.meta.url), 'utf8');

test('extraction des parcelles valides, signalement des invalides', () => {
  const r = parseTelepac(xml);
  assert.equal(r.parcelles.features.length, 2);
  assert.equal(r.ignorees.length, 1);
  assert.match(r.ignorees[0].raison, /auto-intersection/);
  assert.equal(r.ilots.features.length, 1);
});

test('attributs métier : culture, surface, îlot de rattachement', () => {
  const r = parseTelepac(xml);
  const [p1, p2] = r.parcelles.features;

  assert.equal(p1.properties.numeroIlot, '1');
  assert.equal(p1.properties.numeroParcelle, '1');
  assert.equal(p1.properties.codeCulture, 'BTH');
  assert.match(p1.properties.libelleCulture, /Blé tendre/);
  assert.equal(p1.properties.surfaceHa, 12.03); // surface déclarée (virgule décimale)
  assert.equal(p1.properties.surfaceSource, 'declaree');

  assert.equal(p2.properties.codeCulture, 'PPH'); // casse normalisée
  assert.equal(p2.properties.surfaceSource, 'calculee'); // 400 m × 200 m
  assert.ok(Math.abs(p2.properties.surfaceHa - 8) < 0.05, `surface=${p2.properties.surfaceHa}`);
});

test('reprojection Lambert-93 → WGS84 : parcelles bien positionnées (Yonne)', () => {
  const r = parseTelepac(xml);
  for (const f of r.parcelles.features) {
    const ring = f.geometry.coordinates[0];
    assert.equal(ring[0].length, 2);
    // premier point == dernier point (anneau fermé)
    assert.deepEqual(ring[0], ring[ring.length - 1]);
    for (const [lon, lat] of ring) {
      assert.ok(lon > 3.2 && lon < 3.4, `lon=${lon}`);
      assert.ok(lat > 48.1 && lat < 48.3, `lat=${lat}`);
    }
  }
});

test('GML 2 (coordinates) et GML 3 (posList) sont tous deux acceptés', () => {
  const r = parseTelepac(xml);
  // p2 est en GML 2 sans fermeture explicite : l'anneau doit avoir été fermé
  const ring = r.parcelles.features[1].geometry.coordinates[0];
  assert.equal(ring.length, 5);
});

test('RGPD : aucune donnée personnelle ne fuit dans la sortie', () => {
  const out = JSON.stringify(parseTelepac(xml));
  for (const pii of ['DUPONT', 'Jean', 'exemple.fr', '0601020304']) {
    assert.ok(!out.includes(pii), `donnée personnelle trouvée : ${pii}`);
  }
});

test('fichier non télépac → erreur explicite', () => {
  assert.throws(() => parseTelepac('<foo><bar/></foo>'), TelepacError);
  assert.throws(() => parseTelepac('pas du xml'), TelepacError);
});
