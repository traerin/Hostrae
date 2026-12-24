import { codesLangues, tr } from '../langue.js';
import type { FastifyInstance } from 'fastify';
import { db } from '../db.js';
import {
  connecte, fermerSession, hacherMotDePasse, MOT_DE_PASSE_MIN, ouvrirSession, publique,
  verifierMotDePasse, type Utilisateur
} from '../auth.js';
import { journaliser } from '../journal.js';

// Empreinte factice : on vérifie toujours un mot de passe, même pour un e-mail inconnu,
// pour que la durée de réponse ne révèle pas quels comptes existent.
let empreinteFactice = '';

export default async function routesAuth(app: FastifyInstance) {
  empreinteFactice = await hacherMotDePasse('empreinte-factice-hostrae');

  app.post('/api/login', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['email', 'mot_de_passe'],
        properties: { email: { type: 'string', maxLength: 190 }, mot_de_passe: { type: 'string', maxLength: 200 } }
      }
    }
  }, async (req, reply) => {
    const { email, mot_de_passe } = req.body as { email: string; mot_de_passe: string };
    const [lignes] = await db.query('SELECT id, email, nom, role, actif, mot_de_passe FROM utilisateurs WHERE email = ?', [
      email.trim().toLowerCase()
    ]);
    const u = (lignes as (Utilisateur & { mot_de_passe: string })[])[0];
    const ok = await verifierMotDePasse(u?.mot_de_passe ?? empreinteFactice, mot_de_passe);
    if (!u || !ok || !u.actif) {
      await journaliser(u?.id ?? null, 'connexion_refusee', email.slice(0, 190), null, req.ip);
      return reply.code(401).send({ erreur: tr('auth.incorrect_email_or_password') });
    }
    await ouvrirSession(reply, req, u.id);
    await db.query('UPDATE utilisateurs SET derniere_connexion = NOW() WHERE id = ?', [u.id]);
    await journaliser(u.id, 'connexion', u.email, null, req.ip);
    return { utilisateur: publique(u) };
  });

  app.post('/api/logout', async (req, reply) => {
    await fermerSession(req, reply);
    return { ok: true };
  });

  app.get('/api/me', { preHandler: connecte }, async (req) => ({ utilisateur: publique(req.utilisateur!) }));

  app.patch('/api/me/language', {
    preHandler: connecte, schema: { body: { type: 'object', additionalProperties: false, required: ['langue'], properties: { langue: { type: 'string', enum: codesLangues() } } } }
  }, async (req) => {
    const { langue } = req.body as { langue: string };
    await db.query('UPDATE utilisateurs SET langue = ? WHERE id = ?', [langue, req.utilisateur!.id]);
    return { langue };
  });

  app.post('/api/me/password', {
    preHandler: connecte,
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['ancien', 'nouveau'],
        properties: {
          ancien: { type: 'string', maxLength: 200 },
          nouveau: { type: 'string', minLength: MOT_DE_PASSE_MIN, maxLength: 200 }
        }
      }
    }
  }, async (req, reply) => {
    const { ancien, nouveau } = req.body as { ancien: string; nouveau: string };
    const moi = req.utilisateur!;
    const [lignes] = await db.query('SELECT mot_de_passe FROM utilisateurs WHERE id = ?', [moi.id]);
    const empreinte = (lignes as { mot_de_passe: string }[])[0]?.mot_de_passe;
    if (!empreinte || !(await verifierMotDePasse(empreinte, ancien))) {
      return reply.code(400).send({ erreur: tr('auth.incorrect_current_password') });
    }
    await db.query('UPDATE utilisateurs SET mot_de_passe = ? WHERE id = ?', [await hacherMotDePasse(nouveau), moi.id]);
    // Toutes les sessions sont fermées, puis une nouvelle est ouverte pour cet appareil.
    await db.query('DELETE FROM sessions WHERE utilisateur_id = ?', [moi.id]);
    await ouvrirSession(reply, req, moi.id);
    await journaliser(moi.id, 'mot_de_passe_change', moi.email, null, req.ip);
    return { ok: true };
  });
}
