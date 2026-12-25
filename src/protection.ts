// Limite de requêtes par visiteur (livraison 022). Core tient les valeurs ; l'agent les reçoit en réponse à son état, les écrit
// dans le fichier que Traefik relit tout seul, et renvoie le nombre de requêtes refusées.
import { config } from './config.js';
import { db } from './db.js';
import { domainesPourAgent } from './domaines.js';

export const REQUETES_MAX = 10000;
export interface Refus { nom: string; nombre: number; adresse?: string; adresse_nombre?: number }

let enPlace: boolean | null = null; // null : agent pas encore entendu, ou d'avant la 022
export const noterProtection = (x: boolean | undefined): void => { enPlace = x ?? null; };
export const protectionEnPlace = (): boolean | null => enPlace;

export async function limiteGenerale(): Promise<number> {
  const [l] = await db.query("SELECT valeur FROM reglages WHERE cle = 'protection.requetes'");
  return Number((l as { valeur: string }[])[0]?.valeur ?? 50);
}

// Ce que l'agent doit appliquer : 0 (aucune limite) n'est pas envoyé.
export async function limitesPourAgent(): Promise<{ domaine: string; limites: Record<string, number>; domaines: Record<string, { noms: string[]; principal?: string }> }> {
  const g = await limiteGenerale();
  const [l] = await db.query('SELECT nom, COALESCE(limite_requetes, ?) AS n FROM sites WHERE deploiement_actif IS NOT NULL', [g]);
  return { domaine: config.domaineSites, domaines: await domainesPourAgent(), limites: Object.fromEntries((l as { nom: string; n: number }[]).map((x) => [x.nom, Number(x.n)] as const).filter(([, n]) => n > 0)) };
}

export async function enregistrerRefus(refus: Refus[]): Promise<void> {
  for (const r of refus) {
    await db.query(
      `INSERT INTO refus_sites (site_id, le, nombre, adresse, adresse_nombre) SELECT id, FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP() / 60) * 60), ?, ?, ? FROM sites WHERE nom = ?
       ON DUPLICATE KEY UPDATE nombre = refus_sites.nombre + VALUES(nombre),
         adresse = IF(VALUES(adresse_nombre) > refus_sites.adresse_nombre, VALUES(adresse), refus_sites.adresse),
         adresse_nombre = GREATEST(refus_sites.adresse_nombre, VALUES(adresse_nombre))`,
      [r.nombre, r.adresse ?? null, r.adresse_nombre ?? 0, r.nom]);
  }
}

// Site submergé : au moins 100 requêtes refusées par minute, pendant 3 des 10 dernières minutes.
export async function sitesSubmerges(): Promise<{ id: number; nom: string; nombre: number; adresse: string | null }[]> {
  const [l] = await db.query(
    `SELECT s.id, s.nom, SUM(r.nombre) AS nombre,
            (SELECT x.adresse FROM refus_sites x WHERE x.site_id = s.id AND x.le > NOW() - INTERVAL 10 MINUTE ORDER BY x.adresse_nombre DESC LIMIT 1) AS adresse
       FROM refus_sites r JOIN sites s ON s.id = r.site_id WHERE r.le > NOW() - INTERVAL 10 MINUTE AND s.suspendu_le IS NULL
      GROUP BY s.id, s.nom HAVING SUM(r.nombre >= 100) >= 3`);
  return (l as { id: number; nom: string; nombre: string; adresse: string | null }[]).map((x) => ({ ...x, nombre: Number(x.nombre) }));
}

// Dernières 24 heures, pour la Supervision.
export async function refusRecents() {
  const [l] = await db.query(
    `SELECT s.id, s.nom, p.nom AS proprietaire, SUM(r.nombre) AS nombre, MAX(r.le) AS dernier,
            (SELECT x.adresse FROM refus_sites x WHERE x.site_id = s.id AND x.le > NOW() - INTERVAL 24 HOUR ORDER BY x.adresse_nombre DESC LIMIT 1) AS adresse
       FROM refus_sites r JOIN sites s ON s.id = r.site_id JOIN espaces e ON e.id = s.espace_id JOIN utilisateurs p ON p.id = e.proprietaire_id
      WHERE r.le > NOW() - INTERVAL 24 HOUR GROUP BY s.id, s.nom, p.nom ORDER BY nombre DESC LIMIT 50`);
  return (l as Record<string, unknown>[]).map((x) => ({ ...x, nombre: Number(x.nombre) }));
}

// Dernière adresse refusée sur un site : c'est celle que Traefik voit. Celle d'un intermédiaire = mauvais réglage du proxy.
export async function derniereAdresse(): Promise<string | null> {
  const [l] = await db.query('SELECT adresse FROM refus_sites WHERE adresse IS NOT NULL AND le > NOW() - INTERVAL 24 HOUR ORDER BY le DESC LIMIT 1');
  return (l as { adresse: string }[])[0]?.adresse ?? null;
}
