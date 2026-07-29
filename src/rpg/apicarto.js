// Rotation culturale via le RPG anonymisé (Registre parcellaire graphique),
// interrogé par l'API Carto de l'IGN — gratuite, sans clé.
// https://apicarto.ign.fr/api/doc/rpg — on demande, pour un point donné
// (centre de la parcelle), la parcelle RPG qui le contient à chaque millésime.

import { libelleCulture } from '../telepac/cultures.js';
import { createCache } from '../cache.js';

const API_URL = 'https://apicarto.ign.fr/api/rpg/v2';

// les millésimes RPG publiés sont immuables : pas de TTL, simple borne mémoire
const cache = createCache({ max: 500 });

async function cultureAnnee(lon, lat, annee) {
  const geom = encodeURIComponent(JSON.stringify({ type: 'Point', coordinates: [lon, lat] }));
  const res = await fetch(`${API_URL}?annee=${annee}&geom=${geom}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const json = await res.json();
  const props = json.features?.[0]?.properties;
  if (!props) return null; // pas de parcelle déclarée à ce point cette année-là
  const code = (props.code_cultu ?? '').toUpperCase() || null;
  return {
    annee,
    codeCulture: code,
    libelleCulture: libelleCulture(code),
    surfaceHa: props.surf_parc ?? null,
  };
}

/**
 * Historique cultural au point donné, du millésime RPG le plus récent
 * disponible en remontant `nbAnnees` ans. Les millésimes absents
 * (non publiés ou point hors RPG) sont ignorés.
 */
export async function getRotation(lon, lat, nbAnnees = 6) {
  const key = `${lon.toFixed(4)}|${lat.toFixed(4)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  // le RPG d'une campagne est publié ~18 mois plus tard : on tente depuis N-1
  const depart = new Date().getFullYear() - 1;
  const annees = [];
  for (let a = depart; a > depart - nbAnnees - 2 && annees.length < nbAnnees; a--) {
    try {
      const r = await cultureAnnee(lon, lat, a);
      if (r) annees.push(r);
    } catch {
      /* millésime indisponible : on continue */
    }
  }

  const result = { rotation: annees, source: 'RPG anonymisé — IGN / API Carto' };
  cache.set(key, result);
  return result;
}
