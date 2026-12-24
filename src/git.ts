// Source « Dépôt Git » : Hostrae LIT le dépôt (clone superficiel), ne l'écrit jamais.
//
// Trois dossiers par site :
// - le brouillon (racineSite) = ce que montre l'explorateur : le dépôt + les modifications faites dans Hostrae ;
// - l'instantané du dépôt (.depots/<id>) = le dernier commit récupéré, tel quel ;
// - les modifications Hostrae = la différence entre les deux, recalculée à chaque récupération et réappliquée
//   par-dessus le nouveau commit. Un fichier modifié dans Hostrae ET changé dans le dépôt devient un conflit.
//
// Sécurité : protocoles https et ssh seulement, aucun lien symbolique (core.symlinks=false), pas de LFS ni de
// configuration globale, clé GitHub épinglée (ed25519), clé de déploiement en lecture seule propre au site.
import { tr } from './langue.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, rm, rename, writeFile, readFile, chmod, cp } from 'node:fs/promises';
import path from 'node:path';
import { db } from './db.js';
import { config } from './config.js';
import { verifierPlace } from './disque.js';
import {
  ErreurFichier, racineSite, nouveauTemp, existe, parcourir, manifeste, comparer, nettoyer, remplacerRacine, verrou, tailleSite, oublierTaille,
  type Manifeste
} from './fichiers.js';
import { chargerSite, type Site } from './publication.js';

const exec = promisify(execFile);
// Clé d'hôte publiée par GitHub (empreinte SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU).
const CLE_GITHUB = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';

export const dossierDepot = (siteId: number) => path.join(config.dossierFichiers, '.depots', String(siteId));
const dossierCles = () => path.join(config.dossierFichiers, '.cles');
const fichierCle = (siteId: number) => path.join(dossierCles(), String(siteId));
const fichierHotes = () => path.join(dossierCles(), 'known_hosts');

export async function preparerGit(): Promise<void> {
  await mkdir(dossierCles(), { recursive: true, mode: 0o700 });
  await mkdir(path.join(config.dossierFichiers, '.depots'), { recursive: true });
  await writeFile(fichierHotes(), `github.com ${CLE_GITHUB}\n[ssh.github.com]:443 ${CLE_GITHUB}\n`);
}

// Adresse d'un dépôt : https (public, tout hébergeur) ou GitHub en SSH (privé, avec la clé de déploiement).
export interface Depot { https: string; ssh: string | null; github: boolean; nom: string }
export function analyserUrl(brute: unknown): Depot {
  if (typeof brute !== 'string') throw new ErreurFichier(400, tr('git.invalid_repository_address'));
  const u = brute.trim();
  const gh = u.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (gh && [gh[1], gh[2]].some((x) => /^\.+$/.test(x))) throw new ErreurFichier(400, tr('git.invalid_repository_address'));
  if (gh) {
    const nom = `${gh[1]}/${gh[2]}`;
    return { https: `https://github.com/${nom}.git`, ssh: `ssh://git@ssh.github.com:443/${nom}.git`, github: true, nom };
  }
  const h = u.match(/^https:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::(\d{2,5}))?\/([A-Za-z0-9_.~/-]+?)\/?$/i);
  if (h && !h[3].split('/').some((x) => x === '..' || x === '.')) {
    if (/^(localhost|.*\.local|.*\.internal|.*\.lan|.*\.private)$/i.test(h[1])) throw new ErreurFichier(400, tr('git.repository_address_refused'));
    return { https: u.replace(/\/$/, ''), ssh: null, github: false, nom: h[3] };
  }
  throw new ErreurFichier(400, tr('git.invalid_repository_address_use_https_github'));
}
const BRANCHE = /^(?!.*\.\.)(?!\/)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]{1,200}(?<![./])$/;
export function nettoyerBranche(b: unknown): string {
  if (typeof b !== 'string' || !BRANCHE.test(b.trim()) || b.trim().startsWith('-')) throw new ErreurFichier(400, tr('git.invalid_branch_name'));
  return b.trim();
}
export function nettoyerDossier(d: unknown): string | null {
  if (d === undefined || d === null) return null;
  if (typeof d !== 'string') throw new ErreurFichier(400, tr('runtime.invalid_folder'));
  const m = d.split('/').filter(Boolean);
  if (m.some((x) => x === '..' || x === '.' || /[\\\u0000-\u001f]/.test(x)) || d.length > 300) throw new ErreurFichier(400, tr('runtime.invalid_folder'));
  return m.length ? m.join('/') : null;
}

// Clé de déploiement : ed25519, générée sur Core ; la clé privée ne quitte jamais Core.
export async function creerCle(s: Site): Promise<string> {
  await preparerGit();
  await rm(fichierCle(s.id), { force: true }); await rm(`${fichierCle(s.id)}.pub`, { force: true });
  await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `hostrae-${s.nom}`, '-f', fichierCle(s.id)]);
  await chmod(fichierCle(s.id), 0o600);
  const pub = (await readFile(`${fichierCle(s.id)}.pub`, 'utf8')).trim();
  await db.query('UPDATE sites SET git_cle_publique = ? WHERE id = ?', [pub, s.id]);
  return pub;
}
export async function supprimerCle(siteId: number) {
  await rm(fichierCle(siteId), { force: true }); await rm(`${fichierCle(siteId)}.pub`, { force: true });
}

function messageErreur(sortie: string): string {
  if (/Remote branch .* not found|couldn't find remote ref/i.test(sortie)) return tr('git.branch_not_found_in_the_repository');
  if (/Repository not found|Permission denied|Could not read from remote|Authentication failed|terminal prompts disabled|could not read Username/i.test(sortie)) {
    return tr('git.access_denied_the_repository_is_private_or');
  }
  if (/Host key verification failed/i.test(sortie)) return tr('git.the_github_servers_key_isnt_the_expected');
  if (/timed out|Could not resolve host|Connection refused|unable to access/i.test(sortie)) return tr('git.hostrae_cant_reach_the_repository_at_the');
  return tr('git.fetch_failed_x', sortie.split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 200) ?? tr('git.unknown_error'));
}

// Clone superficiel de la branche dans un dossier temporaire ; renvoie le contenu sans .git.
async function cloner(s: Site, dest: string): Promise<{ commit: string; message: string; date: string }> {
  const depot = analyserUrl(s.git_url);
  const avecCle = depot.github && depot.ssh && (await existe(fichierCle(s.id)));
  const url = avecCle ? depot.ssh! : depot.https;
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: path.dirname(dest), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: 'https:ssh', GIT_LFS_SKIP_SMUDGE: '1', GIT_ASKPASS: '/bin/false',
    GIT_SSH_COMMAND: `ssh -F /dev/null -i ${fichierCle(s.id)} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile=${fichierHotes()} -o ConnectTimeout=20`
  };
  const options = ['-c', 'core.symlinks=false', '-c', 'protocol.file.allow=never', '-c', 'core.hooksPath=/dev/null', '-c', 'advice.detachedHead=false'];
  try {
    await exec('git', [...options, 'clone', '--depth', '1', '--single-branch', '--no-tags', '--recurse-submodules', '--shallow-submodules',
      '--branch', nettoyerBranche(s.git_branche ?? 'main'), '--', url, dest], { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  } catch (e) {
    const x = e as { stderr?: string; killed?: boolean; message: string };
    throw new ErreurFichier(502, x.killed ? tr('git.the_repository_took_too_long_to_respond') : messageErreur(`${x.stderr ?? ''}\n${x.message}`));
  }
  const { stdout } = await exec('git', ['-C', dest, 'log', '-1', '--format=%H%x00%s%x00%cI'], { env });
  const [commit, message, date] = stdout.trim().split('\u0000');
  // Plus aucune trace de Git : dossiers .git (et fichiers .git des sous-modules), puis tout ce qui n'est pas un fichier ordinaire.
  const { stdout: gits } = await exec('find', [dest, '-name', '.git'], { maxBuffer: 8 * 1024 * 1024 });
  for (const g of gits.split('\n').filter(Boolean)) await rm(g, { recursive: true, force: true });
  await nettoyer(dest);
  return { commit, message: (message ?? '').slice(0, 255), date };
}

export const lireConflits = (s: Pick<Site, 'git_conflits'>): string[] => { try { return JSON.parse(s.git_conflits ?? '[]') as string[]; } catch { return []; } };

// Récupère le dernier commit de la branche et recompose le brouillon (dépôt + modifications Hostrae).
export async function recuperer(siteId: number): Promise<{ commit: string; message: string; nouveau: boolean; conflits: string[] }> {
  return verrou(siteId, async () => {
    const s = await chargerSite(siteId);
    if (!s || s.source !== 'git') throw new ErreurFichier(409, tr('git.this_site_isnt_connected_to_a_git'));
    if (!s.git_url) throw new ErreurFichier(409, tr('git.enter_the_repository_address_first'));
    await preparerGit();
    const temp = await nouveauTemp();
    try {
      const neuf = path.join(temp, 'depot');
      let infos;
      try { infos = await cloner(s, neuf); }
      catch (e) { await db.query('UPDATE sites SET git_erreur = ?, git_recupere_le = NOW() WHERE id = ?', [(e as Error).message.slice(0, 1900), s.id]); throw e; }
      const elementsNeuf = await parcourir(neuf);
      if (elementsNeuf.length > 20000) throw new ErreurFichier(413, tr('git.repository_refused_more_than_20_000_items'));
      const tailleNeuf = elementsNeuf.reduce((t, e) => t + e.taille, 0);
      try { await verifierPlace(s, tailleNeuf, await tailleSite(s.id)); }
      catch (e) { await db.query('UPDATE sites SET git_erreur = ?, git_recupere_le = NOW() WHERE id = ?', [(e as Error).message.slice(0, 1900), s.id]); throw e; }

      const base = racineSite(s.id);
      const ancienSnap = dossierDepot(s.id);
      const compose = path.join(temp, 'brouillon');
      await cp(neuf, compose, { recursive: true });
      let conflits = lireConflits(s);
      if (await existe(ancienSnap) && await existe(base)) {
        const mAncien = await manifeste(ancienSnap);
        const mNeuf = await manifeste(neuf, elementsNeuf);
        const surcouche = comparer(mAncien, await manifeste(base)); // ce que Hostrae a changé par rapport au dépôt
        for (const c of [...surcouche.ajoutes, ...surcouche.modifies]) {
          const dst = path.join(compose, ...c.split('/'));
          const parent = path.dirname(dst);
          const sp = await existe(parent);
          if (sp && !sp.isDirectory()) await rm(parent, { force: true });
          await mkdir(parent, { recursive: true });
          await rm(dst, { recursive: true, force: true });
          await cp(path.join(base, ...c.split('/')), dst);
        }
        for (const c of surcouche.supprimes) await rm(path.join(compose, ...c.split('/')), { recursive: true, force: true });
        const nouveaux = surcouche.modifies.filter((c) => mAncien[c]?.sha256 !== mNeuf[c]?.sha256);
        conflits = [...new Set([...conflits.filter((c) => surcouche.modifies.includes(c)), ...nouveaux])].sort();
      } else conflits = [];
      await remplacerRacine(s.id, compose);
      await rm(ancienSnap, { recursive: true, force: true });
      await rename(neuf, ancienSnap);
      oublierTaille(s.id);
      await db.query(
        'UPDATE sites SET git_commit = ?, git_message = ?, git_commit_le = ?, git_recupere_le = NOW(), git_erreur = NULL, git_conflits = ? WHERE id = ?',
        [infos.commit, infos.message, new Date(infos.date), JSON.stringify(conflits), s.id]);
      return { commit: infos.commit, message: infos.message, nouveau: infos.commit !== s.git_commit, conflits };
    } finally { await rm(temp, { recursive: true, force: true }); }
  });
}

// Origine de chaque fichier du brouillon par rapport au dépôt, et fichiers du dépôt supprimés dans Hostrae.
export async function originesGit(s: Site, actuel: Manifeste): Promise<{ origine: Map<string, string>; supprimes: string[] }> {
  const origine = new Map<string, string>();
  const snap = dossierDepot(s.id);
  if (!(await existe(snap))) return { origine, supprimes: [] };
  const depot = await manifeste(snap);
  for (const [c, v] of Object.entries(actuel)) origine.set(c, !depot[c] ? 'ajoute' : depot[c].sha256 === v.sha256 ? 'depot' : 'modifie');
  return { origine, supprimes: Object.keys(depot).filter((c) => !actuel[c]).sort() };
}

// Rétablit la version du dépôt pour ces fichiers (un fichier ajouté dans Hostrae est retiré).
export async function retablir(s: Site, chemins: string[][]): Promise<void> {
  const snap = dossierDepot(s.id);
  const base = racineSite(s.id);
  const conflits = new Set(lireConflits(s));
  for (const m of chemins) {
    if (!m.length) continue;
    const src = path.join(snap, ...m); const dst = path.join(base, ...m);
    const st = await existe(src);
    await rm(dst, { recursive: true, force: true });
    if (st?.isFile()) {
      for (let i = 1; i < m.length; i++) {
        const d = path.join(base, ...m.slice(0, i)); const sd = await existe(d);
        if (sd && !sd.isDirectory()) await rm(d, { force: true });
        if (!sd || !sd.isDirectory()) await mkdir(d);
      }
      await cp(src, dst);
    }
    conflits.delete(m.join('/'));
  }
  await db.query('UPDATE sites SET git_conflits = ? WHERE id = ?', [JSON.stringify([...conflits]), s.id]);
  oublierTaille(s.id);
}
export async function garderVersion(s: Site, chemin: string): Promise<void> {
  const c = lireConflits(s).filter((x) => x !== chemin);
  await db.query('UPDATE sites SET git_conflits = ? WHERE id = ?', [JSON.stringify(c), s.id]);
}

export async function supprimerDonneesGit(siteId: number): Promise<void> {
  await rm(dossierDepot(siteId), { recursive: true, force: true });
  await supprimerCle(siteId);
}
export { chargerSite };
