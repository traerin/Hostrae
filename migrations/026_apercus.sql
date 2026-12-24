-- Aperçu des modifications avant publication (livraison 028). Une adresse par site, gardée d'un aperçu à l'autre (un seul certificat) ;
-- la clé du lien change à chaque nouvel aperçu et n'est gardée que chiffrée.
CREATE TABLE IF NOT EXISTS apercus (
  site_id INT UNSIGNED PRIMARY KEY,
  nom VARCHAR(40) NOT NULL UNIQUE,
  cle VARCHAR(300) NULL,
  statut ENUM('preparation','pret','erreur','arrete') NOT NULL DEFAULT 'arrete',
  message TEXT NULL,
  journal MEDIUMTEXT NULL,
  empreinte CHAR(64) NULL,
  avec_base TINYINT(1) NOT NULL DEFAULT 0,
  cree_par INT UNSIGNED NULL,
  cree_le DATETIME NULL,
  expire_le DATETIME NULL,
  CONSTRAINT fk_apercu_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
ALTER TABLE taches MODIFY type ENUM('deployer','arreter','demarrer','supprimer','journaux','bdd_creer','bdd_mdp','bdd_supprimer',
  'donnees_export','donnees_import','donnees_supprimer','renommer','alias_retirer','limites','sauvegarder','restaurer','originaux','apercu','apercu_retirer') NOT NULL;
