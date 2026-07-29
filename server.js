// AgriSat — POC « De mon dossier PAC à mes indices de végétation ».
//
// Serveur de développement : sert le front et expose les mêmes routes /api/*
// que le Worker Cloudflare de production (worker/src/index.js). Les deux
// partagent src/api/routes.js, il n'y a donc qu'une seule implémentation.
//
// Traitement 100 % en mémoire : aucun fichier ni géométrie n'est persisté
// côté serveur (PRD §8.3 — RGPD). Le dossier PAC lui-même n'est jamais
// transmis : il est analysé dans le navigateur.

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './src/api/routes.js';
import { satelliteInfo } from './src/satellite/cdse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.static(path.join(__dirname, 'public')));
app.use('/examples', express.static(path.join(__dirname, 'examples')));
// modules partagés chargés par le navigateur (parsing télépac) : en production
// le workflow Pages les copie dans dist/lib, ici on les sert depuis src/
app.use('/lib', express.static(path.join(__dirname, 'src')));
app.use(express.json({ limit: '5mb' }));

app.all('/api/:route', async (req, res) => {
  const { status, body } = await handleApi(req.params.route, req.body);
  res.status(status).json(body);
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  const info = satelliteInfo();
  console.log(`AgriSat POC — http://localhost:${port}`);
  console.log(
    info.mock
      ? '⚠ Mode SIMULÉ (aucun identifiant satellite configuré — voir .env.example)'
      : `Fournisseur satellite : ${info.providerLabel}`
  );
});
