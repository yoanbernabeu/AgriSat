// Mode simulé : données plausibles et déterministes (mêmes valeurs pour une
// même parcelle) quand aucun identifiant CDSE/Sentinel Hub n'est configuré.
// Permet de dérouler la démo complète hors-ligne — le front affiche un
// bandeau « données simulées ».

function seedFrom(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function lcg(seed) {
  let s = seed || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function geometryKey(geometry) {
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates[0][0];
  return ring.slice(0, 3).flat().map((n) => n.toFixed(5)).join(',');
}

/** Phénologie type culture d'hiver : NDVI cible selon le mois (interp. linéaire). */
function phenology(date) {
  const CURVE = [
    [0, 0.32], [1, 0.38], [2, 0.52], [3, 0.72], [4, 0.84], [5, 0.85],
    [6, 0.62], [7, 0.30], [8, 0.22], [9, 0.20], [10, 0.22], [11, 0.26],
  ]; // index 0 = janvier
  const m = date.getUTCMonth() + (date.getUTCDate() - 1) / 31;
  const i = Math.floor(m) % 12;
  const j = (i + 1) % 12;
  const t = m - Math.floor(m);
  return CURVE[i][1] + t * (CURVE[j][1] - CURVE[i][1]);
}

export function mockNdviSeries(geometry, from, to) {
  const seed = seedFrom(geometryKey(geometry));
  const rand = lcg(seed);
  const offset = (rand() - 0.5) * 0.12; // identité de la parcelle
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);

  const points = [];
  // revisite Sentinel-2 : ~5 jours, phase propre à la parcelle
  const phase = Math.floor(rand() * 5);
  for (let d = new Date(start.getTime() + phase * 86400_000); d <= end; d = new Date(d.getTime() + 5 * 86400_000)) {
    const cloudy = rand() < 0.42; // météo française réaliste (PRD §8.1)
    const cloudPct = cloudy ? Math.round(25 + rand() * 75) : Math.round(rand() * 14);
    const noise = (rand() - 0.5) * 0.06;
    const base = Math.min(0.95, Math.max(0.08, phenology(d) + offset + noise));
    points.push({
      date: d.toISOString().slice(0, 10),
      ndviMean: cloudPct >= 95 ? null : Math.round(base * 1000) / 1000,
      ndviMin: cloudPct >= 95 ? null : Math.round((base - 0.08 - rand() * 0.1) * 1000) / 1000,
      ndviMax: cloudPct >= 95 ? null : Math.round(Math.min(0.98, base + 0.06 + rand() * 0.08) * 1000) / 1000,
      ndviStDev: cloudPct >= 95 ? null : Math.round((0.03 + rand() * 0.05) * 1000) / 1000,
      cloudPct,
    });
  }

  // une parcelle sur trois présente une chute récente → démo de l'alerte (F7)
  if (seed % 3 === 0) {
    const clear = points.filter((p) => p.cloudPct <= 20 && p.ndviMean != null);
    const last = clear[clear.length - 1];
    if (last && last.ndviMean > 0.3) {
      last.ndviMean = Math.round(last.ndviMean * 0.55 * 1000) / 1000;
      last.ndviMin = Math.round(last.ndviMean * 0.6 * 1000) / 1000;
    }
  }
  return points;
}

/** Vignette « tour de plaine » simulée : SVG du polygone avec zones d'hétérogénéité. */
export function mockNdviImage(geometry, date, mode = 'ndvi', bbox = null) {
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates[0][0];
  const seed = seedFrom(geometryKey(geometry) + date + mode);
  const rand = lcg(seed);

  const lons = ring.map((p) => p[0]);
  const lats = ring.map((p) => p[1]);
  const lonMin = bbox ? bbox[0] : Math.min(...lons);
  const lonMax = bbox ? bbox[2] : Math.max(...lons);
  const latMin = bbox ? bbox[1] : Math.min(...lats);
  const latMax = bbox ? bbox[3] : Math.max(...lats);
  const latMid = (latMin + latMax) / 2;
  const wM = (lonMax - lonMin) * 111320 * Math.cos((latMid * Math.PI) / 180);
  const hM = (latMax - latMin) * 110540;
  const W = 480;
  const H = Math.max(120, Math.round((W * hM) / Math.max(wM, 1)));

  const px = ([lon, lat]) => [
    (((lon - lonMin) / (lonMax - lonMin || 1)) * W).toFixed(1),
    ((1 - (lat - latMin) / (latMax - latMin || 1)) * H).toFixed(1),
  ];
  const path = `M ${ring.map((p) => px(p).join(' ')).join(' L ')} Z`;

  // NDVI : rampe rouge → vert ; photo : tons naturels sols/végétation
  const RAMP =
    mode === 'couleur'
      ? ['#8a7a55', '#9c8a5e', '#7d8a52', '#5f7a45', '#4d6b3c', '#748c58']
      : ['#c73321', '#e57829', '#eec740', '#8cbd40', '#3d8c40', '#175926'];
  const cell = 24;
  let cells = '';
  for (let y = 0; y < H; y += cell) {
    for (let x = 0; x < W; x += cell) {
      // gradient doux + poches aléatoires → hétérogénéité intra-parcellaire visible
      const g = 0.55 + 0.3 * Math.sin((x / W) * 2.4 + seed % 7) * Math.cos((y / H) * 1.9);
      const v = Math.max(0, Math.min(0.99, g + (rand() - 0.5) * 0.25));
      const color = RAMP[Math.floor(v * RAMP.length)];
      cells += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${color}"/>`;
    }
  }

  // en mode photo : pas de découpe (contexte visible), simple liseré sur la parcelle
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    (mode === 'couleur'
      ? `${cells}<path d="${path}" fill="none" stroke="#fcf9f0" stroke-width="1.5" stroke-dasharray="5 4"/>`
      : `<defs><clipPath id="p"><path d="${path}"/></clipPath></defs>` +
        `<g clip-path="url(#p)">${cells}</g>` +
        `<path d="${path}" fill="none" stroke="#1e2a1e" stroke-width="2"/>`) +
    `</svg>`;

  return {
    date,
    imageDataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
  };
}
