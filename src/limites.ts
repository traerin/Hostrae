import { nombre, tr } from './langue.js';
// Limites d'un espace (livraison 018). 0 = pas de limite ; seul le super administrateur peut le choisir.
// Mémoire et processeur : l'agent traduit 0 en « toute la machine », moins une réserve pour Traefik, l'agent et MariaDB.
export const BORNES = {
  memoire_mo: { libelle: tr('monitoring.memory'), min: 64, max: 2048 }, processeur: { libelle: tr('monitoring.cpu'), min: 0.1, max: 2 },
  disque_go: { libelle: tr('admin.disk'), min: 1, max: 20 }, sites_max: { libelle: tr('share.sites'), min: 1, max: 20 }
} as const;
export type Limite = keyof typeof BORNES;
export const schemaLimites = {
  memoire_mo: { type: 'integer', minimum: 0, maximum: 2048 }, processeur: { type: 'number', minimum: 0, maximum: 2 },
  disque_go: { type: 'integer', minimum: 0, maximum: 20 }, sites_max: { type: 'integer', minimum: 0, maximum: 20 }
} as const;

// Contrôle les valeurs demandées. Un 0 déjà en place peut être renvoyé tel quel par un administrateur.
export function refusLimites(demande: Record<string, unknown>, actuel: Partial<Record<Limite, unknown>>, role: string): { code: number; erreur: string } | null {
  for (const [k, b] of Object.entries(BORNES)) {
    if (demande[k] === undefined) continue;
    const v = Number(demande[k]);
    if (v === 0) { if (role !== 'super_admin' && Number(actuel[k as Limite]) !== 0) return { code: 403, erreur: tr('space.x_only_the_super_administrator_can_set', b.libelle) }; }
    else if (v < b.min) return { code: 400, erreur: tr('space.x_x_at_least_or_0_no', b.libelle, nombre(b.min)) };
  }
  return null;
}
