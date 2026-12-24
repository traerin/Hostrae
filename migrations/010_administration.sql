-- Livraison 012 : partie Administration (dernière connexion, liens de réinitialisation du mot de passe).
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS derniere_connexion DATETIME NULL;
UPDATE utilisateurs u SET derniere_connexion = (SELECT MAX(le) FROM journal j WHERE j.acteur_id = u.id AND j.action = 'connexion') WHERE derniere_connexion IS NULL;

CREATE TABLE IF NOT EXISTS reinitialisations (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  jeton_hash CHAR(64) NOT NULL UNIQUE,
  utilisateur_id INT UNSIGNED NOT NULL,
  cree_par INT UNSIGNED NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expire_le DATETIME NOT NULL,
  utilisee_le DATETIME NULL,
  CONSTRAINT fk_reinit_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE CASCADE,
  CONSTRAINT fk_reinit_auteur FOREIGN KEY (cree_par) REFERENCES utilisateurs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
