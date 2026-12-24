import type { PoolConnection, Pool } from 'mysql2/promise';

// Crée l'espace d'un compte s'il n'en a pas (limites par défaut des réglages). Sans effet pour un collaborateur.
export async function creerEspaceSiBesoin(conn: PoolConnection | Pool, utilisateurId: number, role: string): Promise<void> {
  if (!['super_admin', 'admin', 'utilisateur'].includes(role)) return;
  await conn.query(
    `INSERT INTO espaces (proprietaire_id, statut, memoire_mo, processeur, disque_go, sites_max)
     SELECT ?, 'actif',
            (SELECT CAST(valeur AS UNSIGNED) FROM reglages WHERE cle = 'espace.memoire_mo'),
            (SELECT CAST(valeur AS DECIMAL(4,2)) FROM reglages WHERE cle = 'espace.processeur'),
            (SELECT CAST(valeur AS UNSIGNED) FROM reglages WHERE cle = 'espace.disque_go'),
            (SELECT CAST(valeur AS UNSIGNED) FROM reglages WHERE cle = 'espace.sites_max')
      FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM espaces WHERE proprietaire_id = ?)`,
    [utilisateurId, utilisateurId]
  );
}
