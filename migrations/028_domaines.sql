-- Noms de domaine des utilisateurs (livraison 030). Un domaine peut être demandé sur plusieurs sites : son DNS désigne le bon.
-- site_id NULL : le site a été supprimé, il reste à retirer le domaine de Cloudflare.
CREATE TABLE IF NOT EXISTS domaines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_id INT UNSIGNED NULL,
  domaine VARCHAR(253) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  statut ENUM('dns','certificat','actif','erreur','retrait') NOT NULL DEFAULT 'dns',
  message VARCHAR(500) NULL,
  cloudflare_id VARCHAR(64) NULL,
  principal TINYINT(1) NOT NULL DEFAULT 0,
  cree_par INT UNSIGNED NULL,
  cree_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actif_le DATETIME NULL,
  verifie_le DATETIME NULL,
  prochaine_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY domaine_site (site_id, domaine),
  KEY par_domaine (domaine),
  KEY a_verifier (prochaine_le),
  CONSTRAINT fk_domaine_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE SET NULL,
  CONSTRAINT fk_domaine_auteur FOREIGN KEY (cree_par) REFERENCES utilisateurs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
