-- Livraison 024 : apparence des cartes (« Mes sites ») et visites.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS couleur VARCHAR(10) NULL, ADD COLUMN IF NOT EXISTS image_carte DATETIME NULL;
-- Sites existants : des couleurs différentes, à tour de rôle dans chaque espace.
UPDATE sites s JOIN (SELECT id, (ROW_NUMBER() OVER (PARTITION BY espace_id ORDER BY id) - 1) MOD 5 AS r FROM sites) x ON x.id = s.id
   SET s.couleur = ELT(x.r + 1, 'orange', 'bleu', 'jaune', 'rose', 'vert') WHERE s.couleur IS NULL;
ALTER TABLE sites MODIFY couleur VARCHAR(10) NOT NULL DEFAULT 'orange';
-- Contenu de la carte : choix de chaque personne. Pas de ligne = visites.
CREATE TABLE IF NOT EXISTS cartes (
  utilisateur_id INT UNSIGNED NOT NULL,
  site_id INT UNSIGNED NOT NULL,
  contenu VARCHAR(12) NOT NULL,
  PRIMARY KEY (utilisateur_id, site_id),
  CONSTRAINT fk_cartes_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE CASCADE,
  CONSTRAINT fk_cartes_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Visites par jour : des totaux seulement, aucune adresse.
CREATE TABLE IF NOT EXISTS visites_sites (
  site_id INT UNSIGNED NOT NULL,
  jour DATE NOT NULL,
  nombre INT UNSIGNED NOT NULL,
  PRIMARY KEY (site_id, jour),
  CONSTRAINT fk_visites_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
ALTER TABLE journal ADD INDEX IF NOT EXISTS idx_journal_cible (cible, id);
