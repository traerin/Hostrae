-- Livraison 015 : sites Docker Compose (images existantes) et renommage d'un site.
ALTER TABLE sites MODIFY source ENUM('fichiers','git','image','compose') NOT NULL DEFAULT 'fichiers';
ALTER TABLE sites MODIFY type ENUM('statique','image','compose') NULL;
ALTER TABLE deploiements MODIFY type ENUM('statique','image','compose') NOT NULL;
ALTER TABLE deploiements MODIFY origine ENUM('archive','fichiers','image','restauration','compose') NULL;
-- Compose contrôlé et réécrit par Core (ce que l'agent exécute), gardé avec la version pour l'historique.
ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS compose_json MEDIUMTEXT NULL;

-- Ancienne adresse d'un site renommé : redirigée 30 jours vers la nouvelle ; une seule par site (renommer à
-- nouveau libère la précédente), donc jamais plus de noms bloqués que de sites.
CREATE TABLE IF NOT EXISTS site_alias (
  site_id INT UNSIGNED PRIMARY KEY,
  nom VARCHAR(40) NOT NULL UNIQUE,
  expire_le DATETIME NOT NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_alias_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE taches MODIFY type ENUM('deployer','arreter','demarrer','supprimer','journaux','bdd_creer','bdd_mdp','bdd_supprimer',
  'donnees_export','donnees_import','donnees_supprimer','renommer','alias_retirer') NOT NULL;
