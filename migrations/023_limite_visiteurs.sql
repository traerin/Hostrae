-- Livraison 022 : limite de requêtes par visiteur, posée devant chaque site par Traefik.
-- Requêtes par seconde et par visiteur : NULL = valeur générale, 0 = aucune limite. Pointe autorisée : quatre fois la valeur.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS limite_requetes INT UNSIGNED NULL;
INSERT IGNORE INTO reglages (cle, valeur) VALUES ('protection.requetes', '50');
-- Requêtes refusées, par minute (une ligne seulement s'il y en a eu), et l'adresse qui en a le plus.
CREATE TABLE IF NOT EXISTS refus_sites (
  site_id INT UNSIGNED NOT NULL,
  le DATETIME NOT NULL,
  nombre INT UNSIGNED NOT NULL,
  adresse VARCHAR(45) NULL,
  adresse_nombre INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, le),
  INDEX (le),
  CONSTRAINT fk_refus_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
