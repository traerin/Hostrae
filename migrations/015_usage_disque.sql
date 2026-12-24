-- Livraison 017 : place occupée sur Runtime par chaque site, mesurée par l'agent (volumes de données, base MariaDB,
-- images construites, fichiers écrits dans les conteneurs). Ajoutée aux fichiers du site (Core) dans le disque de l'espace.
CREATE TABLE IF NOT EXISTS site_usage (
  site_id INT UNSIGNED PRIMARY KEY,
  volumes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  bdd BIGINT UNSIGNED NOT NULL DEFAULT 0,
  images BIGINT UNSIGNED NOT NULL DEFAULT 0,
  conteneurs BIGINT UNSIGNED NOT NULL DEFAULT 0,
  detail_json TEXT NULL,
  mesure_le DATETIME NOT NULL,
  CONSTRAINT fk_usage_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
