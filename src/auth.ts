import { tr } from './langue.js';
import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from './db.js';
import { config } from './config.js';

export type Role = 'super_admin' | 'admin' | 'utilisateur' | 'collaborateur';
export interface Utilisateur {
  id: number;
  email: string;
  nom: string;
  role: Role;
  actif: number;
  langue?: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    utilisateur?: Utilisateur;
  }
}

// « __Host- » : le navigateur refuse qu'un site hébergé (nom.example.com) pose ou remplace ce cookie pour tout le domaine.
export const COOKIE = config.cookieSecure ? '__Host-hostrae_session' : 'hostrae_session';
const DUREE_SESSION_MS = 7 * 24 * 3600 * 1000;
export const MOT_DE_PASSE_MIN = 12;

export const hacherMotDePasse = (mdp: string) => hash(mdp, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifierMotDePasse = (empreinte: string, mdp: string) => verify(empreinte, mdp).catch(() => false);

export const nouveauJeton = () => randomBytes(32).toString('base64url');
export const empreinteJeton = (jeton: string) => createHash('sha256').update(jeton).digest('hex');

// Ouvre une session : le jeton n'est stocké qu'en empreinte, le navigateur reçoit le jeton dans un cookie.
export async function ouvrirSession(reply: FastifyReply, req: FastifyRequest, utilisateurId: number): Promise<void> {
  const jeton = nouveauJeton();
  const expire = new Date(Date.now() + DUREE_SESSION_MS);
  await db.query('INSERT INTO sessions (jeton_hash, utilisateur_id, expire_le, ip, navigateur) VALUES (?, ?, ?, ?, ?)', [
    empreinteJeton(jeton),
    utilisateurId,
    expire,
    req.ip,
    (req.headers['user-agent'] ?? '').slice(0, 255)
  ]);
  reply.setCookie(COOKIE, jeton, {
    path: '/',
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'strict',
    expires: expire
  });
}

export async function fermerSession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const jeton = req.cookies[COOKIE];
  if (jeton) await db.query('DELETE FROM sessions WHERE jeton_hash = ?', [empreinteJeton(jeton)]);
  reply.clearCookie(COOKIE, { path: '/', secure: config.cookieSecure });
}

// Lit la session du cookie et attache l'utilisateur à la requête (s'il est actif et la session valide).
export async function chargerUtilisateur(req: FastifyRequest): Promise<void> {
  const jeton = req.cookies[COOKIE];
  if (!jeton || jeton.length > 100) return;
  const [lignes] = await db.query(
    `SELECT u.id, u.email, u.nom, u.role, u.actif, u.langue
       FROM sessions s JOIN utilisateurs u ON u.id = s.utilisateur_id
      WHERE s.jeton_hash = ? AND s.expire_le > NOW() AND u.actif = 1`,
    [empreinteJeton(jeton)]
  );
  const u = (lignes as Utilisateur[])[0];
  if (!u) return;
  req.utilisateur = u;
  // Dernière activité réelle (pas seulement la saisie du mot de passe) : notée au plus toutes les 5 minutes.
  const [r] = await db.query('UPDATE sessions SET vu_le = NOW() WHERE jeton_hash = ? AND (vu_le IS NULL OR vu_le < NOW() - INTERVAL 5 MINUTE)', [empreinteJeton(jeton)]);
  if ((r as { affectedRows: number }).affectedRows) await db.query('UPDATE utilisateurs SET derniere_connexion = NOW() WHERE id = ?', [u.id]);
}

// Gardes à placer en preHandler sur les routes.
export async function connecte(req: FastifyRequest, reply: FastifyReply) {
  if (!req.utilisateur) return reply.code(401).send({ erreur: tr('auth.sign_in_required') });
}

export function roles(...autorises: Role[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.utilisateur) return reply.code(401).send({ erreur: tr('auth.sign_in_required') });
    if (!autorises.includes(req.utilisateur.role)) return reply.code(403).send({ erreur: tr('access.action_not_allowed') });
  };
}

export const estAdmin = (u?: Utilisateur) => u?.role === 'super_admin' || u?.role === 'admin';

// Vue publique d'un utilisateur (jamais l'empreinte du mot de passe).
export const publique = (u: Utilisateur & { cree_le?: Date }) => ({
  id: u.id,
  email: u.email,
  nom: u.nom,
  role: u.role,
  actif: Boolean(u.actif),
  cree_le: u.cree_le,
  langue: u.langue ?? null
});
