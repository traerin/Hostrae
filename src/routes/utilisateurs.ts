import { tr } from '../langue.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { publique, roles, type Utilisateur } from '../auth.js';
import { journaliser } from '../journal.js';
import { creerEspaceSiBesoin } from '../espaces.js';
import { supprimerSitesDeLEspace } from '../taches.js';
import { menage } from '../publication.js';

const ADMINS = roles('super_admin', 'admin');
const paramId = {
  type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } }
} as const;

async function charger(id: number): Promise<(Utilisateur & { cree_le: Date }) | undefined> {
  const [lignes] = await db.query('SELECT id, email, nom, role, actif, cree_le FROM utilisateurs WHERE id = ?', [id]);
  return (lignes as (Utilisateur & { cree_le: Date })[])[0];
}

export default async function routesUtilisateurs(app: FastifyInstance) {
  app.get('/api/users', { preHandler: ADMINS }, async () => {
    const [lignes] = await db.query(
      `SELECT u.id, u.email, u.nom, u.role, u.actif, u.cree_le, u.derniere_connexion, e.id AS espace_id,
              (SELECT COUNT(*) FROM sites s WHERE s.espace_id = e.id) AS nb_sites
         FROM utilisateurs u LEFT JOIN espaces e ON e.proprietaire_id = u.id ORDER BY u.id`);
    return { utilisateurs: (lignes as (Utilisateur & { cree_le: Date; espace_id: number | null; nb_sites: number })[])
      .map((u) => ({ ...publique(u), derniere_connexion: (u as { derniere_connexion?: Date }).derniere_connexion ?? null, espace_id: u.espace_id, nb_sites: Number(u.nb_sites) })) };
  });

  app.patch('/api/users/:id', {
    preHandler: ADMINS,
    schema: {
      params: paramId,
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: {
          nom: { type: 'string', minLength: 1, maxLength: 100 },
          role: { type: 'string', enum: ['admin', 'utilisateur', 'collaborateur'] },
          actif: { type: 'boolean' }
        }
      }
    }
  }, async (req, reply) => {
    const moi = req.utilisateur!;
    const { id } = req.params as { id: number };
    const modif = req.body as { nom?: string; role?: string; actif?: boolean };
    const cible = await charger(id);
    if (!cible) return reply.code(404).send({ erreur: tr('admin.user_not_found') });

    // Le compte du super administrateur n'est modifiable que par lui-même.
    if (cible.role === 'super_admin' && cible.id !== moi.id) {
      return reply.code(403).send({ erreur: tr('admin.only_the_super_administrator_can_change_thei_2') });
    }
    // Personne ne change son propre rôle ni ne se désactive (évite de perdre l'accès).
    if (cible.id === moi.id && (modif.role !== undefined || modif.actif !== undefined)) {
      return reply.code(403).send({ erreur: tr('admin.you_cant_change_your_own_role_or') });
    }

    const champs: string[] = [];
    const valeurs: unknown[] = [];
    if (modif.nom !== undefined) { champs.push('nom = ?'); valeurs.push(modif.nom.trim()); }
    if (modif.role !== undefined) { champs.push('role = ?'); valeurs.push(modif.role); }
    if (modif.actif !== undefined) { champs.push('actif = ?'); valeurs.push(modif.actif ? 1 : 0); }
    await db.query(`UPDATE utilisateurs SET ${champs.join(', ')} WHERE id = ?`, [...valeurs, id]);
    if (modif.role !== undefined) await creerEspaceSiBesoin(db, id, modif.role);
    if (modif.actif === false || modif.role !== undefined) {
      await db.query('DELETE FROM sessions WHERE utilisateur_id = ?', [id]);
    }
    await journaliser(moi.id, 'utilisateur_modifie', cible.email, JSON.stringify(modif), req.ip);
    return { utilisateur: publique((await charger(id))!) };
  });

  app.delete('/api/users/:id', { preHandler: ADMINS, schema: { params: paramId } }, async (req, reply) => {
    const moi = req.utilisateur!;
    const { id } = req.params as { id: number };
    const cible = await charger(id);
    if (!cible) return reply.code(404).send({ erreur: tr('admin.user_not_found') });
    if (cible.role === 'super_admin') return reply.code(403).send({ erreur: tr('admin.the_super_administrator_cant_be_deleted') });
    if (cible.id === moi.id) return reply.code(403).send({ erreur: tr('admin.you_cant_delete_your_own_account') });
    // Son espace (et ses sites, ses collaborateurs) disparaît avec le compte.
    const [esp] = await db.query('SELECT id FROM espaces WHERE proprietaire_id = ?', [id]);
    for (const e of esp as { id: number }[]) await supprimerSitesDeLEspace(e.id, moi.id);
    await db.query('DELETE FROM espaces WHERE proprietaire_id = ?', [id]);
    await db.query('DELETE FROM utilisateurs WHERE id = ?', [id]);
    await menage().catch(() => {});
    await journaliser(moi.id, 'utilisateur_supprime', cible.email, null, req.ip);
    return { ok: true };
  });

  app.post('/api/users/:id/sign-out', { preHandler: ADMINS, schema: { params: paramId } }, async (req, reply) => {
    const moi = req.utilisateur!;
    const { id } = req.params as { id: number };
    const cible = await charger(id);
    if (!cible) return reply.code(404).send({ erreur: tr('admin.user_not_found') });
    if (cible.role === 'super_admin' && cible.id !== moi.id) return reply.code(403).send({ erreur: tr('access.action_not_allowed') });
    await db.query('DELETE FROM sessions WHERE utilisateur_id = ?', [id]);
    await journaliser(moi.id, 'sessions_fermees', cible.email, null, req.ip);
    return { ok: true };
  });

  // Journal, filtrable par personne, par type d'action et par texte ; pages de 100 lignes (« avant » = id de la dernière vue).
  app.get('/api/audit-log', {
    preHandler: ADMINS,
    schema: {
      querystring: {
        type: 'object', additionalProperties: false,
        properties: { actor: { type: 'integer', minimum: 1 }, action: { type: 'string', maxLength: 60 }, q: { type: 'string', maxLength: 100 }, before: { type: 'integer', minimum: 1 } }
      }
    }
  }, async (req) => {
    const f = req.query as { actor?: number; action?: string; q?: string; before?: number };
    const cond: string[] = []; const val: unknown[] = [];
    if (f.actor) { cond.push('j.acteur_id = ?'); val.push(f.actor); }
    if (f.action) { cond.push('j.action = ?'); val.push(f.action); }
    if (f.q) { cond.push('(j.cible LIKE ? OR j.details LIKE ? OR j.ip LIKE ?)'); const q = `%${f.q.replace(/[%_\\]/g, '\\$&')}%`; val.push(q, q, q); }
    if (f.before) { cond.push('j.id < ?'); val.push(f.before); }
    const [lignes] = await db.query(
      `SELECT j.id, j.le, j.action, j.cible, j.details, j.ip, j.acteur_id, u.nom AS acteur_nom, u.email AS acteur
         FROM journal j LEFT JOIN utilisateurs u ON u.id = j.acteur_id
        ${cond.length ? `WHERE ${cond.join(' AND ')}` : ''} ORDER BY j.id DESC LIMIT 101`, val);
    const l = lignes as { id: number }[];
    const [actions] = await db.query('SELECT DISTINCT action FROM journal ORDER BY action');
    const [acteurs] = await db.query('SELECT DISTINCT u.id, u.nom, u.email FROM journal j JOIN utilisateurs u ON u.id = j.acteur_id ORDER BY u.nom');
    return { journal: l.slice(0, 100), suite: l.length > 100 ? l[99].id : null,
      actions: (actions as { action: string }[]).map((a) => a.action), acteurs };
  });
}
