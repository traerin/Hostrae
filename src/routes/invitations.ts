import { langueDe, tr } from '../langue.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import {
  empreinteJeton, hacherMotDePasse, MOT_DE_PASSE_MIN, nouveauJeton, ouvrirSession, publique, roles, type Utilisateur
} from '../auth.js';
import { journaliser } from '../journal.js';
import { config } from '../config.js';
import { DUREE_INVITATION_MS, envoyerInvitation, renvoyerInvitation } from '../invitations.js';
import { reglageMail } from '../mail.js';
import { creerEspaceSiBesoin } from '../espaces.js';

const ADMINS = roles('super_admin', 'admin');

export default async function routesInvitations(app: FastifyInstance) {
  // Un administrateur invite une personne : le lien lui est envoyé si l'envoi d'e-mails est réglé, et montré une fois.
  app.post('/api/invitations', {
    preHandler: ADMINS,
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['email', 'role'],
        properties: {
          email: { type: 'string', format: 'email', maxLength: 190 },
          role: { type: 'string', enum: ['admin', 'utilisateur', 'collaborateur'] }
        }
      }
    }
  }, async (req, reply) => {
    const moi = req.utilisateur!;
    const { role } = req.body as { role: string };
    const email = (req.body as { email: string }).email.trim().toLowerCase();
    const [existe] = await db.query('SELECT id FROM utilisateurs WHERE email = ?', [email]);
    if ((existe as unknown[]).length) return reply.code(409).send({ erreur: tr('invitations.an_account_already_exists_for_this_email') });

    const jeton = nouveauJeton();
    const expire = new Date(Date.now() + DUREE_INVITATION_MS);
    // Une nouvelle invitation remplace celle en attente pour la même personne.
    await db.query('DELETE FROM invitations WHERE email = ? AND espace_id IS NULL AND utilisee_le IS NULL', [email]);
    const [ri] = await db.query('INSERT INTO invitations (jeton_hash, email, role, cree_par, expire_le) VALUES (?, ?, ?, ?, ?)', [
      empreinteJeton(jeton), email, role, moi.id, expire
    ]);
    await journaliser(moi.id, 'invitation_creee', email, role, req.ip);
    return reply.code(201).send({ lien: `${config.urlPublique}/invitation#${jeton}`, email, role, expire_le: expire, ...(await envoyerInvitation(req, (ri as { insertId: number }).insertId, jeton)) });
  });

  app.get('/api/invitations', { preHandler: ADMINS }, async () => {
    const [lignes] = await db.query(
      `SELECT i.id, i.email, i.role, i.cree_le, i.expire_le, i.utilisee_le, i.envoye_le, i.erreur_envoi, u.email AS cree_par
         FROM invitations i LEFT JOIN utilisateurs u ON u.id = i.cree_par
        ORDER BY i.id DESC LIMIT 100`
    );
    return { invitations: lignes, mail: (await reglageMail()).actif };
  });

  app.post('/api/invitations/:id/resend', {
    preHandler: ADMINS, config: { rateLimit: { max: 30, timeWindow: '15 minutes' } },
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const r = await renvoyerInvitation(req, (req.params as { id: number }).id, null);
    if (r.code === 200) await journaliser(req.utilisateur!.id, 'invitation_renvoyee', String(r.corps.email), null, req.ip);
    return reply.code(r.code).send(r.corps);
  });

  app.delete('/api/invitations/:id', {
    preHandler: ADMINS,
    schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const { id } = req.params as { id: number };
    const [res] = await db.query('DELETE FROM invitations WHERE id = ? AND utilisee_le IS NULL', [id]);
    if (!(res as { affectedRows: number }).affectedRows) return reply.code(404).send({ erreur: tr('space.invitation_not_found_or_already_used') });
    await journaliser(req.utilisateur!.id, 'invitation_annulee', String(id), null, req.ip);
    return { ok: true };
  });

  // La personne invitée choisit son nom et son mot de passe : son compte est créé et elle est connectée.
  app.post('/api/invitations/accept', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['jeton', 'nom', 'mot_de_passe'],
        properties: {
          jeton: { type: 'string', minLength: 20, maxLength: 100 },
          nom: { type: 'string', minLength: 1, maxLength: 100 },
          mot_de_passe: { type: 'string', minLength: MOT_DE_PASSE_MIN, maxLength: 200 }
        }
      }
    }
  }, async (req, reply) => {
    const { jeton, nom, mot_de_passe } = req.body as { jeton: string; nom: string; mot_de_passe: string };
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [lignes] = await conn.query(
        'SELECT id, email, role, espace_id FROM invitations WHERE jeton_hash = ? AND utilisee_le IS NULL AND expire_le > NOW() FOR UPDATE',
        [empreinteJeton(jeton)]
      );
      const inv = (lignes as { id: number; email: string; role: string; espace_id: number | null }[])[0];
      if (!inv) { await conn.rollback(); return reply.code(400).send({ erreur: tr('invitations.invalid_or_expired_invitation') }); }
      const [existe] = await conn.query('SELECT id FROM utilisateurs WHERE email = ?', [inv.email]);
      if ((existe as unknown[]).length) { await conn.rollback(); return reply.code(409).send({ erreur: tr('invitations.an_account_already_exists_for_this_email') }); }
      const [res] = await conn.query('INSERT INTO utilisateurs (email, nom, role, langue, mot_de_passe) VALUES (?, ?, ?, ?, ?)', [
        inv.email, nom.trim(), inv.role, langueDe(req), await hacherMotDePasse(mot_de_passe)
      ]);
      const id = (res as { insertId: number }).insertId;
      await conn.query('UPDATE invitations SET utilisee_le = NOW() WHERE id = ?', [inv.id]);
      await creerEspaceSiBesoin(conn, id, inv.role);
      // Invitation d'un collaborateur par le propriétaire : le compte reçoit directement les sites choisis.
      if (inv.espace_id) await conn.query('INSERT IGNORE INTO site_membres (site_id, utilisateur_id) SELECT site_id, ? FROM invitation_sites WHERE invitation_id = ?', [id, inv.id]);
      await conn.commit();
      await ouvrirSession(reply, req, id);
      await journaliser(id, 'invitation_acceptee', inv.email, inv.role, req.ip);
      const u: Utilisateur = { id, email: inv.email, nom: nom.trim(), role: inv.role as Utilisateur['role'], actif: 1, langue: langueDe(req) };
      return reply.code(201).send({ utilisateur: publique(u) });
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  });
}
