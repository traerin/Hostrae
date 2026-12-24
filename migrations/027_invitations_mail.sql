-- Invitations envoyées par e-mail (livraison 029) : date du dernier envoi réussi, et raison du dernier échec.
ALTER TABLE invitations
  ADD COLUMN IF NOT EXISTS envoye_le DATETIME NULL,
  ADD COLUMN IF NOT EXISTS erreur_envoi VARCHAR(500) NULL;
