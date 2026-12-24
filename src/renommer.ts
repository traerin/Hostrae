// Renommer un site (livraison 015) : nouvelle adresse, et l'ancienne redirigée 30 jours vers la nouvelle.
// Une seule ancienne adresse par site : renommer à nouveau libère la précédente, donc personne ne bloque plus de noms
// qu'il n'a de sites. Un administrateur (ou le propriétaire) peut libérer l'ancienne adresse avant la fin.
import { tr } from './langue.js';
import { db } from './db.js';
import { config } from './config.js';
import { ErreurFichier } from './fichiers.js';
import { verifierNom } from './noms.js';
import { chargerSite, remettreEnLigne } from './publication.js';
import { ajouterTache } from './taches.js';
import { journaliser } from './journal.js';

export const DUREE_ALIAS_JOURS = 30;

export async function aliasDe(siteId: number): Promise<{ nom: string; expire_le: Date } | undefined> {
  const [l] = await db.query('SELECT nom, expire_le FROM site_alias WHERE site_id = ?', [siteId]);
  return (l as { nom: string; expire_le: Date }[])[0];
}

export async function renommer(siteId: number, brut: string, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  if (!s) throw new ErreurFichier(404, tr('access.site_not_found'));
  if (s.espace_statut !== 'actif') throw new ErreurFichier(409, tr('variables.suspended_by_an_administrator_nothing_can_be'));
  if (s.statut === 'deploiement') throw new ErreurFichier(409, tr('rename.a_publication_is_in_progress_wait_for'));
  const nouveau = brut.trim().toLowerCase();
  if (nouveau === s.nom) throw new ErreurFichier(400, tr('rename.thats_already_the_sites_name'));
  const alias = await aliasDe(siteId);
  const retourAuPrecedent = alias?.nom === nouveau; // revenir à l'ancienne adresse redirigée vers ce site : permis
  if (!retourAuPrecedent) {
    let v;
    try { v = await verifierNom(nouveau); } catch (e) { throw new ErreurFichier(503, (e as Error).message); }
    if (!v.disponible) throw new ErreurFichier(409, v.raison ?? tr('rename.name_unavailable'));
  }
  const ancien = s.nom;
  const enLigne = !!(s.type && s.deploiement_actif);
  try { await db.query('UPDATE sites SET nom = ? WHERE id = ?', [nouveau, siteId]); }
  catch (e) { if ((e as { code?: string }).code === 'ER_DUP_ENTRY') throw new ErreurFichier(409, tr('rename.this_name_has_just_been_taken')); throw e; }
  // L'ancienne adresse précédente (s'il y en avait une) est libérée ; la nouvelle ancienne adresse est redirigée.
  if (alias) {
    await db.query('DELETE FROM site_alias WHERE site_id = ?', [siteId]);
    if (!retourAuPrecedent) await ajouterTache('alias_retirer', nouveau, { nom: alias.nom }, auteur);
  }
  if (enLigne) {
    await db.query('INSERT INTO site_alias (site_id, nom, expire_le) VALUES (?, ?, NOW() + INTERVAL ? DAY)', [siteId, ancien, DUREE_ALIAS_JOURS]);
    if (retourAuPrecedent) await ajouterTache('alias_retirer', nouveau, { nom: nouveau }, auteur);
    await ajouterTache('renommer', nouveau, { ancien, nouveau, espace_id: s.espace_id, alias: true, domaine: config.domaineSites }, auteur);
  } else if (s.type) {
    await ajouterTache('renommer', nouveau, { ancien, nouveau, espace_id: s.espace_id, alias: false, domaine: config.domaineSites }, auteur);
  }
  await journaliser(auteur, 'site_renomme', `${nouveau}.${config.domaineSites}`, tr('rename.old_name_x', ancien), ip);
  // Relance la version en ligne sous le nouveau nom (même version).
  if (enLigne) await remettreEnLigne(siteId, s.deploiement_actif!, auteur, ip, tr('rename.new_address_x_x_old_x', nouveau, config.domaineSites, ancien));
  return { nom: nouveau, ancien, redirection: enLigne };
}

export async function libererAlias(siteId: number, auteur: number, ip: string | null) {
  const s = await chargerSite(siteId);
  const a = await aliasDe(siteId);
  if (!s || !a) throw new ErreurFichier(404, tr('rename.no_old_address_being_redirected'));
  await db.query('DELETE FROM site_alias WHERE site_id = ?', [siteId]);
  await ajouterTache('alias_retirer', s.nom, { nom: a.nom }, auteur);
  await journaliser(auteur, 'site_alias_libere', `${a.nom}.${config.domaineSites}`, tr('rename.redirected_to_x', s.nom), ip);
}

// Fin des redirections : tous les jours.
export async function menageAlias(): Promise<void> {
  const [l] = await db.query('SELECT a.site_id, a.nom, s.nom AS site FROM site_alias a JOIN sites s ON s.id = a.site_id WHERE a.expire_le <= NOW()');
  for (const x of l as { site_id: number; nom: string; site: string }[]) {
    await db.query('DELETE FROM site_alias WHERE site_id = ?', [x.site_id]);
    await ajouterTache('alias_retirer', x.site, { nom: x.nom }, null);
  }
}
