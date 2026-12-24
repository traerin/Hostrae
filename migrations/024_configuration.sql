-- Livraison 023 : le domaine vient du fichier .env (SITES_DOMAIN), plus de la base.
DELETE FROM reglages WHERE cle = 'domaine.sites';
-- Installation neuve (aucun compte) : pas de noms réservés propres à l'installation d'origine.
DELETE FROM noms_reserves WHERE nom IN ('music', 'player', 'cine', 'beszel', 'sysadmin') AND NOT EXISTS (SELECT 1 FROM utilisateurs);
