// Disque d'un espace (livraison 017) : fichiers de l'explorateur (mesurés sur Core) + ce que ses sites occupent sur
// Runtime (mesuré par l'agent toutes les 5 minutes et après chaque tâche qui change la place : volumes, bases, images
// construites, fichiers écrits dans les conteneurs).
// À 80 % : alerte. À 100 % : envois et publications refusés ; les sites restent en ligne. Restent permis : supprimer,
// revenir à une version précédente, appliquer la configuration (c'est par là qu'on libère de la place).
import { nombre, tr } from './langue.js';
import { db } from './db.js';
import { statfs } from 'node:fs/promises';
import { config } from './config.js';
import { ErreurFichier, tailleSite } from './fichiers.js';

export const GO = 1024 ** 3;
export const SEUIL_ALERTE = 0.8;

export interface DisqueSite { id: number; nom: string; fichiers: number; volumes: number; bdd: number; images: number; conteneurs: number; total: number; mesure_le: Date | null }
// limite_octets : Infinity = pas de limite (null une fois en JSON).
export interface Disque { octets: number; limite_octets: number; niveau: 'normal' | 'alerte' | 'plein'; sites: DisqueSite[] }

export async function disqueEspace(espaceId: number, disqueGo: number): Promise<Disque> {
  const [l] = await db.query(
    `SELECT s.id, s.nom, u.volumes, u.bdd, u.images, u.conteneurs, u.mesure_le
       FROM sites s LEFT JOIN site_usage u ON u.site_id = s.id WHERE s.espace_id = ? ORDER BY s.nom`, [espaceId]);
  const sites: DisqueSite[] = [];
  for (const x of l as { id: number; nom: string; volumes: number | null; bdd: number | null; images: number | null; conteneurs: number | null; mesure_le: Date | null }[]) {
    const p = { fichiers: await tailleSite(x.id), volumes: Number(x.volumes ?? 0), bdd: Number(x.bdd ?? 0), images: Number(x.images ?? 0), conteneurs: Number(x.conteneurs ?? 0) };
    sites.push({ id: x.id, nom: x.nom, ...p, total: p.fichiers + p.volumes + p.bdd + p.images + p.conteneurs, mesure_le: x.mesure_le });
  }
  const octets = sites.reduce((t, s) => t + s.total, 0);
  const limite = disqueGo > 0 ? disqueGo * GO : Infinity;
  return { octets, limite_octets: limite, niveau: octets >= limite ? 'plein' : octets >= SEUIL_ALERTE * limite ? 'alerte' : 'normal', sites };
}

const go = (n: number) => nombre(n / GO);

// Place utilisable sur le disque de Core, en gardant 1 Go : s'applique à tous, même sans limite d'espace.
export async function placeCore(): Promise<number> {
  const f = await statfs(config.dossierFichiers);
  return Math.max(0, f.bavail * f.bsize - GO);
}
export const PLEIN_CORE = tr('space.the_servers_disk_is_almost_full_tell');

// Avant un ajout de fichiers ou un import : la place doit suffire.
export async function verifierPlace(s: { espace_id: number; disque_go: number }, ajout: number, libere = 0): Promise<Disque> {
  const d = await disqueEspace(s.espace_id, s.disque_go);
  if (ajout > libere && ajout > (await placeCore())) throw new ErreurFichier(507, PLEIN_CORE);
  if (ajout > libere && d.octets - libere + ajout > d.limite_octets) {
    throw new ErreurFichier(413, tr('space.not_enough_disk_space_x_gb_used', go(d.octets), s.disque_go));
  }
  return d;
}

// Avant une publication : refusée si le disque de l'espace est plein.
export async function verifierPublication(s: { espace_id: number; disque_go: number }): Promise<void> {
  const d = await disqueEspace(s.espace_id, s.disque_go);
  if (d.niveau === 'plein') {
    throw new ErreurFichier(413, tr('space.the_spaces_disk_is_full_x_gb', go(d.octets), s.disque_go));
  }
}

// Taille actuelle d'un volume de données d'un site (dernière mesure).
export async function tailleVolume(siteId: number, nom: string): Promise<number> {
  const [l] = await db.query('SELECT detail_json FROM site_usage WHERE site_id = ?', [siteId]);
  try { return Number((JSON.parse((l as { detail_json: string | null }[])[0]?.detail_json ?? '{}') as { volumes?: Record<string, number> }).volumes?.[nom] ?? 0); }
  catch { return 0; }
}

export interface MesureSite { nom: string; volumes?: Record<string, number>; images?: number; conteneurs?: number }

// Mesures de l'agent. « bases » absent = base injoignable : la dernière taille connue est gardée.
export async function enregistrerMesures(sites: MesureSite[], bases?: { nom: string; octets: number }[]): Promise<void> {
  const vus = new Map(sites.map((x) => [x.nom, x]));
  const parBase = bases ? new Map(bases.map((x) => [x.nom, x.octets])) : null;
  const [l] = await db.query(
    `SELECT s.id, s.nom, b.nom AS base, u.bdd,
            EXISTS (SELECT 1 FROM taches t WHERE t.site_nom = s.nom AND t.statut IN ('en_attente','prise')) AS occupe
       FROM sites s LEFT JOIN site_bases b ON b.site_id = s.id LEFT JOIN site_usage u ON u.site_id = s.id
      WHERE s.type IS NOT NULL OR b.site_id IS NOT NULL OR u.site_id IS NOT NULL`);
  for (const s of l as { id: number; nom: string; base: string | null; bdd: number | null; occupe: number }[]) {
    const m = vus.get(s.nom);
    if (!m && s.occupe) continue; // renommage ou mise en ligne en cours : mesure suivante
    const volumes = m?.volumes ?? {};
    const bdd = !s.base ? 0 : parBase ? parBase.get(s.base) ?? 0 : Number(s.bdd ?? 0);
    await db.query(
      `INSERT INTO site_usage (site_id, volumes, bdd, images, conteneurs, detail_json, mesure_le) VALUES (?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE volumes = VALUES(volumes), bdd = VALUES(bdd), images = VALUES(images), conteneurs = VALUES(conteneurs),
         detail_json = VALUES(detail_json), mesure_le = VALUES(mesure_le)`,
      [s.id, Object.values(volumes).reduce((t, x) => t + x, 0), bdd, m?.images ?? 0, m?.conteneurs ?? 0, JSON.stringify({ volumes })]);
  }
}
