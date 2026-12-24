// Configuration d'exécution d'un site : variables d'environnement et base MariaDB (livraison 013).
// Les valeurs sont chiffrées dans la base (src/secrets.ts) ; l'agent les demande à Core au moment d'exécuter
// une tâche (elles ne sont jamais écrites dans la table « taches »).
import { tr } from './langue.js';
import { db } from './db.js';
import { chiffrer, dechiffrer, motDePasseAleatoire } from './secrets.js';
import { ErreurFichier } from './fichiers.js';
import { chargerSite, remettreEnLigne, dossiersAPublier } from './publication.js';
import { ajouterTache } from './taches.js';
import { journaliser } from './journal.js';

export const MAX_VARIABLES = 50;
export const MAX_VALEUR = 4096;
const FORMAT_NOM = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// Noms gérés par Hostrae : le port et l'adresse d'écoute, et les variables de la base du site.
export const VARIABLES_BDD = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'DATABASE_URL'] as const;
const RESERVES = new Set(['PORT', 'HOST', 'HOME', 'PATH', 'HOSTNAME', ...VARIABLES_BDD]);
export const HOTE_BDD = 'bdd';
export const PORT_BDD = 3306;

export function validerNom(nom: unknown): string {
  if (typeof nom !== 'string' || !FORMAT_NOM.test(nom)) {
    throw new ErreurFichier(400, tr('variables.invalid_variable_name_letters_digits_and_not'));
  }
  if (RESERVES.has(nom.toUpperCase()) || /^HOSTRAE_/i.test(nom)) throw new ErreurFichier(400, tr('variables.x_is_reserved_by_hostrae', nom));
  return nom;
}
export function validerValeur(v: unknown): string {
  if (typeof v !== 'string') throw new ErreurFichier(400, tr('variables.invalid_value'));
  if (v.length > MAX_VALEUR) throw new ErreurFichier(400, tr('variables.value_too_long_x_characters_at_most', MAX_VALEUR));
  if (/[\r\n\u0000]/.test(v)) throw new ErreurFichier(400, tr('variables.a_value_must_fit_on_a_single'));
  return v;
}

// Base d'un site : « s_<nom> » (les tirets deviennent « _ »), même nom pour son utilisateur.
export function nomsBase(nomSite: string): { nom: string; utilisateur: string } {
  const n = `s_${nomSite.replace(/-/g, '_')}`;
  return { nom: n, utilisateur: n };
}

export async function marquerModifiee(siteId: number): Promise<void> {
  await db.query('UPDATE sites SET config_modifiee_le = NOW() WHERE id = ?', [siteId]);
}

interface LigneVariable { id: number; nom: string; valeur: string; secret: number; modifie_le: Date }
interface LigneBase { site_id: number; nom: string; utilisateur: string; mot_de_passe: string; statut: string; message: string | null; cree_le: Date }

// Pour l'interface : les valeurs secrètes ne sont jamais renvoyées.
export async function listerVariables(siteId: number) {
  const [l] = await db.query('SELECT id, nom, valeur, secret, modifie_le FROM site_variables WHERE site_id = ? ORDER BY nom', [siteId]);
  return (l as LigneVariable[]).map((v) => ({ id: v.id, nom: v.nom, secret: !!v.secret, valeur: v.secret ? null : lire(v.valeur), modifie_le: v.modifie_le }));
}
function lire(valeur: string): string | null {
  try { return dechiffrer(valeur); } catch { return null; } // clé perdue : valeur à ressaisir
}

export async function base(siteId: number): Promise<LigneBase | undefined> {
  const [l] = await db.query('SELECT * FROM site_bases WHERE site_id = ?', [siteId]);
  return (l as LigneBase[])[0];
}

export async function etatConfiguration(siteId: number) {
  const s = await chargerSite(siteId);
  const b = await base(siteId);
  const [l] = await db.query(
    `SELECT s.config_modifiee_le, d.cree_le AS deploye_le FROM sites s LEFT JOIN deploiements d ON d.id = s.deploiement_actif WHERE s.id = ?`, [siteId]);
  const x = (l as { config_modifiee_le: Date | null; deploye_le: Date | null }[])[0];
  return {
    variables: await listerVariables(siteId),
    base: b ? {
      statut: b.statut, message: b.message, echec_mot_de_passe: /password_not_changed|^Mot de passe/.test(b.message ?? ''), cree_le: b.cree_le, hote: HOTE_BDD, port: PORT_BDD, nom: b.nom, utilisateur: b.utilisateur,
      variables: [...VARIABLES_BDD]
    } : null,
    // La version en ligne a été lancée avant la dernière modification : il faut l'appliquer.
    a_appliquer: !!(s?.deploiement_actif && x?.config_modifiee_le && x.deploye_le && new Date(x.config_modifiee_le) > new Date(x.deploye_le)),
    max_variables: MAX_VARIABLES, max_valeur: MAX_VALEUR, reserves: [...RESERVES]
  };
}

// Pour l'agent : toutes les variables en clair, plus celles de la base si elle est prête.
export async function variablesPourAgent(siteId: number): Promise<{ variables: Record<string, string>; bdd: boolean; illisibles: string[] }> {
  const [l] = await db.query('SELECT nom, valeur FROM site_variables WHERE site_id = ? ORDER BY nom', [siteId]);
  const variables: Record<string, string> = {};
  const illisibles: string[] = [];
  for (const v of l as { nom: string; valeur: string }[]) {
    const x = lire(v.valeur);
    if (x === null) illisibles.push(v.nom); else variables[v.nom] = x;
  }
  const b = await base(siteId);
  const prete = b?.statut === 'prete';
  if (b && prete) {
    const mdp = lire(b.mot_de_passe) ?? '';
    Object.assign(variables, {
      DB_HOST: HOTE_BDD, DB_PORT: String(PORT_BDD), DB_NAME: b.nom, DB_USER: b.utilisateur, DB_PASSWORD: mdp,
      DATABASE_URL: `mysql://${b.utilisateur}:${encodeURIComponent(mdp)}@${HOTE_BDD}:${PORT_BDD}/${b.nom}`
    });
  }
  return { variables, bdd: prete, illisibles };
}

export async function enregistrerVariable(siteId: number, nom: string, valeur: string, secret: boolean, auteur: number, ip: string | null, idExistant?: number) {
  validerNom(nom); validerValeur(valeur);
  const [n] = await db.query('SELECT COUNT(*) AS n FROM site_variables WHERE site_id = ?', [siteId]);
  const [dup] = await db.query('SELECT id FROM site_variables WHERE site_id = ? AND UPPER(nom) = UPPER(?)', [siteId, nom]);
  const doublon = (dup as { id: number }[])[0];
  if (doublon && doublon.id !== idExistant) throw new ErreurFichier(409, tr('variables.the_variable_x_already_exists', nom));
  if (idExistant) {
    const [r] = await db.query('UPDATE site_variables SET nom = ?, valeur = ?, secret = ? WHERE id = ? AND site_id = ?', [nom, chiffrer(valeur), secret ? 1 : 0, idExistant, siteId]);
    if (!(r as { affectedRows: number }).affectedRows) throw new ErreurFichier(404, tr('variables.variable_not_found'));
  } else {
    if (Number((n as { n: number }[])[0].n) >= MAX_VARIABLES) throw new ErreurFichier(409, tr('variables.x_variables_per_site_at_most', MAX_VARIABLES));
    await db.query('INSERT INTO site_variables (site_id, nom, valeur, secret) VALUES (?, ?, ?, ?)', [siteId, nom, chiffrer(valeur), secret ? 1 : 0]);
  }
  await marquerModifiee(siteId);
  await journaliser(auteur, 'site_variables', String(siteId), tr(idExistant ? 'variables.updated_x' : 'variables.added_x', nom, secret ? tr('variables.secret_3') : ''), ip);
}

export async function supprimerVariable(siteId: number, id: number, auteur: number, ip: string | null) {
  const [l] = await db.query('SELECT nom FROM site_variables WHERE id = ? AND site_id = ?', [id, siteId]);
  const v = (l as { nom: string }[])[0];
  if (!v) throw new ErreurFichier(404, tr('variables.variable_not_found'));
  await db.query('DELETE FROM site_variables WHERE id = ?', [id]);
  await marquerModifiee(siteId);
  await journaliser(auteur, 'site_variables', String(siteId), tr('variables.deleted_x', v.nom), ip);
}

// Base de données : création (ou nouvel essai après un échec), nouveau mot de passe, suppression.
export async function creerBase(siteId: number, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
  if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
  const b = await base(siteId);
  if (b && b.statut !== 'erreur') throw new ErreurFichier(409, b.statut === 'creation' ? tr('variables.the_database_is_being_created') : tr('variables.this_site_already_has_its_database'));
  const n = nomsBase(s.nom);
  if (b) await db.query("UPDATE site_bases SET statut = 'creation', message = NULL WHERE site_id = ?", [siteId]);
  else await db.query('INSERT INTO site_bases (site_id, nom, utilisateur, mot_de_passe) VALUES (?, ?, ?, ?)', [siteId, n.nom, n.utilisateur, chiffrer(motDePasseAleatoire())]);
  await ajouterTache('bdd_creer', s.nom, { espace_id: s.espace_id, base: n }, auteur);
  await journaliser(auteur, 'site_bdd', `${s.nom}`, b ? tr('variables.new_creation_attempt') : tr('variables.creation'), ip);
}

export async function nouveauMotDePasse(siteId: number, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  const b = await base(siteId);
  if (!s || !b) throw new ErreurFichier(404, tr('variables.this_site_has_no_database'));
  if (b.statut === 'creation') throw new ErreurFichier(409, tr('variables.an_operation_is_already_in_progress_on'));
  await db.query("UPDATE site_bases SET mot_de_passe = ?, statut = 'creation', message = ? WHERE site_id = ?", [chiffrer(motDePasseAleatoire()), tr('database.changing_the_password'), siteId]);
  await ajouterTache('bdd_mdp', s.nom, { espace_id: s.espace_id, base: { nom: b.nom, utilisateur: b.utilisateur } }, auteur);
  await journaliser(auteur, 'site_bdd', s.nom, tr('variables.new_password'), ip);
}

export async function supprimerBase(siteId: number, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  const b = await base(siteId);
  if (!s || !b) throw new ErreurFichier(404, tr('variables.this_site_has_no_database'));
  await db.query('DELETE FROM site_bases WHERE site_id = ?', [siteId]);
  await ajouterTache('bdd_supprimer', s.nom, { espace_id: s.espace_id, base: { nom: b.nom, utilisateur: b.utilisateur } }, auteur);
  await marquerModifiee(siteId);
  await journaliser(auteur, 'site_bdd', s.nom, 'suppression', ip);
}

export async function motDePasseBase(siteId: number): Promise<string> {
  const b = await base(siteId);
  if (!b) throw new ErreurFichier(404, tr('variables.this_site_has_no_database'));
  const m = lire(b.mot_de_passe);
  if (m === null) throw new ErreurFichier(500, tr('variables.unreadable_password_encryption_key_changed_r'));
  return m;
}

// Relance la version en ligne, sous le même nom de version, pour qu'elle prenne les variables actuelles.
export async function appliquer(siteId: number, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
  if (!s.deploiement_actif) throw new ErreurFichier(409, tr('variables.the_site_isnt_online_yet_the_settings'));
  const absents = await dossiersAPublier(s);
  if (absents.length) throw new ErreurFichier(409, tr('variables.the_kept_folder_x_was_added_after', absents[0]));
  return remettreEnLigne(siteId, s.deploiement_actif, auteur, ip, tr('variables.version_restarted_with_the_current_settings'));
}

// Données de suppression pour l'agent (noms seulement : aucun secret).
export async function baseASupprimer(siteId: number): Promise<{ nom: string; utilisateur: string } | null> {
  const b = await base(siteId);
  return b ? { nom: b.nom, utilisateur: b.utilisateur } : null;
}
