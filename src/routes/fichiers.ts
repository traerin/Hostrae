// Explorateur de fichiers des sites « Mes fichiers ». Toute opération passe par morceaux() et resoudre() (voir fichiers.ts).
import { etatApercu } from '../apercu.js';
import { tr } from '../langue.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { disqueEspace, verifierPlace, placeCore, PLEIN_CORE } from '../disque.js';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, mkdir, rename, rm, writeFile, readFile, open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { db } from '../db.js';
import { connecte } from '../auth.js';
import { config } from '../config.js';
import { journaliser } from '../journal.js';
import { siteAutorise, TOUS } from '../acces.js';
import {
  ErreurFichier, morceaux, joindre, nomValide, resoudre, existe, parcourir, manifeste, comparer, racineSite, nouveauTemp,
  tailleSite, memoriserTaille, oublierTaille, examinerArchive, extraire, remplacerRacine, fusionner, fichierArchive, verrou
} from '../fichiers.js';
import { preparerBrouillon, publier, reference, apresModification, remettreEnLigne, dossierPublie, archiveComplete, archiveBrute, nettoyerVersion, versionSuivante, type Site } from '../publication.js';
import { originesGit, retablir, lireConflits } from '../git.js';
import { effectif } from '../environnement.js';

const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const chemin = { type: 'string', maxLength: 1024 } as const;
const TEXTE_MAX = 1024 * 1024;
// Seuls ces formats sont affichés dans la page (aperçu) ; tout le reste est téléchargé, jamais interprété par le navigateur.
const APERCUS: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon' };

// Réponse d'erreur commune, et accès en écriture : site « Mes fichiers » d'un espace actif.
async function avecErreurs(reply: FastifyReply, fn: () => Promise<unknown>) {
  try { return await fn(); }
  catch (e) {
    if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message });
    throw e;
  }
}
async function pourLire(req: FastifyRequest, reply: FastifyReply): Promise<Site | null> {
  const ok = await siteAutorise(req, reply, TOUS);
  if (!ok) return null;
  await preparerBrouillon(ok.s);
  return ok.s;
}
async function pourEcrire(req: FastifyRequest, reply: FastifyReply): Promise<Site | null> {
  const s = await pourLire(req, reply);
  if (s && s.espace_statut !== 'actif') { reply.code(409).send({ erreur: tr('files.suspended_by_an_administrator_the_files_cant') }); return null; }
  return s;
}

async function occupation(s: Site): Promise<{ espace: number; limite: number }> {
  const d = await disqueEspace(s.espace_id, s.disque_go);
  return { espace: d.octets, limite: d.limite_octets };
}

async function dossierExistant(s: Site, m: string[]): Promise<string> {
  const abs = await resoudre(s.id, m);
  const st = await existe(abs);
  if (!st || !st.isDirectory()) throw new ErreurFichier(404, tr('folders.folder_not_found'));
  return abs;
}

export const fini = async (s: Site, auteur: number) => {
  oublierTaille(s.id);
  return { ok: true, publication_auto: await apresModification(s.id, auteur) };
};

export default async function routesFichiers(app: FastifyInstance) {
  // Contenu d'un dossier, arborescence, modifications non publiées et occupation : tout ce qu'affiche l'explorateur.
  app.get('/api/sites/:id/files', {
    preHandler: connecte, schema: { params: paramsSite, querystring: { type: 'object', properties: { folder: chemin } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourLire(req, reply);
    if (!s) return;
    const m = morceaux((req.query as { folder?: string }).folder ?? '');
    await dossierExistant(s, m);
    const base = racineSite(s.id);
    const tous = await parcourir(base);
    memoriserTaille(s.id, tous.reduce((t, e) => t + e.taille, 0));
    const actuel = await manifeste(base, tous);
    const ref = await reference(s.id);
    const diff = comparer(ref?.manifeste ?? null, actuel);
    const etatDe = new Map<string, string>([...diff.ajoutes.map((c) => [c, 'ajoute'] as [string, string]), ...diff.modifies.map((c) => [c, 'modifie'] as [string, string])]);
    const touches = [...diff.ajoutes, ...diff.modifies, ...diff.supprimes];
    const prefixe = joindre(m);
    const parent = (c: string) => (c.includes('/') ? c.slice(0, c.lastIndexOf('/')) : '');
    const git = s.source === 'git' ? await originesGit(s, actuel) : null;
    const elements = tous.filter((e) => parent(e.chemin) === prefixe).map((e) => ({
      nom: e.chemin.slice(prefixe ? prefixe.length + 1 : 0), chemin: e.chemin, type: e.type, taille: e.taille,
      modifie_le: new Date(e.modifie).toISOString(),
      etat: e.type === 'fichier' ? (etatDe.get(e.chemin) ?? null) : (touches.some((c) => c.startsWith(`${e.chemin}/`)) ? 'contient' : null),
      nb: e.type === 'dossier' ? tous.filter((x) => parent(x.chemin) === e.chemin).length : undefined,
      origine: git && e.type === 'fichier' ? (git.origine.get(e.chemin) ?? null) : undefined
    })).sort((a, b) => (a.type === b.type ? a.nom.localeCompare(b.nom, 'fr') : a.type === 'dossier' ? -1 : 1));
    const racines = Object.keys(actuel).filter((c) => !c.includes('/'));
    const seulDossier = tous.filter((e) => !e.chemin.includes('/'));
    const pub = s.source === 'git' && s.git_dossier ? `${s.git_dossier}/` : '';
    const sansIndex = pub ? !actuel[`${pub}index.html`]
      : !actuel['index.html'] && !(seulDossier.length === 1 && seulDossier[0].type === 'dossier' && actuel[`${seulDossier[0].chemin}/index.html`]);
    return {
      dossier: prefixe,
      elements,
      dossiers: tous.filter((e) => e.type === 'dossier').map((e) => e.chemin).sort((a, b) => a.localeCompare(b, 'fr')),
      modifications: { ...diff, reference: ref ? { id: ref.id, numero: ref.numero } : null },
      sans_index: racines.length > 0 && sansIndex && (await effectif(s, await dossierPublie(s))).type === 'statique',
      vide: tous.length === 0,
      occupation: await occupation(s),
      publication_auto: !!s.publication_auto,
      en_cours: s.statut === 'deploiement',
      apercu: await etatApercu(s.id, s.source, actuel),
      version_suivante: await versionSuivante(s.id),
      git: git && {
        supprimes: git.supprimes, conflits: lireConflits(s),
        modifies: [...git.origine].filter(([, o]) => o === 'modifie').map(([c]) => c),
        ajoutes: [...git.origine].filter(([, o]) => o === 'ajoute').map(([c]) => c)
      }
    };
  }));

  // Lecture d'un fichier texte pour l'éditeur (1 Mo au plus, UTF-8).
  app.get('/api/sites/:id/file', {
    preHandler: connecte, schema: { params: paramsSite, querystring: { type: 'object', required: ['path'], properties: { path: chemin } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourLire(req, reply);
    if (!s) return;
    const m = morceaux((req.query as { path: string }).path);
    const abs = await resoudre(s.id, m);
    const st = await existe(abs);
    if (!st || !st.isFile()) throw new ErreurFichier(404, tr('files.file_not_found'));
    if (st.size > TEXTE_MAX) throw new ErreurFichier(413, tr('files.file_too_large_for_the_editor_1'));
    const brut = await readFile(abs);
    let contenu: string;
    try { contenu = new TextDecoder('utf-8', { fatal: true }).decode(brut); } catch { throw new ErreurFichier(415, tr('files.this_isnt_a_text_file_download_it')); }
    if (contenu.includes('\u0000')) throw new ErreurFichier(415, tr('files.this_isnt_a_text_file_download_it'));
    return { chemin: joindre(m), contenu, taille: st.size, modifie_le: st.mtime.toISOString() };
  }));

  // Téléchargement (ou aperçu d'une image). Jamais servi comme une page : pas d'exécution possible dans l'interface.
  app.get('/api/sites/:id/download', {
    preHandler: connecte, schema: { params: paramsSite, querystring: { type: 'object', required: ['path'], properties: { path: chemin, preview: { type: 'string' } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourLire(req, reply);
    if (!s) return;
    const q = req.query as { path: string; preview?: string };
    const m = morceaux(q.path);
    const abs = await resoudre(s.id, m);
    const st = await existe(abs);
    if (!st || !st.isFile()) throw new ErreurFichier(404, tr('files.file_not_found'));
    const nom = m[m.length - 1];
    const type = q.preview === '1' ? APERCUS[path.extname(nom).toLowerCase()] : undefined;
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('Content-Disposition', `${type ? 'inline' : 'attachment'}; filename="${nom.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(nom)}`);
    reply.header('Content-Length', st.size);
    return reply.type(type ?? 'application/octet-stream').send(createReadStream(abs));
  }));

  // Enregistrement d'un fichier texte (éditeur, « Nouveau fichier »).
  app.put('/api/sites/:id/file', {
    preHandler: connecte, bodyLimit: 2 * TEXTE_MAX + 4096,
    schema: {
      params: paramsSite,
      body: { type: 'object', additionalProperties: false, required: ['chemin', 'contenu'], properties: { chemin, contenu: { type: 'string', maxLength: TEXTE_MAX }, nouveau: { type: 'boolean' } } }
    }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const b = req.body as { chemin: string; contenu: string; nouveau?: boolean };
    const m = morceaux(b.chemin);
    if (!m.length) throw new ErreurFichier(400, tr('runtime.invalid_path'));
    nomValide(m[m.length - 1]);
    const octets = Buffer.byteLength(b.contenu);
    if (octets > TEXTE_MAX) throw new ErreurFichier(413, tr('files.file_too_large_for_the_editor_1_2'));
    return verrou(s.id, async () => {
      await dossierExistant(s, m.slice(0, -1));
      const abs = await resoudre(s.id, m);
      const st = await existe(abs);
      if (st && (b.nouveau || !st.isFile())) throw new ErreurFichier(409, tr('files.an_item_already_has_this_name'));
      await verifierPlace(s, octets, st?.size ?? 0);
      await writeFile(abs, b.contenu);
      return fini(s, req.utilisateur!.id);
    });
  }));

  app.post('/api/sites/:id/folders', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['chemin'], properties: { chemin } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const m = morceaux((req.body as { chemin: string }).chemin);
    if (!m.length) throw new ErreurFichier(400, tr('files.missing_folder_name'));
    nomValide(m[m.length - 1]);
    return verrou(s.id, async () => {
      await dossierExistant(s, m.slice(0, -1));
      const abs = await resoudre(s.id, m);
      if (await existe(abs)) throw new ErreurFichier(409, tr('files.an_item_already_has_this_name'));
      await mkdir(abs);
      return fini(s, req.utilisateur!.id);
    });
  }));

  // Renommer ou déplacer : chaque élément « de » prend le chemin complet « vers ».
  app.post('/api/sites/:id/move', {
    preHandler: connecte,
    schema: {
      params: paramsSite,
      body: {
        type: 'object', additionalProperties: false, required: ['elements'],
        properties: { elements: { type: 'array', minItems: 1, maxItems: 1000, items: { type: 'object', additionalProperties: false, required: ['de', 'vers'], properties: { de: chemin, vers: chemin } } } }
      }
    }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const liste = (req.body as { elements: { de: string; vers: string }[] }).elements.map((e) => ({ de: morceaux(e.de), vers: morceaux(e.vers) }));
    return verrou(s.id, async () => {
      for (const e of liste) {
        if (!e.de.length || !e.vers.length) throw new ErreurFichier(400, tr('runtime.invalid_path'));
        nomValide(e.vers[e.vers.length - 1]);
        const de = joindre(e.de); const vers = joindre(e.vers);
        if (vers === de) continue;
        if (vers.startsWith(`${de}/`)) throw new ErreurFichier(400, tr('files.a_folder_cant_be_moved_into_itself'));
        const src = await resoudre(s.id, e.de);
        if (!(await existe(src))) throw new ErreurFichier(404, tr('files.not_found_x', de));
        await dossierExistant(s, e.vers.slice(0, -1));
        const dst = await resoudre(s.id, e.vers);
        if (await existe(dst)) throw new ErreurFichier(409, tr('files.an_item_already_has_this_name_x', vers));
        await rename(src, dst);
      }
      return fini(s, req.utilisateur!.id);
    });
  }));

  app.post('/api/sites/:id/delete', {
    preHandler: connecte,
    schema: {
      params: paramsSite,
      body: { type: 'object', additionalProperties: false, required: ['chemins'], properties: { chemins: { type: 'array', minItems: 1, maxItems: 1000, items: chemin } } }
    }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const liste = (req.body as { chemins: string[] }).chemins.map(morceaux);
    if (liste.some((m) => !m.length)) throw new ErreurFichier(400, tr('files.the_sites_own_folder_cant_be_deleted'));
    return verrou(s.id, async () => {
      for (const m of liste) await rm(await resoudre(s.id, m), { recursive: true, force: true });
      return fini(s, req.utilisateur!.id);
    });
  }));

  // Envoi de fichiers (et de dossiers entiers) : champs « dossier », « remplacer », puis paires « chemin » + fichier.
  app.post('/api/sites/:id/upload', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const temp = await nouveauTemp();
    try {
      const o = await occupation(s);
      const place0 = await placeCore();
      let place = Math.min(o.limite - o.espace, place0);
      let dossier: string[] = []; let remplacer = false; let cheminSuivant: string | null = null;
      const recus: { m: string[]; tmp: string; taille: number }[] = [];
      for await (const part of req.parts({ limits: { fileSize: config.envoiMaxMo * 1024 * 1024, files: 5000, fields: 10010, fieldSize: 4096 } })) {
        if (part.type === 'field') {
          const v = String(part.value);
          if (part.fieldname === 'dossier') dossier = morceaux(v);
          else if (part.fieldname === 'remplacer') remplacer = v === '1';
          else if (part.fieldname === 'chemin') cheminSuivant = v;
          continue;
        }
        const rel = morceaux(cheminSuivant ?? part.filename ?? '');
        cheminSuivant = null;
        if (!rel.length) { part.file.resume(); throw new ErreurFichier(400, tr('folders.missing_file_name')); }
        rel.forEach(nomValide);
        const tmp = path.join(temp, String(recus.length));
        let taille = 0;
        const compteur = new Transform({
          transform(morceau: Buffer, _e, suite) {
            taille += morceau.length;
            if (taille > place) suite(new ErreurFichier(413, place0 < o.limite - o.espace ? PLEIN_CORE : tr('files.not_enough_disk_space_the_spaces_limit', s.disque_go)));
            else suite(null, morceau);
          }
        });
        await pipeline(part.file, compteur, createWriteStream(tmp));
        if (part.file.truncated) throw new ErreurFichier(413, tr('files.file_too_large_x_x_mb_at', part.filename, config.envoiMaxMo));
        place -= taille;
        recus.push({ m: [...dossier, ...rel], tmp, taille });
      }
      if (!recus.length) throw new ErreurFichier(400, tr('folders.no_file_received'));
      return await verrou(s.id, async () => {
        await dossierExistant(s, dossier);
        const ignores: { chemin: string; raison: string }[] = [];
        let envoyes = 0;
        for (const r of recus) {
          const dst = await resoudre(s.id, r.m);
          const st = await existe(dst);
          if (st?.isDirectory()) { ignores.push({ chemin: joindre(r.m), raison: 'dossier' }); continue; }
          if (st && !remplacer) { ignores.push({ chemin: joindre(r.m), raison: 'existe' }); continue; }
          // Dossiers intermédiaires : créés un par un, chacun vérifié (un fichier du même nom bloque).
          for (let i = 1; i < r.m.length; i++) {
            const d = await resoudre(s.id, r.m.slice(0, i));
            const sd = await existe(d);
            if (!sd) await mkdir(d);
            else if (!sd.isDirectory()) throw new ErreurFichier(409, tr('files.a_file_has_the_name_of_the', joindre(r.m.slice(0, i))));
          }
          await rename(r.tmp, dst);
          envoyes++;
        }
        return { ...(await fini(s, req.utilisateur!.id)), envoyes, ignores };
      });
    } finally { await rm(temp, { recursive: true, force: true }); }
  }));

  // Import d'une archive .zip dans un dossier : ajout (les fichiers du même nom sont remplacés) ou remplacement complet.
  app.post('/api/sites/:id/import', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const temp = await nouveauTemp();
    try {
      let dossier: string[] = []; let mode = 'fusionner'; let recu = false;
      const archive = path.join(temp, 'archive.zip');
      for await (const part of req.parts({ limits: { fileSize: config.envoiMaxMo * 1024 * 1024, files: 1, fields: 5 } })) {
        if (part.type === 'field') {
          if (part.fieldname === 'dossier') dossier = morceaux(String(part.value));
          if (part.fieldname === 'mode') mode = String(part.value) === 'remplacer' ? 'remplacer' : 'fusionner';
          continue;
        }
        await pipeline(part.file, createWriteStream(archive));
        if (part.file.truncated) throw new ErreurFichier(413, tr('files.archive_too_large_x_mb_at_most', config.envoiMaxMo));
        recu = true;
      }
      if (!recu) throw new ErreurFichier(400, tr('files.no_archive_received'));
      const debut = Buffer.alloc(4);
      const fd = await open(archive, 'r');
      await fd.read(debut, 0, 4, 0); await fd.close();
      if (!debut.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw new ErreurFichier(400, tr('files.the_file_isnt_a_zip_archive'));
      const { octets, fichiers } = await examinerArchive(archive);
      return await verrou(s.id, async () => {
        const cible = await dossierExistant(s, dossier);
        const libere = mode === 'remplacer' ? (await parcourir(cible)).reduce((t, e) => t + e.taille, 0) : 0;
        await verifierPlace(s, octets, libere);
        const { temp: t2, contenu } = await extraire(archive, true);
        try {
          if (mode === 'remplacer' && !dossier.length) await remplacerRacine(s.id, contenu);
          else {
            if (mode === 'remplacer') { await rm(cible, { recursive: true, force: true }); await mkdir(cible); }
            await fusionner(contenu, cible);
          }
        } finally { await rm(t2, { recursive: true, force: true }); }
        await journaliser(req.utilisateur!.id, 'fichiers_import', `${s.nom}.${config.domaineSites}`, tr('files.x_files_in_x_x', fichiers, joindre(dossier), mode), req.ip);
        return { ...(await fini(s, req.utilisateur!.id)), fichiers };
      });
    } finally { await rm(temp, { recursive: true, force: true }); }
  }));

  // Annuler les modifications non publiées : tout, ou seulement certains fichiers.
  app.post('/api/sites/:id/discard', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: ['object', 'null'], additionalProperties: false, properties: { chemins: { type: 'array', maxItems: 1000, items: chemin } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const choisis = (req.body as { chemins?: string[] } | undefined)?.chemins?.map(morceaux);
    // Site GitHub : annuler = rétablir la version du dépôt (tout, ou ces fichiers).
    if (s.source === 'git') {
      return verrou(s.id, async () => {
        const liste = choisis ?? [...(await originesGit(s, await manifeste(racineSite(s.id)))).origine].filter(([, o]) => o !== 'depot').map(([c]) => c.split('/'))
          .concat(choisis ? [] : (await originesGit(s, await manifeste(racineSite(s.id)))).supprimes.map((c) => c.split('/')));
        await retablir(s, liste);
        return { ok: true };
      });
    }
    return verrou(s.id, async () => {
      const ref = await reference(s.id);
      const t = ref ? await extraire(await archiveComplete(ref.id), await archiveBrute(ref.id)) : null;
      try {
        if (!choisis) {
          if (t) await remplacerRacine(s.id, t.contenu);
          else { const vide = await nouveauTemp(); await mkdir(`${vide}/x`); await remplacerRacine(s.id, `${vide}/x`); await rm(vide, { recursive: true, force: true }); }
        } else {
          for (const m of choisis) {
            if (!m.length) continue;
            const dst = await resoudre(s.id, m);
            const src = t ? path.join(t.contenu, ...m) : null;
            const st = src ? await existe(src) : null;
            if (st?.isFile()) {
              for (let i = 1; i < m.length; i++) {
                const d = await resoudre(s.id, m.slice(0, i));
                const sd = await existe(d);
                if (!sd) await mkdir(d); else if (!sd.isDirectory()) await rm(d, { force: true }).then(() => mkdir(d));
              }
              await rm(dst, { recursive: true, force: true });
              await cp(src!, dst);
            } else {
              await rm(dst, { recursive: true, force: true });
            }
          }
        }
      } finally { if (t) await rm(t.temp, { recursive: true, force: true }); }
      oublierTaille(s.id);
      return { ok: true };
    });
  }));

  app.post('/api/sites/:id/publish', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: ['object', 'null'], additionalProperties: false, properties: { version: { type: 'string', maxLength: 60 }, notes: { type: 'string', maxLength: 500 } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const b = (req.body ?? {}) as { version?: string; notes?: string };
    const dep = await publier(s.id, req.utilisateur!.id, req.ip, { version: nettoyerVersion(b.version), notes: b.notes ?? null });
    return reply.code(202).send({ deploiement: dep.id, numero: dep.numero, version: dep.version, avertissements: (dep as { avertissements?: string[] }).avertissements ?? [] });
  }));

  // Revenir à une version : les fichiers de cette version remplacent le brouillon, puis sont publiés (nouvelle version).
  app.post('/api/sites/:id/versions/:dep/restore', {
    preHandler: connecte,
    schema: { params: { type: 'object', required: ['id', 'dep'], properties: { id: { type: 'integer', minimum: 1 }, dep: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const s = await pourEcrire(req, reply);
    if (!s) return;
    const depId = (req.params as { dep: number }).dep;
    const [l] = await db.query("SELECT id, numero, version, type, archive FROM deploiements WHERE id = ? AND site_id = ? AND statut = 'reussi' AND (archive IS NOT NULL OR type = 'image')", [depId, s.id]);
    const v = (l as { id: number; numero: number; version: string; type: string; archive: string | null }[])[0];
    if (!v || (v.archive && !(await existe(fichierArchive(v.id))))) throw new ErreurFichier(404, tr('publish.this_version_is_no_longer_available'));
    if (s.statut === 'deploiement') throw new ErreurFichier(409, tr('publish.a_publication_is_already_in_progress_wait'));
    // « Mes fichiers » : l'explorateur reprend les fichiers de cette version. GitHub : l'explorateur reste sur le
    // dépôt actuel (la version remise en ligne apparaît donc comme plus ancienne que le brouillon).
    if ((s.source === 'fichiers' || s.source === 'image') && v.archive) {
      await verrou(s.id, async () => {
        const t = await extraire(await archiveComplete(v.id), await archiveBrute(v.id));
        try { await remplacerRacine(s.id, t.contenu); } finally { await rm(t.temp, { recursive: true, force: true }); }
      });
    }
    const dep = await remettreEnLigne(s.id, v.id, req.utilisateur!.id, req.ip);
    return reply.code(202).send({ deploiement: dep.id, numero: dep.numero, version: dep.version });
  }));
}
