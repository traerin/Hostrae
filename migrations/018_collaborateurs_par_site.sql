-- Livraison 018.1 : un collaborateur est ajouté à des sites précis, plus à tout l'espace.
-- Les collaborateurs actuels gardent l'accès aux sites qui existent. L'ancienne table « membres » n'est plus lue ;
-- elle reste pour un retour à la 018 (une personne retirée depuis en est aussi effacée).
CREATE TABLE IF NOT EXISTS site_membres (
  site_id INT UNSIGNED NOT NULL,
  utilisateur_id INT UNSIGNED NOT NULL,
  ajoute_le DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (site_id, utilisateur_id),
  INDEX (utilisateur_id),
  CONSTRAINT fk_site_membres_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
  CONSTRAINT fk_site_membres_utilisateur FOREIGN KEY (utilisateur_id) REFERENCES utilisateurs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO site_membres (site_id, utilisateur_id, ajoute_le)
  SELECT s.id, m.utilisateur_id, m.ajoute_le FROM membres m JOIN sites s ON s.espace_id = m.espace_id;

-- Sites donnés à la personne quand elle acceptera son invitation.
CREATE TABLE IF NOT EXISTS invitation_sites (
  invitation_id INT UNSIGNED NOT NULL,
  site_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (invitation_id, site_id),
  CONSTRAINT fk_invitation_sites_invitation FOREIGN KEY (invitation_id) REFERENCES invitations(id) ON DELETE CASCADE,
  CONSTRAINT fk_invitation_sites_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO invitation_sites (invitation_id, site_id)
  SELECT i.id, s.id FROM invitations i JOIN sites s ON s.espace_id = i.espace_id WHERE i.espace_id IS NOT NULL AND i.utilisee_le IS NULL;
