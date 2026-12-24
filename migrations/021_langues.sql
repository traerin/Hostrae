-- Langue de l'interface, propre à chaque personne (NULL = pas encore choisie). Les comptes existants gardent le français.
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS langue VARCHAR(5) NULL;
UPDATE utilisateurs SET langue = 'fr' WHERE langue IS NULL;
-- Textes enregistrés sous forme neutre (clé + valeurs), un peu plus longs qu'une phrase.
ALTER TABLE journal MODIFY cible VARCHAR(400) NULL, MODIFY details VARCHAR(2000) NULL;
ALTER TABLE sites MODIFY etat_detail VARCHAR(2000) NULL, MODIFY git_erreur VARCHAR(2000) NULL;
ALTER TABLE deploiements MODIFY message VARCHAR(2000) NULL;
ALTER TABLE site_bases MODIFY message VARCHAR(2000) NULL;
ALTER TABLE sauvegardes MODIFY message VARCHAR(2000) NULL, MODIFY restauration_message VARCHAR(2000) NULL;
ALTER TABLE alertes MODIFY titre VARCHAR(400) NOT NULL, MODIFY detail VARCHAR(2000) NULL;
UPDATE noms_reserves SET motif = CONCAT(CHAR(2), 'names.system', CHAR(31), '[]', CHAR(3)) WHERE motif = 'Système';
UPDATE noms_reserves SET motif = CONCAT(CHAR(2), 'names.private_services', CHAR(31), '[]', CHAR(3)) WHERE motif = 'Services privés';
UPDATE noms_reserves SET motif = CONCAT(CHAR(2), 'names.hostrae_interface', CHAR(31), '[]', CHAR(3)) WHERE motif = 'Interface Hostrae';
UPDATE noms_reserves SET motif = CONCAT(CHAR(2), 'names.test_site', CHAR(31), '[]', CHAR(3)) WHERE motif = 'Site de test';
