// Cartes de « Mes sites » (livraison 024) : couleur et image du site (communes), contenu choisi par chaque personne, visites.
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';

export const COULEURS = ['orange', 'rose', 'bleu', 'jaune', 'vert', 'gris'];
export const CONTENUS = ['visites', 'image', 'ressources', 'activite', 'rien'];
export const dossierImages = () => path.join(config.dossierFichiers, '.cartes');
export const imageCarte = (siteId: number) => path.join(dossierImages(), `${siteId}.jpg`);

// Date du jour dans le fuseau de l'installation (AAAA-MM-JJ), décalée de n jours.
export function jourIci(n = 0): string {
  const [a, m, j] = new Intl.DateTimeFormat('en-CA', { timeZone: config.fuseau, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, j + n)).toISOString().slice(0, 10);
}

let comptees: boolean | null = null; // Traefik réglé pour compter ? null : agent pas encore entendu
export const noterComptage = (x: boolean | undefined): void => { comptees = x ?? null; };
export const visitesComptees = (): boolean | null => comptees;

export async function enregistrerVisites(visites: { nom: string; nombre: number }[]): Promise<void> {
  const jour = jourIci();
  for (const v of visites) {
    await db.query('INSERT INTO visites_sites (site_id, jour, nombre) SELECT id, ?, ? FROM sites WHERE nom = ? ON DUPLICATE KEY UPDATE nombre = visites_sites.nombre + VALUES(nombre)', [jour, v.nombre, v.nom]);
  }
}
export const menageVisites = () => db.query('DELETE FROM visites_sites WHERE jour < NOW() - INTERVAL 400 DAY');

// Visites des « jours » derniers jours, un nombre par jour, aujourd'hui en dernier.
export async function visitesDe(ids: number[], jours: number): Promise<Map<number, { jour: string; n: number }[]>> {
  const dates = Array.from({ length: jours }, (_, i) => jourIci(i - jours + 1));
  const m = new Map(ids.map((id) => [id, dates.map((jour) => ({ jour, n: 0 }))]));
  if (!ids.length) return m;
  const [l] = await db.query("SELECT site_id, DATE_FORMAT(jour, '%Y-%m-%d') AS jour, nombre FROM visites_sites WHERE site_id IN (?) AND jour >= ?", [ids, dates[0]]);
  for (const x of l as { site_id: number; jour: string; nombre: number }[]) { const j = m.get(x.site_id)?.find((y) => y.jour === x.jour); if (j) j.n = Number(x.nombre); }
  return m;
}

// Tout ce que montrent les cartes de ces sites, pour cette personne.
export async function cartesDe(utilisateurId: number, ids: number[]): Promise<Map<number, Record<string, unknown>>> {
  const r = new Map<number, Record<string, unknown>>();
  if (!ids.length) return r;
  const [l] = await db.query(
    `SELECT s.id, s.nom, s.couleur, UNIX_TIMESTAMP(s.image_carte) AS image, COALESCE(c.contenu, 'visites') AS contenu, s.suspendu_le IS NOT NULL AS suspendu, s.etat_detail,
            d.version, d.numero, d.fini_le AS version_le, n.version AS cours_version, n.numero AS cours_numero, n.statut AS cours_statut, u.nom AS cours_auteur,
            e.memoire_mo, e.processeur, e.disque_go, us.volumes + us.bdd + us.images + us.conteneurs AS disque
       FROM sites s JOIN espaces e ON e.id = s.espace_id LEFT JOIN cartes c ON c.site_id = s.id AND c.utilisateur_id = ?
       LEFT JOIN deploiements d ON d.id = s.deploiement_actif
       LEFT JOIN deploiements n ON n.id = (SELECT MAX(x.id) FROM deploiements x WHERE x.site_id = s.id) AND n.statut NOT IN ('reussi', 'echec')
       LEFT JOIN utilisateurs u ON u.id = n.cree_par LEFT JOIN site_usage us ON us.site_id = s.id WHERE s.id IN (?)`, [utilisateurId, ids]);
  const lignes = l as Record<string, unknown>[];
  const visites = await visitesDe(ids, 7);
  for (const x of lignes) {
    const id = Number(x.id); const contenu = String(x.contenu);
    const c: Record<string, unknown> = {
      couleur: x.couleur, image: x.image ? Number(x.image) : null, contenu, etat_detail: x.etat_detail, compte: visitesComptees(), suspendu: !!x.suspendu, visites: visites.get(id),
      version: x.numero ? { version: x.version, numero: x.numero, le: x.version_le } : null,
      en_cours: x.cours_statut ? { version: x.cours_version, numero: x.cours_numero, statut: x.cours_statut, auteur: x.cours_auteur } : null
    };
    if (contenu === 'ressources') {
      const [m] = await db.query('SELECT memoire, cpu FROM mesures_sites WHERE site_id = ? AND le > NOW() - INTERVAL 15 MINUTE ORDER BY le DESC LIMIT 1', [id]);
      const y = (m as { memoire: number; cpu: string }[])[0];
      c.ressources = { memoire: y ? Number(y.memoire) : null, cpu: y ? Number(y.cpu) : null, disque: x.disque === null ? null : Number(x.disque), memoire_mo: Number(x.memoire_mo), processeur: Number(x.processeur), disque_go: Number(x.disque_go) };
    }
    if (contenu === 'activite') {
      const [a] = await db.query('SELECT j.action, j.le, u.nom AS auteur FROM journal j LEFT JOIN utilisateurs u ON u.id = j.acteur_id WHERE j.cible = ? ORDER BY j.id DESC LIMIT 3', [`${x.nom}.${config.domaineSites}`]);
      c.activite = a;
    }
    r.set(id, c);
  }
  return r;
}

// Mémoire prise en ce moment par les sites d'un espace.
export async function memoireEspace(espaceId: number): Promise<number> {
  const [l] = await db.query(
    `SELECT COALESCE(SUM(m.memoire), 0) AS n FROM sites s JOIN mesures_sites m ON m.site_id = s.id AND m.le = (SELECT MAX(x.le) FROM mesures_sites x WHERE x.site_id = s.id AND x.le > NOW() - INTERVAL 15 MINUTE)
      WHERE s.espace_id = ? AND s.statut = 'en_ligne'`, [espaceId]);
  return Number((l as { n: number }[])[0].n);
}

// Vue d'ensemble de l'administration : tous les sites, et la dernière mesure de Runtime.
export async function tousLesSites() {
  const [l] = await db.query(
    `SELECT s.id, s.nom, s.statut, s.muet_depuis, s.couleur, s.suspendu_le IS NOT NULL OR e.statut = 'suspendu' AS suspendu, p.id AS proprietaire_id, p.nom AS proprietaire,
            (SELECT COALESCE(SUM(v.nombre), 0) FROM visites_sites v WHERE v.site_id = s.id AND v.jour >= ?) AS visites,
            (SELECT m.memoire FROM mesures_sites m WHERE m.site_id = s.id AND m.le > NOW() - INTERVAL 15 MINUTE ORDER BY m.le DESC LIMIT 1) AS memoire
       FROM sites s JOIN espaces e ON e.id = s.espace_id JOIN utilisateurs p ON p.id = e.proprietaire_id
      ORDER BY FIELD(s.statut, 'erreur', 'deploiement', 'en_ligne', 'arrete', 'reserve'), s.nom`, [jourIci(-6)]);
  const [r] = await db.query('SELECT memoire, memoire_totale, cpu, disque, disque_total FROM mesures_runtime WHERE le > NOW() - INTERVAL 15 MINUTE ORDER BY le DESC LIMIT 1');
  const x = (r as Record<string, unknown>[])[0];
  return {
    liste_sites: (l as Record<string, unknown>[]).map((s) => ({ ...s, suspendu: !!s.suspendu, visites: Number(s.visites), memoire: s.memoire === null ? null : Number(s.memoire) })),
    runtime: x ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Number(v)])) : null
  };
}
