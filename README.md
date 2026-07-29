# AgriSat — POC « De mon dossier PAC à mes indices de végétation »

Démonstrateur de bout en bout : un agriculteur dépose son **export télépac (XML)**,
l'application extrait ses **parcelles** (GML Lambert-93 → GeoJSON WGS84), les affiche
sur une carte, puis interroge **Sentinel-2** (Copernicus) pour tracer la **courbe NDVI**
de chaque parcelle (nuages écartés via la bande SCL) et afficher une vue
**« tour de plaine »** de la dernière image exploitable.

**Démo en ligne** : https://yoanbernabeu.github.io/AgriSat/

## Démarrage rapide

```bash
npm install
npm start          # → http://localhost:3000
```

Sans identifiant satellite, l'application démarre en **mode simulé** (bandeau
« données simulées ») : la démo complète fonctionne hors-ligne, y compris avec le
dossier d'exemple proposé sur la page d'accueil (`examples/Dossier-PAC-2026_….xml`).

## Brancher les vraies données Sentinel-2

1. Créer un compte gratuit sur le [Copernicus Data Space Ecosystem](https://dataspace.copernicus.eu/).
2. Dans le [dashboard Sentinel Hub de CDSE](https://shapps.dataspace.copernicus.eu/dashboard/) :
   *User settings → OAuth clients → Create new* → récupérer `client_id` / `client_secret`.
3. `cp .env.example .env`, renseigner `SH_CLIENT_ID` et `SH_CLIENT_SECRET`.
4. Relancer `npm start` — le bandeau passe sur « Copernicus Data Space Ecosystem ».

`SATELLITE_PROVIDER=sentinelhub` permet de basculer sur Sentinel Hub commercial
(mêmes API), le temps de trancher quotas/coûts (PRD §7.1).

## Architecture

```
public/                 front (page unique) : Leaflet + Chart.js, ES modules
src/telepac/parser.js   XML télépac → GeoJSON (tolérant GML 2 et 3, PII jamais lues)
src/geo/                reprojection Lambert-93 → WGS84 + validation d'anneaux
src/api/routes.js       logique des routes /api/*, partagée serveur ↔ Worker
src/satellite/          Statistical API (série NDVI + % nuages/SCL),
                        Process API (image NDVI colorisée), mode simulé
server.js               Express — serveur de développement
worker/                 Worker Cloudflare — API de production, détient les secrets
```

**Le dossier PAC ne quitte jamais le navigateur.** `src/telepac` et `src/geo` sont
chargés côté client sous `/lib` (servis depuis `src/` en développement, copiés dans
l'artefact par le workflow Pages) : le XML est analysé sur le poste de l'agriculteur
et seules les géométries des parcelles consultées partent vers l'API satellite.

En production, le front est **statique** (GitHub Pages) et l'API vit dans un **Worker
Cloudflare** — seul détenteur des identifiants OAuth du fournisseur satellite, qui
n'atteignent donc jamais le navigateur.

Points d'API :

| Route | Rôle |
|---|---|
| `POST /api/ndvi` | `{ geometry, from, to }` → série `[{ date, ndviMean/Min/Max/StDev, cloudPct }]` |
| `POST /api/tour-de-plaine` | `{ geometry, date, mode }` → image NDVI colorisée ou photo couleurs naturelles (data-URL + bounds) |
| `POST /api/meteo` | `{ lat, lon, from, to }` → météo quotidienne Open-Meteo (T° min/max, pluie, vent), gratuite sans clé |
| `POST /api/rotation` | `{ lat, lon }` → rotation culturale RPG (API Carto IGN) |
| `GET /api/config` | fournisseur + mode simulé ou réel |

Le **seuil de nuages** (défaut 20 %) est appliqué côté client : le curseur re-filtre
la série sans nouvel appel API.

### Caches (en mémoire uniquement — jamais sur disque, RGPD)

| Niveau | Donnée | Politique |
|---|---|---|
| API | Séries NDVI (Statistical API) | LRU 300 entrées, TTL 30 min |
| API | Images tour de plaine (Process API) | LRU 150 entrées, sans TTL (dates passées immuables) |
| API | Météo Open-Meteo | LRU 100, TTL 1 h |
| API | Rotation RPG | LRU 500, sans TTL (millésimes immuables) |
| Navigateur | Dossier parsé (GeoJSON) | `sessionStorage` : survit au rechargement, disparaît à la fermeture de l'onglet |
| Navigateur | Séries, météo, rotation | mémoire de page (Map), par plage de dates |

Sur le Worker, ces caches vivent le temps d'une isolate : ils amortissent les rafales
d'appels sans rien persister.

## Déploiement

### 1. L'API (Worker Cloudflare)

```bash
npx wrangler login
npx wrangler secret put SH_CLIENT_ID     --config worker/wrangler.jsonc
npx wrangler secret put SH_CLIENT_SECRET --config worker/wrangler.jsonc
npm run worker:deploy
```

La commande affiche l'URL du Worker (`https://agrisat-api.<sous-domaine>.workers.dev`).
Les origines autorisées à appeler l'API sont déclarées dans `worker/wrangler.jsonc`
(`ALLOWED_ORIGINS`) : à compléter en cas de domaine personnalisé.

Pour développer sur le Worker en local : `cp .env worker/.dev.vars` puis
`npm run worker:dev` (le fichier `.dev.vars` est ignoré par git).

### 2. Le front (GitHub Pages)

1. *Settings → Pages → Source* : **GitHub Actions**.
2. *Settings → Secrets and variables → Actions → Variables* : créer `API_BASE`
   avec l'URL du Worker obtenue à l'étape 1.
3. Pousser sur `main` — le workflow `.github/workflows/pages.yml` assemble le site
   (front + exemples + modules `/lib`), injecte `API_BASE` dans `config.js` et publie.

### Protection de la clé

Le Worker filtre les appels sur l'en-tête `Origin`. C'est efficace contre l'usage
depuis un autre site, mais **contournable en ligne de commande** : c'est un compromis
assumé de POC. Si le quota satellite devient un enjeu, l'étape suivante est
[Turnstile](https://developers.cloudflare.com/turnstile/) ou le
[Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).

## Tests

```bash
npm test
```

Couvre le parser (GML 2/3, parcelle invalide signalée, non-fuite des données
personnelles) et la **non-régression de reprojection** (PRD §8.2) sur des points
de coordonnées connues.

## Conformité (POC)

- **RGPD** : le fichier télépac est analysé dans le navigateur et n'est jamais
  transmis ; les blocs d'identification ne sont ni lus, ni extraits, ni stockés ;
  aucun traitement n'écrit sur disque.
- **Nuages** : masquage SCL systématique (classes 0, 1, 3, 8, 9, 10, 11) ; l'UI affiche
  toujours la **date réelle d'acquisition**, jamais « temps réel ».
- **Périmètre** : France métropolitaine uniquement (Lambert-93).

## Licence

[MIT](LICENSE) — Yoan Bernabeu.
