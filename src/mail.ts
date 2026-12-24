// Envoi d'e-mails par un compte SMTP existant (livraison 019). Réglé par le super administrateur ; le mot de passe est chiffré
// comme les variables des sites et n'est jamais renvoyé au navigateur. Toujours chiffré en transit (TLS exigé).
import { LANGUE_DEFAUT, langueConnue, tr, traduire } from './langue.js';
import { enHtml, enTexte, type Message } from './gabarit.js';
import nodemailer from 'nodemailer';
import { db } from './db.js';
import { chiffrer, dechiffrer } from './secrets.js';

export interface ReglageMail { actif: boolean; hote: string; port: number; utilisateur: string; expediteur: string; mot_de_passe_defini: boolean; erreur: string }

async function lus(): Promise<Record<string, string>> {
  const [l] = await db.query("SELECT cle, valeur FROM reglages WHERE cle LIKE 'mail.%'");
  return Object.fromEntries((l as { cle: string; valeur: string }[]).map((x) => [x.cle.slice(5), x.valeur]));
}
const poser = (cle: string, valeur: string) => db.query('UPDATE reglages SET valeur = ? WHERE cle = ?', [valeur, `mail.${cle}`]);

export async function reglageMail(): Promise<ReglageMail> {
  const r = await lus();
  return { actif: r.actif === '1', hote: r.hote ?? '', port: Number(r.port || 587), utilisateur: r.utilisateur ?? '', expediteur: r.expediteur ?? '', mot_de_passe_defini: !!r.mot_de_passe, erreur: r.erreur ?? '' };
}
export async function enregistrerMail(b: { actif: boolean; hote: string; port: number; utilisateur: string; expediteur: string; mot_de_passe?: string }): Promise<void> {
  const avant = await lus();
  // Serveur ou compte changé sans nouveau mot de passe : l'ancien n'est pas envoyé à un autre serveur.
  const change = avant.hote !== b.hote || avant.utilisateur !== b.utilisateur;
  await poser('hote', b.hote); await poser('port', String(b.port)); await poser('utilisateur', b.utilisateur); await poser('expediteur', b.expediteur);
  if (b.mot_de_passe) await poser('mot_de_passe', chiffrer(b.mot_de_passe));
  else if (change) await poser('mot_de_passe', '');
  await poser('actif', b.actif ? '1' : '0'); await poser('erreur', '');
}

function expliquer(e: unknown): string {
  const x = e as { code?: string; responseCode?: number; message?: string };
  if (x.code === 'EAUTH') return tr('mail.username_or_password_refused_by_the_outgoing');
  if (x.code === 'EDNS' || /ENOTFOUND|EAI_AGAIN/.test(x.message ?? '')) return tr('mail.outgoing_server_not_found_check_its_name');
  if (x.code === 'ETIMEDOUT' || x.code === 'ECONNECTION' || x.code === 'ESOCKET') return tr('mail.cant_connect_to_the_outgoing_server_x', (x.message ?? x.code).slice(0, 150));
  if (x.code === 'EENVELOPE') return tr('mail.address_refused_by_the_outgoing_server_x', (x.message ?? '').slice(0, 150));
  return (x.message ?? tr('mail.sending_failed')).slice(0, 250);
}

// Envoie un message (HTML et texte simple). Erreur en clair si l'envoi échoue.
export async function envoyerMail(a: string, sujetNeutre: string, neutre: Message, code?: string | null): Promise<void> {
  const l = langueConnue(code) ? code : LANGUE_DEFAUT; // langue du destinataire
  const sujet = traduire(sujetNeutre, l).replace(/\s+/g, ' ').slice(0, 200); const message = traduire(neutre, l);
  const r = await lus();
  if (!r.hote || !r.expediteur) throw new Error(tr('mail.email_sending_isnt_set_up'));
  if (r.utilisateur && !r.mot_de_passe) { const m = tr('mail.enter_the_password_again_it_is_erased'); await poser('erreur', m); throw new Error(m); }
  const port = Number(r.port || 587);
  const transport = nodemailer.createTransport({
    host: r.hote, port, secure: port === 465, requireTLS: port !== 465 && process.env.MAIL_SANS_TLS !== 'oui', ignoreTLS: process.env.MAIL_SANS_TLS === 'oui', // sans TLS : tests locaux seulement
    ...(r.utilisateur ? { auth: { user: r.utilisateur, pass: r.mot_de_passe ? dechiffrer(r.mot_de_passe) : '' } } : {}),
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000, disableFileAccess: true, disableUrlAccess: true
  });
  try {
    await transport.sendMail({ from: { name: 'Hostrae', address: r.expediteur }, to: { name: '', address: a }, subject: sujet, text: enTexte(message), html: enHtml(message, l) });
    if (r.erreur) await poser('erreur', '');
  } catch (e) {
    const m = expliquer(e);
    await poser('erreur', m);
    throw Object.assign(new Error(m), { adresse: (e as { code?: string }).code === 'EENVELOPE' });
  } finally { transport.close(); }
}
