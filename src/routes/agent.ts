import { machineDeLAgent } from '../porte.js';
import { enregistrerVisites, noterComptage } from '../cartes.js';
import { tr } from '../langue.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { dossierTransferts, fichierTransfert } from '../dossiers.js';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { db } from '../db.js';
import { apercuDeTache, archiveApercu, finApercu, noterJournal, retirerInconnus } from '../apercu.js';
import { noterReglagesAgent, reglagesPourAgent, type ReglagesAgent } from '../installation.js';
import { noterAgentDomaines } from '../domaines.js';
import { enregistrerRefus, limitesPourAgent, noterProtection, type Refus } from '../protection.js';
import { config } from '../config.js';
import { dossierSauvegarde, finRestauration, LIBRE_MIN, PIECE, placeLibre, terminer } from '../sauvegardes.js';
import { enregistrerMesures, type MesureSite } from '../disque.js';
import { contactAgent, enregistrerActivite, type MesureActivite, type MesureRuntime } from '../supervision.js';
import { ErreurFichier } from '../fichiers.js';
import { recevoirOriginaux } from './dossiers.js';
import { variablesPourAgent, motDePasseBase, marquerModifiee } from '../configuration.js';

// API réservée à l'agent de Runtime : jeton partagé, et le Caddy public refuse /api/agent/ (voir docs/two-machines.md).
// Sans jeton valide, ces adresses répondent « introuvable », comme si elles n'existaient pas.
async function agentSeulement(req: FastifyRequest, reply: FastifyReply) {
  const attendu = Buffer.from(config.agentToken);
  const recu = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (!config.agentToken || attendu.length < 32 || recu.length !== attendu.length || !timingSafeEqual(recu, attendu)) {
    return reply.code(404).send({ erreur: tr('api.not_found') });
  }
}

type Tache = { id: number; type: string; site_nom: string; donnees: string };

export default async function routesAgent(app: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/agent/')) return agentSeulement(req, reply);
  });
  app.addHook('preHandler', async (req) => { if (req.url.startsWith('/api/agent/')) { machineDeLAgent(req); contactAgent(); } });

  // Au démarrage de l'agent : les tâches qu'il avait prises sans les finir sont remises en file.
  app.post('/api/agent/startup', async () => {
    const [r] = await db.query("UPDATE taches SET statut = 'en_attente', prise_le = NULL WHERE statut = 'prise'");
    return { remises: (r as { affectedRows: number }).affectedRows };
  });

  // La plus ancienne tâche en attente, marquée comme prise.
  app.post('/api/agent/tasks/next', async (_req, reply) => {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [l] = await conn.query("SELECT id, type, site_nom, donnees FROM taches WHERE statut = 'en_attente' ORDER BY id LIMIT 1 FOR UPDATE");
      const t = (l as Tache[])[0];
      if (!t) { await conn.commit(); return reply.code(204).send(); }
      await conn.query("UPDATE taches SET statut = 'prise', prise_le = NOW() WHERE id = ?", [t.id]);
      if (t.type === 'deployer') {
        const d = JSON.parse(t.donnees) as { deploiement_id?: number };
        if (d.deploiement_id) await conn.query("UPDATE deploiements SET statut = 'en_cours' WHERE id = ?", [d.deploiement_id]);
      }
      await conn.commit();
      return { id: t.id, type: t.type, site: t.site_nom, donnees: JSON.parse(t.donnees) };
    } catch (e) { await conn.rollback().catch(() => {}); throw e; } finally { conn.release(); }
  });

  app.post('/api/agent/tasks/:id/result', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } },
      body: {
        type: 'object', additionalProperties: false, required: ['ok'],
        properties: { ok: { type: 'boolean' }, message: { type: 'string', maxLength: 2000 }, sortie: { type: 'string', maxLength: 200000 }, port: { type: 'integer', minimum: 1, maximum: 65535 } }
      }
    }
  }, async (req, reply) => {
    const { id } = req.params as { id: number };
    const { ok, message, sortie, port } = req.body as { ok: boolean; message?: string; sortie?: string; port?: number };
    const [l] = await db.query('SELECT id, type, site_nom, donnees FROM taches WHERE id = ?', [id]);
    const t = (l as Tache[])[0];
    if (!t) return reply.code(404).send({ erreur: tr('runtime.task_not_found') });
    await db.query('UPDATE taches SET statut = ?, resultat = ?, fini_le = NOW() WHERE id = ?', [ok ? 'terminee' : 'echec', sortie ?? message ?? null, id]);
    const d = JSON.parse(t.donnees) as { deploiement_id?: number };
    if (t.type === 'deployer' && d.deploiement_id) {
      await db.query('UPDATE deploiements SET statut = ?, message = ?, fini_le = NOW() WHERE id = ?', [ok ? 'reussi' : 'echec', message ?? null, d.deploiement_id]);
      if (sortie) await db.query("UPDATE deploiements SET journal = RIGHT(CONCAT(COALESCE(journal, ''), ?), 1000000) WHERE id = ?", [tr('runtime.starting_the_site_x', sortie), d.deploiement_id]);
      if (ok && port) await db.query('UPDATE deploiements SET port = ?, port_detecte = 1 WHERE id = ? AND port IS NULL', [port, d.deploiement_id]);
      if (ok) {
        await db.query(
          `UPDATE sites s JOIN deploiements d ON d.id = ? SET s.statut = 'en_ligne', s.deploiement_actif = d.id, s.type = d.type,
                  s.image = d.image, s.port = d.port, s.etat_detail = NULL, s.etat_le = NOW() WHERE s.nom = ?`, [d.deploiement_id, t.site_nom]);
      } else {
        // Échec : l'ancienne version, s'il y en a une, reste en ligne ; le message explique l'échec.
        await db.query(
          "UPDATE sites SET statut = IF(deploiement_actif IS NULL, 'erreur', 'en_ligne'), etat_detail = ?, etat_le = NOW() WHERE nom = ?",
          [tr('runtime.last_deployment_failed_x', message ?? tr('git.unknown_error')).slice(0, 1900), t.site_nom]);
      }
    }
    if (t.type === 'bdd_creer' || t.type === 'bdd_mdp') {
      const [ls] = await db.query('SELECT id FROM sites WHERE nom = ?', [t.site_nom]);
      const siteId = (ls as { id: number }[])[0]?.id;
      if (siteId) {
        const echec = t.type === 'bdd_creer' ? tr('runtime.creation_failed_x', message ?? tr('git.unknown_error')) : tr('runtime.password_not_changed_x', message ?? tr('git.unknown_error'));
        await db.query('UPDATE site_bases SET statut = ?, message = ? WHERE site_id = ?', [ok ? 'prete' : 'erreur', ok ? null : echec.slice(0, 1900), siteId]);
        if (ok) await marquerModifiee(siteId);
      }
    }
    if (t.type === 'apercu') await finApercu(id, ok, message ?? null, sortie);
    if (t.type === 'donnees_import') await rm(fichierTransfert(id), { force: true }); // archive importée (ou refusée) : plus utile
    if (t.type === 'donnees_export' && !ok) await rm(fichierTransfert(id), { force: true });
    if (t.type === 'sauvegarder' || t.type === 'restaurer') {
      const sid = Number((JSON.parse(t.donnees) as { sauvegarde_id: number }).sauvegarde_id);
      if (t.type === 'sauvegarder') {
        let mesures; try { mesures = JSON.parse(sortie ?? ''); } catch { mesures = undefined; }
        await terminer(sid, ok, message ?? null, ok ? mesures : undefined);
      } else await finRestauration(sid, ok, message ?? null);
    }
    if (ok && t.type === 'arreter') await db.query("UPDATE sites SET statut = 'arrete', etat_le = NOW() WHERE nom = ?", [t.site_nom]);
    if (ok && t.type === 'demarrer') await db.query("UPDATE sites SET statut = 'en_ligne', etat_le = NOW() WHERE nom = ?", [t.site_nom]);
    return { ok: true };
  });

  // Secrets d'une tâche en cours (jamais stockés dans « taches ») : variables du site pour une mise en ligne,
  // mot de passe de la base pour sa création ou son changement de mot de passe.
  // Fichiers d'un aperçu (livraison 028).
  app.get('/api/agent/tasks/:id/preview', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const siteId = await apercuDeTache((req.params as { id: number }).id);
    if (!siteId || !existsSync(archiveApercu(siteId))) return reply.code(404).send({ erreur: tr('runtime.archive_not_found') });
    return reply.type('application/zip').send(createReadStream(archiveApercu(siteId)));
  });

  app.get('/api/agent/tasks/:id/secrets', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const apercu = await apercuDeTache((req.params as { id: number }).id);
    if (apercu) return reply.header('Cache-Control', 'no-store').send(await variablesPourAgent(apercu));
    const [l] = await db.query(
      "SELECT t.type, s.id AS site_id FROM taches t JOIN sites s ON s.nom = t.site_nom WHERE t.id = ? AND t.statut = 'prise' AND t.type IN ('deployer','bdd_creer','bdd_mdp','restaurer')",
      [(req.params as { id: number }).id]);
    const t = (l as { type: string; site_id: number }[])[0];
    if (!t) return reply.code(404).send({ erreur: tr('runtime.task_not_found') });
    reply.header('Cache-Control', 'no-store');
    if (t.type === 'deployer') return variablesPourAgent(t.site_id);
    return { mot_de_passe: await motDePasseBase(t.site_id) };
  });

  // Données d'un dossier lié : l'agent envoie l'export (.tar.gz) ou télécharge l'archive à importer.
  app.addContentTypeParser('application/gzip', (_req, corps, fait) => fait(null, corps));
  app.put('/api/agent/tasks/:id/file', {
    bodyLimit: 1024 ** 4,
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const id = (req.params as { id: number }).id;
    const [l] = await db.query("SELECT donnees FROM taches WHERE id = ? AND type = 'donnees_export' AND statut = 'prise'", [id]);
    const t = (l as { donnees: string }[])[0];
    if (!t) return reply.code(404).send({ erreur: tr('runtime.task_not_found') });
    const max = Number((JSON.parse(t.donnees) as { max_octets?: number }).max_octets ?? 3 * 1024 ** 3);
    await mkdir(dossierTransferts(), { recursive: true });
    let recu = 0;
    const limite = new Transform({ transform(morceau, _e, suite) { recu += morceau.length; if (recu > max) suite(new Error('trop')); else suite(null, morceau); } });
    try {
      await pipeline(req.body as NodeJS.ReadableStream, limite, createWriteStream(fichierTransfert(id)));
    } catch {
      await rm(fichierTransfert(id), { force: true });
      return reply.code(413).send({ erreur: tr('runtime.export_too_large') });
    }
    await db.query('UPDATE transferts SET taille = ? WHERE tache_id = ?', [recu, id]);
    return { ok: true, octets: recu };
  });
  app.put('/api/agent/tasks/:id/originals', {
    bodyLimit: 1024 ** 3,
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const [l] = await db.query("SELECT site_nom, donnees FROM taches WHERE id = ? AND type = 'originaux' AND statut = 'prise'", [(req.params as { id: number }).id]);
    const t = (l as { site_nom: string; donnees: string }[])[0];
    if (!t) return reply.code(404).send({ erreur: tr('runtime.task_not_found') });
    const d = JSON.parse(t.donnees) as { dossier_id: number; auteur: number };
    try { return { fichiers: await recevoirOriginaux(t.site_nom, d.dossier_id, d.auteur, req.body as NodeJS.ReadableStream) }; }
    catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
  });
  app.get('/api/agent/tasks/:id/file', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const id = (req.params as { id: number }).id;
    const [l] = await db.query("SELECT 1 FROM taches WHERE id = ? AND type = 'donnees_import' AND statut = 'prise'", [id]);
    const st = await stat(fichierTransfert(id)).catch(() => null);
    if (!(l as unknown[]).length || !st) return reply.code(404).send({ erreur: tr('runtime.archive_not_found') });
    reply.header('Content-Length', st.size);
    return reply.type('application/gzip').send(createReadStream(fichierTransfert(id)));
  });

  // Pièces d'une sauvegarde : l'agent les envoie (sauvegarder) ou les relit (restaurer).
  const paramsPiece = { type: 'object', required: ['id', 'piece'], properties: { id: { type: 'integer', minimum: 1 }, piece: { type: 'string', maxLength: 80 } } } as const;
  const sauvegardeDe = async (tache: number, type: string): Promise<number | null> => {
    const [l] = await db.query("SELECT donnees FROM taches WHERE id = ? AND type = ? AND statut = 'prise'", [tache, type]);
    const t = (l as { donnees: string }[])[0];
    return t ? Number((JSON.parse(t.donnees) as { sauvegarde_id: number }).sauvegarde_id) : null;
  };
  app.put('/api/agent/tasks/:id/backup/:piece', { bodyLimit: 1024 ** 4, schema: { params: paramsPiece } }, async (req, reply) => {
    const { id, piece } = req.params as { id: number; piece: string };
    const sid = await sauvegardeDe(id, 'sauvegarder');
    if (!sid || !PIECE.test(piece)) return reply.code(404).send({ erreur: tr('api.not_found') });
    const cible = path.join(dossierSauvegarde(sid), piece);
    let recu = 0; let reste = (await placeLibre()) - LIBRE_MIN;
    const limite = new Transform({ transform(morceau, _e, suite) { recu += morceau.length; reste -= morceau.length; if (reste < 0) suite(new Error('place')); else suite(null, morceau); } });
    try { await pipeline(req.body as NodeJS.ReadableStream, limite, createWriteStream(cible, { mode: 0o600 })); }
    catch (e) {
      await rm(cible, { force: true });
      return reply.code((e as Error).message === 'place' ? 507 : 400).send({ erreur: (e as Error).message === 'place' ? tr('runtime.not_enough_room_left_on_core') : tr('runtime.upload_interrupted') });
    }
    return { ok: true, octets: recu };
  });
  app.get('/api/agent/tasks/:id/backup/:piece', { schema: { params: paramsPiece } }, async (req, reply) => {
    const { id, piece } = req.params as { id: number; piece: string };
    const sid = await sauvegardeDe(id, 'restaurer');
    const f = sid && PIECE.test(piece) ? path.join(dossierSauvegarde(sid), piece) : null;
    const st = f ? await stat(f).catch(() => null) : null;
    if (!f || !st) return reply.code(404).send({ erreur: tr('api.not_found') });
    reply.header('Content-Length', st.size);
    return reply.type('application/gzip').send(createReadStream(f));
  });

  // Journal de construction (installation, construction), envoyé par morceaux pendant qu'il s'écrit.
  app.post('/api/agent/tasks/:id/log', {
    schema: {
      params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } },
      body: { type: 'object', additionalProperties: false, required: ['texte'], properties: { texte: { type: 'string', maxLength: 200000 } } }
    }
  }, async (req, reply) => {
    const apercu = await apercuDeTache((req.params as { id: number }).id);
    if (apercu) { await noterJournal(apercu, (req.body as { texte: string }).texte); return { ok: true }; }
    const [l] = await db.query("SELECT donnees FROM taches WHERE id = ? AND type = 'deployer' AND statut = 'prise'", [(req.params as { id: number }).id]);
    const t = (l as { donnees: string }[])[0];
    if (!t) return reply.code(404).send({ erreur: tr('runtime.task_not_found') });
    const d = JSON.parse(t.donnees) as { deploiement_id?: number };
    // Le journal est limité à 1 Mo : au-delà, on garde la fin.
    await db.query("UPDATE deploiements SET journal = RIGHT(CONCAT(COALESCE(journal, ''), ?), 1000000) WHERE id = ?", [(req.body as { texte: string }).texte, d.deploiement_id]);
    return { ok: true };
  });

  // Archive d'un déploiement statique, téléchargée par l'agent.
  app.get('/api/agent/archives/:id', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const fichier = path.join(config.dossierArchives, `${(req.params as { id: number }).id}.zip`);
    if (!existsSync(fichier)) return reply.code(404).send({ erreur: tr('runtime.archive_not_found') });
    return reply.type('application/zip').send(createReadStream(fichier));
  });

  // État réel des conteneurs, envoyé régulièrement par l'agent.
  app.post('/api/agent/status', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['sites'],
        properties: {
          sites: {
            type: 'array', maxItems: 1000,
            items: { type: 'object', required: ['nom', 'enMarche'], properties: { nom: { type: 'string', maxLength: 40 }, enMarche: { type: 'boolean' }, repond: { type: 'boolean' }, detail: { type: 'string', maxLength: 255 } } }
          },
          protection: { type: 'boolean' }, comptage: { type: 'boolean' }, domaines: { type: 'boolean' },
          reglages: { type: 'object', additionalProperties: false, required: ['dockerfile', 'dns'], properties: { dockerfile: { type: 'boolean' }, dns: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 15 } } } },
          visites: { type: 'array', maxItems: 1000, items: { type: 'object', required: ['nom', 'nombre'], properties: { nom: { type: 'string', maxLength: 40 }, nombre: { type: 'integer', minimum: 1, maximum: 4000000 } } } },
          refus: {
            type: 'array', maxItems: 1000,
            items: { type: 'object', required: ['nom', 'nombre'], properties: { nom: { type: 'string', maxLength: 40 }, nombre: { type: 'integer', minimum: 1, maximum: 4000000 }, adresse: { type: 'string', maxLength: 45, pattern: '^[0-9a-fA-F:.]+$' }, adresse_nombre: { type: 'integer', minimum: 0, maximum: 4000000 } } }
          }
        }
      }
    }
  }, async (req) => {
    const { sites, protection, refus, comptage, visites, reglages } = req.body as { reglages?: ReglagesAgent; comptage?: boolean; visites?: { nom: string; nombre: number }[]; sites: { nom: string; enMarche: boolean; repond?: boolean; detail?: string }[]; protection?: boolean; refus?: Refus[] };
    noterAgentDomaines((req.body as { domaines?: boolean }).domaines); noterProtection(protection); noterComptage(comptage); noterReglagesAgent(reglages);
    if (visites?.length) await enregistrerVisites(visites);
    if (refus?.length) await enregistrerRefus(refus);
    await retirerInconnus(sites.map((s) => s.nom));
    const vus = new Map(sites.map((s) => [s.nom, s]));
    const [l] = await db.query("SELECT nom, statut FROM sites WHERE type IS NOT NULL AND deploiement_actif IS NOT NULL AND statut <> 'deploiement'");
    for (const s of l as { nom: string; statut: string }[]) {
      const c = vus.get(s.nom);
      // repond absent : l'agent n'a pas pu essayer, on ne change rien.
      if (c?.enMarche && c.repond === false) await db.query('UPDATE sites SET muet_depuis = COALESCE(muet_depuis, NOW()) WHERE nom = ?', [s.nom]);
      else if (!c?.enMarche || c.repond) await db.query('UPDATE sites SET muet_depuis = NULL WHERE nom = ? AND muet_depuis IS NOT NULL', [s.nom]);
      const nouveau = !c ? 'erreur' : c.enMarche ? 'en_ligne' : s.statut === 'arrete' ? 'arrete' : 'erreur';
      const detail = !c ? tr('runtime.container_missing_on_runtime') : c.enMarche ? null : (c.detail ?? tr('runtime.container_stopped'));
      if (nouveau !== s.statut) {
        await db.query('UPDATE sites SET statut = ?, etat_detail = ?, etat_le = NOW() WHERE nom = ?', [nouveau, detail, s.nom]);
      } else if (nouveau === 'erreur') {
        await db.query('UPDATE sites SET etat_detail = ?, etat_le = NOW() WHERE nom = ?', [detail, s.nom]);
      }
    }
    return { ok: true, ...(await limitesPourAgent()), reglages: reglagesPourAgent() };
  });

  // Mémoire, processeur et trafic de chaque site, état de Runtime (livraison 019) : toutes les minutes.
  const positif = { type: 'number', minimum: 0 } as const;
  app.post('/api/agent/activity', {
    bodyLimit: 1024 * 1024,
    schema: { body: { type: 'object', additionalProperties: false, required: ['sites', 'runtime'], properties: {
      sites: { type: 'array', maxItems: 1000, items: { type: 'object', additionalProperties: false, required: ['nom', 'memoire', 'cpu', 'trafic'], properties: { nom: { type: 'string', maxLength: 40 }, memoire: positif, cpu: positif, trafic: positif } } },
      runtime: { type: 'object', additionalProperties: false, required: ['memoire', 'memoire_totale', 'cpu', 'disque', 'disque_total'], properties: { memoire: positif, memoire_totale: positif, cpu: positif, disque: positif, disque_total: positif } } } } }
  }, async (req) => { const b = req.body as { sites: MesureActivite[]; runtime: MesureRuntime }; await enregistrerActivite(b.sites, b.runtime); return { ok: true }; });

  // Place occupée sur Runtime (livraison 017).
  const octets = { type: 'integer', minimum: 0 } as const;
  app.post('/api/agent/usage', {
    bodyLimit: 5 * 1024 * 1024,
    schema: { body: { type: 'object', additionalProperties: false, required: ['sites'], properties: {
      sites: { type: 'array', maxItems: 1000, items: { type: 'object', additionalProperties: false, required: ['nom'], properties: {
        nom: { type: 'string', maxLength: 40 }, volumes: { type: 'object', additionalProperties: octets }, images: octets, conteneurs: octets } } },
      bases: { type: 'array', maxItems: 1000, items: { type: 'object', additionalProperties: false, required: ['nom', 'octets'], properties: { nom: { type: 'string', maxLength: 64 }, octets } } }
    } } }
  }, async (req) => {
    const b = req.body as { sites: MesureSite[]; bases?: { nom: string; octets: number }[] };
    await enregistrerMesures(b.sites, b.bases);
    return { ok: true };
  });

  // Paquet de l'agent (dossier agent/ de cette version de Core) : Runtime se met à jour depuis Core.
  app.get('/api/agent/package', async (_req, reply) => {
    const tar = spawn('tar', ['-czf', '-', '-C', process.cwd(), 'agent']);
    return reply.type('application/gzip').send(tar.stdout);
  });
}
