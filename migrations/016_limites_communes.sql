-- Livraison 017.1 : mémoire et processeur partagés par tous les conteneurs d'un espace (slice systemd sur Runtime).
ALTER TABLE taches MODIFY type ENUM('deployer','arreter','demarrer','supprimer','journaux','bdd_creer','bdd_mdp','bdd_supprimer',
  'donnees_export','donnees_import','donnees_supprimer','renommer','alias_retirer','limites') NOT NULL;
-- Un conteneur n'entre dans le groupe de son espace qu'à son lancement : les sites en ligne sont signalés « à appliquer ».
UPDATE sites SET config_modifiee_le = NOW() WHERE deploiement_actif IS NOT NULL;
