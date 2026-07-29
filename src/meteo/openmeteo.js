// Météo quotidienne au droit de la parcelle via Open-Meteo (https://open-meteo.com)
// — gratuit pour usage non commercial, sans clé d'API.
// Source : réanalyse ERA5 (~9 km) via l'Archive API ; les 5 à 7 derniers jours
// peuvent manquer (délai de consolidation), on complète avec la Forecast API
// qui couvre les ~3 derniers mois.

const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const DAILY_VARS =
  'temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,et0_fao_evapotranspiration';

import { createCache } from '../cache.js';

// même exploitation → mêmes coordonnées arrondies → un seul appel par plage ;
// TTL 1 h : les tout derniers jours peuvent être consolidés en cours de journée
const cache = createCache({ max: 100, ttlMs: 60 * 60_000 });

function toJours(daily) {
  if (!daily?.time) return [];
  return daily.time
    .map((t, i) => ({
      date: t,
      tMax: daily.temperature_2m_max[i],
      tMin: daily.temperature_2m_min[i],
      pluie: daily.precipitation_sum[i],
      ventMax: daily.wind_speed_10m_max[i],
      et0: daily.et0_fao_evapotranspiration?.[i] ?? null,
    }))
    .filter((j) => j.tMax != null && j.tMin != null);
}

async function fetchDaily(baseUrl, params) {
  const url = new URL(baseUrl);
  url.search = new URLSearchParams({
    daily: DAILY_VARS,
    timezone: 'Europe/Paris',
    wind_speed_unit: 'kmh',
    ...params,
  }).toString();
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo : HTTP ${res.status}`);
  return toJours((await res.json()).daily);
}

export async function getMeteo(lat, lon, from, to) {
  const key = `${lat.toFixed(2)}|${lon.toFixed(2)}|${from}|${to}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const latitude = lat.toFixed(4);
  const longitude = lon.toFixed(4);
  const jours = await fetchDaily(ARCHIVE_URL, { latitude, longitude, start_date: from, end_date: to });

  // complète la fin de plage si l'archive n'est pas encore consolidée
  const dernier = jours[jours.length - 1]?.date ?? null;
  if (!dernier || dernier < to) {
    try {
      const debut = dernier
        ? new Date(new Date(`${dernier}T12:00:00Z`).getTime() + 86400_000).toISOString().slice(0, 10)
        : from;
      const recents = await fetchDaily(FORECAST_URL, {
        latitude,
        longitude,
        start_date: debut,
        end_date: to,
      });
      jours.push(...recents.filter((j) => j.date <= to));
    } catch {
      /* le complément récent est optionnel : l'archive seule reste exploitable */
    }
  }

  const result = {
    jours,
    cumulPluieMm: Math.round(jours.reduce((s, j) => s + (j.pluie ?? 0), 0)),
    source: 'Open-Meteo (réanalyse ERA5)',
  };
  cache.set(key, result);
  return result;
}
