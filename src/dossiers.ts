// Dossiers liés d'un site Docker (livraison 014).
// - configuration : fichiers modifiés dans l'explorateur (un sous-dossier du même nom), publiés avec la version et
//   montés en lecture seule pour le site (ex. /etc/nginx/conf.d, /usr/share/nginx/html) ;
// - données : volume gardé sur Runtime entre les mises en ligne, écrit par l'application (ex. /data) ; on peut
//   l'exporter (.tar.gz) ou remplacer son contenu par une archive.
import { tr } from './langue.js';
import { mkdir, rm, readdir, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { db } from './db.js';
import { config } from './config.js';
import { ErreurFichier, racineSite } from './fichiers.js';
import { chargerSite } from './publication.js';
import { ajouterTache } from './taches.js';
import { journaliser } from './journal.js';
import { marquerModifiee } from './configuration.js';

export const MAX_DOSSIERS = 10;
const FORMAT_CHEMIN = /^\/[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/;
const FORMAT_NOM = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$|^[a-z0-9]$/;
// Noms de volumes Compose : « _ » permis en plus (db_data).
export const FORMAT_VOLUME = /^[a-z0-9][a-z0-9_-]{0,38}[a-z0-9]$|^[a-z0-9]$/;
// Dossiers système de l'image : on peut lier un sous-dossier (/etc/nginx/conf.d), jamais le dossier entier.
const INTERDITS_EXACTS = new Set(['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc', '/etc/hosts', '/etc/resolv.conf', '/root', '/run', '/sbin', '/sys', '/usr', '/var', '/tmp', '/home', '/opt', '/srv', '/mnt', '/media']);
const INTERDITS_DESSOUS = ['/proc', '/sys', '/dev', '/run'];

export interface Dossier { id: number; site_id: number; nom: string; chemin: string; type: 'configuration' | 'donnees'; cree_le: Date }

export const dossierTransferts = () => path.join(config.dossierArchives, 'transferts');
export const fichierTransfert = (tacheId: number) => path.join(dossierTransferts(), `${Number(tacheId)}.tar.gz`);
export const nomVolume = (site: string, nom: string) => `hostrae-d-${site}-${nom}`;

export function validerChemin(c: unknown): string {
  if (typeof c !== 'string') throw new ErreurFichier(400, tr('runtime.invalid_path'));
  const chemin = c.trim().replace(/\/+$/, '');
  if (!FORMAT_CHEMIN.test(chemin) || chemin.length > 255 || chemin.split('/').some((x) => x === '.' || x === '..')) {
    throw new ErreurFichier(400, tr('folders.invalid_path_an_absolute_path_in_the'));
  }
  if (INTERDITS_EXACTS.has(chemin) || INTERDITS_DESSOUS.some((x) => chemin.startsWith(`${x}/`))) {
    throw new ErreurFichier(400, tr('folders.x_is_a_system_folder_choose_one', chemin));
  }
  return chemin;
}

export function nomParDefaut(chemin: string): string {
  const morceaux = chemin.split('/').filter(Boolean).slice(-2).join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (morceaux || 'dossier').slice(0, 40).replace(/-+$/, '');
}

export async function lister(siteId: number): Promise<Dossier[]> {
  const [l] = await db.query('SELECT * FROM site_dossiers WHERE site_id = ? ORDER BY type, chemin', [siteId]);
  return l as Dossier[];
}

export async function ajouter(siteId: number, b: { chemin: unknown; type: unknown; nom?: unknown }, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
  if (s.source !== 'image') throw new ErreurFichier(409, tr('folders.kept_folders_are_for_sites_published_from'));
  if (b.type !== 'configuration' && b.type !== 'donnees') throw new ErreurFichier(400, tr('folders.invalid_folder_type'));
  const chemin = validerChemin(b.chemin);
  const existants = await lister(siteId);
  if (existants.length >= MAX_DOSSIERS) throw new ErreurFichier(409, tr('folders.x_kept_folders_per_site_at_most', MAX_DOSSIERS));
  for (const d of existants) {
    if (d.chemin === chemin) throw new ErreurFichier(409, tr('folders.x_is_already_used', chemin));
    if (chemin.startsWith(`${d.chemin}/`) || d.chemin.startsWith(`${chemin}/`)) throw new ErreurFichier(409, tr('folders.x_and_x_overlap_a_kept_folder', chemin, d.chemin));
  }
  let nom = typeof b.nom === 'string' && b.nom.trim() ? b.nom.trim().toLowerCase() : nomParDefaut(chemin);
  if (!FORMAT_NOM.test(nom)) throw new ErreurFichier(400, tr('folders.invalid_name_lowercase_letters_digits_and_hy'));
  if (!b.nom) { const base = nom; let i = 2; while (existants.some((d) => d.nom === nom)) nom = `${base.slice(0, 36)}-${i++}`; }
  if (existants.some((d) => d.nom === nom)) throw new ErreurFichier(409, tr('folders.the_name_x_is_already_used', nom));
  await db.query('INSERT INTO site_dossiers (site_id, nom, chemin, type) VALUES (?, ?, ?, ?)', [siteId, nom, chemin, b.type]);
  if (b.type === 'configuration') await mkdir(path.join(racineSite(siteId), nom), { recursive: true });
  await marquerModifiee(siteId);
  await journaliser(auteur, 'site_dossiers', s.nom, tr('folders.x_added_x_x', b.type, chemin, nom), ip);
  return { nom, chemin, type: b.type };
}

// Retirer un dossier de configuration garde ses fichiers dans l'explorateur ; retirer un dossier de données efface
// son volume sur Runtime (après confirmation dans l'interface).
export async function retirer(siteId: number, id: number, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  const [l] = await db.query('SELECT * FROM site_dossiers WHERE id = ? AND site_id = ?', [id, siteId]);
  const d = (l as Dossier[])[0];
  if (!s || !d) throw new ErreurFichier(404, tr('folders.folder_not_found'));
  await db.query('DELETE FROM site_dossiers WHERE id = ?', [id]);
  if (d.type === 'donnees') await ajouterTache('donnees_supprimer', s.nom, { espace_id: s.espace_id, dossier: d.nom, volume: nomVolume(s.nom, d.nom) }, auteur);
  await marquerModifiee(siteId);
  await journaliser(auteur, 'site_dossiers', s.nom, tr('folders.x_removed_x_x', d.type, d.chemin, d.nom), ip);
}

async function dossierDonnees(siteId: number, id: number): Promise<{ s: NonNullable<Awaited<ReturnType<typeof chargerSite>>>; d: Dossier }> {
  const s = await chargerSite(siteId);
  const [l] = await db.query("SELECT * FROM site_dossiers WHERE id = ? AND site_id = ? AND type = 'donnees'", [id, siteId]);
  const d = (l as Dossier[])[0];
  if (!s || !d) throw new ErreurFichier(404, tr('folders.data_folder_not_found'));
  return { s, d };
}

async function transfertEnCours(siteId: number, dossier: string) {
  const [l] = await db.query(
    "SELECT 1 FROM transferts x JOIN taches t ON t.id = x.tache_id WHERE x.site_id = ? AND x.dossier = ? AND t.statut IN ('en_attente','prise')", [siteId, dossier]);
  if ((l as unknown[]).length) throw new ErreurFichier(409, tr('folders.an_export_or_import_of_this_folder'));
}

export async function exporter(siteId: number, id: number, auteur: number, ip: string | null): Promise<number> {
  const { s, d } = await dossierDonnees(siteId, id);
  await transfertEnCours(siteId, d.nom);
  const tache = await ajouterTache('donnees_export', s.nom, { espace_id: s.espace_id, dossier: d.nom, volume: nomVolume(s.nom, d.nom) }, auteur);
  await db.query("INSERT INTO transferts (tache_id, site_id, dossier, sens, cree_par) VALUES (?, ?, ?, 'export', ?)", [tache, siteId, d.nom, auteur]);
  await journaliser(auteur, 'site_dossiers', s.nom, tr('folders.export_of_x', d.chemin), ip);
  return tache;
}

// L'archive (déjà convertie en .tar.gz) est dans le dossier des transferts sous le numéro de la tâche.
export async function preparerImport(siteId: number, id: number): Promise<{ s: NonNullable<Awaited<ReturnType<typeof chargerSite>>>; d: Dossier }> {
  const r = await dossierDonnees(siteId, id);
  if (r.s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
  await transfertEnCours(siteId, r.d.nom);
  return r;
}
export async function lancerImport(s: { id: number; nom: string; espace_id: number }, d: Dossier, temp: string, taille: number, auteur: number, ip: string | null, sansDroits = false, ajouter = false): Promise<number> {
  // « fichiers » (temporaire) et « archives » sont deux montages dans le conteneur de Core : on ne peut pas déplacer d'un à
  // l'autre (EXDEV), il faut copier. L'archive est en place avant la tâche : l'agent ne peut pas la demander trop tôt.
  await mkdir(dossierTransferts(), { recursive: true });
  const { rename, copyFile } = await import('node:fs/promises');
  const attente = path.join(dossierTransferts(), `${randomBytes(8).toString('hex')}.part`);
  try { await copyFile(temp, attente); } catch (e) { await rm(attente, { force: true }); throw e; }
  const tache = await ajouterTache('donnees_import', s.nom, { espace_id: s.espace_id, dossier: d.nom, volume: nomVolume(s.nom, d.nom), conteneur: `hostrae-site-${s.nom}`, sans_droits: sansDroits, ajouter }, auteur);
  await rename(attente, fichierTransfert(tache));
  await db.query("INSERT INTO transferts (tache_id, site_id, dossier, sens, taille, cree_par) VALUES (?, ?, ?, 'import', ?, ?)", [tache, s.id, d.nom, taille, auteur]);
  await journaliser(auteur, 'site_dossiers', s.nom, tr('folders.import_into_x_x_bytes_x', d.chemin, taille, ajouter ? tr('folders.adding') : tr('folders.replacing')), ip);
  return tache;
}

export async function etatTransfert(siteId: number, tacheId: number) {
  const [l] = await db.query(
    `SELECT x.tache_id, x.dossier, x.sens, x.taille, x.cree_le, t.statut, t.resultat FROM transferts x JOIN taches t ON t.id = x.tache_id
      WHERE x.tache_id = ? AND x.site_id = ?`, [tacheId, siteId]);
  const t = (l as { tache_id: number; dossier: string; sens: string; taille: number | null; cree_le: Date; statut: string; resultat: string | null }[])[0];
  if (!t) throw new ErreurFichier(404, tr('folders.transfer_not_found'));
  return { ...t, resultat: t.statut === 'echec' ? (t.resultat ?? '').slice(-500) : null, pret: t.sens === 'export' && t.statut === 'terminee' };
}

// Exports et imports de plus d'une heure : fichiers effacés (les exports se téléchargent tout de suite).
export async function menageTransferts(): Promise<void> {
  const limite = Date.now() - 3600 * 1000;
  for (const f of await readdir(dossierTransferts()).catch(() => [] as string[])) {
    const p = path.join(dossierTransferts(), f);
    const st = await stat(p).catch(() => null);
    if (st && st.mtimeMs < limite) await rm(p, { force: true });
  }
}
