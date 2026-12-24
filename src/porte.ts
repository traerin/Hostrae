// La machine des sites a besoin de joindre Core : l'agent pour ses tâches, Traefik pour les aperçus. Les sites hébergés sortent avec la
// même adresse qu'elle : sans ce filtre, ils atteindraient la page de connexion sans passer par le reverse proxy (ni par ce qui le protège).
// L'adresse est apprise toute seule : c'est celle qui se sert du jeton de l'agent. Rien à régler, et personne d'autre n'est concerné.
import type { FastifyRequest } from 'fastify';
import { BlockList, isIP } from 'node:net';
import { config } from './config.js';

const PERMIS = /^\/(health|api\/preview\/check|api\/agent\/[^?]+)(\?|$)/;
const machines = new Set<string>();
const nue = (a: string | undefined): string => String(a ?? '').replace(/^::ffff:/i, '');

// Jamais filtrés : Core lui-même et le reverse proxy (qui peut être sur la même machine que l'agent).
const libres = new BlockList();
libres.addSubnet('127.0.0.0', 8, 'ipv4'); libres.addAddress('::1', 'ipv6');
for (const p of config.proxiesDeConfiance) {
  const [a, m] = p.split('/'); const v = isIP(a ?? '');
  if (!v) continue;
  const type = v === 6 ? 'ipv6' : 'ipv4';
  if (m && /^\d+$/.test(m)) libres.addSubnet(a!, Number(m), type); else if (!m) libres.addAddress(a!, type);
}
const libre = (a: string): boolean => !isIP(a) || libres.check(a, isIP(a) === 6 ? 'ipv6' : 'ipv4');

export function machineDeLAgent(req: FastifyRequest): void {
  const a = nue(req.socket.remoteAddress);
  if (machines.has(a) || libre(a)) return;
  if (machines.size >= 8) machines.clear();
  machines.add(a);
}
export const entreeRefusee = (req: FastifyRequest): boolean => machines.has(nue(req.socket.remoteAddress)) && !PERMIS.test(req.url);
