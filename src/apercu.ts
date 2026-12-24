// Aperçu des modifications avant publication (livraison 028) : le brouillon est lancé à part, une heure, à une adresse propre au site.
// Le site en ligne n'est pas touché : autre conteneur, autre limite de mémoire (hors de celle de l'espace, pour ne pas le faire tomber),
// et copie de sa base de données. Sites « Mes fichiers » et GitHub seulement ; un aperçu à la fois par espace.
// Accès : l'adresse n'est pas un secret (les certificats sont publiés dans des registres). Traefik demande donc à Core, à chaque
// requête, si le visiteur a la clé du lien ; elle arrive dans l'adresse, puis reste dans un cookie de l'aperçu.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';
import { verifierPublication } from './disque.js';
import { effectif } from './environnement.js';
import { creerArchive, ErreurFichier, existe, manifeste, parcourir, racineSite, verrou, type Manifeste } from './fichiers.js';
import { journaliser } from './journal.js';
import { tr } from './langue.js';
import { chargerSite, dossierPublie } from './publication.js';
import { chiffrer, dechiffrer } from './secrets.js';
import { ajouterTache } from './taches.js';

export const DUREE_MINUTES = 60;
const MEMOIRE_MAX_MO = 1024;
export const NOM_APERCU = /^preview-[a-z0-9]{14}$/;
export const archiveApercu = (siteId: number) => path.join(config.dossierArchives, `apercu-${siteId}.zip`);
const empreinteDe = (m: Manifeste) => createHash('sha256').update(JSON.stringify(Object.entries(m).map(([c, x]) => [c, x.sha256]).sort((a, b) => (a[0] < b[0] ? -1 : 1)))).digest('hex');
const nouveauNom = () => `preview-${Array.from({ length: 14 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[randomInt(36)]).join('')}`;

interface Ligne { site_id: number; nom: string; cle: string | null; statut: 'preparation' | 'pret' | 'erreur' | 'arrete'; message: string | null; journal: string | null; empreinte: string | null; avec_base: number; cree_le: Date | null; expire_le: Date | null }
const ligne = async (siteId: number) => ((await db.query('SELECT * FROM apercus WHERE site_id = ?', [siteId]))[0] as Ligne[])[0];

export async function lancerApercu(siteId: number, auteur: number, ip: string | null): Promise<void> {
  await verrou(siteId, async () => {
    const s = await chargerSite(siteId);
    if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
    if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
    if (!['fichiers', 'git'].includes(s.source)) throw new ErreurFichier(409, tr('preview.not_available_for_docker_sites'));
    await verifierPublication(s);
    const [autres] = await db.query("SELECT s.nom FROM apercus a JOIN sites s ON s.id = a.site_id WHERE s.espace_id = ? AND s.id <> ? AND a.statut IN ('preparation','pret') LIMIT 1", [s.espace_id, s.id]);
    const autre = (autres as { nom: string }[])[0];
    if (autre) throw new ErreurFichier(409, tr('preview.already_open_for_x_stop_it_first', autre.nom));
    const avant = await ligne(s.id);
    if (avant?.statut === 'preparation') throw new ErreurFichier(409, tr('preview.already_being_prepared'));
    const base = racineSite(s.id); const elements = await parcourir(base).catch(() => []);
    if (!elements.some((e) => e.type === 'fichier')) throw new ErreurFichier(409, tr('publish.the_site_has_no_files_to_publish'));
    const publie = await dossierPublie(s);
    if (!(await existe(publie))?.isDirectory()) throw new ErreurFichier(409, tr('publish.the_published_folder_x_doesnt_exist_in', s.git_dossier));
    await mkdir(config.dossierArchives, { recursive: true });
    await rm(archiveApercu(s.id), { force: true });
    await creerArchive(publie, archiveApercu(s.id));
    const env = await effectif(s, publie);
    const [b] = await db.query("SELECT nom, utilisateur FROM site_bases WHERE site_id = ? AND statut = 'prete'", [s.id]);
    const bdd = (b as { nom: string; utilisateur: string }[])[0] ?? null;
    // Mise à jour d'un aperçu ouvert : même lien, une heure de plus.
    const garde = avant?.statut === 'pret' && avant.cle ? avant.cle : null;
    const nom = avant?.nom ?? nouveauNom();
    await db.query(
      `INSERT INTO apercus (site_id, nom, cle, statut, empreinte, avec_base, cree_par, cree_le, expire_le) VALUES (?, ?, ?, 'preparation', ?, ?, ?, NOW(), NOW() + INTERVAL ? MINUTE)
       ON DUPLICATE KEY UPDATE cle = VALUES(cle), statut = 'preparation', message = NULL, journal = NULL, empreinte = VALUES(empreinte), avec_base = VALUES(avec_base),
         cree_par = VALUES(cree_par), cree_le = NOW(), expire_le = VALUES(expire_le)`,
      [s.id, nom, garde ?? chiffrer(randomBytes(24).toString('base64url')), empreinteDe(await manifeste(base, elements)), bdd ? 1 : 0, auteur, DUREE_MINUTES]);
    const memoire = Math.min(MEMOIRE_MAX_MO, s.memoire_mo || MEMOIRE_MAX_MO); const processeur = Math.min(1, Number(s.processeur) || 1);
    await ajouterTache('apercu', nom, {
      espace_id: s.espace_id, site_id: s.id, type: 'statique', bdd,
      env: { type: env.type, version: env.version, installer: env.installer, construire: env.construire, demarrer: env.demarrer, port: env.port, sortie: env.sortie },
      limites: { memoire_mo: memoire, processeur }
    }, auteur);
    await journaliser(auteur, 'site_apercu', `${s.nom}.${config.domaineSites}`, null, ip);
  });
}

const baseCopiee = (nom: string) => `s_${nom.replace(/-/g, '_')}`; // même calcul dans l'agent
const demanderRetrait = (nom: string, espaceId: number | null, auteur: number | null) =>
  ajouterTache('apercu_retirer', nom, { espace_id: espaceId, bdd: { nom: baseCopiee(nom), utilisateur: baseCopiee(nom) } }, auteur);

export async function arreterApercu(siteId: number, auteur: number | null = null): Promise<boolean> {
  const a = await ligne(siteId);
  if (!a || !['preparation', 'pret'].includes(a.statut)) return false;
  await db.query("UPDATE apercus SET statut = 'arrete', cle = NULL, expire_le = NULL WHERE site_id = ?", [siteId]);
  const [e] = await db.query('SELECT espace_id FROM sites WHERE id = ?', [siteId]);
  await db.query("UPDATE taches SET statut = 'echec', fini_le = NOW() WHERE site_nom = ? AND type = 'apercu' AND statut = 'en_attente'", [a.nom]);
  await demanderRetrait(a.nom, (e as { espace_id: number }[])[0]?.espace_id ?? null, auteur);
  await rm(archiveApercu(siteId), { force: true });
  return true;
}

// Chaque minute : heure passée, site ou espace suspendu.
export async function menageApercus(): Promise<void> {
  const [l] = await db.query(
    `SELECT a.site_id FROM apercus a JOIN sites s ON s.id = a.site_id JOIN espaces e ON e.id = s.espace_id
      WHERE a.statut IN ('preparation','pret') AND (a.expire_le < NOW() OR s.suspendu_le IS NOT NULL OR e.statut <> 'actif')`);
  for (const x of l as { site_id: number }[]) await arreterApercu(x.site_id);
}
// L'agent signale un aperçu que Core ne connaît plus (site ou compte supprimé…) : il est retiré.
export async function retirerInconnus(noms: string[]): Promise<void> {
  const vus = noms.filter((n) => NOM_APERCU.test(n)); if (!vus.length) return;
  const [l] = await db.query("SELECT nom FROM apercus WHERE nom IN (?) AND statut IN ('preparation','pret')", [vus]);
  const [t] = await db.query("SELECT site_nom FROM taches WHERE site_nom IN (?) AND statut IN ('en_attente','prise')", [vus]);
  const connus = new Set([...(l as { nom: string }[]).map((x) => x.nom), ...(t as { site_nom: string }[]).map((x) => x.site_nom)]);
  for (const n of vus) if (!connus.has(n)) await demanderRetrait(n, null, null);
}

// Aperçu en préparation que sert cette tâche ; rien si elle a été remplacée par une plus récente, ou l'aperçu arrêté.
export async function apercuDeTache(tache: number): Promise<number | null> {
  const [l] = await db.query(
    `SELECT a.site_id FROM taches t JOIN apercus a ON a.nom = t.site_nom WHERE t.id = ? AND t.type = 'apercu' AND a.statut = 'preparation'
        AND t.id = (SELECT MAX(x.id) FROM taches x WHERE x.site_nom = t.site_nom AND x.type = 'apercu')`, [tache]);
  return (l as { site_id: number }[])[0]?.site_id ?? null;
}
// Résultat de la tâche. Arrêté ou relancé entre-temps : ce résultat ne compte plus.
export async function finApercu(tache: number, ok: boolean, message: string | null, sortie?: string): Promise<void> {
  const siteId = await apercuDeTache(tache); if (!siteId) return;
  await rm(archiveApercu(siteId), { force: true });
  if (sortie) await db.query("UPDATE apercus SET journal = RIGHT(CONCAT(COALESCE(journal, ''), ?), 200000) WHERE site_id = ?", [sortie, siteId]);
  if (ok) { await db.query("UPDATE apercus SET statut = 'pret', expire_le = NOW() + INTERVAL ? MINUTE WHERE site_id = ?", [DUREE_MINUTES, siteId]); return; }
  await arreterApercu(siteId);
  await db.query("UPDATE apercus SET statut = 'erreur', message = ? WHERE site_id = ?", [(message ?? tr('git.unknown_error')).slice(0, 1900), siteId]);
}
export async function noterJournal(siteId: number, texte: string): Promise<void> {
  await db.query("UPDATE apercus SET journal = RIGHT(CONCAT(COALESCE(journal, ''), ?), 200000) WHERE site_id = ?", [texte, siteId]);
}

// Pour l'explorateur. « actuel » : fichiers du brouillon, pour savoir si l'aperçu ouvert est dépassé.
export async function etatApercu(siteId: number, source: string, actuel: Manifeste) {
  if (!['fichiers', 'git'].includes(source)) return null;
  const a = await ligne(siteId);
  if (!a || a.statut === 'arrete') return { statut: 'aucun' };
  let cle = ''; if (a.statut === 'pret') try { cle = dechiffrer(a.cle ?? ''); } catch { /* clé de chiffrement changée */ }
  return {
    statut: a.statut, message: a.message, journal: a.statut === 'erreur' ? a.journal : null, avec_base: !!a.avec_base, expire_le: a.expire_le,
    adresse: cle ? `https://${a.nom}.${config.domaineSites}/?preview=${cle}` : null, depasse: a.empreinte !== empreinteDe(actuel)
  };
}

// Question de Traefik. Renvoie : laisser passer, poser le cookie puis revenir sans la clé dans l'adresse, ou refuser.
export async function verifierAcces(hote: string, uri: string, cookie: string | undefined): Promise<{ ok: true } | { ok: false; retour?: string; cle?: string; secondes?: number }> {
  const nom = hote.toLowerCase().replace(/:\d+$/, '').replace(`.${config.domaineSites}`, '');
  if (!NOM_APERCU.test(nom)) return { ok: false };
  const [l] = await db.query("SELECT cle, TIMESTAMPDIFF(SECOND, NOW(), expire_le) AS reste FROM apercus WHERE nom = ? AND statut IN ('pret','preparation') AND expire_le > NOW()", [nom]);
  const a = (l as { cle: string | null; reste: number }[])[0]; if (!a?.cle) return { ok: false };
  let attendu: string; try { attendu = dechiffrer(a.cle); } catch { return { ok: false }; }
  const juste = (x: string | null | undefined) => !!x && /^[\w-]+$/.test(x) && x.length === attendu.length && timingSafeEqual(Buffer.from(x), Buffer.from(attendu));
  let u: URL; try { u = new URL(uri.replace(/^\/{2,}/, '/'), 'http://x'); } catch { return { ok: false }; }
  if (u.searchParams.has('preview') && juste(u.searchParams.get('preview'))) {
    u.searchParams.delete('preview');
    // Adresse complète : Traefik remplacerait une adresse courte par la sienne vers Core.
    return { ok: false, retour: `https://${nom}.${config.domaineSites}${u.pathname.replace(/^\/{2,}/, '/')}${u.search}`, cle: attendu, secondes: Math.max(60, Number(a.reste)) };
  }
  return juste(cookie) ? { ok: true } : { ok: false };
}
export async function apercuOuvert(nom: string): Promise<boolean> {
  if (!NOM_APERCU.test(nom)) return false;
  const [l] = await db.query("SELECT 1 FROM apercus WHERE nom = ? AND statut IN ('preparation','pret')", [nom]);
  return (l as unknown[]).length > 0;
}
