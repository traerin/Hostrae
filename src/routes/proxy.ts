// Certificats automatiques (livraison 023) : le Caddy fourni (proxy/Caddyfile) demande ici s'il peut créer un certificat pour ce nom.
// Oui seulement pour un site existant ou une ancienne adresse encore redirigée : personne ne peut en faire créer pour un nom au hasard.
import type { FastifyInstance } from 'fastify';
import { apercuOuvert } from '../apercu.js';
import { certificatPermis } from '../domaines.js';
import { config } from '../config.js';
import { db } from '../db.js';
import { tr } from '../langue.js';
import { FORMAT_NOM } from '../noms.js';

export default async function routesProxy(app: FastifyInstance) {
  app.get('/api/proxy/certificate', {
    schema: { querystring: { type: 'object', required: ['domain'], properties: { domain: { type: 'string', maxLength: 253 } } } }
  }, async (req, reply) => {
    const d = (req.query as { domain: string }).domain.toLowerCase(); const fin = `.${config.domaineSites}`;
    const nom = d.endsWith(fin) ? d.slice(0, -fin.length) : '';
    if (d === new URL(config.urlPublique).hostname) return { ok: true };
    if (await apercuOuvert(nom)) return { ok: true };
    if (await certificatPermis(d)) return { ok: true };
    if (FORMAT_NOM.test(nom)) {
      const [l] = await db.query('SELECT 1 FROM sites WHERE nom = ? UNION SELECT 1 FROM site_alias WHERE nom = ? AND expire_le > NOW()', [nom, nom]);
      if ((l as unknown[]).length) return { ok: true };
    }
    return reply.code(404).send({ erreur: tr('api.not_found') });
  });
}
