-- Mise en ligne des sites : déploiements, file de tâches pour l'agent de Runtime, état réel des sites.
ALTER TABLE sites MODIFY statut ENUM('reserve','deploiement','arrete','en_ligne','erreur') NOT NULL DEFAULT 'reserve';
ALTER TABLE sites ADD COLUMN IF NOT EXISTS type ENUM('statique','image') NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS image VARCHAR(255) NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS port INT UNSIGNED NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS deploiement_actif INT UNSIGNED NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS etat_detail VARCHAR(255) NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS etat_le DATETIME NULL;

CREATE TABLE IF NOT EXISTS deploiements (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_id INT UNSIGNED NOT NULL,
  type ENUM('statique','image') NOT NULL,
  image VARCHAR(255) NULL,
  port INT UNSIGNED NULL,
  archive VARCHAR(255) NULL,
  statut ENUM('en_attente','en_cours','reussi','echec') NOT NULL DEFAULT 'en_attente',
  message VARCHAR(1000) NULL,
  cree_par INT UNSIGNED NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fini_le DATETIME NULL,
  INDEX (site_id),
  CONSTRAINT fk_deploiements_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS taches (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  type ENUM('deployer','arreter','demarrer','supprimer','journaux') NOT NULL,
  site_nom VARCHAR(40) NOT NULL,
  donnees TEXT NOT NULL,
  statut ENUM('en_attente','prise','terminee','echec') NOT NULL DEFAULT 'en_attente',
  resultat MEDIUMTEXT NULL,
  cree_par INT UNSIGNED NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  prise_le DATETIME NULL,
  fini_le DATETIME NULL,
  INDEX (statut, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
