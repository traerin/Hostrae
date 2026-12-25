// Sauvegardes d'un site (livraison 018). Tout membre de l'espace peut voir et créer ; restaurer et supprimer : propriétaire
// ou administrateur.
import { tr } from '../langue.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { connecte, roles } from '../auth.js';
import { siteAutorise, TOUS } from '../acces.js';
import { ErreurFichier } from '../fichiers.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { journaliser } from '../journal.js';
import { contenu, conserver, creer, lire, occupee, placeLibre, reglages, restaurer, supprimer, type Sauvegarde } from '../sauvegardes.js';

const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const paramsSauvegarde = { type: 'object', required: ['id', 'sauvegarde'], properties: { id: { type: 'integer', minimum: 1 }, sauvegarde: { type: 'integer', minimum: 1 } } } as const;
const ADMINS = roles('super_admin', 'admin');

async function avecErreurs(reply: FastifyReply, fn: () => Promise<unknown>) {
  try { return await fn(); }
  catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
}

export default async function routesSauvegardes(app: FastifyInstance) {
  app.get('/api/sites/:id/backups', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const [l] = await db.query('SELECT b.*, u.nom AS auteur FROM sauvegardes b LEFT JOIN utilisateurs u ON u.id = b.cree_par WHERE b.site_id = ? ORDER BY b.id DESC', [ok.s.id]);
    const liste = l as (Sauvegarde & { auteur: string | null })[];
    return {
      heure: (await reglages()).heure, gere: ok.a !== 'collaborateur', actif: ok.s.espace_statut === 'actif',
      en_cours: liste.some((b) => b.statut === 'en_cours' || b.restauration === 'en_cours'),
      sauvegardes: liste.map((b) => ({
        id: b.id, genre: b.genre, statut: b.statut, message: b.message, version: b.version, contenu: contenu(b), taille: Number(b.taille), pause_ms: b.pause_ms,
        auteur: b.auteur, cree_le: b.cree_le, restauration: b.restauration, restauration_message: b.restauration_message, restauree_le: b.restauree_le
      }))
    };
  });

  app.post('/api/sites/:id/backups', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return avecErreurs(reply, async () => {
      const { id } = await creer(ok.s.id, 'manuelle', req.utilisateur!.id);
      await journaliser(req.utilisateur!.id, 'site_sauvegarde', ok.s.nom, null, req.ip);
      return reply.code(202).send({ id });
    });
  });

  app.post('/api/sites/:id/backups/:sauvegarde/restore', { preHandler: connecte, schema: { params: paramsSauvegarde } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    return avecErreurs(reply, async () => {
      await restaurer(ok.s.id, (req.params as { sauvegarde: number }).sauvegarde, req.utilisateur!.id, req.ip);
      return reply.code(202).send({ ok: true });
    });
  });

  app.delete('/api/sites/:id/backups/:sauvegarde', { preHandler: connecte, schema: { params: paramsSauvegarde } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const b = await lire((req.params as { sauvegarde: number }).sauvegarde);
    if (!b || b.site_id !== ok.s.id) return reply.code(404).send({ erreur: tr('backup.backup_not_found') });
    if (await occupee(b.id)) return reply.code(409).send({ erreur: tr('backup.this_backup_is_in_use') });
    await supprimer(b);
    await journaliser(req.utilisateur!.id, 'site_sauvegarde_supprimee', ok.s.nom, null, req.ip);
    return { ok: true };
  });

  app.get('/api/admin/backups', { preHandler: ADMINS }, async () => {
    const r = await reglages();
    const [t] = await db.query("SELECT COUNT(*) AS n, COALESCE(SUM(taille), 0) AS octets FROM sauvegardes WHERE statut IN ('prete','incomplete')");
    // Sites dont la sauvegarde la plus récente a échoué.
    const [e] = await db.query(
      `SELECT s.id, s.nom, p.nom AS proprietaire, b.message, b.cree_le FROM sauvegardes b JOIN sites s ON s.id = b.site_id
         JOIN espaces e ON e.id = s.espace_id JOIN utilisateurs p ON p.id = e.proprietaire_id
        WHERE b.id = (SELECT MAX(x.id) FROM sauvegardes x WHERE x.site_id = b.site_id) AND b.statut = 'echec' ORDER BY b.cree_le DESC`);
    const x = (t as { n: number; octets: number }[])[0];
    return { heure: r.heure, fuseau: config.fuseau, max_go: r.max_go, derniere_nuit: r.derniere || null, nombre: Number(x.n), octets: Number(x.octets), libre_octets: await placeLibre(), echecs: e };
  });
  app.patch('/api/admin/backups', {
    preHandler: ADMINS,
    schema: { body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { heure: { type: 'integer', minimum: 0, maximum: 23 }, max_go: { type: 'integer', minimum: 1, maximum: 500 } } } }
  }, async (req) => {
    const b = req.body as Record<string, number>;
    for (const [k, v] of Object.entries(b)) await db.query('UPDATE reglages SET valeur = ? WHERE cle = ?', [String(v), `sauvegardes.${k}`]);
    if (b.max_go) await conserver(0);
    await journaliser(req.utilisateur!.id, 'reglages_modifies', 'sauvegardes', JSON.stringify(b), req.ip);
    return { ok: true };
  });
}
