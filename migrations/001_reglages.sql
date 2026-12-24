-- Réglages généraux de Hostrae (clé / valeur), modifiables par un administrateur.
CREATE TABLE IF NOT EXISTS reglages (
  cle VARCHAR(100) PRIMARY KEY,
  valeur VARCHAR(500) NOT NULL,
  description VARCHAR(255) NULL,
  modifie_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Limites par défaut d'un nouvel espace (modifiables espace par espace).
INSERT IGNORE INTO reglages (cle, valeur, description) VALUES
  ('espace.memoire_mo', '512', 'Mémoire par défaut d''un espace, en Mo'),
  ('espace.processeur', '0.5', 'Processeurs par défaut d''un espace'),
  ('espace.disque_go', '3', 'Disque par défaut d''un espace, en Go'),
  ('espace.sites_max', '3', 'Nombre de sites par défaut d''un espace');
