-- Phase 5 : source de chaque site (explorateur de fichiers, Git plus tard, image Docker), versions numérotées.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS source ENUM('fichiers','git','image') NOT NULL DEFAULT 'fichiers';
UPDATE sites SET source = 'image' WHERE type = 'image';
ALTER TABLE sites ADD COLUMN IF NOT EXISTS publication_auto TINYINT(1) NOT NULL DEFAULT 0;

ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS numero INT UNSIGNED NULL;
ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS origine ENUM('archive','fichiers','image','restauration') NULL;
ALTER TABLE deploiements ADD COLUMN IF NOT EXISTS restaure_de INT UNSIGNED NULL;
UPDATE deploiements d
  JOIN (SELECT id, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY id) AS n FROM deploiements) x ON x.id = d.id
   SET d.numero = x.n WHERE d.numero IS NULL;
UPDATE deploiements SET origine = IF(type = 'image', 'image', 'archive') WHERE origine IS NULL;
