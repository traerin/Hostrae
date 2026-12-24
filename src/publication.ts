// Publication des sites : versions numérotées, archive du brouillon, tâche « deployer » pour l'agent de Runtime.
import { tr } from './langue.js';
import { mkdir, rm, readdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { db } from './db.js';
import { config } from './config.js';
import { arreterApercu } from './apercu.js';
import { ajouterTache } from './taches.js';
import { analyserCompose } from './compose.js';
import { verifierPublication } from './disque.js';
import { effectif, type Environnement } from './environnement.js';
import { journaliser } from './journal.js';
import {
  ErreurFichier, racineSite, existe, manifeste, parcourir, lireManifeste, ecrireManifeste, extraire,
  remplacerRacine, creerArchive, fichierArchive, fichierManifeste, verrou, type Manifeste
} from './fichiers.js';

export interface Site {
  id: number; espace_id: number; nom: string; statut: string; type: string | null; image: string | null; port: number | null;
  source: 'fichiers' | 'git' | 'image' | 'compose'; publication_auto: number;
  git_url: string | null; git_branche: string | null; git_dossier: string | null; git_commit: string | null; git_message: string | null;
  git_commit_le: Date | null; git_recupere_le: Date | null; git_erreur: string | null; git_cle_publique: string | null; git_auto: number;
  git_webhook: string | null; git_secret: string | null; git_webhook_le: Date | null; git_conflits: string | null;
  env_type: 'auto' | 'statique' | 'php' | 'node' | 'construit'; env_version: string | null; env_installer: string | null; env_construire: string | null;
  env_demarrer: string | null; env_port: number | null; env_sortie: string | null;
  deploiement_actif: number | null; etat_detail: string | null; etat_le: Date | null; muet_depuis: Date | null; limite_requetes: number | null; cree_le: Date;
  proprietaire_id: number; espace_statut: string; memoire_mo: number; processeur: string; disque_go: number;
}

export async function chargerSite(id: number): Promise<Site | undefined> {
  const [l] = await db.query(
    `SELECT s.*, e.proprietaire_id, IF(s.suspendu_le IS NOT NULL AND e.statut = 'actif', 'suspendu', e.statut) AS espace_statut, e.memoire_mo, e.processeur, e.disque_go
       FROM sites s JOIN espaces e ON e.id = s.espace_id WHERE s.id = ?`, [id]);
  return (l as Site[])[0];
}

type Origine = 'archive' | 'fichiers' | 'image' | 'restauration';
export interface OptionsVersion { version?: string | null; notes?: string | null; restaureDe?: number | null; commit?: string | null; message?: string | null }

// Nom de la version suivante : la dernière version publiée (hors remise en ligne) dont on incrémente le dernier nombre
// (1.2.0 → 1.2.1, v2 → v3, 3 → 4) ; « 1 » pour la toute première.
export async function versionSuivante(siteId: number): Promise<string> {
  const [l] = await db.query(
    `SELECT version, numero FROM deploiements WHERE site_id = ? AND origine <> 'restauration' AND statut <> 'echec' AND version IS NOT NULL
      ORDER BY numero DESC LIMIT 1`, [siteId]);
  const d = (l as { version: string; numero: number }[])[0];
  if (!d) return '1';
  const m = d.version.match(/^(.*?)(\d+)(\D*)$/);
  if (m) {
    const n = String(Number(m[2]) + 1).padStart(m[2].length, '0');
    const candidat = `${m[1]}${n}${m[3]}`;
    if (!(await versionPrise(siteId, candidat))) return candidat;
  }
  return String(d.numero + 1);
}
async function versionPrise(siteId: number, version: string): Promise<boolean> {
  const [l] = await db.query(
    "SELECT 1 FROM deploiements WHERE site_id = ? AND origine <> 'restauration' AND statut <> 'echec' AND LOWER(version) = LOWER(?)", [siteId, version]);
  return (l as unknown[]).length > 0;
}
export function nettoyerVersion(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new ErreurFichier(400, tr('publish.invalid_version_name'));
  const t = v.trim().replace(/\s+/g, ' ');
  if (!t) return null;
  if (t.length > 40 || /[\u0000-\u001f\u007f]/.test(t)) throw new ErreurFichier(400, tr('publish.invalid_version_name_40_characters_at_most'));
  return t;
}

export type TypeDeploiement = 'statique' | 'image' | 'compose';
export async function nouveauDeploiement(s: Site, type: TypeDeploiement, origine: Origine, image: string | null, port: number | null,
  auteur: number, o: OptionsVersion = {}): Promise<{ id: number; numero: number; version: string }> {
  let version: string;
  if (origine === 'restauration') {
    const [r] = await db.query('SELECT version, git_commit, git_message FROM deploiements WHERE id = ?', [o.restaureDe]);
    const v = (r as { version: string; git_commit: string | null; git_message: string | null }[])[0];
    version = v?.version ?? '?';
    o = { ...o, commit: v?.git_commit ?? null, message: v?.git_message ?? null };
  } else {
    const choisie = nettoyerVersion(o.version);
    if (choisie && (await versionPrise(s.id, choisie))) throw new ErreurFichier(409, tr('publish.version_x_already_exists_for_this_site', choisie));
    version = choisie ?? (await versionSuivante(s.id));
  }
  const [r] = await db.query(
    `INSERT INTO deploiements (site_id, numero, version, notes, type, origine, restaure_de, image, port, git_commit, git_message, cree_par)
     SELECT ?, COALESCE(MAX(numero), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM deploiements WHERE site_id = ?`,
    [s.id, version, o.notes?.trim().slice(0, 500) || null, type, origine, o.restaureDe ?? null, image, port, o.commit ?? null, o.message ?? null, auteur, s.id]);
  const id = (r as { insertId: number }).insertId;
  const [n] = await db.query('SELECT numero FROM deploiements WHERE id = ?', [id]);
  return { id, numero: Number((n as { numero: number }[])[0].numero), version };
}

export async function lancerDeploiement(s: Site, depId: number, type: TypeDeploiement, image: string | null, port: number | null,
  auteur: number, ip: string | null, details: string, env: Environnement | null = null): Promise<void> {
  // Le type, l'image et le port du site ne changent qu'une fois le déploiement réussi (voir l'API de l'agent).
  await db.query("UPDATE sites SET statut = 'deploiement', etat_detail = NULL, muet_depuis = NULL WHERE id = ?", [s.id]);
  if (env) await db.query('UPDATE deploiements SET environnement = ?, env_json = ? WHERE id = ?', [env.libelle, JSON.stringify(env), depId]);
  // Site Docker : ses dossiers liés (réglages actuels) et, si la version en a une, l'archive de ses fichiers de configuration.
  let dossiers: { nom: string; chemin: string; type: string }[] = [];
  let archive = type === 'statique';
  let compose: unknown = null;
  if (type === 'compose') {
    const [a] = await db.query('SELECT compose_json FROM deploiements WHERE id = ?', [depId]);
    compose = JSON.parse((a as { compose_json: string }[])[0].compose_json);
    archive = true;
  }
  if (type === 'image') {
    const [l] = await db.query("SELECT nom, chemin, type FROM site_dossiers WHERE site_id = ? AND chemin NOT LIKE 'volume:%' ORDER BY chemin", [s.id]);
    dossiers = l as typeof dossiers;
    const [a] = await db.query('SELECT archive FROM deploiements WHERE id = ?', [depId]);
    archive = !!(a as { archive: string | null }[])[0]?.archive;
  }
  await ajouterTache('deployer', s.nom, {
    espace_id: s.espace_id, deploiement_id: depId, type, image, port, dossiers, archive, compose,
    // Volumes de données à garder (dossiers liés et volumes Compose) : les autres sont effacés par l'agent.
    volumes_gardes: ((await db.query("SELECT nom FROM site_dossiers WHERE site_id = ? AND type = 'donnees'", [s.id]))[0] as { nom: string }[]).map((x) => x.nom),
    // Environnement du site (statique, PHP, Node.js…) : construit et lancé par l'agent, en conteneur isolé.
    env: env ? { type: env.type, version: env.version, installer: env.installer, construire: env.construire, demarrer: env.demarrer, port: env.port, sortie: env.sortie } : null,
    limites: { memoire_mo: s.memoire_mo, processeur: Number(s.processeur) }
  }, auteur);
  await journaliser(auteur, 'site_deploiement', `${s.nom}.${config.domaineSites}`, details, ip);
}

// Version de référence du brouillon : la dernière publication de fichiers qui n'a pas échoué.
export async function reference(siteId: number): Promise<{ id: number; numero: number; origine: string; manifeste: Manifeste } | null> {
  const [l] = await db.query(
    `SELECT id, numero, origine FROM deploiements WHERE site_id = ? AND archive IS NOT NULL AND statut <> 'echec'
      ORDER BY id DESC LIMIT 5`, [siteId]);
  for (const d of l as { id: number; numero: number; origine: string }[]) {
    const m = await lireManifeste(d.id);
    if (m) return { id: d.id, numero: d.numero, origine: d.origine, manifeste: m };
  }
  return null;
}

// Premier accès à l'explorateur : le dossier du site est créé ; un site mis en ligne avant la phase 5 (archive envoyée
// directement) retrouve dans l'explorateur les fichiers de sa version en ligne.
export async function preparerBrouillon(s: Site): Promise<void> {
  const base = racineSite(s.id);
  if (await existe(base)) return;
  await verrou(s.id, async () => {
    if (await existe(base)) return;
    const [l] = await db.query(
      "SELECT id, origine FROM deploiements WHERE id = ? AND archive IS NOT NULL", [s.deploiement_actif ?? 0]);
    const actif = (l as { id: number; origine: string }[])[0];
    if (actif && (await existe(fichierArchive(actif.id)))) {
      const { temp, contenu } = await extraire(fichierArchive(actif.id), actif.origine === 'archive');
      try {
        await remplacerRacine(s.id, contenu);
        if (!(await lireManifeste(actif.id))) await ecrireManifeste(actif.id, await manifeste(base));
      } finally { await rm(temp, { recursive: true, force: true }); }
    } else {
      await mkdir(base, { recursive: true });
    }
  });
}

// Dossier mis en ligne : le brouillon, ou le « dossier publié » d'un site GitHub.
export async function dossierPublie(s: Site): Promise<string> {
  const base = racineSite(s.id);
  return s.source === 'git' && s.git_dossier ? path.join(base, ...s.git_dossier.split('/').filter(Boolean)) : base;
}

// Publie le brouillon : nouvelle version, archive, manifeste, tâche pour l'agent.
// Site GitHub : seul le « dossier publié » du dépôt est mis en ligne, et le commit est noté dans la version.
export async function publier(siteId: number, auteur: number, ip: string | null, o: OptionsVersion = {}): Promise<{ id: number; numero: number; version: string }> {
  return verrou(siteId, async () => {
    const s = await chargerSite(siteId);
    if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
    if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
    await verifierPublication(s);
    if (s.source === 'image') return publierImageSansVerrou(s, null, null, auteur, ip, o);
    if (s.source === 'compose') return publierCompose(s, auteur, ip, o);
    if (s.statut === 'deploiement') throw new ErreurFichier(409, tr('publish.a_publication_is_already_in_progress_wait'));
    if (s.source === 'git' && !s.git_commit) throw new ErreurFichier(409, tr('publish.the_repository_hasnt_been_fetched_yet'));
    const base = racineSite(s.id);
    const elements = await parcourir(base);
    if (!elements.some((e) => e.type === 'fichier')) throw new ErreurFichier(409, tr('publish.the_site_has_no_files_to_publish'));
    let publie = base;
    if (s.source === 'git' && s.git_dossier) {
      publie = path.join(base, ...s.git_dossier.split('/').filter(Boolean));
      const st = await existe(publie);
      if (!st || !st.isDirectory()) throw new ErreurFichier(409, tr('publish.the_published_folder_x_doesnt_exist_in', s.git_dossier));
    }
    const m = await manifeste(base, elements);
    const dep = await nouveauDeploiement(s, 'statique', 'fichiers', null, null, auteur,
      { ...o, restaureDe: null, commit: s.source === 'git' ? s.git_commit : null, message: s.source === 'git' ? s.git_message : null });
    try {
      await mkdir(config.dossierArchives, { recursive: true });
      await creerArchive(publie, fichierArchive(dep.id));
      // Seul un sous-dossier est mis en ligne : le brouillon complet est gardé à part (annuler, revenir).
      if (publie !== base) await creerArchive(base, fichierSource(dep.id));
      await ecrireManifeste(dep.id, m);
      await db.query('UPDATE deploiements SET archive = ? WHERE id = ?', [`${dep.id}.zip`, dep.id]);
    } catch (e) {
      await effacerArchives(dep.id);
      await db.query('DELETE FROM deploiements WHERE id = ?', [dep.id]);
      throw e;
    }
    const env = await effectif(s, publie);
    await lancerDeploiement(s, dep.id, 'statique', null, null, auteur, ip, tr('publish.version_x_x', dep.version, env.libelle), env);
    await arreterApercu(s.id, auteur);
    await elaguer(s.id);
    return dep;
  });
}

// Site Docker Compose : compose.yaml contrôlé et réécrit (src/compose.ts) ; ses volumes nommés deviennent des
// dossiers de données du site (export, import), jamais effacés sans qu'on le demande.
async function publierCompose(s: Site, auteur: number, ip: string | null, o: OptionsVersion) {
  if (s.statut === 'deploiement') throw new ErreurFichier(409, tr('publish.a_publication_is_already_in_progress_wait'));
  const base = racineSite(s.id);
  await mkdir(base, { recursive: true });
  const spec = await analyserCompose(base);
  for (const v of spec.volumes) {
    await db.query("INSERT IGNORE INTO site_dossiers (site_id, nom, chemin, type) VALUES (?, ?, ?, 'donnees')", [s.id, v, `volume:${v}`]);
  }
  const dep = await nouveauDeploiement(s, 'compose', 'fichiers', null, spec.expose.port, auteur, { ...o, restaureDe: null });
  try {
    await mkdir(config.dossierArchives, { recursive: true });
    await creerArchive(base, fichierArchive(dep.id));
    await ecrireManifeste(dep.id, await manifeste(base));
    await db.query('UPDATE deploiements SET archive = ?, compose_json = ? WHERE id = ?', [`${dep.id}.zip`, JSON.stringify(spec), dep.id]);
  } catch (e) {
    await effacerArchives(dep.id);
    await db.query('DELETE FROM deploiements WHERE id = ?', [dep.id]);
    throw e;
  }
  const nb = Object.keys(spec.services).length;
  const construits = Object.values(spec.services).filter((x) => x.build).length;
  await lancerDeploiement(s, dep.id, 'compose', null, spec.expose.port, auteur, ip,
    tr('publish.version_x_x_service_x_x_x', dep.version, nb, nb > 1 ? 's' : '', construits ? tr('publish.including_x_built_from_a_dockerfile', construits, construits > 1 ? 's' : '') : '', spec.expose.service, spec.expose.port));
  await elaguer(s.id);
  return { ...dep, avertissements: spec.avertissements };
}

// Site Docker : l'image (celle demandée, ou celle en ligne) et, s'il a des dossiers de configuration, l'archive
// de ses fichiers (un sous-dossier par dossier de configuration dans l'explorateur).
export async function publierImage(siteId: number, image: string | null, port: number | null, auteur: number, ip: string | null, o: OptionsVersion = {}) {
  return verrou(siteId, async () => {
    const s = await chargerSite(siteId);
    if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
    if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
    await verifierPublication(s);
    return publierImageSansVerrou(s, image, port, auteur, ip, o);
  });
}
async function publierImageSansVerrou(s: Site, image: string | null, port: number | null, auteur: number, ip: string | null, o: OptionsVersion) {
  if (s.statut === 'deploiement') throw new ErreurFichier(409, tr('publish.a_publication_is_already_in_progress_wait'));
  // Image donnée sans port : l'agent le lit dans l'image (EXPOSE). Sans image : celle du site, avec le port déjà connu.
  if (!image) { image = s.image; port = s.port; }
  if (!image) throw new ErreurFichier(409, tr('publish.enter_the_image_in_the_image_tab'));
  const [cf] = await db.query("SELECT nom FROM site_dossiers WHERE site_id = ? AND type = 'configuration'", [s.id]);
  const configurations = (cf as { nom: string }[]).map((x) => x.nom);
  // Un dossier de configuration vide prendrait la place de celui de l'image : l'application ne trouverait plus rien.
  for (const n of configurations) {
    const elements = await parcourir(path.join(racineSite(s.id), n)).catch(() => []);
    if (!elements.some((x) => x.type === 'fichier')) {
      throw new ErreurFichier(409, tr('publish.the_kept_folder_x_is_empty_it', n));
    }
  }
  const dep = await nouveauDeploiement(s, 'image', configurations.length ? 'fichiers' : 'image', image, port, auteur, { ...o, restaureDe: null });
  if (configurations.length) {
    try {
      const base = racineSite(s.id);
      await mkdir(base, { recursive: true });
      for (const n of configurations) await mkdir(path.join(base, n), { recursive: true });
      await mkdir(config.dossierArchives, { recursive: true });
      await creerArchive(base, fichierArchive(dep.id));
      await ecrireManifeste(dep.id, await manifeste(base));
      await db.query('UPDATE deploiements SET archive = ? WHERE id = ?', [`${dep.id}.zip`, dep.id]);
    } catch (e) {
      await effacerArchives(dep.id);
      await db.query('DELETE FROM deploiements WHERE id = ?', [dep.id]);
      throw e;
    }
  }
  await lancerDeploiement(s, dep.id, 'image', image, port, auteur, ip, tr('publish.version_x_x_x', dep.version, image, port ? tr('publish.port_x', port) : ''));
  await elaguer(s.id);
  return dep;
}

// Une version issue (directement ou par remises en ligne) d'une archive envoyée en phase 4 : un dossier unique
// à sa racine est « déballé » à l'extraction, comme le fait l'agent.
export async function archiveBrute(depId: number): Promise<boolean> {
  let id: number | null = depId;
  for (let i = 0; i < 50 && id; i++) {
    const [l]: [unknown, unknown] = await db.query('SELECT origine, restaure_de FROM deploiements WHERE id = ?', [id]);
    const d: { origine: string; restaure_de: number | null } | undefined = (l as { origine: string; restaure_de: number | null }[])[0];
    if (!d) return false;
    if (d.origine !== 'restauration') return d.origine === 'archive';
    id = d.restaure_de;
  }
  return false;
}

export const fichierSource = (depId: number) => path.join(config.dossierArchives, `${depId}.source.zip`);
// Archive du brouillon complet d'une version (celle mise en ligne, sauf si seul un sous-dossier l'a été).
export async function archiveComplete(depId: number): Promise<string> {
  return (await existe(fichierSource(depId))) ? fichierSource(depId) : fichierArchive(depId);
}
async function effacerArchives(depId: number) {
  for (const f of [fichierArchive(depId), fichierSource(depId), fichierManifeste(depId)]) await rm(f, { force: true });
}

// Remet en ligne une version précédente, à l'identique et sous son propre nom : ses archives sont recopiées
// dans une nouvelle entrée de l'historique (marquée « remise en ligne »), sans nouveau numéro de version.
// Dossiers de configuration d'un site Docker dont la version en ligne n'a pas les fichiers (ajoutés depuis) : ils demandent
// une publication, « Appliquer maintenant » ne suffit pas.
export async function dossiersAPublier(s: Site): Promise<string[]> {
  if (s.source !== 'image' || !s.deploiement_actif) return [];
  const [l] = await db.query("SELECT nom FROM site_dossiers WHERE site_id = ? AND type = 'configuration' ORDER BY nom", [s.id]);
  if (!(l as unknown[]).length) return [];
  const fichiers = Object.keys((await lireManifeste(s.deploiement_actif)) ?? {});
  return (l as { nom: string }[]).map((x) => x.nom).filter((n) => !fichiers.some((f) => f.startsWith(`${n}/`)));
}

export async function remettreEnLigne(siteId: number, depSource: number, auteur: number, ip: string | null, motif?: string): Promise<{ id: number; numero: number; version: string }> {
  return verrou(siteId, async () => {
    const s = await chargerSite(siteId);
    if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
    if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
    if (s.statut === 'deploiement') throw new ErreurFichier(409, tr('publish.a_publication_is_already_in_progress_wait'));
    const [src] = await db.query('SELECT type, image, port, archive, env_json, compose_json FROM deploiements WHERE id = ? AND site_id = ?', [depSource, siteId]);
    const v = (src as { type: TypeDeploiement; image: string | null; port: number | null; archive: string | null; env_json: string | null; compose_json: string | null }[])[0];
    if (!v) throw new ErreurFichier(404, tr('publish.version_not_found'));
    const avecArchive = !!v.archive && !!(await existe(fichierArchive(depSource)));
    if ((v.type === 'statique' || v.type === 'compose') && !avecArchive) throw new ErreurFichier(404, tr('publish.this_version_is_no_longer_available'));
    const dep = await nouveauDeploiement(s, v.type, 'restauration', v.image, v.port, auteur, { restaureDe: depSource });
    if (avecArchive) {
      try {
        await copyFile(fichierArchive(depSource), fichierArchive(dep.id));
        if (await existe(fichierSource(depSource))) await copyFile(fichierSource(depSource), fichierSource(dep.id));
        if (await existe(fichierManifeste(depSource))) await copyFile(fichierManifeste(depSource), fichierManifeste(dep.id));
        await db.query('UPDATE deploiements SET archive = ?, compose_json = ? WHERE id = ?', [`${dep.id}.zip`, v.compose_json, dep.id]);
      } catch (e) {
        await effacerArchives(dep.id);
        await db.query('DELETE FROM deploiements WHERE id = ?', [dep.id]);
        throw e;
      }
    }
    const details = motif ?? tr('publish.version_x_put_back_online', dep.version);
    if (v.type === 'image' || v.type === 'compose') {
      await lancerDeploiement(s, dep.id, v.type, v.image, v.port, auteur, ip, details);
    } else {
      // Même environnement que la version d'origine (une version PHP reste PHP, même si le site a changé depuis).
      let env: Environnement | null = null;
      try { env = JSON.parse(v.env_json ?? 'null'); } catch { env = null; }
      if (!env) env = { type: 'statique', version: null, installer: null, construire: null, demarrer: null, port: null, sortie: null, libelle: tr('site.static_site'), raison: '' };
      await lancerDeploiement(s, dep.id, 'statique', null, null, auteur, ip, details, env);
    }
    await elaguer(s.id);
    return dep;
  });
}

// Ne garde que les archives des dernières versions (plus celle en ligne et celles en cours).
async function elaguer(siteId: number): Promise<void> {
  const [l] = await db.query(
    `SELECT d.id, d.statut, (d.id = s.deploiement_actif) AS actif FROM deploiements d JOIN sites s ON s.id = d.site_id
      WHERE d.site_id = ? AND d.archive IS NOT NULL ORDER BY d.id DESC`, [siteId]);
  const liste = l as { id: number; statut: string; actif: number }[];
  let gardees = 0;
  for (const d of liste) {
    if (d.actif || ['en_attente', 'en_cours'].includes(d.statut)) continue;
    if (d.statut === 'reussi' && gardees < config.versionsConservees) { gardees++; continue; }
    await effacerArchives(d.id);
    await db.query('UPDATE deploiements SET archive = NULL WHERE id = ?', [d.id]);
  }
}

// Publication automatique : 10 secondes après la dernière modification, si l'option est active pour le site.
const minuteurs = new Map<number, NodeJS.Timeout>();
export async function apresModification(siteId: number, auteur: number): Promise<boolean> {
  const [l] = await db.query('SELECT publication_auto FROM sites WHERE id = ?', [siteId]);
  if (!(l as { publication_auto: number }[])[0]?.publication_auto) return false;
  clearTimeout(minuteurs.get(siteId));
  minuteurs.set(siteId, setTimeout(() => {
    minuteurs.delete(siteId);
    publier(siteId, auteur, null).catch(async (e) => {
      // Une publication déjà en cours : on réessaie un peu plus tard.
      if (e instanceof ErreurFichier && e.message.includes('publish.a_publication_is_already_in_progress')) apresModification(siteId, auteur).catch(() => {});
    });
  }, 10_000).unref());
  return true;
}

// Ménage au démarrage : dossiers de sites supprimés, archives orphelines.
export async function menage(): Promise<void> {
  const [s] = await db.query('SELECT id FROM sites');
  const sites = new Set((s as { id: number }[]).map((x) => String(x.id)));
  for (const n of await readdir(config.dossierFichiers).catch(() => [] as string[])) {
    if (/^\d+$/.test(n) && !sites.has(n)) await rm(`${config.dossierFichiers}/${n}`, { recursive: true, force: true });
  }
  for (const sous of ['.depots', '.cles', '.cartes']) {
    for (const n of await readdir(path.join(config.dossierFichiers, sous)).catch(() => [] as string[])) {
      const id = n.replace(/\.(pub|jpg)$/, '');
      if (/^\d+$/.test(id) && !sites.has(id)) await rm(path.join(config.dossierFichiers, sous, n), { recursive: true, force: true });
    }
  }
  const [d] = await db.query('SELECT id FROM deploiements');
  const deps = new Set((d as { id: number }[]).map((x) => String(x.id)));
  for (const n of await readdir(config.dossierArchives).catch(() => [] as string[])) {
    const m = n.match(/^(\d+)\.(zip|json|source\.zip)$/);
    if (m && !deps.has(m[1])) await rm(`${config.dossierArchives}/${n}`, { force: true });
  }
}
