// Réglages de l'installation (livraison 026) : super administrateur seulement.
import type { FastifyInstance } from 'fastify';
import { roles } from '../auth.js';
import { appliquer } from '../configuration.js';
import { compterDomaines } from '../domaines.js';
import { enregistrerInstallation, etatInstallation, fuseauValable, IPV4, sitesAAppliquer, type Changements } from '../installation.js';
import { journaliser } from '../journal.js';
import { codesLangues, langueConnue, tr } from '../langue.js';

const SUPER = roles('super_admin');
export default async function routesInstallation(app: FastifyInstance) {
  app.get('/api/admin/installation', { preHandler: SUPER }, async () => ({ ...etatInstallation(), domaines_nombre: await compterDomaines(), langues: codesLangues(), a_appliquer: await sitesAAppliquer() }));

  app.patch('/api/admin/installation', {
    preHandler: SUPER, config: { rateLimit: { max: 30, timeWindow: '10 minutes' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: {
          fuseau: { type: 'string', maxLength: 64 }, langue: { type: 'string', maxLength: 3 },
          envoi_max_mo: { type: 'integer', minimum: 10, maximum: 2000 }, versions: { type: 'integer', minimum: 1, maximum: 50 },
          cloudflare: {
            type: 'object', additionalProperties: false, required: ['actif'],
            properties: { actif: { type: 'boolean' }, zone: { type: 'string', pattern: '^[0-9a-zA-Z_-]{1,64}$' }, jeton: { type: 'string', maxLength: 200, pattern: '^[\\x21-\\x7e]+$' } }
          },
          domaines: { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { enum: ['', 'cloudflare', 'direct'] }, cible: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$' } } },
          dockerfile: { type: 'boolean' }, dns: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', maxLength: 15 } }
        }
      }
    }
  }, async (req, reply) => {
    const b = req.body as Changements; const refuser = (erreur: string) => reply.code(400).send({ erreur });
    if (b.fuseau !== undefined && !fuseauValable(b.fuseau)) return refuser(tr('settings.unknown_time_zone'));
    if (b.langue !== undefined && !langueConnue(b.langue)) return refuser(tr('settings.unknown_language'));
    if (b.dns && !b.dns.every((x) => IPV4.test(x))) return refuser(tr('settings.dns_servers_are_ipv4_addresses'));
    const probleme = await enregistrerInstallation(b); if (probleme) return refuser(probleme);
    // Jamais le jeton, ni même le fait qu'il ressemble à quelque chose.
    const { cloudflare, ...reste } = b;
    await journaliser(req.utilisateur!.id, 'reglages_modifies', tr('settings.installation'), JSON.stringify({ ...reste, ...(cloudflare ? { cloudflare: cloudflare.actif } : {}) }), req.ip);
    return { ok: true };
  });

  // Remet en ligne, l'un après l'autre dans la file de l'agent, tous les sites en marche dont les réglages ont changé.
  app.post('/api/admin/apply-all', { preHandler: SUPER }, async (req) => {
    let lances = 0; const refuses: { id: number; nom: string; raison: string }[] = [];
    for (const s of await sitesAAppliquer()) {
      try { await appliquer(s.id, req.utilisateur!.id, req.ip); lances++; } catch (e) { refuses.push({ ...s, raison: (e as Error).message }); }
    }
    return { lances, refuses };
  });
}
