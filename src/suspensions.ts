// Suspensions d'un site ou d'un espace (livraison 014.1).
// Suspendre : un administrateur ou le super administrateur ; jamais un site ou un espace du super administrateur par un
// administrateur. Lever : le super administrateur toujours (y compris s'il s'est suspendu lui-même par erreur) ;
// un administrateur s'il a posé la suspension lui-même, ou si un autre administrateur l'a posée et qu'elle ne
// concerne pas ses propres sites ; jamais une suspension posée par le super administrateur.
import { tr } from './langue.js';
import type { Utilisateur } from './auth.js';
import { db } from './db.js';

export interface Suspension { suspendu_le: Date | null; suspendu_par: number | null; suspendu_role: string | null; suspension_motif: string | null }

export function peutSuspendre(acteur: Utilisateur, roleProprietaire: string): boolean {
  if (acteur.role === 'super_admin') return true;
  return acteur.role === 'admin' && roleProprietaire !== 'super_admin';
}

export function peutLever(acteur: Utilisateur, s: Suspension, proprietaireId: number): boolean {
  if (!s.suspendu_le) return false;
  if (acteur.role === 'super_admin') return true;
  if (acteur.role !== 'admin') return false;
  if (s.suspendu_par === acteur.id) return true;
  if (s.suspendu_role === 'super_admin') return false;
  return proprietaireId !== acteur.id;
}

// Ce que l'interface montre : qui, quand, pourquoi, et si la personne connectée peut lever.
export async function decrire(acteur: Utilisateur, s: Suspension, proprietaireId: number, roleProprietaire: string) {
  if (!s.suspendu_le) return { active: false, peut_suspendre: peutSuspendre(acteur, roleProprietaire) };
  let par: string | null = null;
  if (s.suspendu_par) {
    const [l] = await db.query('SELECT nom FROM utilisateurs WHERE id = ?', [s.suspendu_par]);
    par = (l as { nom: string }[])[0]?.nom ?? null;
  }
  return {
    active: true, le: s.suspendu_le, motif: s.suspension_motif,
    par: s.suspendu_role === 'super_admin' ? tr('suspension.x_super_administrator', par ?? tr('suspension.the_super_administrator')) : par ?? tr('suspension.an_administrator'),
    par_role: s.suspendu_role, peut_lever: peutLever(acteur, s, proprietaireId), peut_suspendre: false
  };
}
