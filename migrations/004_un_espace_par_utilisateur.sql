-- Chaque utilisateur possède au plus un espace (il y crée ses sites, dans la limite de l'espace).
ALTER TABLE espaces ADD UNIQUE INDEX IF NOT EXISTS uq_espaces_proprietaire (proprietaire_id);
