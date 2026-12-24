-- Livraison 014.1 : suspension d'un site seul ; qui a suspendu (pour savoir qui peut lever) ; vraie dernière activité.
ALTER TABLE sites
  ADD COLUMN IF NOT EXISTS suspendu_le DATETIME NULL,
  ADD COLUMN IF NOT EXISTS suspendu_par INT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS suspendu_role VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS suspension_motif VARCHAR(255) NULL;
ALTER TABLE espaces
  ADD COLUMN IF NOT EXISTS suspendu_le DATETIME NULL,
  ADD COLUMN IF NOT EXISTS suspendu_par INT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS suspendu_role VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS suspension_motif VARCHAR(255) NULL;
-- Espaces déjà suspendus avant cette livraison : considérés comme suspendus par le super administrateur.
UPDATE espaces SET suspendu_le = NOW(), suspendu_role = 'super_admin' WHERE statut = 'suspendu' AND suspendu_le IS NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS vu_le DATETIME NULL;
