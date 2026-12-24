import { tr } from './langue.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from './db.js';
import { estAdmin, type Utilisateur } from './auth.js';
import { chargerSite, type Site } from './publication.js';

export type Acces = 'admin' | 'proprietaire' | 'collaborateur';
export const TOUS: Acces[] = ['admin', 'proprietaire', 'collaborateur'];

// Le site demandé, si la personne connectée y a droit : administrateur, propriétaire de l'espace ou collaborateur DE CE SITE (018.1).
// Un site auquel elle n'a pas droit répond « introuvable », comme s'il n'existait pas.
export async function siteAutorise(req: FastifyRequest, reply: FastifyReply, permis: Acces[]): Promise<{ s: Site; a: Acces } | null> {
  const u = req.utilisateur as Utilisateur;
  const s = await chargerSite((req.params as { id: number }).id);
  let a: Acces | null = null;
  if (s) {
    if (estAdmin(u)) a = 'admin';
    else if (s.proprietaire_id === u.id) a = 'proprietaire';
    else {
      const [m] = await db.query('SELECT 1 FROM site_membres WHERE site_id = ? AND utilisateur_id = ?', [s.id, u.id]);
      if ((m as unknown[]).length) a = 'collaborateur';
    }
  }
  if (!s || !a) { reply.code(404).send({ erreur: tr('access.site_not_found') }); return null; }
  if (!permis.includes(a)) { reply.code(403).send({ erreur: tr('access.action_not_allowed') }); return null; }
  return { s, a };
}
