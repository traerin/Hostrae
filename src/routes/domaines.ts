// Noms de domaine d'un site (livraison 030) : le propriétaire et les administrateurs, sans autre intervention.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { connecte } from '../auth.js';
import { siteAutorise } from '../acces.js';
import { ErreurFichier } from '../fichiers.js';
import { ajouterDomaine, choisirPrincipal, retirerDomaine, reverifier, verifier } from '../domaines.js';

const entier = { type: 'integer', minimum: 1 }; const params = { type: 'object', required: ['id'], properties: { id: entier, domaine: entier } };
export default async function routesDomaines(app: FastifyInstance) {
  const agir = (action: (site: number, req: FastifyRequest) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']); if (!ok) return;
    try { return (await action(ok.s.id, req)) ?? { ok: true }; } catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
  };
  const idDe = (req: FastifyRequest) => (req.params as { domaine: number }).domaine;
  app.post('/api/sites/:id/domains', {
    preHandler: connecte, config: { rateLimit: { max: 40, timeWindow: '1 hour' } },
    schema: { params, body: { type: 'object', additionalProperties: false, required: ['domaine'], properties: { domaine: { type: 'string', minLength: 3, maxLength: 300 } } } }
  }, agir(async (s, req) => { const d = await ajouterDomaine(s, (req.body as { domaine: string }).domaine, req.utilisateur!.id, req.ip); await verifier(d.id).catch(() => {}); return d; }));
  app.post('/api/sites/:id/domains/:domaine/check', { preHandler: connecte, config: { rateLimit: { max: 30, timeWindow: '10 minutes' } }, schema: { params } }, agir((s, req) => reverifier(s, idDe(req))));
  app.delete('/api/sites/:id/domains/:domaine', { preHandler: connecte, schema: { params } }, agir((s, req) => retirerDomaine(s, idDe(req), req.utilisateur!.id, req.ip)));
  app.put('/api/sites/:id/main-domain', {
    preHandler: connecte, schema: { params, body: { type: 'object', additionalProperties: false, required: ['domaine'], properties: { domaine: { type: ['integer', 'null'] } } } }
  }, agir((s, req) => choisirPrincipal(s, (req.body as { domaine: number | null }).domaine, req.utilisateur!.id, req.ip)));
}
