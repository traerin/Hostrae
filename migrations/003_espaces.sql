-- Espaces (demandés par un utilisateur, validés par un administrateur), sites, membres, noms réservés.
CREATE TABLE IF NOT EXISTS espaces (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  libelle VARCHAR(100) NOT NULL,
  proprietaire_id INT UNSIGNED NOT NULL,
  statut ENUM('en_attente','actif','refuse','suspendu') NOT NULL DEFAULT 'en_attente',
  memoire_mo INT UNSIGNED NOT NULL,
  processeur DECIMAL(4,2) NOT NULL,
  disque_go INT UNSIGNED NOT NULL,
  sites_max INT UNSIGNED NOT NULL,
  motif VARCHAR(255) NULL,
  demande_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decide_par INT UNSIGNED NULL,
  decide_le DATETIME NULL,
  INDEX (proprietaire_id),
  CONSTRAINT fk_espaces_proprietaire FOREIGN KEY (proprietaire_id) REFERENCES utilisateurs(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sites (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  espace_id INT UNSIGNED NOT NULL,
  nom VARCHAR(40) NOT NULL UNIQUE,
  statut ENUM('reserve','arrete','en_ligne','erreur') NOT NULL DEFAULT 'reserve',
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX (espace_id),
  CONSTRAINT fk_sites_espace FOREIGN KEY (espace_id) REFERENCES espaces(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS membres (
  espace_id INT UNSIGNED NOT NULL,
  utilisateur_id INT UNSIGNED NOT NULL,
  ajoute_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (espace_id, utilisateur_id),
  CONSTRAINT fk_membres_espace FOREIGN KEY (espace_id) REFERENCES espaces(id) ON DELETE CASCADE,
  CONSTRAINT fk_membres_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS noms_reserves (
  nom VARCHAR(40) PRIMARY KEY,
  motif VARCHAR(255) NULL,
  ajoute_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO noms_reserves (nom) VALUES
  ('www'), ('app'), ('api'), ('admin'), ('mail'), ('smtp'), ('imap'), ('ftp'), ('ns1'), ('ns2'), ('private'), ('hostrae'), ('status'), ('static'), ('cdn');

-- Une invitation peut rattacher le nouveau compte à un espace (invitation d'un collaborateur par le propriétaire).
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS espace_id INT UNSIGNED NULL;
