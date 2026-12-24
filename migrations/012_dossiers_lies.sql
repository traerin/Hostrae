-- Livraison 014 : dossiers liés des sites Docker (configuration : depuis l'explorateur, lecture seule pour le site ;
-- données : gardées sur Runtime entre les mises en ligne), et leurs exports / imports.
CREATE TABLE IF NOT EXISTS site_dossiers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_id INT UNSIGNED NOT NULL,
  nom VARCHAR(40) NOT NULL,
  chemin VARCHAR(255) NOT NULL,
  type ENUM('configuration','donnees') NOT NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dossier_nom (site_id, nom),
  UNIQUE KEY uq_dossier_chemin (site_id, chemin),
  CONSTRAINT fk_dossiers_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS transferts (
  tache_id BIGINT UNSIGNED PRIMARY KEY,
  site_id INT UNSIGNED NOT NULL,
  dossier VARCHAR(40) NOT NULL,
  sens ENUM('export','import') NOT NULL,
  taille BIGINT UNSIGNED NULL,
  cree_par INT UNSIGNED NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_transferts_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE taches MODIFY type ENUM('deployer','arreter','demarrer','supprimer','journaux','bdd_creer','bdd_mdp','bdd_supprimer',
  'donnees_export','donnees_import','donnees_supprimer') NOT NULL;
