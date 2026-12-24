import { db } from './db.js';

// Trace une action sensible (création, suppression, changement de rôle, connexion…).
export async function journaliser(
  acteurId: number | null,
  action: string,
  cible: string | null,
  details: string | null = null,
  ip: string | null = null
): Promise<void> {
  await db.query('INSERT INTO journal (acteur_id, action, cible, details, ip) VALUES (?, ?, ?, ?, ?)', [
    acteurId,
    action,
    cible,
    details?.slice(0, 1900) ?? null,
    ip
  ]);
}
