-- Livraison 018.4 : le conteneur tourne mais rien ne répond sur le port prévu. L'agent essaie toutes les 30 secondes.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS muet_depuis DATETIME NULL;
