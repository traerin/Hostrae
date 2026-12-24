-- Forme neutre du nom de l'environnement (livraison 021.2) : un peu plus longue que son texte.
ALTER TABLE deploiements MODIFY environnement VARCHAR(400) NULL;
