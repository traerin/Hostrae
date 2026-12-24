// Supervision (livraison 019) : activité d'un site (ses membres), alertes (chacun les siennes), état des machines et envoi
// d'e-mails (administrateurs ; réglage de l'envoi : super administrateur).
import { tr } from '../langue.js';
import type { FastifyInstance } from 'fastify';
import { connecte, roles } from '../auth.js';
import { siteAutorise, TOUS } from '../acces.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { journaliser } from '../journal.js';
import { intermediaire } from '../adresses.js';
import { derniereAdresse, protectionEnPlace, refusRecents } from '../protection.js';
import { enregistrerMail, envoyerMail, reglageMail } from '../mail.js';
import { agentPresent, courbeRuntime, courbeSite, dernierContact, dernierRuntime, disqueCore, type Periode } from '../supervision.js';

const ADMINS = roles('super_admin', 'admin');
const SUPER = roles('super_admin');
const periode = { type: 'object', properties: { period: { type: 'string', enum: ['24h', '7d'], default: '24h' } } } as const;
const ALERTE = 'a.id, a.type, a.site_id, a.titre, a.detail, a.debut, a.fin';

export async function alertesEnCours(): Promise<unknown[]> {
  const [l] = await db.query(`SELECT ${ALERTE} FROM alertes a WHERE a.fin IS NULL ORDER BY a.id DESC LIMIT 20`);
  return l as unknown[];
}

export default async function routesSupervision(app: FastifyInstance) {
  app.get('/api/sites/:id/activity', {
    preHandler: connecte, schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } }, querystring: periode }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const [a] = await db.query(`SELECT ${ALERTE} FROM alertes a WHERE a.site_id = ? ORDER BY a.fin IS NULL DESC, a.id DESC LIMIT 10`, [ok.s.id]);
    return { ...(await courbeSite(ok.s.id, (req.query as { period: Periode }).period)), limites: { memoire_mo: ok.s.memoire_mo, processeur: Number(ok.s.processeur) }, alertes: a };
  });

  // Alertes en cours qui me concernent : mes sites et mon espace.
  app.get('/api/alerts', { preHandler: connecte }, async (req) => {
    const [l] = await db.query(
      `SELECT ${ALERTE} FROM alertes a LEFT JOIN sites s ON s.id = a.site_id JOIN espaces e ON e.id = COALESCE(a.espace_id, s.espace_id)
        WHERE a.fin IS NULL AND e.proprietaire_id = ? ORDER BY a.id DESC`, [req.utilisateur!.id]);
    return { alertes: l };
  });

  app.get('/api/me/alerts', { preHandler: connecte }, async (req) => {
    const [l] = await db.query('SELECT alertes_email FROM utilisateurs WHERE id = ?', [req.utilisateur!.id]);
    return { email: !!(l as { alertes_email: number }[])[0]?.alertes_email, envoi_actif: (await reglageMail()).actif };
  });
  app.patch('/api/me/alerts', {
    preHandler: connecte, schema: { body: { type: 'object', additionalProperties: false, required: ['email'], properties: { email: { type: 'boolean' } } } }
  }, async (req) => {
    await db.query('UPDATE utilisateurs SET alertes_email = ? WHERE id = ?', [(req.body as { email: boolean }).email ? 1 : 0, req.utilisateur!.id]);
    return { ok: true };
  });

  app.get('/api/admin/monitoring', { preHandler: ADMINS, schema: { querystring: periode } }, async (req) => {
    const [enCours] = await db.query(`SELECT ${ALERTE}, p.nom AS proprietaire FROM alertes a LEFT JOIN sites s ON s.id = a.site_id LEFT JOIN espaces e ON e.id = COALESCE(a.espace_id, s.espace_id)
      LEFT JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE a.fin IS NULL ORDER BY a.id DESC LIMIT 100`);
    const [passees] = await db.query(`SELECT ${ALERTE}, p.nom AS proprietaire FROM alertes a LEFT JOIN sites s ON s.id = a.site_id LEFT JOIN espaces e ON e.id = COALESCE(a.espace_id, s.espace_id)
      LEFT JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE a.fin IS NOT NULL ORDER BY a.fin DESC LIMIT 20`);
    const [sites] = await db.query(
      `SELECT s.id, s.nom, p.nom AS proprietaire, d.memoire, d.cpu, j.trafic FROM sites s JOIN espaces e ON e.id = s.espace_id JOIN utilisateurs p ON p.id = e.proprietaire_id
         JOIN (SELECT site_id, MAX(le) AS le, SUM(trafic) AS trafic FROM mesures_sites WHERE le > NOW() - INTERVAL 24 HOUR GROUP BY site_id) j ON j.site_id = s.id
         JOIN mesures_sites d ON d.site_id = s.id AND d.le = j.le WHERE j.le > NOW() - INTERVAL 15 MINUTE ORDER BY d.memoire DESC LIMIT 200`);
    // Adresses reçues : celle de l'administrateur qui regarde, et la dernière vue par Traefik devant un site.
    const surSite = await derniereAdresse();
    const adresses = { hostrae: intermediaire(req.ip) === 'cloudflare' ? { type: 'cloudflare', adresse: req.ip } : null, sites: intermediaire(surSite) ? { type: intermediaire(surSite), adresse: surSite } : null };
    const courbe = await courbeRuntime((req.query as { period: Periode }).period);
    return {
      agent: { present: agentPresent(), contact: dernierContact() }, runtime: await dernierRuntime(), core: await disqueCore(), ...courbe, domaine: config.domaineSites,
      adresses, protection: protectionEnPlace(), refus: await refusRecents(),
      en_cours: enCours, passees, sites: (sites as Record<string, unknown>[]).map((x) => ({ ...x, memoire: Number(x.memoire), cpu: Number(x.cpu), trafic: Number(x.trafic) })), mail: { actif: (await reglageMail()).actif, erreur: (await reglageMail()).erreur }
    };
  });

  app.get('/api/admin/mail', { preHandler: SUPER }, async () => reglageMail());
  app.put('/api/admin/mail', {
    preHandler: SUPER,
    schema: { body: { type: 'object', additionalProperties: false, required: ['actif', 'hote', 'port', 'utilisateur', 'expediteur'], properties: {
      actif: { type: 'boolean' }, hote: { type: 'string', maxLength: 190, pattern: '^[A-Za-z0-9.-]*$' }, port: { type: 'integer', enum: [465, 587, 2525] },
      utilisateur: { type: 'string', maxLength: 190 }, expediteur: { type: 'string', maxLength: 190 }, mot_de_passe: { type: 'string', maxLength: 300 } } } }
  }, async (req, reply) => {
    const b = req.body as { actif: boolean; hote: string; port: number; utilisateur: string; expediteur: string; mot_de_passe?: string };
    if (b.actif && (!b.hote || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(b.expediteur))) return reply.code(400).send({ erreur: tr('monitoring.enter_the_outgoing_server_and_a_valid') });
    await enregistrerMail(b);
    await journaliser(req.utilisateur!.id, 'reglages_modifies', tr('monitoring.email_sending'), `${b.actif ? tr('monitoring.turned_on') : tr('monitoring.turned_off')} (${b.hote})`, req.ip); // jamais le mot de passe
    return reglageMail();
  });
  app.post('/api/admin/mail/test', { preHandler: SUPER, config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req, reply) => {
    try {
      await envoyerMail(req.utilisateur!.email, tr('monitoring.hostrae_test_message'), {
        titre: tr('mail.test_title'), corps: [tr('mail.hello_x', req.utilisateur!.nom), tr('mail.test_body')], bouton: { texte: tr('mail.open_hostrae'), lien: config.urlPublique }, pied: `Hostrae · ${config.urlPublique}`
      }, req.utilisateur!.langue);
      return { ok: true, a: req.utilisateur!.email };
    } catch (e) { return reply.code(502).send({ erreur: (e as Error).message }); }
  });
}
