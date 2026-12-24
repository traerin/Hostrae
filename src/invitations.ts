// Envoi des invitations par e-mail (livraison 029). Seule l'empreinte du lien est gardée : un renvoi crée donc un nouveau lien et
// annule l'ancien. Le lien reste rendu à la personne qui invite, au cas où le message n'arrive pas.
import type { FastifyRequest } from 'fastify';
import { empreinteJeton, nouveauJeton } from './auth.js';
import { config } from './config.js';
import { db } from './db.js';
import { langueDe, tr } from './langue.js';
import { envoyerMail, reglageMail } from './mail.js';

export const DUREE_INVITATION_MS = 7 * 24 * 3600 * 1000;
export type Envoi = 'envoye' | 'echec' | 'non_regle' | 'limite';
export interface Resultat { envoi: Envoi; erreur_envoi: string | null }

// Freins : ces messages partent vers des adresses choisies par les utilisateurs, avec le compte e-mail de l'installation.
const JOUR = 24 * 3600 * 1000; const PAR_PERSONNE = 20; const PAR_ADRESSE = 5;
const passages = new Map<string, number[]>();
function frein(cles: [string, number][]): boolean {
  const t = Date.now();
  if (passages.size > 5000) for (const [k, l] of passages) if (l.every((x) => x < t - JOUR)) passages.delete(k);
  const listes = cles.map(([k, max]) => ({ k, max, l: (passages.get(k) ?? []).filter((x) => x > t - JOUR) }));
  if (listes.some((x) => x.l.length >= x.max)) return true;
  for (const x of listes) passages.set(x.k, [...x.l, t]);
  return false;
}
// Un nom choisi librement ne doit pas glisser une adresse ou une publicité dans le message.
const nomSur = (nom: string, email: string): string => (/[:/@\u0000-\u001f]|\.\w{2,}|www/i.test(nom) || nom.length > 60 || !nom.trim() ? email : nom.trim());

export async function envoyerInvitation(req: FastifyRequest, id: number, jeton: string): Promise<Resultat> {
  const moi = req.utilisateur!; const admin = moi.role === 'super_admin' || moi.role === 'admin';
  const [l] = await db.query('SELECT email, role, espace_id FROM invitations WHERE id = ?', [id]);
  const inv = (l as { email: string; role: string; espace_id: number | null }[])[0];
  if (!inv) return { envoi: 'echec', erreur_envoi: null };
  if (!(await reglageMail()).actif) return { envoi: 'non_regle', erreur_envoi: null };
  if (frein([[`a:${inv.email}`, PAR_ADRESSE], ...(admin ? [] : [[`u:${moi.id}`, PAR_PERSONNE] as [string, number]])])) return { envoi: 'limite', erreur_envoi: null };
  const [ls] = await db.query('SELECT s.nom FROM invitation_sites x JOIN sites s ON s.id = x.site_id WHERE x.invitation_id = ? ORDER BY s.nom', [id]);
  const sites = (ls as { nom: string }[]).map((s) => s.nom); const nom = nomSur(moi.nom, moi.email);
  const lien = `${config.urlPublique}/invitation#${jeton}`;
  const quoi = inv.espace_id && sites.length ? tr(sites.length > 1 ? 'mail.invitation_shared_sites' : 'mail.invitation_shared_site')
    : tr(inv.role === 'admin' ? 'mail.invitation_admin' : inv.role === 'collaborateur' ? 'mail.invitation_collaborator' : 'mail.invitation_user');
  const sujet = inv.espace_id && sites.length === 1 ? tr('mail.invitation_subject_site', nom, sites[0]) : tr('mail.invitation_subject', nom);
  try {
    // La personne n'a pas encore de compte, donc pas de langue : celle de qui l'invite.
    await envoyerMail(inv.email, sujet, {
      titre: sujet, corps: [quoi],
      ...(inv.espace_id && sites.length ? { points: sites.slice(0, 20).map((s) => ({ titre: `${s}.${config.domaineSites}`, bon: true })) } : {}),
      suite: tr('mail.invitation_start'),
      bouton: { texte: tr('mail.invitation_button'), lien },
      notes: [tr('mail.invitation_validity'), tr('mail.invitation_unknown_sender', moi.email)],
      pied: `Hostrae · ${config.urlPublique}`
    }, langueDe(req));
    await db.query('UPDATE invitations SET envoye_le = NOW(), erreur_envoi = NULL WHERE id = ?', [id]);
    return { envoi: 'envoye', erreur_envoi: null };
  } catch (err) {
    const erreur = (err as Error).message.slice(0, 500);
    await db.query('UPDATE invitations SET envoye_le = NULL, erreur_envoi = ? WHERE id = ?', [erreur, id]);
    // Le détail du serveur d'envoi ne regarde que l'administration.
    return { envoi: 'echec', erreur_envoi: admin ? erreur : null };
  }
}

// Nouveau lien pour une invitation pas encore utilisée, expirée ou non. « espace » : limité aux invitations de cet espace.
export async function renvoyerInvitation(req: FastifyRequest, id: number, espace: number | null): Promise<{ code: number; corps: Record<string, unknown> }> {
  const [l] = await db.query(`SELECT i.id, i.email, i.envoye_le > NOW() - INTERVAL 2 MINUTE AS trop_tot, EXISTS (SELECT 1 FROM utilisateurs u WHERE u.email = i.email) AS compte
    FROM invitations i WHERE i.id = ? AND i.utilisee_le IS NULL${espace === null ? '' : ' AND i.espace_id = ?'}`, espace === null ? [id] : [id, espace]);
  const inv = (l as { id: number; email: string; trop_tot: number | null; compte: number }[])[0];
  if (!inv) return { code: 404, corps: { erreur: tr('space.invitation_not_found_or_already_used') } };
  if (inv.compte) return { code: 409, corps: { erreur: tr('invitations.an_account_already_exists_for_this_email') } };
  if (inv.trop_tot) return { code: 429, corps: { erreur: tr('invitations.just_sent_wait') } };
  const jeton = nouveauJeton(); const expire = new Date(Date.now() + DUREE_INVITATION_MS);
  // Condition reprise ici : deux clics au même moment ne donnent qu'un envoi (envoye_le est posé avant de contacter le serveur d'envoi).
  const [r] = await db.query('UPDATE invitations SET jeton_hash = ?, expire_le = ?, envoye_le = NOW(), erreur_envoi = NULL WHERE id = ? AND utilisee_le IS NULL AND (envoye_le IS NULL OR envoye_le <= NOW() - INTERVAL 2 MINUTE)', [empreinteJeton(jeton), expire, id]);
  if (!(r as { affectedRows: number }).affectedRows) return { code: 429, corps: { erreur: tr('invitations.just_sent_wait') } };
  const res = await envoyerInvitation(req, id, jeton);
  if (res.envoi !== 'envoye') await db.query('UPDATE invitations SET envoye_le = NULL WHERE id = ?', [id]);
  return { code: 200, corps: { lien: `${config.urlPublique}/invitation#${jeton}`, email: inv.email, expire_le: expire, ...res } };
}
