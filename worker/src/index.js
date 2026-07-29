// Worker Cloudflare — API d'AgriSat en production.
//
// Raison d'être : les identifiants OAuth du fournisseur satellite (CDSE ou
// Sentinel Hub) ne doivent jamais atteindre le navigateur. Le front, hébergé
// sur GitHub Pages, est purement statique ; ce Worker est le seul détenteur
// des secrets et le seul à parler à l'API satellite.
//
// La logique métier vit dans ../../src/api/routes.js, partagée avec le serveur
// de développement. Grâce au drapeau nodejs_compat, les secrets du Worker sont
// exposés dans process.env : les modules src/* fonctionnent sans adaptation.
//
// Le dossier PAC n'est pas traité ici : il est analysé dans le navigateur et
// ne transite jamais sur le réseau (PRD §8.3 — RGPD).

import { handleApi } from '../../src/api/routes.js';

/** Origines autorisées, déclarées dans wrangler.jsonc (séparées par des virgules). */
function originesAutorisees(env) {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

function corsHeaders(origin, env) {
  const autorisees = originesAutorisees(env);
  // Liste vide : garde-fou de développement, tout est accepté.
  const ok = autorisees.length === 0 || (origin && autorisees.includes(origin));
  if (!ok) return null;
  return {
    'Access-Control-Allow-Origin': origin ?? '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

const json = (body, status, headers) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const cors = corsHeaders(origin, env);

    // Filtrage best-effort sur l'origine : suffisant contre l'usage d'un
    // navigateur tiers, contournable en ligne de commande. Si le quota
    // satellite devient un enjeu, ajouter Turnstile ou le Rate Limiting.
    if (!cors) {
      return json({ erreur: 'Origine non autorisée.' }, 403, {});
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const route = url.pathname.replace(/^\/api\//, '').replace(/\/$/, '');
    if (!url.pathname.startsWith('/api/') || !route) {
      return json({ erreur: 'Route inconnue.' }, 404, cors);
    }

    let corps = {};
    if (request.method === 'POST') {
      try {
        corps = await request.json();
      } catch {
        return json({ erreur: 'Corps de requête JSON invalide.' }, 400, cors);
      }
    }

    const { status, body } = await handleApi(route, corps);
    return json(body, status, cors);
  },
};
