// Volumes d'un site Compose : lecture du compose.yaml du brouillon, aperçu puis écriture d'une modification (livraison 018.1).
// Tout membre du site peut le faire (il peut déjà modifier le fichier) ; effacer des données reste réservé au propriétaire.
import { tr } from '../langue.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { writeFile } from 'node:fs/promises';
import { connecte } from '../auth.js';
import { siteAutorise, TOUS } from '../acces.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { analyserCompose } from '../compose.js';
import { verifierPlace } from '../disque.js';
import { ErreurFichier, racineSite, resoudre, verrou } from '../fichiers.js';
import { journaliser } from '../journal.js';
import { preparerBrouillon, type Site } from '../publication.js';
import { fini } from './fichiers.js';
import { decrireVolumes, preparer, type Usage } from '../volumes.js';

const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const corps = {
  nom: { type: 'string', minLength: 1, maxLength: 40 }, nouveau: { type: 'boolean' },
  usages: { type: 'array', maxItems: 40, items: { type: 'object', additionalProperties: false, required: ['service', 'chemin', 'lecture'],
    properties: { service: { type: 'string', maxLength: 63 }, chemin: { type: 'string', maxLength: 255 }, lecture: { type: 'boolean' } } } }
} as const;
type Corps = { nom: string; nouveau?: boolean; usages: Usage[]; empreinte: string };

async function avecErreurs(reply: FastifyReply, fn: () => Promise<unknown>) {
  try { return await fn(); }
  catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
}
async function siteCompose(req: FastifyRequest, reply: FastifyReply, ecrire: boolean): Promise<Site | null> {
  const ok = await siteAutorise(req, reply, TOUS);
  if (!ok) return null;
  if (ok.s.source !== 'compose') throw new ErreurFichier(409, tr('volumes.this_site_doesnt_use_a_compose_yaml'));
  if (ecrire && ok.s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('files.suspended_by_an_administrator_the_files_cant'));
  await preparerBrouillon(ok.s);
  return ok.s;
}

export default async function routesVolumes(app: FastifyInstance) {
  app.get('/api/sites/:id/volumes', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await siteCompose(req, reply, false);
    if (!s) return;
    // Fichier absent ou en erreur : la page le dit, et les volumes déjà gardés restent affichés.
    try {
      const actuel = decrireVolumes(await analyserCompose(racineSite(s.id)));
      // Volumes du brouillon différents de ceux de la version en ligne : la page propose de publier.
      let aPublier = false;
      if (s.deploiement_actif) {
        const [l] = await db.query('SELECT compose_json FROM deploiements WHERE id = ?', [s.deploiement_actif]);
        const j = (l as { compose_json: string | null }[])[0]?.compose_json;
        aPublier = !!j && JSON.stringify(decrireVolumes(JSON.parse(j)).volumes) !== JSON.stringify(actuel.volumes);
      }
      return { ...actuel, a_publier: aPublier, erreur: null };
    }
    catch (e) { if (e instanceof ErreurFichier) return { fichier: null, services: [], volumes: [], erreur: e.message }; throw e; }
  }));

  app.post('/api/sites/:id/volumes/preview', {
    preHandler: connecte, schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['nom', 'usages'], properties: corps } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await siteCompose(req, reply, true);
    if (!s) return;
    const b = req.body as Corps;
    return preparer(racineSite(s.id), b.nom.trim(), b.usages, !!b.nouveau);
  }));

  app.put('/api/sites/:id/volumes', {
    preHandler: connecte, schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['nom', 'usages', 'empreinte'], properties: { ...corps, empreinte: { type: 'string', maxLength: 64 } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await siteCompose(req, reply, true);
    if (!s) return;
    const b = req.body as Corps;
    return verrou(s.id, async () => {
      const m = await preparer(racineSite(s.id), b.nom.trim(), b.usages, !!b.nouveau);
      if (m.empreinte !== b.empreinte) throw new ErreurFichier(409, tr('volumes.the_file_has_changed_since_the_preview'));
      await verifierPlace(s, Buffer.byteLength(m.apres), Buffer.byteLength(m.avant));
      await writeFile(await resoudre(s.id, [m.fichier]), m.apres);
      await journaliser(req.utilisateur!.id, 'site_volumes', `${s.nom}.${config.domaineSites}`, `${b.nom} : ${b.usages.map((u) => `${u.service} ${u.chemin}${u.lecture ? tr('volumes.read') : ''}`).join(', ') || tr('volumes.removed_from_the_file')}`, req.ip);
      return fini(s, req.utilisateur!.id);
    });
  }));
}
