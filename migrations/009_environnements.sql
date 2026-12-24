-- Livraison 011 : environnement d'exécution des sites (statique, PHP, Node.js, site construit par Node.js).
ALTER TABLE sites ADD COLUMN IF NOT EXISTS env_type ENUM('auto','statique','php','node','construit') NOT NULL DEFAULT 'auto';
ALTER TABLE sites ADD COLUMN IF NOT EXISTS env_version VARCHAR(10) NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS env_installer VARCHAR(300) NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS env_construire VARCHAR(300) NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS env_demarrer VARCHAR(300) NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS env_port INT UNSIGNED NULL;
ALTER TABLE sites ADD COLUMN IF NOT EXISTS env_sortie VARCHAR(300) NULL;
ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS environnement VARCHAR(60) NULL;
ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS env_json TEXT NULL;
ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS journal MEDIUMTEXT NULL;
