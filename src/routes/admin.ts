// Partie Administration : vue d'ensemble, fiche d'un utilisateur, espaces avec leur usage réel, limites par défaut,
// liens de réinitialisation du mot de passe. Réservé aux administrateurs (sauf l'utilisation d'un lien de réinitialisation).
import { tousLesSites } from '../cartes.js';
import { alertesEnCours } from './supervision.js';
import { envoyerMail, reglageMail } from '../mail.js';
import { tr } from '../langue.js';
import { refusLimites, schemaLimites } from '../limites.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import { roles, publique, nouveauJeton, empreinteJeton, hacherMotDePasse, MOT_DE_PASSE_MIN, type Utilisateur } from '../auth.js';
import { journaliser } from '../journal.js';
import { limiteGenerale, REQUETES_MAX } from '../protection.js';
import { config } from '../config.js';
import { disqueEspace, GO } from '../disque.js';
import { decrire, type Suspension } from '../suspensions.js';

const ADMINS = roles('super_admin', 'admin');
const paramId = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const DUREE_REINIT_MS = 48 * 3600 * 1000;

interface Espace { id: number; statut: string; memoire_mo: number; processeur: string; disque_go: number; sites_max: number; proprietaire_id: number }

async function usage(e: Espace) {
  const [s] = await db.query("SELECT COUNT(*) AS n, SUM(statut = 'en_ligne') AS en_ligne, SUM(statut = 'erreur') AS erreur FROM sites WHERE espace_id = ?", [e.id]);
  const c = (s as { n: number; en_ligne: number | null; erreur: number | null }[])[0];
  const disque = await disqueEspace(e.id, e.disque_go);
  return {
    sites: Number(c.n), sites_en_ligne: Number(c.en_ligne ?? 0), sites_erreur: Number(c.erreur ?? 0),
    disque_octets: disque.octets, disque_limite_octets: disque.limite_octets, disque_niveau: disque.niveau, disque_sites: disque.sites
  };
}

const DEFAUTS = ['espace.memoire_mo', 'espace.processeur', 'espace.disque_go', 'espace.sites_max'] as const;

export default async function routesAdmin(app: FastifyInstance) {
  // Vue d'ensemble.
  app.get('/api/admin/overview', { preHandler: ADMINS }, async () => {
    const [u] = await db.query("SELECT COUNT(*) AS n, SUM(actif) AS actifs, SUM(role IN ('super_admin','admin')) AS admins, SUM(role = 'collaborateur') AS collaborateurs FROM utilisateurs");
    const [e] = await db.query("SELECT COUNT(*) AS n, SUM(statut = 'suspendu') AS suspendus, SUM(disque_go) AS disque_alloue, SUM(disque_go = 0) AS sans_limite FROM espaces");
    const [s] = await db.query('SELECT statut, COUNT(*) AS n FROM sites GROUP BY statut');
    const [i] = await db.query('SELECT COUNT(*) AS n FROM invitations WHERE utilisee_le IS NULL AND expire_le > NOW()');
    const [erreurs] = await db.query(
      `SELECT s.id, s.nom, IF(s.statut = 'erreur', s.etat_detail, ?) AS etat_detail,
              IF(s.statut = 'erreur', s.etat_le, s.muet_depuis) AS etat_le, p.nom AS proprietaire FROM sites s JOIN espaces e ON e.id = s.espace_id
         JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE s.statut = 'erreur' OR (s.statut = 'en_ligne' AND s.muet_depuis < NOW() - INTERVAL 2 MINUTE) ORDER BY etat_le DESC LIMIT 20`, [tr('admin.the_container_is_running_but_nothing')]);
    const [esp] = await db.query('SELECT e.*, p.nom AS proprietaire FROM espaces e JOIN utilisateurs p ON p.id = e.proprietaire_id');
    let disqueUtilise = 0;
    const aSurveiller = [];
    for (const x of esp as (Espace & { proprietaire: string })[]) {
      const us = await usage(x);
      disqueUtilise += us.disque_octets;
      const raisons = [];
      if (us.disque_octets >= 0.8 * us.disque_limite_octets) raisons.push(tr('admin.disk_at_x_percent', Math.round((100 * us.disque_octets) / us.disque_limite_octets)));
      if (x.sites_max > 0 && us.sites >= x.sites_max) raisons.push(tr('admin.x_sites_out_of_x', us.sites, x.sites_max));
      if (raisons.length) aSurveiller.push({ espace_id: x.id, proprietaire_id: x.proprietaire_id, proprietaire: x.proprietaire, raisons });
    }
    const [journal] = await db.query(
      `SELECT j.le, j.action, j.cible, u.nom AS acteur FROM journal j LEFT JOIN utilisateurs u ON u.id = j.acteur_id
        WHERE j.action NOT IN ('connexion') ORDER BY j.id DESC LIMIT 8`);
    const uu = (u as Record<string, number | null>[])[0]; const ee = (e as Record<string, number | null>[])[0];
    return {
      utilisateurs: { total: Number(uu.n), actifs: Number(uu.actifs ?? 0), admins: Number(uu.admins ?? 0), collaborateurs: Number(uu.collaborateurs ?? 0) },
      espaces: { total: Number(ee.n), suspendus: Number(ee.suspendus ?? 0) },
      sites: Object.fromEntries((s as { statut: string; n: number }[]).map((x) => [x.statut, Number(x.n)])),
      disque: { utilise_octets: disqueUtilise, alloue_octets: Number(ee.disque_alloue ?? 0) * GO, sans_limite: Number(ee.sans_limite ?? 0) },
      invitations_en_attente: Number((i as { n: number }[])[0].n),
      ...(await tousLesSites()), alertes: await alertesEnCours(),
      sites_en_erreur: erreurs, a_surveiller: aSurveiller, journal
    };
  });

  // Comptes et leur espace (un compte = un espace, sauf les collaborateurs) avec l'usage réel : la page « Utilisateurs ».
  app.get('/api/admin/users', { preHandler: ADMINS }, async () => {
    const [l] = await db.query(
      `SELECT u.id, u.email, u.nom, u.role, u.actif, u.cree_le, u.derniere_connexion,
              e.id AS espace_id, e.statut AS espace_statut, e.memoire_mo, e.processeur, e.disque_go, e.sites_max, e.proprietaire_id
         FROM utilisateurs u LEFT JOIN espaces e ON e.proprietaire_id = u.id ORDER BY u.nom`);
    const utilisateurs = [];
    for (const x of l as (Espace & { espace_id: number | null; espace_statut: string; email: string; nom: string; role: string; actif: number; cree_le: Date; derniere_connexion: Date | null })[]) {
      const espace = x.espace_id ? { id: x.espace_id, statut: x.espace_statut, sites_max: x.sites_max, disque_go: x.disque_go,
        usage: await usage({ ...x, id: x.espace_id, statut: x.espace_statut }) } : null;
      utilisateurs.push({ id: x.id, email: x.email, nom: x.nom, role: x.role, actif: !!x.actif, cree_le: x.cree_le, derniere_connexion: x.derniere_connexion, espace });
    }
    return { utilisateurs };
  });

  // Espaces avec leur usage réel.
  app.get('/api/admin/spaces', { preHandler: ADMINS }, async () => {
    const [l] = await db.query(
      `SELECT e.id, e.statut, e.memoire_mo, e.processeur, e.disque_go, e.sites_max, e.proprietaire_id,
              p.nom AS proprietaire, p.email AS proprietaire_email FROM espaces e JOIN utilisateurs p ON p.id = e.proprietaire_id ORDER BY p.nom`);
    const espaces = [];
    for (const x of l as (Espace & { proprietaire: string; proprietaire_email: string })[]) espaces.push({ ...x, processeur: Number(x.processeur), usage: await usage(x) });
    return { espaces };
  });

  // Fiche d'un utilisateur : compte, espace (limites et usage), sites, collaborations.
  app.get('/api/admin/users/:id', { preHandler: ADMINS, schema: { params: paramId } }, async (req, reply) => {
    const id = (req.params as { id: number }).id;
    const [l] = await db.query('SELECT id, email, nom, role, actif, cree_le, derniere_connexion FROM utilisateurs WHERE id = ?', [id]);
    const u = (l as (Utilisateur & { cree_le: Date; derniere_connexion: Date | null })[])[0];
    if (!u) return reply.code(404).send({ erreur: tr('admin.user_not_found') });
    const [se] = await db.query('SELECT COUNT(*) AS n FROM sessions WHERE utilisateur_id = ? AND expire_le > NOW()', [id]);
    const [es] = await db.query('SELECT * FROM espaces WHERE proprietaire_id = ?', [id]);
    const e = (es as Espace[])[0];
    let espace = null; let sites: unknown[] = [];
    if (e) {
      espace = { id: e.id, statut: e.statut, memoire_mo: e.memoire_mo, processeur: Number(e.processeur), disque_go: e.disque_go, sites_max: e.sites_max, usage: await usage(e),
        suspension: await decrire(req.utilisateur!, e as unknown as Suspension, u.id, u.role) };
      const [ls] = await db.query(
        `SELECT s.id, s.nom, s.statut, s.source, s.etat_detail, s.suspendu_le, s.suspendu_par, s.suspendu_role, s.suspension_motif, d.version, d.environnement, d.fini_le
           FROM sites s LEFT JOIN deploiements d ON d.id = s.deploiement_actif WHERE s.espace_id = ? ORDER BY s.nom`, [e.id]);
      sites = [];
      for (const x of ls as (Suspension & Record<string, unknown>)[]) {
        const { suspendu_le, suspendu_par, suspendu_role, suspension_motif, ...reste } = x;
        sites.push({ ...reste, suspension: await decrire(req.utilisateur!, { suspendu_le, suspendu_par, suspendu_role, suspension_motif }, u.id, u.role) });
      }
    }
    const [co] = await db.query(
      `SELECT s.id, s.nom, p.nom AS proprietaire, p.id AS proprietaire_id FROM site_membres m JOIN sites s ON s.id = m.site_id JOIN espaces e ON e.id = s.espace_id
         JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE m.utilisateur_id = ? ORDER BY p.nom, s.nom`, [id]);
    return {
      utilisateur: { ...publique(u), derniere_connexion: u.derniere_connexion },
      sessions_actives: Number((se as { n: number }[])[0].n), espace, sites, collaborations: co, domaine: config.domaineSites
    };
  });

  // Lien de réinitialisation du mot de passe (48 h, une seule utilisation), à transmettre à la personne.
  app.post('/api/admin/users/:id/password-reset', { preHandler: ADMINS, schema: { params: paramId } }, async (req, reply) => {
    const moi = req.utilisateur!;
    const id = (req.params as { id: number }).id;
    const [l] = await db.query('SELECT id, email, role FROM utilisateurs WHERE id = ?', [id]);
    const u = (l as { id: number; email: string; role: string }[])[0];
    if (!u) return reply.code(404).send({ erreur: tr('admin.user_not_found') });
    if (u.role === 'super_admin' && u.id !== moi.id) return reply.code(403).send({ erreur: tr('admin.only_the_super_administrator_can_reset_their') });
    const jeton = nouveauJeton();
    const expire = new Date(Date.now() + DUREE_REINIT_MS);
    await db.query('UPDATE reinitialisations SET expire_le = NOW() WHERE utilisateur_id = ? AND utilisee_le IS NULL', [id]); // un seul lien valable à la fois
    await db.query('INSERT INTO reinitialisations (jeton_hash, utilisateur_id, cree_par, expire_le) VALUES (?, ?, ?, ?)', [empreinteJeton(jeton), id, moi.id, expire]);
    await journaliser(moi.id, 'reinitialisation_creee', u.email, null, req.ip);
    return { lien: `${config.urlPublique}/reset-password#${jeton}`, expire_le: expire };
  });

  // Mot de passe oublié (livraison 024) : lien d'une heure, envoyé par e-mail. La réponse est la même que le compte existe ou non,
  // et ne dépend pas de l'envoi : rien ne révèle quelles adresses ont un compte.
  app.get('/api/forgot-password', async () => ({ possible: (await reglageMail()).actif }));
  app.post('/api/forgot-password', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
    schema: { body: { type: 'object', additionalProperties: false, required: ['email'], properties: { email: { type: 'string', maxLength: 190 } } } }
  }, async (req, reply) => {
    if (!(await reglageMail()).actif) return reply.code(409).send({ erreur: tr('auth.ask_an_administrator_for_a_link') });
    const email = (req.body as { email: string }).email.trim().toLowerCase(); const ip = req.ip;
    void (async () => {
      const [l] = await db.query(
        `SELECT u.id, u.email, u.nom, u.langue, (SELECT COUNT(*) FROM reinitialisations r WHERE r.utilisateur_id = u.id AND r.cree_par = u.id AND r.cree_le > NOW() - INTERVAL 1 HOUR) AS recents
           FROM utilisateurs u WHERE u.email = ? AND u.actif = 1`, [email]);
      const u = (l as { id: number; email: string; nom: string; langue: string | null; recents: number }[])[0];
      if (!u || Number(u.recents) >= 3) return; // au plus 3 e-mails par heure et par compte
      const jeton = nouveauJeton();
      await db.query('INSERT INTO reinitialisations (jeton_hash, utilisateur_id, cree_par, expire_le) VALUES (?, ?, ?, NOW() + INTERVAL 1 HOUR)', [empreinteJeton(jeton), u.id, u.id]);
      await journaliser(u.id, 'mot_de_passe_oublie', u.email, null, ip);
      await envoyerMail(u.email, tr('mail.choose_a_new_password'), {
        titre: tr('mail.forgot_title'), corps: [tr('mail.hello_x', u.nom), tr('mail.forgot_body')],
        bouton: { texte: tr('mail.forgot_button'), lien: `${config.urlPublique}/reset-password#${jeton}` },
        notes: [tr('mail.forgot_validity'), tr('mail.forgot_not_you')], pied: `Hostrae · ${config.urlPublique}`
      }, u.langue);
    })().catch((e) => req.log.warn({ erreur: (e as Error).message }, 'forgotten password'));
    return { ok: true };
  });

  // Utilisation du lien (public, limité en fréquence) : nouveau mot de passe, toutes les sessions fermées.
  app.post('/api/password-reset', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['jeton', 'mot_de_passe'],
        properties: { jeton: { type: 'string', minLength: 20, maxLength: 100 }, mot_de_passe: { type: 'string', minLength: MOT_DE_PASSE_MIN, maxLength: 200 } }
      }
    }
  }, async (req, reply) => {
    const { jeton, mot_de_passe } = req.body as { jeton: string; mot_de_passe: string };
    const [l] = await db.query(
      `SELECT r.id, r.utilisateur_id, u.email, u.actif FROM reinitialisations r JOIN utilisateurs u ON u.id = r.utilisateur_id
        WHERE r.jeton_hash = ? AND r.utilisee_le IS NULL AND r.expire_le > NOW()`, [empreinteJeton(jeton)]);
    const r = (l as { id: number; utilisateur_id: number; email: string; actif: number }[])[0];
    if (!r) return reply.code(400).send({ erreur: tr('admin.this_link_is_no_longer_valid_ask') });
    if (!r.actif) return reply.code(403).send({ erreur: tr('admin.this_account_is_disabled') });
    await db.query('UPDATE utilisateurs SET mot_de_passe = ? WHERE id = ?', [await hacherMotDePasse(mot_de_passe), r.utilisateur_id]);
    await db.query('UPDATE reinitialisations SET utilisee_le = NOW() WHERE id = ?', [r.id]);
    await db.query('DELETE FROM sessions WHERE utilisateur_id = ?', [r.utilisateur_id]);
    await journaliser(r.utilisateur_id, 'mot_de_passe_reinitialise', r.email, null, req.ip);
    return { ok: true };
  });

  // Limite générale de requêtes par visiteur (livraison 022).
  app.patch('/api/admin/visitor-limit', {
    preHandler: ADMINS,
    schema: { body: { type: 'object', additionalProperties: false, required: ['requetes'], properties: { requetes: { type: 'integer', minimum: 0, maximum: REQUETES_MAX } } } }
  }, async (req) => {
    const n = (req.body as { requetes: number }).requetes;
    await db.query("UPDATE reglages SET valeur = ? WHERE cle = 'protection.requetes'", [String(n)]);
    await journaliser(req.utilisateur!.id, 'reglages_modifies', tr('admin.visitor_limit'), String(n), req.ip);
    return { ok: true };
  });

  // Limites par défaut des nouveaux espaces.
  app.get('/api/admin/settings', { preHandler: ADMINS }, async () => {
    const [l] = await db.query(`SELECT cle, valeur FROM reglages WHERE cle IN (${DEFAUTS.map(() => '?').join(',')})`, [...DEFAUTS]);
    const r = Object.fromEntries((l as { cle: string; valeur: string }[]).map((x) => [x.cle.replace('espace.', ''), Number(x.valeur)]));
    return { defauts: r, requetes: await limiteGenerale() };
  });
  app.patch('/api/admin/settings', {
    preHandler: ADMINS,
    schema: {
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: {
          ...schemaLimites
        }
      }
    }
  }, async (req, reply) => {
    const b = req.body as Record<string, number>;
    const [l] = await db.query("SELECT cle, valeur FROM reglages WHERE cle LIKE 'espace.%'");
    const refus = refusLimites(b, Object.fromEntries((l as { cle: string; valeur: string }[]).map((x) => [x.cle.slice(7), x.valeur])), req.utilisateur!.role);
    if (refus) return reply.code(refus.code).send({ erreur: refus.erreur });
    for (const [k, v] of Object.entries(b)) await db.query('UPDATE reglages SET valeur = ? WHERE cle = ?', [String(k === 'processeur' ? Math.round(v * 10) / 10 : v), `espace.${k}`]);
    await journaliser(req.utilisateur!.id, 'reglages_modifies', tr('admin.default_limits'), JSON.stringify(b), req.ip);
    return { ok: true };
  });
}
