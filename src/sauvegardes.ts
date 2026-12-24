// Sauvegardes par site (livraison 018), dans FICHIERS_DIR/.sauvegardes/<id>/ sur Core :
//   fichiers.zip (explorateur), depot.zip (copie du dépôt GitHub), publie.* (version en ligne), config.json (réglages et
//   variables, toujours chiffrées), et ce que l'agent envoie de Runtime : volume-<nom>.tar.gz, bdd.sql.gz.
// Restaurer : une sauvegarde de l'état actuel est faite d'abord ; la restauration ne démarre que si elle est complète.
import { tr } from './langue.js';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { db } from './db.js';
import { config } from './config.js';
import { ErreurFichier, creerArchive, existe, extraire, fichierArchive, fichierManifeste, manifeste, nouveauTemp, oublierTaille, parcourir, racineSite, remplacerRacine, verrou } from './fichiers.js';
import { chargerSite, fichierSource, remettreEnLigne } from './publication.js';
import { base, creerBase, marquerModifiee } from './configuration.js';
import { dossierDepot } from './git.js';
import { ajouterTache } from './taches.js';
import { journaliser } from './journal.js';

export const dossierSauvegardes = () => path.join(config.dossierFichiers, '.sauvegardes');
export const dossierSauvegarde = (id: number) => path.join(dossierSauvegardes(), String(Number(id)));
export const PIECE = /^(bdd\.sql\.gz|volume-[a-z0-9][a-z0-9_-]{0,39}\.tar\.gz)$/;
export const LIBRE_MIN = 1024 ** 3; // toujours garder 1 Go libre sur Core
const AUTOS = 7; const SEMAINES = 4; const MANUELLES = 5; const AVANT = 2;

type Genre = 'auto' | 'manuelle' | 'avant_restauration';
interface Contenu { fichiers: number; publie: boolean; variables: number; volumes: Record<string, number>; bdd: number | null }
export interface Sauvegarde {
  id: number; site_id: number; genre: Genre; statut: string; message: string | null; deploiement_id: number | null; version: string | null;
  contenu_json: string | null; taille: number; pause_ms: number | null; empreinte: string | null; cible_id: number | null; restauration: string | null;
  restauration_message: string | null; restauree_le: Date | null; restauree_par: number | null; cree_par: number | null; cree_le: Date; fini_le: Date | null;
}
const CHAMPS_SITE = ['source', 'image', 'port', 'publication_auto', 'env_type', 'env_version', 'env_installer', 'env_construire', 'env_demarrer', 'env_port', 'env_sortie',
  'git_url', 'git_branche', 'git_dossier', 'git_commit', 'git_message', 'git_conflits'] as const;

export async function lire(id: number): Promise<Sauvegarde | undefined> {
  const [l] = await db.query('SELECT * FROM sauvegardes WHERE id = ?', [id]);
  return (l as Sauvegarde[])[0];
}
export const contenu = (b: Sauvegarde): Contenu => ({ fichiers: 0, publie: false, variables: 0, volumes: {}, bdd: null, ...JSON.parse(b.contenu_json ?? '{}') });
async function tailleDossier(d: string): Promise<number> {
  let t = 0;
  for (const f of await readdir(d).catch(() => [] as string[])) t += (await stat(path.join(d, f)).catch(() => null))?.size ?? 0;
  return t;
}
export async function placeLibre(): Promise<number> {
  await mkdir(dossierSauvegardes(), { recursive: true, mode: 0o700 });
  const f = await statfs(dossierSauvegardes());
  return f.bavail * f.bsize;
}

async function configuration(siteId: number) {
  const [s] = await db.query(`SELECT ${CHAMPS_SITE.join(', ')} FROM sites WHERE id = ?`, [siteId]);
  const [v] = await db.query('SELECT nom, valeur, secret FROM site_variables WHERE site_id = ? ORDER BY nom', [siteId]);
  const [d] = await db.query('SELECT nom, chemin, type FROM site_dossiers WHERE site_id = ? ORDER BY nom', [siteId]);
  return { site: (s as Record<string, unknown>[])[0], variables: v as { nom: string; valeur: string; secret: number }[], dossiers: d as { nom: string; chemin: string; type: string }[] };
}

export async function creer(siteId: number, genre: Genre, auteur: number | null, cible: number | null = null): Promise<{ id: number | null; inchangee?: boolean }> {
  return verrou(siteId, async () => {
    const s = await chargerSite(siteId);
    if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
    const [ec] = await db.query("SELECT 1 FROM sauvegardes WHERE site_id = ? AND (statut = 'en_cours' OR restauration = 'en_cours')", [siteId]);
    if ((ec as unknown[]).length) throw new ErreurFichier(409, tr('backup.a_backup_or_restore_of_this_site'));
    if ((await placeLibre()) < LIBRE_MIN) throw new ErreurFichier(507, tr('backup.not_enough_room_left_on_core_for'));
    const racine = racineSite(siteId);
    const elements = (await existe(racine)) ? await parcourir(racine) : [];
    const fichiers = elements.filter((e) => e.type === 'fichier');
    const cfg = await configuration(siteId);
    const b = await base(siteId);
    const avecBase = b?.statut === 'prete';
    const volumes = s.type ? cfg.dossiers.filter((d) => d.type === 'donnees').map((d) => d.nom) : [];
    const surRuntime = avecBase || volumes.length > 0;
    const empreinte = createHash('sha256').update(JSON.stringify([fichiers.length ? await manifeste(racine, elements) : {}, cfg, s.deploiement_actif])).digest('hex');
    // Site sans données sur Runtime et inchangé depuis sa dernière sauvegarde : inutile d'en refaire une la nuit.
    if (genre === 'auto' && !surRuntime) {
      const [d] = await db.query("SELECT empreinte FROM sauvegardes WHERE site_id = ? AND statut = 'prete' ORDER BY id DESC LIMIT 1", [siteId]);
      if ((d as { empreinte: string }[])[0]?.empreinte === empreinte) return { id: null, inchangee: true };
    }
    const [dep] = await db.query('SELECT version FROM deploiements WHERE id = ?', [s.deploiement_actif ?? 0]);
    const [r] = await db.query('INSERT INTO sauvegardes (site_id, genre, deploiement_id, version, empreinte, cible_id, cree_par) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [siteId, genre, s.deploiement_actif, (dep as { version: string }[])[0]?.version ?? null, empreinte, cible, auteur]);
    const id = (r as { insertId: number }).insertId;
    const dossier = dossierSauvegarde(id);
    try {
      await rm(dossier, { recursive: true, force: true });
      await mkdir(dossier, { recursive: true, mode: 0o700 });
      if (fichiers.length) await creerArchive(racine, path.join(dossier, 'fichiers.zip'));
      if (s.source === 'git' && (await existe(dossierDepot(siteId)))) await creerArchive(dossierDepot(siteId), path.join(dossier, 'depot.zip'));
      let publie = false;
      if (s.deploiement_actif) {
        for (const [f, nom] of [[fichierArchive(s.deploiement_actif), 'publie.zip'], [fichierSource(s.deploiement_actif), 'publie.source.zip'], [fichierManifeste(s.deploiement_actif), 'publie.json']]) {
          if (await existe(f)) { await copyFile(f, path.join(dossier, nom)); publie = true; }
        }
      }
      await writeFile(path.join(dossier, 'config.json'), JSON.stringify(cfg), { mode: 0o600 });
      const c: Contenu = { fichiers: fichiers.length, publie, variables: cfg.variables.length, volumes: Object.fromEntries(volumes.map((v) => [v, 0])), bdd: avecBase ? 0 : null };
      await db.query('UPDATE sauvegardes SET contenu_json = ?, taille = ? WHERE id = ?', [JSON.stringify(c), await tailleDossier(dossier), id]);
      if (surRuntime) await ajouterTache('sauvegarder', s.nom, { espace_id: s.espace_id, sauvegarde_id: id, volumes, base: avecBase ? { nom: b!.nom, utilisateur: b!.utilisateur } : null }, auteur);
    } catch (e) {
      await rm(dossier, { recursive: true, force: true });
      await db.query("UPDATE sauvegardes SET statut = 'echec', message = ?, fini_le = NOW() WHERE id = ?", [(e as Error).message.slice(0, 1900), id]);
      throw e;
    }
    return { id, surRuntime };
  }).then(async (x) => {
    if (x.id && !(x as { surRuntime?: boolean }).surRuntime) await terminer(x.id, true, null);
    return { id: x.id, inchangee: (x as { inchangee?: boolean }).inchangee };
  });
}

// Fin d'une sauvegarde (tout de suite, ou au retour de l'agent). « Incomplète » : volumes copiés sans pause cohérente.
export async function terminer(id: number, ok: boolean, message: string | null, mesures?: { pause_ms?: number; coherente?: boolean; volumes?: Record<string, number>; bdd?: number | null }): Promise<void> {
  const b = await lire(id);
  if (!b || b.statut !== 'en_cours') return;
  if (!ok) {
    await rm(dossierSauvegarde(id), { recursive: true, force: true });
    await db.query("UPDATE sauvegardes SET statut = 'echec', message = ?, taille = 0, fini_le = NOW() WHERE id = ?", [(message ?? tr('backup.unknown_error')).slice(0, 1900), id]);
    if (b.cible_id) await finRestauration(b.cible_id, false, tr('backup.nothing_was_restored_backing_up_the_current'), false);
    return;
  }
  const c = contenu(b);
  if (mesures) { c.volumes = { ...c.volumes, ...(mesures.volumes ?? {}) }; if (c.bdd !== null) c.bdd = mesures.bdd ?? c.bdd; }
  const coherente = mesures?.coherente !== false;
  await db.query('UPDATE sauvegardes SET statut = ?, message = ?, contenu_json = ?, taille = ?, pause_ms = ?, fini_le = NOW() WHERE id = ?',
    [coherente ? 'prete' : 'incomplete', coherente ? null : tr('backup.volumes_copied_while_the_site_was_writing'), JSON.stringify(c), await tailleDossier(dossierSauvegarde(id)), mesures?.pause_ms ?? null, id]);
  if (b.cible_id) {
    try { await restaurerMaintenant(b.cible_id); }
    catch (e) { await finRestauration(b.cible_id, false, (e as Error).message, false); }
  }
  await conserver(b.site_id); // après : la sauvegarde visée est alors protégée (restauration en cours)
}

// ---------- Restauration ----------
export async function restaurer(siteId: number, id: number, auteur: number, ip: string | null): Promise<void> {
  const s = await chargerSite(siteId);
  const b = await lire(id);
  if (!s || !b || b.site_id !== siteId) throw new ErreurFichier(404, tr('backup.backup_not_found'));
  if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
  if (s.statut === 'deploiement') throw new ErreurFichier(409, tr('rename.a_publication_is_in_progress_wait_for'));
  if (!['prete', 'incomplete'].includes(b.statut)) throw new ErreurFichier(409, tr('backup.this_backup_cant_be_restored'));
  await db.query("UPDATE sauvegardes SET restauration_message = NULL, restauree_par = ? WHERE id = ?", [auteur, id]);
  await journaliser(auteur, 'site_restauration', s.nom, tr('backup.backup_from_x_utc', b.cree_le.toISOString().slice(0, 16).replace('T', ' ')), ip);
  await creer(siteId, 'avant_restauration', auteur, id);
}

async function restaurerMaintenant(id: number): Promise<void> {
  const b = (await lire(id))!;
  const c = contenu(b);
  await db.query("UPDATE sauvegardes SET restauration = 'en_cours' WHERE id = ?", [id]);
  const dossier = dossierSauvegarde(id);
  const cfg = JSON.parse(await readFile(path.join(dossier, 'config.json'), 'utf8')) as Awaited<ReturnType<typeof configuration>>;
  await verrou(b.site_id, async () => {
    const poser = async (zip: string): Promise<string> => {
      if (await existe(path.join(dossier, zip))) return (await extraire(path.join(dossier, zip), false)).contenu;
      const t = path.join(await nouveauTemp(), 'vide'); await mkdir(t); return t;
    };
    await remplacerRacine(b.site_id, await poser('fichiers.zip'));
    oublierTaille(b.site_id);
    if (await existe(path.join(dossier, 'depot.zip'))) {
      const x = await poser('depot.zip');
      await rm(dossierDepot(b.site_id), { recursive: true, force: true });
      await mkdir(path.dirname(dossierDepot(b.site_id)), { recursive: true });
      const { rename } = await import('node:fs/promises');
      await rename(x, dossierDepot(b.site_id));
    }
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(`UPDATE sites SET ${CHAMPS_SITE.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...CHAMPS_SITE.map((k) => cfg.site[k] ?? null), b.site_id]);
      await conn.query('DELETE FROM site_variables WHERE site_id = ?', [b.site_id]);
      for (const v of cfg.variables) await conn.query('INSERT INTO site_variables (site_id, nom, valeur, secret) VALUES (?, ?, ?, ?)', [b.site_id, v.nom, v.valeur, v.secret]);
      // Un dossier ajouté depuis la sauvegarde est gardé, avec ses données.
      for (const d of cfg.dossiers) await conn.query('INSERT IGNORE INTO site_dossiers (site_id, nom, chemin, type) VALUES (?, ?, ?, ?)', [b.site_id, d.nom, d.chemin, d.type]);
      await conn.commit();
    } catch (e) { await conn.rollback().catch(() => {}); throw e; } finally { conn.release(); }
    await marquerModifiee(b.site_id);
  });
  const volumes = Object.keys(c.volumes);
  if (!volumes.length && c.bdd === null) { await finRestauration(id, true, null); return; }
  const s = (await chargerSite(b.site_id))!;
  let bdd = await base(b.site_id);
  if (c.bdd !== null && !bdd) { await creerBase(b.site_id, b.restauree_par!, null); bdd = await base(b.site_id); }
  await ajouterTache('restaurer', s.nom, { espace_id: s.espace_id, sauvegarde_id: id, volumes, base: c.bdd !== null && bdd ? { nom: bdd.nom, utilisateur: bdd.utilisateur } : null }, b.restauree_par);
}

// Dernière étape : la version qui était en ligne au moment de la sauvegarde est relancée.
export async function finRestauration(id: number, ok: boolean, message: string | null, relancer = true): Promise<void> {
  const b = await lire(id);
  if (!b) return;
  let probleme = ok ? null : message ?? tr('backup.unknown_error');
  if (relancer && b.deploiement_id) {
    try {
      const dossier = dossierSauvegarde(id);
      if (!(await existe(fichierArchive(b.deploiement_id))) && (await existe(path.join(dossier, 'publie.zip')))) {
        for (const [nom, f] of [['publie.zip', fichierArchive(b.deploiement_id)], ['publie.source.zip', fichierSource(b.deploiement_id)], ['publie.json', fichierManifeste(b.deploiement_id)]]) {
          if (await existe(path.join(dossier, nom))) await copyFile(path.join(dossier, nom), f);
        }
        await db.query('UPDATE deploiements SET archive = ? WHERE id = ?', [`${b.deploiement_id}.zip`, b.deploiement_id]);
      }
      await remettreEnLigne(b.site_id, b.deploiement_id, b.restauree_par!, null, tr('backup.restore_of_a_backup'));
    } catch (e) { probleme = tr('backup.x_site_not_restarted_x', probleme ? `${probleme} ; ` : '', (e as Error).message); }
  }
  await db.query('UPDATE sauvegardes SET restauration = ?, restauration_message = ?, restauree_le = NOW() WHERE id = ?', [probleme ? 'echec' : 'reussie', probleme?.slice(0, 1900) ?? null, id]);
}

// ---------- Conservation ----------
export async function supprimer(b: Pick<Sauvegarde, 'id'>): Promise<void> {
  await db.query('DELETE FROM sauvegardes WHERE id = ?', [b.id]);
  await rm(dossierSauvegarde(b.id), { recursive: true, force: true });
}
// Une sauvegarde en cours de restauration, ou qui attend de l'être, n'est jamais supprimée.
export async function occupee(id: number): Promise<boolean> {
  const [l] = await db.query("SELECT 1 FROM sauvegardes WHERE (id = ? AND (statut = 'en_cours' OR restauration = 'en_cours')) OR (cible_id = ? AND statut = 'en_cours')", [id, id]);
  return (l as unknown[]).length > 0;
}
const semaine = (d: Date) => Math.floor((d.getTime() / 86400000 + 3) / 7); // semaines commençant le lundi (UTC)

export function aGarder(liste: { id: number; genre: Genre; statut: string; cree_le: Date }[]): Set<number> {
  const garder = new Set<number>();
  const bonnes = liste.filter((b) => b.statut !== 'echec').sort((a, b) => b.id - a.id);
  const autos = bonnes.filter((b) => b.genre === 'auto');
  autos.slice(0, AUTOS).forEach((b) => garder.add(b.id));
  const semaines = new Set<number>();
  for (const b of autos) { const w = semaine(b.cree_le); if (!semaines.has(w) && semaines.size < SEMAINES) { semaines.add(w); garder.add(b.id); } }
  bonnes.filter((b) => b.genre === 'manuelle').slice(0, MANUELLES).forEach((b) => garder.add(b.id));
  bonnes.filter((b) => b.genre === 'avant_restauration').slice(0, AVANT).forEach((b) => garder.add(b.id));
  liste.filter((b) => b.statut === 'echec').sort((a, b) => b.id - a.id).slice(0, 1).forEach((b) => garder.add(b.id)); // le dernier échec reste visible
  return garder;
}

export async function conserver(siteId: number): Promise<void> {
  const [l] = await db.query('SELECT id, genre, statut, cree_le FROM sauvegardes WHERE site_id = ?', [siteId]);
  const liste = l as { id: number; genre: Genre; statut: string; cree_le: Date }[];
  const garder = aGarder(liste);
  for (const b of liste) if (!garder.has(b.id) && !(await occupee(b.id))) await supprimer(b);
  // Plafond global : les plus anciennes d'abord, jamais la dernière bonne sauvegarde d'un site.
  const max = (await reglages()).max_go * 1024 ** 3;
  const [t] = await db.query("SELECT id, site_id, taille FROM sauvegardes WHERE statut IN ('prete','incomplete') ORDER BY id DESC");
  const toutes = t as { id: number; site_id: number; taille: number }[];
  let total = toutes.reduce((x, b) => x + Number(b.taille), 0);
  const vus = new Set<number>(); const supprimables = [];
  for (const b of toutes) { if (vus.has(b.site_id)) supprimables.push(b); else vus.add(b.site_id); }
  for (const b of supprimables.reverse()) {
    if (total <= max) break;
    if (await occupee(b.id)) continue;
    await supprimer(b); total -= Number(b.taille);
  }
}

// ---------- Réglages et planification ----------
export async function reglages(): Promise<{ heure: number; max_go: number; derniere: string }> {
  const [l] = await db.query("SELECT cle, valeur FROM reglages WHERE cle LIKE 'sauvegardes.%'");
  const r = Object.fromEntries((l as { cle: string; valeur: string }[]).map((x) => [x.cle.slice(12), x.valeur]));
  return { heure: Number(r.heure ?? 4), max_go: Number(r.max_go ?? 5), derniere: r.derniere ?? '' };
}
function maintenantIci(): { jour: string; heure: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', { timeZone: config.fuseau, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { jour: `${p.year}-${p.month}-${p.day}`, heure: Number(p.hour) };
}

let nuitEnCours = false;
// Chaque nuit à l'heure réglée (rattrapage possible pendant 3 heures si Core était arrêté), site par site.
export async function planifier(log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }, forcer = false): Promise<void> {
  if (nuitEnCours) return;
  const r = await reglages(); const n = maintenantIci();
  if (!forcer && (r.derniere === n.jour || (n.heure - r.heure + 24) % 24 >= 3)) return;
  nuitEnCours = true;
  try {
    await db.query("UPDATE reglages SET valeur = ? WHERE cle = 'sauvegardes.derniere'", [n.jour]);
    const [l] = await db.query('SELECT id, nom FROM sites ORDER BY id');
    let faites = 0; let inchangees = 0;
    for (const s of l as { id: number; nom: string }[]) {
      const [v] = await db.query('SELECT type FROM sites WHERE id = ?', [s.id]);
      if (!(v as { type: string | null }[])[0]?.type && !(await existe(racineSite(s.id)))) continue; // adresse réservée, rien à sauvegarder
      try { const x = await creer(s.id, 'auto', null); if (x.id) faites++; else inchangees++; }
      catch (e) {
        log.warn({ site: s.nom, erreur: (e as Error).message }, 'backup failed');
        if ((e as ErreurFichier).code === 507) await db.query("INSERT INTO sauvegardes (site_id, genre, statut, message, fini_le) VALUES (?, 'auto', 'echec', ?, NOW())", [s.id, (e as Error).message]);
      }
    }
    log.info({ started: faites, unchanged: inchangees }, 'nightly backups started');
  } finally { nuitEnCours = false; }
}

// Dossiers sans ligne (site supprimé) effacés ; sauvegardes et restaurations restées « en cours » sans tâche : échec.
export async function menageSauvegardes(): Promise<void> {
  const [l] = await db.query("SELECT id, statut, restauration, cree_le < NOW() - INTERVAL 10 MINUTE AS vieille FROM sauvegardes");
  const lignes = l as { id: number; statut: string; restauration: string | null; vieille: number }[];
  const ids = new Set(lignes.map((b) => String(b.id)));
  for (const n of await readdir(dossierSauvegardes()).catch(() => [] as string[])) if (/^\d+$/.test(n) && !ids.has(n)) await rm(path.join(dossierSauvegardes(), n), { recursive: true, force: true });
  const actives = async (type: string, id: number) => {
    const [t] = await db.query("SELECT 1 FROM taches WHERE type = ? AND statut IN ('en_attente','prise') AND JSON_VALUE(donnees, '$.sauvegarde_id') = ?", [type, id]);
    return (t as unknown[]).length > 0;
  };
  for (const b of lignes) {
    if (b.statut === 'en_cours' && b.vieille && !(await actives('sauvegarder', b.id))) await terminer(b.id, false, tr('backup.interrupted'));
    if (b.restauration === 'en_cours') {
      const [d] = await db.query("SELECT 1 FROM sauvegardes WHERE cible_id = ? AND fini_le > NOW() - INTERVAL 10 MINUTE", [b.id]);
      if (!(d as unknown[]).length && !(await actives('restaurer', b.id))) await finRestauration(b.id, false, tr('backup.interrupted'), false);
    }
  }
}
