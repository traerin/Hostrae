-- Livraison 019 : supervision. Mesures par tranches de 5 minutes (gardées 8 jours), alertes, envoi d'e-mails.
CREATE TABLE IF NOT EXISTS mesures_sites (
  site_id INT UNSIGNED NOT NULL,
  le DATETIME NOT NULL,
  n SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  memoire BIGINT UNSIGNED NOT NULL DEFAULT 0,
  cpu DECIMAL(7,2) NOT NULL DEFAULT 0,
  trafic BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, le),
  INDEX (le),
  CONSTRAINT fk_mesures_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS mesures_runtime (
  le DATETIME PRIMARY KEY,
  n SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  memoire BIGINT UNSIGNED NOT NULL,
  memoire_totale BIGINT UNSIGNED NOT NULL,
  cpu DECIMAL(5,2) NOT NULL,
  disque BIGINT UNSIGNED NOT NULL,
  disque_total BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Une alerte est ouverte tant que « fin » est vide. mail_debut / mail_fin : e-mail traité (envoyé, ou sans objet).
CREATE TABLE IF NOT EXISTS alertes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cle VARCHAR(80) NOT NULL,
  type VARCHAR(30) NOT NULL,
  site_id INT UNSIGNED NULL,
  espace_id INT UNSIGNED NULL,
  titre VARCHAR(190) NOT NULL,
  detail VARCHAR(500) NULL,
  debut DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fin DATETIME NULL,
  mail_debut DATETIME NULL,
  mail_fin DATETIME NULL,
  INDEX (cle, fin), INDEX (fin), INDEX (debut),
  CONSTRAINT fk_alertes_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
  CONSTRAINT fk_alertes_espace FOREIGN KEY (espace_id) REFERENCES espaces(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS alertes_email TINYINT(1) NOT NULL DEFAULT 1;
ALTER TABLE reglages MODIFY valeur VARCHAR(1000) NOT NULL;
INSERT IGNORE INTO reglages (cle, valeur) VALUES ('mail.actif', '0'), ('mail.hote', ''), ('mail.port', '587'), ('mail.utilisateur', ''),
  ('mail.mot_de_passe', ''), ('mail.expediteur', ''), ('mail.erreur', '');
-- Dossier de configuration : reprendre les fichiers que l'image contient à cet endroit.
ALTER TABLE taches MODIFY type ENUM('deployer','arreter','demarrer','supprimer','journaux','bdd_creer','bdd_mdp','bdd_supprimer',
  'donnees_export','donnees_import','donnees_supprimer','renommer','alias_retirer','limites','sauvegarder','restaurer','originaux') NOT NULL;
