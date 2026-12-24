// Source « Dépôt Git » : réglages, clé de déploiement, récupération, webhook (publication à chaque push), conflits.
import { tr } from '../langue.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { db } from '../db.js';
import { connecte } from '../auth.js';
import { config } from '../config.js';
import { journaliser } from '../journal.js';
import { siteAutorise, TOUS } from '../acces.js';
import { ErreurFichier, morceaux, existe } from '../fichiers.js';
import { publier, preparerBrouillon, chargerSite } from '../publication.js';
import { analyserUrl, nettoyerBranche, nettoyerDossier, creerCle, recuperer, retablir, garderVersion, lireConflits, dossierDepot } from '../git.js';

const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const chemin = { type: 'string', maxLength: 1024 } as const;

async function avecErreurs(reply: FastifyReply, fn: () => Promise<unknown>) {
  try { return await fn(); }
  catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
}

// Récupération puis, si demandé, publication. Utilisé par le bouton et par le webhook.
async function recupererPuisPublier(siteId: number, auteur: number, ip: string | null, avecPublication: boolean) {
  const r = await recuperer(siteId);
  let version: string | null = null;
  if (avecPublication) {
    const s = await chargerSite(siteId);
    if (s && s.espace_statut === 'actif') version = (await publier(siteId, auteur, ip, {})).version;
  }
  return { ...r, version };
}

export default async function routesGit(app: FastifyInstance) {
  // Réglages du dépôt (propriétaire ou administrateur ; la publication à chaque push : tout membre).
  app.patch('/api/sites/:id/git', {
    preHandler: connecte,
    schema: {
      params: paramsSite,
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: { url: { type: 'string', maxLength: 300 }, branche: { type: 'string', maxLength: 200 }, dossier: { type: 'string', maxLength: 300 }, auto: { type: 'boolean' } }
      }
    }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const b = req.body as { url?: string; branche?: string; dossier?: string; auto?: boolean };
    if ((b.url !== undefined || b.branche !== undefined || b.dossier !== undefined) && ok.a === 'collaborateur') {
      return reply.code(403).send({ erreur: tr('git.only_the_owner_of_the_space_can') });
    }
    if (ok.s.source !== 'git') return reply.code(409).send({ erreur: tr('git.this_site_isnt_connected_to_a_git') });
    const champs: string[] = []; const valeurs: unknown[] = [];
    if (b.url !== undefined) { analyserUrl(b.url); champs.push('git_url = ?'); valeurs.push(b.url.trim()); }
    if (b.branche !== undefined) { champs.push('git_branche = ?'); valeurs.push(nettoyerBranche(b.branche)); }
    if (b.dossier !== undefined) { champs.push('git_dossier = ?'); valeurs.push(nettoyerDossier(b.dossier)); }
    if (b.auto !== undefined) { champs.push('git_auto = ?'); valeurs.push(b.auto ? 1 : 0); }
    await db.query(`UPDATE sites SET ${champs.join(', ')} WHERE id = ?`, [...valeurs, ok.s.id]);
    if (b.url !== undefined || b.branche !== undefined) {
      await journaliser(req.utilisateur!.id, 'site_depot', `${ok.s.nom}.${config.domaineSites}`, `${b.url ?? ok.s.git_url} (${b.branche ?? ok.s.git_branche})`, req.ip);
    }
    return { ok: true };
  }));

  // Clé de déploiement : créée (ou remplacée) par le propriétaire ; seule la partie publique est montrée.
  app.post('/api/sites/:id/git/key', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    if (ok.s.source !== 'git') return reply.code(409).send({ erreur: tr('git.this_site_isnt_connected_to_a_git') });
    const cle = await creerCle(ok.s);
    await journaliser(req.utilisateur!.id, 'site_cle_deploiement', `${ok.s.nom}.${config.domaineSites}`, tr('git.new_key'), req.ip);
    return { cle };
  }));

  // Adresse du webhook et secret : le secret n'est affiché qu'une fois.
  app.post('/api/sites/:id/git/webhook', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    if (ok.s.source !== 'git') return reply.code(409).send({ erreur: tr('git.this_site_isnt_connected_to_a_git') });
    const jeton = ok.s.git_webhook ?? randomBytes(32).toString('base64url');
    const secret = randomBytes(32).toString('hex');
    await db.query('UPDATE sites SET git_webhook = ?, git_secret = ? WHERE id = ?', [jeton, secret, ok.s.id]);
    await journaliser(req.utilisateur!.id, 'site_webhook', `${ok.s.nom}.${config.domaineSites}`, tr('git.new_secret_2'), req.ip);
    return { url: `${config.urlPublique}/api/webhook/git/${jeton}`, secret };
  }));

  app.post('/api/sites/:id/git/fetch', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: ['object', 'null'], additionalProperties: false, properties: { publier: { type: 'boolean' } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    if (ok.s.espace_statut !== 'actif') return reply.code(409).send({ erreur: tr('variables.suspended_by_an_administrator_nothing_can_be') });
    await preparerBrouillon(ok.s);
    const r = await recupererPuisPublier(ok.s.id, req.utilisateur!.id, req.ip, !!(req.body as { publier?: boolean } | undefined)?.publier);
    return r;
  }));

  // Version du dépôt d'un fichier (comparaison en cas de conflit).
  app.get('/api/sites/:id/git/repository', {
    preHandler: connecte, schema: { params: paramsSite, querystring: { type: 'object', required: ['path'], properties: { path: chemin } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const m = morceaux((req.query as { path: string }).path);
    if (!m.length) throw new ErreurFichier(400, tr('runtime.invalid_path'));
    const abs = path.join(dossierDepot(ok.s.id), ...m);
    const st = await existe(abs);
    if (!st || !st.isFile()) return { existe: false, contenu: null };
    if (st.size > 1024 * 1024) throw new ErreurFichier(413, tr('git.file_too_large_to_compare_here'));
    let contenu: string;
    try { contenu = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(abs)); } catch { throw new ErreurFichier(415, tr('git.this_isnt_a_text_file')); }
    return { existe: true, contenu };
  }));

  // Rétablir la version du dépôt, ou garder la version Hostrae d'un fichier en conflit.
  app.post('/api/sites/:id/git/restore', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['chemins'], properties: { chemins: { type: 'array', minItems: 1, maxItems: 1000, items: chemin } } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    if (ok.s.source !== 'git') return reply.code(409).send({ erreur: tr('git.this_site_isnt_connected_to_a_git') });
    if (ok.s.espace_statut !== 'actif') return reply.code(409).send({ erreur: tr('variables.suspended_by_an_administrator_nothing_can_be') });
    await retablir(ok.s, (req.body as { chemins: string[] }).chemins.map(morceaux));
    return { ok: true };
  }));
  app.post('/api/sites/:id/git/keep', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['chemin'], properties: { chemin } } }
  }, async (req, reply) => avecErreurs(reply, async () => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const c = morceaux((req.body as { chemin: string }).chemin).join('/');
    if (!lireConflits(ok.s).includes(c)) return { ok: true };
    await garderVersion(ok.s, c);
    return { ok: true };
  }));

  // Webhook GitHub (public) : un jeton d'adresse par site + signature HMAC SHA-256 avec le secret du site.
  // Le corps est lu brut pour vérifier la signature ; la récupération se fait ensuite, sans faire attendre GitHub.
  await app.register(async (zone) => {
    zone.addContentTypeParser(['application/json', 'application/x-www-form-urlencoded'], { parseAs: 'buffer', bodyLimit: 4 * 1024 * 1024 }, (_r, corps, fini) => fini(null, corps));
    zone.post('/api/webhook/git/:jeton', {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: { params: { type: 'object', required: ['jeton'], properties: { jeton: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } } } }
    }, async (req, reply) => {
      const [l] = await db.query("SELECT s.id, s.git_secret, s.git_branche, s.git_auto, e.proprietaire_id FROM sites s JOIN espaces e ON e.id = s.espace_id WHERE s.git_webhook = ? AND s.source = 'git'", [(req.params as { jeton: string }).jeton]);
      const s = (l as { id: number; git_secret: string | null; git_branche: string | null; git_auto: number; proprietaire_id: number }[])[0];
      if (!s || !s.git_secret) return reply.code(404).send({ erreur: tr('api.not_found') });
      const brut = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const recue = Buffer.from(String(req.headers['x-hub-signature-256'] ?? ''));
      const attendue = Buffer.from(`sha256=${createHmac('sha256', s.git_secret).update(brut).digest('hex')}`);
      if (recue.length !== attendue.length || !timingSafeEqual(recue, attendue)) return reply.code(401).send({ erreur: tr('git.invalid_signature') });
      const evenement = String(req.headers['x-github-event'] ?? '');
      await db.query('UPDATE sites SET git_webhook_le = NOW() WHERE id = ?', [s.id]);
      if (evenement === 'ping') return { ok: true, message: tr('git.hostrae_received_githubs_test') };
      if (evenement !== 'push') return { ok: true, ignore: evenement };
      let contenu: { ref?: string } = {};
      try {
        const texte = brut.toString('utf8');
        contenu = JSON.parse(String(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded') ? new URLSearchParams(texte).get('payload') ?? '{}' : texte);
      } catch { return reply.code(400).send({ erreur: tr('git.unreadable_content') }); }
      if (contenu.ref !== `refs/heads/${s.git_branche ?? 'main'}`) return { ok: true, ignore: tr('git.other_branch') };
      recupererPuisPublier(s.id, s.proprietaire_id, null, !!s.git_auto).catch((e) => req.log.warn({ err: e, site: s.id }, 'webhook git'));
      return reply.code(202).send({ ok: true, publication: !!s.git_auto });
    });
  });
}
