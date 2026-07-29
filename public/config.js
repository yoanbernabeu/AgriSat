/* Configuration de déploiement — aucun secret ici.
 *
 * Vide en local : le serveur Express (npm run dev) sert à la fois la page et
 * les routes /api/*.
 *
 * En production, GitHub Pages ne sert que le statique : le workflow
 * .github/workflows/pages.yml réécrit cette valeur avec l'URL du Worker
 * Cloudflare, à partir de la variable de dépôt API_BASE.
 */
window.AGRISAT_API_BASE = '';
