// Fichiers des sites « Mes fichiers » : un brouillon par site sur Core, publié en archive .zip.
//
// Sécurité : chaque chemin reçu du navigateur est un chemin RELATIF, découpé et vérifié morceau par morceau
// (ni « .. », ni « . », ni barre oblique inverse, ni caractère de contrôle), puis rattaché à la racine du site.
// Aucun lien symbolique n'est créé ni suivi : chaque élément du chemin est examiné avec lstat, et une archive
// importée qui en contiendrait est refusée. Personne ne peut donc sortir du dossier de son site, quoi qu'envoie la page.
import { tr } from './langue.js';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, stat, writeFile, readFile, cp } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { config } from './config.js';

const exec = promisify(execFile);

export class ErreurFichier extends Error {
  constructor(public code: number, message: string) { super(message); }
}

export const racineSite = (siteId: number) => path.join(config.dossierFichiers, String(siteId));
const dossierTemp = () => path.join(config.dossierFichiers, '.tmp');

export async function nouveauTemp(): Promise<string> {
  const d = path.join(dossierTemp(), randomBytes(12).toString('hex'));
  await mkdir(d, { recursive: true });
  return d;
}

// Découpe un chemin relatif venant du navigateur. '' (ou '/') désigne la racine du site.
export function morceaux(chemin: unknown): string[] {
  if (typeof chemin !== 'string' || chemin.length > 1024) throw new ErreurFichier(400, tr('runtime.invalid_path'));
  if (chemin.includes('\\') || /[\u0000-\u001f\u007f]/.test(chemin)) throw new ErreurFichier(400, tr('runtime.invalid_path'));
  const m = chemin.split('/').filter((x) => x !== '');
  for (const x of m) {
    if (x === '.' || x === '..' || x.length > 255) throw new ErreurFichier(400, tr('runtime.invalid_path'));
  }
  return m;
}
export const joindre = (m: string[]) => m.join('/');

export function nomValide(nom: unknown): string {
  if (typeof nom !== 'string') throw new ErreurFichier(400, tr('runtime.invalid_name'));
  const n = nom.trim();
  if (!n || n.length > 255 || n === '.' || n === '..' || /[/\\\u0000-\u001f\u007f]/.test(n)) {
    throw new ErreurFichier(400, tr('files.invalid_name_it_cant_contain_or_or'));
  }
  return n;
}

// Chemin absolu d'un élément du site, après vérification qu'aucun élément existant du chemin n'est un lien.
export async function resoudre(siteId: number, m: string[]): Promise<string> {
  const base = racineSite(siteId);
  let courant = base;
  for (const x of m) {
    courant = path.join(courant, x);
    let st;
    try { st = await lstat(courant); } catch { break; } // la suite n'existe pas encore
    if (st.isSymbolicLink()) throw new ErreurFichier(400, tr('files.path_refused'));
  }
  const abs = path.join(base, ...m);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new ErreurFichier(400, tr('files.path_refused'));
  return abs;
}

export async function existe(abs: string) {
  try { return await lstat(abs); } catch { return null; }
}

// ---------- Parcours et empreintes ----------
export interface Element { chemin: string; type: 'fichier' | 'dossier'; taille: number; modifie: number }

export async function parcourir(dossier: string, prefixe = ''): Promise<Element[]> {
  const res: Element[] = [];
  let entrees;
  try { entrees = await readdir(dossier, { withFileTypes: true }); } catch { return res; }
  for (const e of entrees) {
    const abs = path.join(dossier, e.name);
    const rel = prefixe ? `${prefixe}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const st = await stat(abs);
      res.push({ chemin: rel, type: 'dossier', taille: 0, modifie: st.mtimeMs });
      res.push(...(await parcourir(abs, rel)));
    } else if (e.isFile()) {
      const st = await stat(abs);
      res.push({ chemin: rel, type: 'fichier', taille: st.size, modifie: st.mtimeMs });
    } // liens et fichiers spéciaux : ignorés (et jamais créés par Hostrae)
  }
  return res;
}

const cacheEmpreintes = new Map<string, string>();
function empreinte(abs: string, taille: number, modifie: number): Promise<string> {
  const cle = `${abs}\u0000${taille}\u0000${modifie}`;
  const connue = cacheEmpreintes.get(cle);
  if (connue) return Promise.resolve(connue);
  return new Promise((ok, ko) => {
    const h = createHash('sha256');
    createReadStream(abs).on('data', (d) => h.update(d)).on('error', ko).on('end', () => {
      const v = h.digest('hex');
      if (cacheEmpreintes.size > 50000) cacheEmpreintes.clear();
      cacheEmpreintes.set(cle, v);
      ok(v);
    });
  });
}

export type Manifeste = Record<string, { taille: number; sha256: string }>;

export async function manifeste(dossier: string, elements?: Element[]): Promise<Manifeste> {
  const m: Manifeste = {};
  for (const e of elements ?? (await parcourir(dossier))) {
    if (e.type !== 'fichier') continue;
    m[e.chemin] = { taille: e.taille, sha256: await empreinte(path.join(dossier, e.chemin), e.taille, e.modifie) };
  }
  return m;
}

export interface Differences { ajoutes: string[]; modifies: string[]; supprimes: string[] }
export function comparer(reference: Manifeste | null, actuel: Manifeste): Differences {
  const ref = reference ?? {};
  const d: Differences = { ajoutes: [], modifies: [], supprimes: [] };
  for (const [c, v] of Object.entries(actuel)) {
    if (!ref[c]) d.ajoutes.push(c);
    else if (ref[c].sha256 !== v.sha256) d.modifies.push(c);
  }
  for (const c of Object.keys(ref)) if (!actuel[c]) d.supprimes.push(c);
  for (const l of [d.ajoutes, d.modifies, d.supprimes]) l.sort();
  return d;
}

export const fichierManifeste = (depId: number) => path.join(config.dossierArchives, `${depId}.json`);
export const fichierArchive = (depId: number) => path.join(config.dossierArchives, `${depId}.zip`);

export async function lireManifeste(depId: number): Promise<Manifeste | null> {
  try { return JSON.parse(await readFile(fichierManifeste(depId), 'utf8')) as Manifeste; } catch { return null; }
}
export const ecrireManifeste = (depId: number, m: Manifeste) => writeFile(fichierManifeste(depId), JSON.stringify(m));

// ---------- Occupation du disque ----------
const cacheTaille = new Map<number, number>();
export async function tailleSite(siteId: number): Promise<number> {
  const connue = cacheTaille.get(siteId);
  if (connue !== undefined) return connue;
  const t = (await parcourir(racineSite(siteId))).reduce((s, e) => s + e.taille, 0);
  cacheTaille.set(siteId, t);
  return t;
}
export const oublierTaille = (siteId: number) => cacheTaille.delete(siteId);
export const memoriserTaille = (siteId: number, t: number) => cacheTaille.set(siteId, t);

// ---------- Archives .zip ----------
// Vérifie une archive (noms sûrs, pas de lien, taille décompressée) sans l'extraire.
export async function examinerArchive(archive: string): Promise<{ fichiers: number; octets: number }> {
  let noms: string;
  try { noms = (await exec('unzip', ['-Z1', archive], { maxBuffer: 64 * 1024 * 1024 })).stdout; }
  catch { throw new ErreurFichier(400, tr('files.unreadable_zip_archive')); }
  const liste = noms.split('\n').filter(Boolean);
  if (liste.length > 20000) throw new ErreurFichier(400, tr('files.archive_refused_more_than_20_000_items'));
  for (const n of liste) {
    if (n.startsWith('/') || n.includes('\\') || n.split('/').some((x) => x === '..') || /[\u0000-\u001f]/.test(n)) {
      throw new ErreurFichier(400, tr('files.archive_refused_forbidden_path_x', n.slice(0, 80)));
    }
  }
  const { stdout } = await exec('unzip', ['-Zl', archive], { maxBuffer: 64 * 1024 * 1024 });
  let octets = 0; let fichiers = 0;
  for (const ligne of stdout.split('\n')) {
    // Lignes d'éléments : « -rw-r--r--  3.0 unx  1234 tx  1000 defN 24-Dec-16 10:00 nom »
    const champs = ligne.trim().split(/\s+/);
    if (champs.length < 10 || !/^[-dl?]/.test(champs[0]) || !/^\d+$/.test(champs[3])) continue;
    if (champs[0].startsWith('l')) throw new ErreurFichier(400, tr('files.archive_refused_it_contains_symbolic_links'));
    if (!champs[0].startsWith('d')) { fichiers++; octets += Number(champs[3]); }
  }
  return { fichiers, octets };
}

// Retire les liens qu'unzip aurait pu créer malgré tout, et renvoie la racine utile (un dossier unique est « déballé »).
export async function nettoyer(dossier: string): Promise<void> {
  for (const e of await readdir(dossier, { withFileTypes: true })) {
    const abs = path.join(dossier, e.name);
    if (e.isDirectory()) await nettoyer(abs);
    else if (!e.isFile()) await rm(abs, { force: true });
  }
}

export async function extraire(archive: string, deballer: boolean): Promise<{ temp: string; contenu: string }> {
  const temp = await nouveauTemp();
  const dest = path.join(temp, 'x');
  await mkdir(dest);
  try { await exec('unzip', ['-qq', '-o', archive, '-d', dest], { maxBuffer: 16 * 1024 * 1024 }); }
  catch (e) { await rm(temp, { recursive: true, force: true }); throw new ErreurFichier(400, tr('files.unreadable_zip_archive')); }
  await nettoyer(dest);
  let contenu = dest;
  if (deballer) {
    const entrees = (await readdir(dest, { withFileTypes: true })).filter((e) => e.name !== '__MACOSX');
    if (entrees.length === 1 && entrees[0].isDirectory()) contenu = path.join(dest, entrees[0].name);
  }
  await rm(path.join(contenu, '__MACOSX'), { recursive: true, force: true });
  return { temp, contenu };
}

// Crée l'archive d'un dossier (le brouillon au moment de publier).
export async function creerArchive(dossier: string, sortie: string): Promise<void> {
  await rm(sortie, { force: true });
  await exec('zip', ['-q', '-r', '-X', '-D', sortie, '.'], { cwd: dossier, maxBuffer: 16 * 1024 * 1024 });
}

// Remplace tout le contenu de la racine d'un site par celui d'un dossier temporaire (même disque : renommages).
export async function remplacerRacine(siteId: number, nouveau: string): Promise<void> {
  const base = racineSite(siteId);
  const ancien = `${await nouveauTemp()}/ancien`;
  if (await existe(base)) await rename(base, ancien);
  await rename(nouveau, base);
  await rm(path.dirname(ancien), { recursive: true, force: true });
  oublierTaille(siteId);
}

// Copie le contenu d'un dossier dans un autre, fusion fichier par fichier (les fichiers existants sont remplacés).
export async function fusionner(source: string, cible: string): Promise<void> {
  for (const e of await readdir(source, { withFileTypes: true })) {
    const s = path.join(source, e.name); const c = path.join(cible, e.name);
    const ex = await existe(c);
    if (e.isDirectory()) {
      if (ex && !ex.isDirectory()) await rm(c, { force: true });
      await mkdir(c, { recursive: true });
      await fusionner(s, c);
    } else if (e.isFile()) {
      if (ex && ex.isDirectory()) await rm(c, { recursive: true, force: true });
      await rename(s, c).catch(async () => { await cp(s, c); });
    }
  }
}

export async function viderTemp(): Promise<void> {
  await rm(dossierTemp(), { recursive: true, force: true });
  await mkdir(dossierTemp(), { recursive: true });
}

// Petites files d'attente par site : deux opérations sur les fichiers d'un même site ne se croisent jamais.
const files = new Map<number, Promise<unknown>>();
export function verrou<T>(siteId: number, fn: () => Promise<T>): Promise<T> {
  const avant = files.get(siteId) ?? Promise.resolve();
  const suite = avant.catch(() => {}).then(fn);
  files.set(siteId, suite);
  suite.finally(() => { if (files.get(siteId) === suite) files.delete(siteId); }).catch(() => {});
  return suite;
}
