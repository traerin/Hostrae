import { envoyerInvitation, renvoyerInvitation } from '../invitations.js';
import { reglageMail } from '../mail.js';
import { cartesDe, COULEURS, memoireEspace, visitesComptees } from '../cartes.js';
import { tr, libelleSource } from '../langue.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db.js';
import { connecte, empreinteJeton, estAdmin, nouveauJeton, roles, type Utilisateur } from '../auth.js';
import { journaliser } from '../journal.js';
import { verifierNom, FORMAT_NOM } from '../noms.js';
import { config } from '../config.js';
import { menage } from '../publication.js';
import { disqueEspace } from '../disque.js';
import { baseASupprimer } from '../configuration.js';
import { peutSuspendre, peutLever, type Suspension } from '../suspensions.js';
import { ajouterTache } from '../taches.js';
import { refusLimites, schemaLimites } from '../limites.js';

const ADMINS = roles('super_admin', 'admin');
type Acces = 'admin' | 'proprietaire'; // un collaborateur a droit à des sites (src/acces.ts), jamais à l'espace
interface Espace {
  id: number; proprietaire_id: number; proprietaire: string; statut: string;
  memoire_mo: number; processeur: string; disque_go: number; sites_max: number;
}

const id = { type: 'integer', minimum: 1 } as const;
const paramsEspace = { type: 'object', required: ['id'], properties: { id } } as const;
const nomSite = { type: 'string', minLength: 3, maxLength: 40 } as const;

async function chargerEspace(espaceId: number): Promise<Espace | undefined> {
  const [l] = await db.query(`SELECT e.id, e.proprietaire_id, e.statut, e.memoire_mo, e.processeur, e.disque_go, e.sites_max, e.demande_le, e.motif, p.nom AS proprietaire
    FROM espaces e JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE e.id = ?`, [espaceId]);
  return (l as Espace[])[0];
}

function acces(u: Utilisateur, e: Espace): Acces | null {
  if (estAdmin(u)) return 'admin';
  return e.proprietaire_id === u.id ? 'proprietaire' : null;
}

// Charge l'espace et vérifie l'accès. Sans accès, on répond 404 : l'existence d'un espace d'autrui n'est pas révélée.
async function espaceAutorise(req: FastifyRequest, reply: FastifyReply, permis: Acces[]): Promise<{ e: Espace; a: Acces } | null> {
  const e = await chargerEspace((req.params as { id: number }).id);
  const a = e ? acces(req.utilisateur!, e) : null;
  if (!e || !a) { reply.code(404).send({ erreur: tr('space.space_not_found') }); return null; }
  if (!permis.includes(a)) { reply.code(403).send({ erreur: tr('access.action_not_allowed') }); return null; }
  return { e, a };
}


// Vérifie que les sites demandés appartiennent tous à l'espace ; renvoie la liste sans doublon, ou null.
async function sitesDeLEspace(espaceId: number, demandes: number[]): Promise<number[] | null> {
  const ids = [...new Set(demandes)];
  const [l] = await db.query('SELECT id FROM sites WHERE espace_id = ? AND id IN (?)', [espaceId, ids]);
  return (l as unknown[]).length === ids.length ? ids : null;
}
const listeSites = { type: 'array', minItems: 1, maxItems: 200, items: { type: 'integer', minimum: 1 } } as const;
const SITES_INCONNUS = tr('space.one_of_the_chosen_sites_no_longer');

export const estDoublon = (err: unknown) => (err as { code?: string }).code === 'ER_DUP_ENTRY';

export default async function routesEspaces(app: FastifyInstance) {
  // Disponibilité d'un nom (avant de le réserver).
  app.get('/api/names/:nom', {
    preHandler: connecte,
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: { params: { type: 'object', required: ['nom'], properties: { nom: { type: 'string', maxLength: 60 } } } }
  }, async (req, reply) => {
    try { return await verifierNom((req.params as { nom: string }).nom); }
    catch (e) { return reply.code(503).send({ erreur: (e as Error).message }); }
  });

  // Un administrateur voit tous les espaces, sauf avec ?mine=1 (sa page d'accueil : son espace).
  app.get('/api/spaces', { preHandler: connecte }, async (req) => {
    const u = req.utilisateur!;
    const miens = (req.query as { mine?: string }).mine === '1';
    const champs = `e.id, e.statut, e.memoire_mo, e.processeur, e.disque_go, e.sites_max, e.demande_le, e.motif,
      p.nom AS proprietaire, p.email AS proprietaire_email, e.proprietaire_id,
      (SELECT COUNT(*) FROM sites s WHERE s.espace_id = e.id) AS nb_sites,
      (SELECT GROUP_CONCAT(s.nom ORDER BY s.id SEPARATOR ', ') FROM sites s WHERE s.espace_id = e.id) AS noms`;
    const [l] = estAdmin(u) && !miens
      ? await db.query(`SELECT ${champs} FROM espaces e JOIN utilisateurs p ON p.id = e.proprietaire_id
          ORDER BY p.nom`)
      : await db.query(`SELECT ${champs} FROM espaces e JOIN utilisateurs p ON p.id = e.proprietaire_id
          WHERE e.proprietaire_id = ? ORDER BY e.id DESC`, [u.id]);
    return { espaces: l };
  });

  // Sites d'autres personnes partagés avec moi.
  app.get('/api/shared', { preHandler: connecte }, async (req) => {
    const [l] = await db.query(
      `SELECT s.id, s.nom, s.type, s.statut, s.muet_depuis, p.id AS proprietaire_id, p.nom AS proprietaire, e.statut = 'suspendu' OR s.suspendu_le IS NOT NULL AS suspendu
         FROM site_membres m JOIN sites s ON s.id = m.site_id JOIN espaces e ON e.id = s.espace_id JOIN utilisateurs p ON p.id = e.proprietaire_id
        WHERE m.utilisateur_id = ? AND e.proprietaire_id <> ? ORDER BY p.nom, p.id, s.nom`, [req.utilisateur!.id, req.utilisateur!.id]);
    const cartes = await cartesDe(req.utilisateur!.id, (l as { id: number }[]).map((s) => s.id));
    return { sites: (l as { id: number }[]).map((s) => ({ ...s, carte: cartes.get(s.id) })), domaine: config.domaineSites };
  });

  app.get('/api/spaces/:id', { preHandler: connecte, schema: { params: paramsEspace } }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const [sites] = await db.query('SELECT id, nom, type, statut, muet_depuis, cree_le FROM sites WHERE espace_id = ? ORDER BY id', [ok.e.id]);
    const [lm] = await db.query(
      `SELECT u.id, u.nom, u.email, GROUP_CONCAT(m.site_id) AS sites FROM site_membres m JOIN sites s ON s.id = m.site_id JOIN utilisateurs u ON u.id = m.utilisateur_id
        WHERE s.espace_id = ? GROUP BY u.id, u.nom, u.email ORDER BY u.nom`, [ok.e.id]);
    const [li] = await db.query(
      `SELECT i.id, i.email, i.expire_le, i.envoye_le, i.erreur_envoi IS NOT NULL AS envoi_echoue, GROUP_CONCAT(x.site_id) AS sites FROM invitations i LEFT JOIN invitation_sites x ON x.invitation_id = i.id
        WHERE i.espace_id = ? AND i.utilisee_le IS NULL AND i.expire_le > NOW() - INTERVAL 30 DAY GROUP BY i.id, i.email, i.expire_le, i.envoye_le, i.erreur_envoi ORDER BY i.id`, [ok.e.id]);
    const avecSites = (l: unknown) => (l as { sites: string | null }[]).map((x) => ({ ...x, sites: (x.sites ?? '').split(',').filter(Boolean).map(Number) }));
    const membres = avecSites(lm); const invitations = avecSites(li);
    const [p] = await db.query('SELECT nom, email FROM utilisateurs WHERE id = ?', [ok.e.proprietaire_id]);
    const cartes = await cartesDe(req.utilisateur!.id, (sites as { id: number }[]).map((s) => s.id));
    return { espace: ok.e, acces: ok.a, proprietaire: (p as unknown[])[0], sites: (sites as { id: number }[]).map((s) => ({ ...s, carte: cartes.get(s.id) })), comptage: visitesComptees(), utilisation: { memoire: await memoireEspace(ok.e.id) }, membres, invitations, mail: (await reglageMail()).actif, domaine: config.domaineSites, disque: await disqueEspace(ok.e.id, ok.e.disque_go) };
  });

  app.patch('/api/spaces/:id', {
    preHandler: connecte,
    schema: {
      params: paramsEspace,
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: {
          ...schemaLimites,
          statut: { type: 'string', enum: ['actif', 'suspendu'] },
          motif: { type: 'string', maxLength: 255 }
        }
      }
    }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin']);
    if (!ok) return;
    const e = ok.e;
    const modif = req.body as Record<string, unknown>;
    const refus = refusLimites(modif, e, req.utilisateur!.role);
    if (refus) return reply.code(refus.code).send({ erreur: refus.erreur });
    if (modif.statut && !['actif', 'suspendu'].includes(e.statut)) return reply.code(409).send({ erreur: tr('space.the_status_cant_be_changed_for_this') });
    // Suspension de l'espace : mêmes règles que pour un site (qui suspend, qui peut lever).
    const motif = typeof modif.motif === 'string' ? modif.motif.trim() || null : null;
    delete modif.motif;
    if (modif.statut && modif.statut !== e.statut) {
      const [l] = await db.query('SELECT e.suspendu_le, e.suspendu_par, e.suspendu_role, e.suspension_motif, p.role FROM espaces e JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE e.id = ?', [e.id]);
      const x = (l as (Suspension & { role: string })[])[0];
      if (modif.statut === 'suspendu') {
        if (!peutSuspendre(req.utilisateur!, x.role)) return reply.code(403).send({ erreur: tr('space.only_the_super_administrator_can_suspend_the') });
        Object.assign(modif, { suspendu_le: new Date(), suspendu_par: req.utilisateur!.id, suspendu_role: req.utilisateur!.role, suspension_motif: motif });
      } else {
        if (!peutLever(req.utilisateur!, { ...x, suspendu_le: x.suspendu_le ?? new Date(0) }, e.proprietaire_id)) {
          return reply.code(403).send({ erreur: x.suspendu_role === 'super_admin' ? tr('space.suspended_by_the_super_administrator_only_th') : tr('space.another_administrator_must_lift_a_suspension') });
        }
        Object.assign(modif, { suspendu_le: null, suspendu_par: null, suspendu_role: null, suspension_motif: null });
      }
    }
    if (!Object.keys(modif).length) return { ok: true };
    const cles = Object.keys(modif);
    await db.query(`UPDATE espaces SET ${cles.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cles.map((c) => modif[c]), e.id]);
    // Mémoire ou processeur changés : la limite commune de l'espace change tout de suite sur Runtime ; le plafond propre à
    // chaque conteneur suit à la prochaine mise en ligne (« à appliquer »).
    const memoire = Number(modif.memoire_mo ?? e.memoire_mo); const processeur = Number(modif.processeur ?? e.processeur);
    if (memoire !== Number(e.memoire_mo) || processeur !== Number(e.processeur)) {
      await ajouterTache('limites', `espace-${e.id}`, { espace_id: e.id, limites: { memoire_mo: memoire, processeur } }, req.utilisateur!.id);
      await db.query('UPDATE sites SET config_modifiee_le = NOW() WHERE espace_id = ? AND deploiement_actif IS NOT NULL', [e.id]);
    }
    // Suspension : les sites déployés sont arrêtés ; réactivation : ils redémarrent.
    if (modif.statut && modif.statut !== e.statut) {
      // Un site suspendu à part reste arrêté quand l'espace est réactivé.
      const [ds] = await db.query('SELECT nom FROM sites WHERE espace_id = ? AND type IS NOT NULL AND (? = \'suspendu\' OR suspendu_le IS NULL)', [e.id, modif.statut]);
      for (const x of ds as { nom: string }[]) await ajouterTache(modif.statut === 'suspendu' ? 'arreter' : 'demarrer', x.nom, { espace_id: e.id }, req.utilisateur!.id);
    }
    await journaliser(req.utilisateur!.id, 'espace_modifie', tr('space.x_s_space', e.proprietaire), JSON.stringify(modif), req.ip);
    return { ok: true };
  });

  // Sites : le propriétaire (ou un administrateur) réserve un nom, dans la limite de l'espace.
  app.post('/api/spaces/:id/sites', {
    preHandler: connecte,
    schema: { params: paramsEspace, body: { type: 'object', additionalProperties: false, required: ['nom'], properties: { nom: nomSite, source: { type: 'string', enum: ['fichiers', 'git', 'image', 'compose'] }, couleur: { type: 'string', enum: COULEURS } } } }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    if (ok.e.statut !== 'actif') return reply.code(409).send({ erreur: tr('space.the_space_isnt_active') });
    const [n] = await db.query('SELECT COUNT(*) AS n FROM sites WHERE espace_id = ?', [ok.e.id]);
    if (ok.e.sites_max > 0 && Number((n as { n: number }[])[0].n) >= ok.e.sites_max) return reply.code(409).send({ erreur: tr('space.limit_reached_x_sites_for_this_space', ok.e.sites_max) });
    const nom = (req.body as { nom: string }).nom.trim().toLowerCase();
    let verdict;
    try { verdict = await verifierNom(nom); } catch (e) { return reply.code(503).send({ erreur: (e as Error).message }); }
    if (!verdict.disponible) return reply.code(409).send({ erreur: verdict.raison });
    const source = (req.body as { source?: string }).source ?? 'fichiers';
    let id: number;
    try { const [r] = await db.query('INSERT INTO sites (espace_id, nom, source, git_branche, couleur) VALUES (?, ?, ?, ?, ?)', [ok.e.id, nom, source, source === 'git' ? 'main' : null, (req.body as { couleur?: string }).couleur ?? COULEURS[Number((n as { n: number }[])[0].n) % 5]]); id = (r as { insertId: number }).insertId; }
    catch (err) { if (estDoublon(err)) return reply.code(409).send({ erreur: tr('rename.this_name_has_just_been_taken') }); throw err; }
    await journaliser(req.utilisateur!.id, 'site_reserve', `${nom}.${config.domaineSites}`, tr('space.x_s_space_x', ok.e.proprietaire, libelleSource(source)), req.ip);
    return reply.code(201).send({ ok: true, id });
  });

  app.delete('/api/spaces/:id/sites/:site', {
    preHandler: connecte,
    schema: { params: { type: 'object', required: ['id', 'site'], properties: { id, site: id } } }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const siteId = (req.params as { site: number }).site;
    const [l] = await db.query('SELECT nom, type FROM sites WHERE id = ? AND espace_id = ?', [siteId, ok.e.id]);
    const s = (l as { nom: string; type: string | null }[])[0];
    if (!s) return reply.code(404).send({ erreur: tr('access.site_not_found') });
    const bdd = await baseASupprimer(siteId);
    const [al] = await db.query('SELECT nom FROM site_alias WHERE site_id = ?', [siteId]);
    const alias = (al as { nom: string }[])[0]?.nom ?? null;
    if (s.type || bdd || alias) await ajouterTache('supprimer', s.nom, { espace_id: ok.e.id, bdd, alias }, req.utilisateur!.id);
    await db.query('DELETE FROM sites WHERE id = ?', [siteId]);
    await menage().catch(() => {}); // fichiers et archives du site
    await journaliser(req.utilisateur!.id, 'site_supprime', `${s.nom}.${config.domaineSites}`, tr('space.x_s_space_2', ok.e.proprietaire), req.ip);
    return { ok: true };
  });

  // Collaborateurs : ajoutés à des sites choisis (018.1). Ajout d'un compte existant, ou invitation (lien) si la personne n'a pas de compte.
  app.post('/api/spaces/:id/members', {
    preHandler: connecte,
    schema: {
      params: paramsEspace,
      body: { type: 'object', additionalProperties: false, required: ['email', 'sites'], properties: { email: { type: 'string', format: 'email', maxLength: 190 }, sites: listeSites } }
    }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const email = (req.body as { email: string }).email.trim().toLowerCase();
    const sites = await sitesDeLEspace(ok.e.id, (req.body as { sites: number[] }).sites);
    if (!sites) return reply.code(409).send({ erreur: SITES_INCONNUS });
    const [l] = await db.query('SELECT id, role FROM utilisateurs WHERE email = ?', [email]);
    const cible = (l as { id: number; role: string }[])[0];
    if (cible) {
      if (cible.id === ok.e.proprietaire_id) return reply.code(409).send({ erreur: tr('space.this_is_the_owner_of_the_space') });
      await db.query('INSERT IGNORE INTO site_membres (site_id, utilisateur_id) VALUES ?', [sites.map((x) => [x, cible.id])]);
      await journaliser(req.utilisateur!.id, 'membre_ajoute', email, tr('space.x_s_space_x_site_s', ok.e.proprietaire, sites.length), req.ip);
      return reply.code(201).send({ ajoute: true });
    }
    const jeton = nouveauJeton();
    const expire = new Date(Date.now() + 7 * 24 * 3600 * 1000);
    // Une nouvelle invitation remplace celle en attente pour la même personne et le même espace.
    await db.query('DELETE FROM invitations WHERE email = ? AND espace_id = ? AND utilisee_le IS NULL', [email, ok.e.id]);
    const [ri] = await db.query(
      "INSERT INTO invitations (jeton_hash, email, role, cree_par, expire_le, espace_id) VALUES (?, ?, 'collaborateur', ?, ?, ?)",
      [empreinteJeton(jeton), email, req.utilisateur!.id, expire, ok.e.id]
    );
    await db.query('INSERT INTO invitation_sites (invitation_id, site_id) VALUES ?', [sites.map((x) => [(ri as { insertId: number }).insertId, x])]);
    await journaliser(req.utilisateur!.id, 'collaborateur_invite', email, tr('space.x_s_space_x_site_s', ok.e.proprietaire, sites.length), req.ip);
    return reply.code(201).send({ ajoute: false, email, lien: `${config.urlPublique}/invitation#${jeton}`, expire_le: expire, ...(await envoyerInvitation(req, (ri as { insertId: number }).insertId, jeton)) });
  });

  app.post('/api/spaces/:id/invitations/:invitation/resend', {
    preHandler: connecte, config: { rateLimit: { max: 30, timeWindow: '15 minutes' } },
    schema: { params: { type: 'object', required: ['id', 'invitation'], properties: { id, invitation: id } } }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const r = await renvoyerInvitation(req, (req.params as { invitation: number }).invitation, ok.e.id);
    if (r.code === 200) await journaliser(req.utilisateur!.id, 'invitation_renvoyee', String(r.corps.email), tr('space.x_s_space_2', ok.e.proprietaire), req.ip);
    return reply.code(r.code).send(r.corps);
  });

  // Change la liste des sites d'un collaborateur.
  app.put('/api/spaces/:id/members/:membre', {
    preHandler: connecte,
    schema: { params: { type: 'object', required: ['id', 'membre'], properties: { id, membre: id } }, body: { type: 'object', additionalProperties: false, required: ['sites'], properties: { sites: listeSites } } }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const membre = (req.params as { membre: number }).membre;
    const sites = await sitesDeLEspace(ok.e.id, (req.body as { sites: number[] }).sites);
    if (!sites) return reply.code(409).send({ erreur: SITES_INCONNUS });
    const [deja] = await db.query('SELECT 1 FROM site_membres m JOIN sites s ON s.id = m.site_id WHERE s.espace_id = ? AND m.utilisateur_id = ? LIMIT 1', [ok.e.id, membre]);
    if (!(deja as unknown[]).length) return reply.code(404).send({ erreur: tr('space.collaborator_not_found') });
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('DELETE m FROM site_membres m JOIN sites s ON s.id = m.site_id WHERE s.espace_id = ? AND m.utilisateur_id = ? AND m.site_id NOT IN (?)', [ok.e.id, membre, sites]);
      await conn.query('INSERT IGNORE INTO site_membres (site_id, utilisateur_id) VALUES ?', [sites.map((x) => [x, membre])]);
      await conn.commit();
    } catch (e) { await conn.rollback().catch(() => {}); throw e; } finally { conn.release(); }
    await journaliser(req.utilisateur!.id, 'membre_modifie', String(membre), tr('space.x_s_space_x_site_s', ok.e.proprietaire, sites.length), req.ip);
    return { ok: true };
  });

  app.delete('/api/spaces/:id/invitations/:invitation', {
    preHandler: connecte,
    schema: { params: { type: 'object', required: ['id', 'invitation'], properties: { id, invitation: id } } }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const [res] = await db.query('DELETE FROM invitations WHERE id = ? AND espace_id = ? AND utilisee_le IS NULL', [(req.params as { invitation: number }).invitation, ok.e.id]);
    if (!(res as { affectedRows: number }).affectedRows) return reply.code(404).send({ erreur: tr('space.invitation_not_found_or_already_used') });
    await journaliser(req.utilisateur!.id, 'invitation_annulee', String((req.params as { invitation: number }).invitation), tr('space.x_s_space_2', ok.e.proprietaire), req.ip);
    return { ok: true };
  });

  app.delete('/api/spaces/:id/members/:membre', {
    preHandler: connecte,
    schema: { params: { type: 'object', required: ['id', 'membre'], properties: { id, membre: id } } }
  }, async (req, reply) => {
    const ok = await espaceAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    const membre = (req.params as { membre: number }).membre;
    await db.query('DELETE FROM membres WHERE espace_id = ? AND utilisateur_id = ?', [ok.e.id, membre]); // ancienne table (retour à la 018)
    const [r] = await db.query('DELETE m FROM site_membres m JOIN sites s ON s.id = m.site_id WHERE s.espace_id = ? AND m.utilisateur_id = ?', [ok.e.id, membre]);
    if (!(r as { affectedRows: number }).affectedRows) return reply.code(404).send({ erreur: tr('space.member_not_found') });
    await journaliser(req.utilisateur!.id, 'membre_retire', String(membre), tr('space.x_s_space_2', ok.e.proprietaire), req.ip);
    return { ok: true };
  });

  // Noms réservés (administrateurs).
  app.get('/api/reserved-names', { preHandler: ADMINS }, async () => {
    const [l] = await db.query('SELECT nom, motif FROM noms_reserves ORDER BY nom');
    return { noms: l };
  });
  app.post('/api/reserved-names', {
    preHandler: ADMINS,
    schema: { body: { type: 'object', additionalProperties: false, required: ['nom'], properties: { nom: nomSite, motif: { type: 'string', maxLength: 255 } } } }
  }, async (req, reply) => {
    const { nom, motif } = req.body as { nom: string; motif?: string };
    const n = nom.trim().toLowerCase();
    if (!FORMAT_NOM.test(n)) return reply.code(400).send({ erreur: tr('space.invalid_name_format') });
    await db.query('INSERT IGNORE INTO noms_reserves (nom, motif) VALUES (?, ?)', [n, motif ?? null]);
    await journaliser(req.utilisateur!.id, 'nom_reserve_ajoute', n, motif ?? null, req.ip);
    return reply.code(201).send({ ok: true });
  });
  app.delete('/api/reserved-names/:nom', {
    preHandler: ADMINS,
    schema: { params: { type: 'object', required: ['nom'], properties: { nom: { type: 'string', maxLength: 40 } } } }
  }, async (req) => {
    const { nom } = req.params as { nom: string };
    await db.query('DELETE FROM noms_reserves WHERE nom = ?', [nom]);
    await journaliser(req.utilisateur!.id, 'nom_reserve_retire', nom, null, req.ip);
    return { ok: true };
  });
}
