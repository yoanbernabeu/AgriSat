// Logique des routes /api/*, indépendante du serveur qui l'héberge :
// Express en développement (server.js), Worker Cloudflare en production
// (worker/src/index.js). Une seule implémentation des validations, donc
// aucune divergence de comportement entre les deux environnements.

import { getNdviSeries, getNdviImage, satelliteInfo } from '../satellite/cdse.js';
import { getMeteo } from '../meteo/openmeteo.js';
import { getRotation } from '../rpg/apicarto.js';

const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

// Emprise France métropolitaine (POC, PRD §2.3).
const FR = { latMin: 41, latMax: 51.6, lonMin: -5.8, lonMax: 10.5 };

function validGeometry(g) {
  if (!g || !['Polygon', 'MultiPolygon'].includes(g.type) || !Array.isArray(g.coordinates)) return false;
  const nbPoints = JSON.stringify(g.coordinates).split('[').length;
  return nbPoints < 20000;
}

const enFrance = (lat, lon) =>
  typeof lat === 'number' && typeof lon === 'number' &&
  lat >= FR.latMin && lat <= FR.latMax && lon >= FR.lonMin && lon <= FR.lonMax;

const invalide = (message) => ({ status: 400, body: { erreur: `Requête invalide : ${message}` } });

/** Appelle le fournisseur amont ; toute panne devient un 502 lisible. */
async function amont(fn) {
  try {
    return { status: 200, body: await fn() };
  } catch (err) {
    console.error(err);
    return { status: 502, body: { erreur: err.message } };
  }
}

/**
 * Traite un appel API. `route` est le segment après /api/ et `corps` le JSON
 * déjà décodé. Retourne toujours { status, body } — ne lève jamais.
 */
export async function handleApi(route, corps) {
  const c = corps ?? {};

  switch (route) {
    // Fournisseur satellite actif et mode simulé éventuel
    case 'config':
      return { status: 200, body: satelliteInfo() };

    // F4/F5 — série temporelle NDVI (Statistical API), nuages inclus :
    // le seuil d'exploitabilité est appliqué côté client (curseur ajustable).
    case 'ndvi': {
      const { geometry, from, to } = c;
      if (!validGeometry(geometry) || !DATE_RX.test(from ?? '') || !DATE_RX.test(to ?? '')) {
        return invalide('geometry (Polygon WGS84), from et to (AAAA-MM-JJ) requis.');
      }
      return amont(() => getNdviSeries(geometry, from, to));
    }

    // F6 — image « tour de plaine » : NDVI découpé ou photo couleurs naturelles
    case 'tour-de-plaine': {
      const { geometry, date, mode } = c;
      if (!validGeometry(geometry) || !DATE_RX.test(date ?? '') || (mode && !['ndvi', 'couleur'].includes(mode))) {
        return invalide('geometry, date (AAAA-MM-JJ) et mode (ndvi|couleur) requis.');
      }
      return amont(() => getNdviImage(geometry, date, mode ?? 'ndvi'));
    }

    // Météo quotidienne (Open-Meteo, gratuit sans clé) au centre de la parcelle
    case 'meteo': {
      const { lat, lon, from, to } = c;
      if (!enFrance(lat, lon) || !DATE_RX.test(from ?? '') || !DATE_RX.test(to ?? '')) {
        return invalide('lat/lon (métropole) et from/to (AAAA-MM-JJ) requis.');
      }
      const aujourdhui = new Date().toISOString().slice(0, 10);
      return amont(() => getMeteo(lat, lon, from, to > aujourdhui ? aujourdhui : to));
    }

    // Rotation culturale au point de la parcelle (RPG anonymisé via API Carto IGN)
    case 'rotation': {
      const { lat, lon } = c;
      if (!enFrance(lat, lon)) return invalide('lat/lon (métropole) requis.');
      return amont(() => getRotation(lon, lat));
    }

    default:
      return { status: 404, body: { erreur: 'Route inconnue.' } };
  }
}
