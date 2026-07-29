// Client Sentinel Hub — Copernicus Data Space Ecosystem (défaut) ou
// Sentinel Hub commercial (PRD §7.1 : les deux exposent les mêmes API).
// Bascule automatique en mode simulé si aucun identifiant n'est configuré.

import { STATS_EVALSCRIPT, IMAGE_EVALSCRIPT, TRUE_COLOR_EVALSCRIPT } from './evalscripts.js';
import { mockNdviSeries, mockNdviImage } from './mock.js';
import { createCache, geometryHash } from '../cache.js';

// séries : TTL 30 min (une nouvelle acquisition peut arriver en cours de journée)
const seriesCache = createCache({ max: 300, ttlMs: 30 * 60_000 });
// images : une date passée est immuable → pas de TTL, simple borne mémoire
const imageCache = createCache({ max: 150 });

const PROVIDERS = {
  cdse: {
    label: 'Copernicus Data Space Ecosystem',
    authUrl: 'https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token',
    apiBase: 'https://sh.dataspace.copernicus.eu',
  },
  sentinelhub: {
    label: 'Sentinel Hub',
    authUrl: 'https://services.sentinel-hub.com/auth/realms/main/protocol/openid-connect/token',
    apiBase: 'https://services.sentinel-hub.com',
  },
};

const CRS84 = 'http://www.opengis.net/def/crs/OGC/1.3/CRS84';

function providerConfig() {
  const name = (process.env.SATELLITE_PROVIDER || 'cdse').toLowerCase();
  return { name, ...(PROVIDERS[name] ?? PROVIDERS.cdse) };
}

export function isMock() {
  return process.env.MOCK_SATELLITE === '1' || !process.env.SH_CLIENT_ID || !process.env.SH_CLIENT_SECRET;
}

export function satelliteInfo() {
  const p = providerConfig();
  return { provider: p.name, providerLabel: p.label, mock: isMock() };
}

// --- OAuth2 client_credentials, jeton mis en cache jusqu'à expiration -------

let tokenCache = { token: null, expiresAt: 0 };

async function getToken() {
  if (tokenCache.token && Date.now() < tokenCache.expiresAt - 60_000) return tokenCache.token;
  const { authUrl } = providerConfig();
  const res = await fetch(authUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.SH_CLIENT_ID,
      client_secret: process.env.SH_CLIENT_SECRET,
    }),
  });
  if (!res.ok) {
    throw new Error(`Authentification satellite refusée (${res.status}) — vérifier SH_CLIENT_ID / SH_CLIENT_SECRET`);
  }
  const data = await res.json();
  tokenCache = { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 600) * 1000 };
  return tokenCache.token;
}

async function shFetch(path, body) {
  const { apiBase } = providerConfig();
  const token = await getToken();
  const res = await fetch(`${apiBase}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 500);
    throw new Error(`API satellite ${path} : HTTP ${res.status} — ${detail}`);
  }
  return res;
}

// --- Géométrie -------------------------------------------------------------

function geometryBounds(geometry) {
  let lonMin = Infinity, lonMax = -Infinity, latMin = Infinity, latMax = -Infinity;
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const rings of polys) {
    for (const [lon, lat] of rings[0]) {
      lonMin = Math.min(lonMin, lon); lonMax = Math.max(lonMax, lon);
      latMin = Math.min(latMin, lat); latMax = Math.max(latMax, lat);
    }
  }
  return { lonMin, lonMax, latMin, latMax, latMid: (latMin + latMax) / 2 };
}

/** Résolution 10 m exprimée en degrés (le CRS de requête est CRS84). */
function degreesPer10m(latMid) {
  return {
    resx: 10 / (111_320 * Math.cos((latMid * Math.PI) / 180)),
    resy: 10 / 110_540,
  };
}

// --- Statistical API : série temporelle NDVI + nuages (F4/F5) ---------------

export async function getNdviSeries(geometry, from, to) {
  if (isMock()) return { points: mockNdviSeries(geometry, from, to), ...satelliteInfo() };

  const cacheKey = `${geometryHash(geometry)}|${from}|${to}`;
  const cached = seriesCache.get(cacheKey);
  if (cached) return cached;

  const { latMid } = geometryBounds(geometry);
  const { resx, resy } = degreesPer10m(latMid);

  const body = {
    input: {
      bounds: { geometry, properties: { crs: CRS84 } },
      data: [{ type: 'sentinel-2-l2a', dataFilter: { mosaickingOrder: 'mostRecent' } }],
    },
    aggregation: {
      timeRange: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` },
      aggregationInterval: { of: 'P1D' },
      evalscript: STATS_EVALSCRIPT,
      resx,
      resy,
    },
  };

  const res = await shFetch('/api/v1/statistics', body);
  const json = await res.json();

  const points = (json.data ?? [])
    .filter((d) => !d.error && d.outputs)
    .map((d) => {
      const ndviStats = d.outputs.ndvi?.bands?.B0?.stats;
      const cloudStats = d.outputs.clouds?.bands?.B0?.stats;
      const cloudPct = cloudStats ? Math.round(cloudStats.mean * 1000) / 10 : null;
      const valid = ndviStats && ndviStats.sampleCount > ndviStats.noDataCount &&
        Number.isFinite(ndviStats.mean);
      return {
        date: d.interval.from.slice(0, 10),
        ndviMean: valid ? Math.round(ndviStats.mean * 1000) / 1000 : null,
        ndviMin: valid ? Math.round(ndviStats.min * 1000) / 1000 : null,
        ndviMax: valid ? Math.round(ndviStats.max * 1000) / 1000 : null,
        ndviStDev: valid ? Math.round(ndviStats.stDev * 1000) / 1000 : null,
        cloudPct: cloudPct ?? (valid ? 0 : 100),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const result = { points, ...satelliteInfo() };
  seriesCache.set(cacheKey, result);
  return result;
}

// --- Process API : image « tour de plaine » (F6) -----------------------------
// mode 'ndvi'    : NDVI colorisé, découpé au contour de la parcelle
// mode 'couleur' : photo en couleurs naturelles, avec une marge de contexte

export async function getNdviImage(geometry, date, mode = 'ndvi') {
  const b = geometryBounds(geometry);
  // en mode photo, on élargit l'emprise de 30 % pour situer la parcelle
  const marge = mode === 'couleur' ? 0.3 : 0;
  const dLon = (b.lonMax - b.lonMin) * marge;
  const dLat = (b.latMax - b.latMin) * marge;
  const bbox = [b.lonMin - dLon, b.latMin - dLat, b.lonMax + dLon, b.latMax + dLat];
  // bornes Leaflet [[latMin, lonMin], [latMax, lonMax]] pour caler le calque carte
  const bounds = [[bbox[1], bbox[0]], [bbox[3], bbox[2]]];

  if (isMock()) {
    return { ...mockNdviImage(geometry, date, mode, bbox), mode, bounds, ...satelliteInfo() };
  }

  const cacheKey = `${geometryHash(geometry)}|${date}|${mode}`;
  const cached = imageCache.get(cacheKey);
  if (cached) return cached;

  const widthM = (bbox[2] - bbox[0]) * 111_320 * Math.cos((b.latMid * Math.PI) / 180);
  const heightM = (bbox[3] - bbox[1]) * 110_540;
  const maxDim = 512;
  const scale = maxDim / Math.max(widthM, heightM, 1);
  const width = Math.max(32, Math.round(widthM * scale));
  const height = Math.max(32, Math.round(heightM * scale));

  const body = {
    input: {
      bounds:
        mode === 'couleur'
          ? { bbox, properties: { crs: CRS84 } }
          : { geometry, properties: { crs: CRS84 } },
      data: [
        {
          type: 'sentinel-2-l2a',
          dataFilter: {
            timeRange: { from: `${date}T00:00:00Z`, to: `${date}T23:59:59Z` },
            mosaickingOrder: 'mostRecent',
          },
        },
      ],
    },
    output: { width, height, responses: [{ identifier: 'default', format: { type: 'image/png' } }] },
    evalscript: mode === 'couleur' ? TRUE_COLOR_EVALSCRIPT : IMAGE_EVALSCRIPT,
  };

  const res = await shFetch('/api/v1/process', body);
  const buf = Buffer.from(await res.arrayBuffer());
  const result = {
    date,
    mode,
    bounds,
    imageDataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    ...satelliteInfo(),
  };
  imageCache.set(cacheKey, result);
  return result;
}
