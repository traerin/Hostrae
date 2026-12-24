// Dossiers liés des sites Docker et transferts de leurs données (livraison 014).
import { tr } from '../langue.js';
import { imageReservee } from '../compose.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rm, mkdir, stat } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { connecte } from '../auth.js';
import { siteAutorise, TOUS } from '../acces.js';
import { config } from '../config.js';
import { placeCore, tailleVolume, verifierPlace } from '../disque.js';
import { ErreurFichier, morceaux, nomValide, nouveauTemp, examinerArchive, parcourir, racineSite, fusionner, resoudre, verrou } from '../fichiers.js';
import { db } from '../db.js';
import { journaliser } from '../journal.js';
import { chargerSite } from '../publication.js';
import { ajouterTache } from '../taches.js';
import { fini } from './fichiers.js';
import { FORMAT_IMAGE } from './sites.js';
import {
  lister, ajouter, retirer, exporter, preparerImport, lancerImport, etatTransfert, fichierTransfert, MAX_DOSSIERS
} from '../dossiers.js';

const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const paramsDossier = { type: 'object', required: ['id', 'dossier'], properties: { id: { type: 'integer', minimum: 1 }, dossier: { type: 'integer', minimum: 1 } } } as const;
const paramsTransfert = { type: 'object', required: ['id', 'tache'], properties: { id: { type: 'integer', minimum: 1 }, tache: { type: 'integer', minimum: 1 } } } as const;

async function avecErreurs(reply: FastifyReply, fn: () => Promise<unknown>) {
  try { return await fn(); }
  catch (e) {
    if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message });
    throw e;
  }
}
const executer = (bin: string, args: string[], timeout = 600000) => new Promise<string>((ok, ko) =>
  execFile(bin, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => (err ? ko(new Error(String(stderr || err.message).slice(0, 500))) : ok(stdout))));

// Archive .tar.gz : liste lisible, pas de chemin absolu ni « .. », taille décompressée sous la limite.
export async function examinerTar(fichier: string, max: number, sansLiens = false): Promise<number> {
  let liste: string;
  try { liste = await executer('tar', ['-tvzf', fichier]); } catch { throw new ErreurFichier(400, tr('folders.unreadable_tar_gz_archive')); }
  let total = 0;
  for (const ligne of liste.split('\n').filter(Boolean)) {
    const champs = ligne.trim().split(/\s+/);
    if (sansLiens && !/^[-d]/.test(ligne)) throw new ErreurFichier(400, tr('folders.link_or_special_file_refused'));
    const taille = Number(champs[2]);
    if (Number.isFinite(taille)) total += taille;
    const nom = champs.slice(5).join(' ').replace(/ -> .*$/, '');
    if (nom.startsWith('/') || nom.split('/').includes('..')) throw new ErreurFichier(400, tr('runtime.forbidden_path_in_the_archive_x', nom));
  }
  if (total > max) throw new ErreurFichier(413, tr('folders.archive_too_large_once_unpacked_for_the'));
  return total;
}

// Fichiers d'origine de l'image (livraison 019) : l'agent les a copiés sans jamais lancer l'image ; ils rejoignent le brouillon,
// seulement si le dossier est toujours vide. Liens et fichiers spéciaux refusés.
export const MAX_ORIGINAUX = 50 * 1024 * 1024;
const estVide = async (siteId: number, nom: string) => !(await parcourir(path.join(racineSite(siteId), nom)).catch(() => [])).some((x) => x.type === 'fichier');
export async function recevoirOriginaux(siteNom: string, dossierId: number, auteur: number, corps: NodeJS.ReadableStream): Promise<number> {
  const [l] = await db.query('SELECT s.id, d.nom FROM site_dossiers d JOIN sites s ON s.id = d.site_id WHERE d.id = ? AND s.nom = ? AND d.type = \'configuration\'', [dossierId, siteNom]);
  const d = (l as { id: number; nom: string }[])[0];
  const s = d && await chargerSite(d.id);
  if (!s) throw new ErreurFichier(404, tr('folders.this_folder_no_longer_exists'));
  const temp = await nouveauTemp();
  try {
    const tgz = path.join(temp, 'originaux.tar.gz'); const contenu = path.join(temp, 'contenu'); let recu = 0;
    await pipeline(corps, new Transform({ transform(m: Buffer, _e, suite) { recu += m.length; if (recu > MAX_ORIGINAUX) suite(new ErreurFichier(413, tr('runtime.this_folder_of_the_image_is_too'))); else suite(null, m); } }), createWriteStream(tgz));
    const taille = await examinerTar(tgz, MAX_ORIGINAUX, true);
    await mkdir(contenu);
    await executer('tar', ['-xzf', tgz, '-C', contenu]);
    const nombre = (await parcourir(contenu)).filter((x) => x.type === 'fichier').length;
    if (!nombre) throw new ErreurFichier(409, tr('folders.the_image_contains_no_files_there_add'));
    if (nombre > 5000) throw new ErreurFichier(413, tr('folders.this_folder_of_the_image_contains_too'));
    await verrou(s.id, async () => {
      if (!(await estVide(s.id, d.nom))) throw new ErreurFichier(409, tr('folders.the_folder_already_contains_files_they_were'));
      await verifierPlace(s, taille);
      const cible = await resoudre(s.id, morceaux(d.nom));
      await mkdir(cible, { recursive: true });
      await fusionner(contenu, cible);
      await fini(s, auteur);
    });
    return nombre;
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export default async function routesDossiers(app: FastifyInstance) {
  app.get('/api/sites/:id/kept-folders', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const dossiers = [];
    for (const { id, nom, chemin, type, cree_le } of await lister(ok.s.id)) {
      const vide = type === 'configuration' && !(await parcourir(path.join(racineSite(ok.s.id), nom)).catch(() => [])).some((x) => x.type === 'fichier');
      dossiers.push({ id, nom, chemin, type, cree_le, vide });
    }
    return { dossiers, max: MAX_DOSSIERS, gere: ok.a !== 'collaborateur' };
  });

  app.post('/api/sites/:id/kept-folders', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['chemin', 'type'], properties: {
      chemin: { type: 'string', maxLength: 255 }, type: { type: 'string', enum: ['configuration', 'donnees'] }, nom: { type: 'string', maxLength: 40 } } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    return avecErreurs(reply, async () => reply.code(201).send(await ajouter(ok.s.id, req.body as { chemin: string; type: string; nom?: string }, req.utilisateur!.id, req.ip)));
  });

  app.delete('/api/sites/:id/kept-folders/:dossier', { preHandler: connecte, schema: { params: paramsDossier } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    return avecErreurs(reply, async () => { await retirer(ok.s.id, (req.params as { dossier: number }).dossier, req.utilisateur!.id, req.ip); return { ok: true }; });
  });

  app.post('/api/sites/:id/kept-folders/:dossier/originals', {
    preHandler: connecte, schema: { params: paramsDossier, body: { type: 'object', additionalProperties: false, properties: { image: { type: 'string', maxLength: 255 } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const s = await chargerSite(ok.s.id);
    const d = (await lister(ok.s.id)).find((x) => x.id === (req.params as { dossier: number }).dossier && x.type === 'configuration');
    if (!s || !d) throw new ErreurFichier(404, tr('folders.folder_not_found'));
    if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
    const image = ((req.body as { image?: string }).image || s.image || '').trim();
    if (!image) throw new ErreurFichier(400, tr('folders.enter_the_sites_docker_image_first'));
    if (!FORMAT_IMAGE.test(image)) throw new ErreurFichier(400, tr('folders.invalid_image_name_example_nginx_1_27'));
    if (imageReservee(image)) throw new ErreurFichier(400, tr('runtime.this_image_name_is_reserved_for_hostrae'));
    if (!(await estVide(s.id, d.nom))) throw new ErreurFichier(409, tr('folders.the_folder_already_contains_files'));
    const [enCours] = await db.query("SELECT 1 FROM taches WHERE type = 'originaux' AND site_nom = ? AND statut IN ('en_attente','prise') LIMIT 1", [s.nom]);
    if ((enCours as unknown[]).length) throw new ErreurFichier(409, tr('folders.a_copy_is_already_in_progress_for'));
    const tache = await ajouterTache('originaux', s.nom, { image, chemin: d.chemin, dossier_id: d.id, auteur: req.utilisateur!.id }, req.utilisateur!.id);
    await journaliser(req.utilisateur!.id, 'site_dossiers', s.nom, tr('folders.files_from_the_image_x_x_copied', image, d.chemin, d.nom), req.ip);
    return reply.code(202).send({ tache });
  }));
  app.get('/api/sites/:id/originals/:tache', { preHandler: connecte, schema: { params: paramsTransfert } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const [l] = await db.query("SELECT statut, resultat FROM taches WHERE id = ? AND type = 'originaux' AND site_nom = ?", [(req.params as { tache: number }).tache, ok.s.nom]);
    return (l as unknown[])[0] ?? reply.code(404).send({ erreur: tr('folders.copy_not_found') });
  });

  app.post('/api/sites/:id/kept-folders/:dossier/export', { preHandler: connecte, schema: { params: paramsDossier } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return avecErreurs(reply, async () => reply.code(202).send({ tache: await exporter(ok.s.id, (req.params as { dossier: number }).dossier, req.utilisateur!.id, req.ip) }));
  });

  // Import : .tar.gz gardé tel quel, .zip converti en .tar.gz ; le contenu du dossier est ensuite REMPLACÉ sur Runtime.
  app.post('/api/sites/:id/kept-folders/:dossier/import', { preHandler: connecte, schema: { params: paramsDossier } }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const { s, d } = await preparerImport(ok.s.id, (req.params as { dossier: number }).dossier);
    const max = s.disque_go > 0 ? s.disque_go * 1024 ** 3 : Infinity;
    const actuel = await tailleVolume(s.id, d.nom); // l'import remplace ce contenu
    const temp = await nouveauTemp();
    try {
      // Une archive seule est décompressée ; des fichiers accompagnés de leur « chemin » sont rangés tels quels.
      const recu = path.join(temp, 'recu'); const contenu = path.join(temp, 'contenu');
      let ajouter = false; let suivant: string | null = null; let present = false; let simples = 0; let taille = 0;
      let place = Math.min(max, await placeCore());
      for await (const part of req.parts({ limits: { fileSize: config.envoiMaxMo * 1024 * 1024, files: 5000, fields: 5010, fieldSize: 4096 } })) {
        if (part.type === 'field') {
          if (part.fieldname === 'mode') ajouter = part.value === 'ajouter';
          else if (part.fieldname === 'chemin') suivant = String(part.value);
          continue;
        }
        if (present || (simples && suivant === null)) throw new ErreurFichier(400, tr('folders.one_archive_at_a_time'));
        let cible = recu;
        if (suivant !== null) {
          const rel = morceaux(suivant); suivant = null;
          if (!rel.length) throw new ErreurFichier(400, tr('folders.missing_file_name'));
          rel.forEach(nomValide);
          cible = path.join(contenu, ...rel); simples++;
          await mkdir(path.dirname(cible), { recursive: true });
        } else present = true;
        const compteur = new Transform({ transform(m: Buffer, _e, suite) { place -= m.length; if (cible !== recu) taille += m.length; if (place < 0) suite(new ErreurFichier(413, tr('folders.not_enough_disk_space_for_these_files'))); else suite(null, m); } });
        await pipeline(part.file, compteur, createWriteStream(cible));
        if (part.file.truncated) throw new ErreurFichier(413, tr('folders.file_too_large_x_mb_at_most', config.envoiMaxMo));
      }
      if (!present && !simples) throw new ErreurFichier(400, tr('folders.no_file_received'));
      let tgz = path.join(temp, 'archive.tar.gz'); let sansDroits = true;
      if (simples) {
        await executer('tar', ['-czf', tgz, '-C', contenu, '.']);
      } else {
        const debut = Buffer.alloc(4);
        const fd = await open(recu, 'r'); await fd.read(debut, 0, 4, 0); await fd.close();
        if (debut[0] === 0x1f && debut[1] === 0x8b) {
          taille = await examinerTar(recu, max);
          tgz = recu; sansDroits = false;
        } else if (debut.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
          const e = await examinerArchive(recu);
          if (e.octets > max) throw new ErreurFichier(413, tr('folders.archive_too_large_once_unpacked_for_the'));
          await mkdir(contenu);
          await executer('unzip', ['-q', recu, '-d', contenu]);
          await rm(path.join(contenu, '__MACOSX'), { recursive: true, force: true });
          await executer('tar', ['-czf', tgz, '-C', contenu, '.']);
          taille = e.octets;
        } else {
          throw new ErreurFichier(400, tr('folders.unreadable_archive_accepted_formats_are_zip'));
        }
      }
      await verifierPlace(s, taille, ajouter ? 0 : actuel);
      return reply.code(202).send({ tache: await lancerImport(s, d, tgz, taille, req.utilisateur!.id, req.ip, sansDroits, ajouter) });
    } finally { await rm(temp, { recursive: true, force: true }); }
  }));

  app.get('/api/sites/:id/transfers/:tache', { preHandler: connecte, schema: { params: paramsTransfert } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return avecErreurs(reply, async () => etatTransfert(ok.s.id, (req.params as { tache: number }).tache));
  });

  app.get('/api/sites/:id/transfers/:tache/file', { preHandler: connecte, schema: { params: paramsTransfert } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return avecErreurs(reply, async () => {
      const t = await etatTransfert(ok.s.id, (req.params as { tache: number }).tache);
      const f = fichierTransfert(t.tache_id);
      const st = await stat(f).catch(() => null);
      if (!t.pret || !st) throw new ErreurFichier(404, tr('folders.export_not_found_or_expired_start_it'));
      const nom = `${ok.s.nom}-${t.dossier}-${new Date().toISOString().slice(0, 10)}.tar.gz`;
      reply.header('Content-Disposition', `attachment; filename="${nom}"`).header('Content-Length', st.size).header('Cache-Control', 'no-store');
      return reply.type('application/gzip').send(createReadStream(f));
    });
  });
}
