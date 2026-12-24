import { db } from './db.js';
import { config } from './config.js';

export type TypeTache = 'deployer' | 'arreter' | 'demarrer' | 'supprimer' | 'journaux' | 'bdd_creer' | 'bdd_mdp' | 'bdd_supprimer' | 'donnees_export' | 'donnees_import' | 'donnees_supprimer' | 'renommer' | 'alias_retirer' | 'limites' | 'originaux' | 'sauvegarder' | 'restaurer' | 'apercu' | 'apercu_retirer';

// Ajoute une tâche pour l'agent de Runtime. Les données contiennent tout ce dont l'agent a besoin :
// il ne lit jamais la base, et une tâche reste exécutable même si le site a été supprimé entre-temps.
export async function ajouterTache(type: TypeTache, siteNom: string, donnees: Record<string, unknown>, auteur: number | null): Promise<number> {
  const [r] = await db.query('INSERT INTO taches (type, site_nom, donnees, cree_par) VALUES (?, ?, ?, ?)', [
    type, siteNom, JSON.stringify({ site: siteNom, domaine: config.domaineSites, ...donnees }), auteur
  ]);
  return (r as { insertId: number }).insertId;
}

// Tâches de suppression pour tous les sites déployés d'un espace (suppression d'un compte ou d'un espace).
export async function supprimerSitesDeLEspace(espaceId: number, auteur: number | null): Promise<void> {
  const [l] = await db.query(
    `SELECT s.nom, b.nom AS bdd_nom, b.utilisateur AS bdd_utilisateur, a.nom AS alias FROM sites s LEFT JOIN site_bases b ON b.site_id = s.id
       LEFT JOIN site_alias a ON a.site_id = s.id
      WHERE s.espace_id = ? AND (s.type IS NOT NULL OR b.site_id IS NOT NULL OR a.site_id IS NOT NULL)`, [espaceId]);
  for (const s of l as { nom: string; bdd_nom: string | null; bdd_utilisateur: string | null; alias: string | null }[]) {
    await ajouterTache('supprimer', s.nom, { espace_id: espaceId, bdd: s.bdd_nom ? { nom: s.bdd_nom, utilisateur: s.bdd_utilisateur } : null, alias: s.alias }, auteur);
  }
}
