-- Livraison 018 : sauvegardes par site (fichiers, version en ligne, réglages, variables, volumes, base) et restauration.
CREATE TABLE IF NOT EXISTS sauvegardes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_id INT UNSIGNED NOT NULL,
  genre ENUM('auto','manuelle','avant_restauration') NOT NULL,
  statut ENUM('en_cours','prete','incomplete','echec') NOT NULL DEFAULT 'en_cours',
  message VARCHAR(500) NULL,
  deploiement_id INT UNSIGNED NULL,
  version VARCHAR(100) NULL,
  contenu_json TEXT NULL,
  taille BIGINT UNSIGNED NOT NULL DEFAULT 0,
  pause_ms INT UNSIGNED NULL,
  empreinte CHAR(64) NULL,
  cible_id INT UNSIGNED NULL,
  restauration ENUM('en_cours','reussie','echec') NULL,
  restauration_message VARCHAR(500) NULL,
  restauree_le DATETIME NULL,
  restauree_par INT UNSIGNED NULL,
  cree_par INT UNSIGNED NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fini_le DATETIME NULL,
  KEY ix_sauvegardes_site (site_id, cree_le),
  CONSTRAINT fk_sauvegardes_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO reglages (cle, valeur) VALUES ('sauvegardes.heure', '4'), ('sauvegardes.max_go', '5'), ('sauvegardes.derniere', '');

ALTER TABLE taches MODIFY type ENUM('deployer','arreter','demarrer','supprimer','journaux','bdd_creer','bdd_mdp','bdd_supprimer',
  'donnees_export','donnees_import','donnees_supprimer','renommer','alias_retirer','limites','sauvegarder','restaurer') NOT NULL;
-- Un espace n'a plus de nom : il est désigné par son propriétaire. La colonne reste (vide), pour un retour à la 017.1.
ALTER TABLE espaces MODIFY libelle VARCHAR(100) NOT NULL DEFAULT '';
-- Image Docker : port trouvé par l'agent dans l'image (EXPOSE) quand il n'est pas indiqué.
ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS port_detecte TINYINT(1) NOT NULL DEFAULT 0;
