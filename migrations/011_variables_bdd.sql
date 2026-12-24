-- Livraison 013 : variables d'environnement des sites et base MariaDB par site (valeurs chiffrées, voir src/secrets.ts).
CREATE TABLE IF NOT EXISTS site_variables (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_id INT UNSIGNED NOT NULL,
  nom VARCHAR(64) NOT NULL,
  valeur TEXT NOT NULL,
  secret TINYINT(1) NOT NULL DEFAULT 0,
  modifie_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_variable (site_id, nom),
  CONSTRAINT fk_variables_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS site_bases (
  site_id INT UNSIGNED PRIMARY KEY,
  nom VARCHAR(64) NOT NULL,
  utilisateur VARCHAR(80) NOT NULL,
  mot_de_passe TEXT NOT NULL,
  statut ENUM('creation','prete','erreur') NOT NULL DEFAULT 'creation',
  message VARCHAR(255) NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_bases_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Dernière modification des variables ou de la base : à comparer avec la version en ligne (« à appliquer »).
ALTER TABLE sites ADD COLUMN IF NOT EXISTS config_modifiee_le DATETIME NULL;

ALTER TABLE taches MODIFY type ENUM('deployer','arreter','demarrer','supprimer','journaux','bdd_creer','bdd_mdp','bdd_supprimer') NOT NULL;
