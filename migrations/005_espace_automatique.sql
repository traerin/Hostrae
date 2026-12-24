-- Chaque compte (sauf collaborateur) a son espace, créé avec le compte. Plus de demande ni de validation.
UPDATE espaces SET statut = 'actif', motif = NULL WHERE statut IN ('en_attente', 'refuse');

INSERT INTO espaces (libelle, proprietaire_id, statut, memoire_mo, processeur, disque_go, sites_max)
SELECT CONCAT('Espace de ', u.nom), u.id, 'actif',
       (SELECT CAST(valeur AS UNSIGNED) FROM reglages WHERE cle = 'espace.memoire_mo'),
       (SELECT CAST(valeur AS DECIMAL(4,2)) FROM reglages WHERE cle = 'espace.processeur'),
       (SELECT CAST(valeur AS UNSIGNED) FROM reglages WHERE cle = 'espace.disque_go'),
       (SELECT CAST(valeur AS UNSIGNED) FROM reglages WHERE cle = 'espace.sites_max')
  FROM utilisateurs u
 WHERE u.role IN ('super_admin', 'admin', 'utilisateur')
   AND NOT EXISTS (SELECT 1 FROM espaces e WHERE e.proprietaire_id = u.id);
