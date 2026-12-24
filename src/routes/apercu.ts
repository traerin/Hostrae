// Aperçu avant publication (livraison 028) : lancer, arrêter, et réponse à Traefik pour chaque requête reçue par un aperçu.
import type { FastifyInstance } from 'fastify';
import { siteAutorise, TOUS } from '../acces.js';
import { arreterApercu, lancerApercu, verifierAcces } from '../apercu.js';
import { connecte } from '../auth.js';
import { ErreurFichier } from '../fichiers.js';
import { dansLangue, langueDe, tr } from '../langue.js';

const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const COOKIE = 'hostrae_preview';
export default async function routesApercu(app: FastifyInstance) {
  app.post('/api/sites/:id/preview', { preHandler: connecte, schema: { params: paramsSite }, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS); if (!ok) return;
    try { await lancerApercu(ok.s.id, req.utilisateur!.id, req.ip); return reply.code(202).send({ ok: true }); }
    catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
  });
  app.delete('/api/sites/:id/preview', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS); if (!ok) return;
    return { ok: true, arrete: await arreterApercu(ok.s.id, req.utilisateur!.id) };
  });

  // Appelé par Traefik (forwardAuth). 204 : la requête passe. Toute autre réponse est renvoyée telle quelle au visiteur.
  app.get('/api/preview/check', async (req, reply) => {
    const un = (n: string) => { const v = req.headers[n]; return (Array.isArray(v) ? v[0] : v) ?? ''; };
    reply.header('Cache-Control', 'no-store');
    const r = await verifierAcces(un('x-forwarded-host').slice(0, 253), un('x-forwarded-uri').slice(0, 8000), req.cookies?.[COOKIE]);
    if (r.ok) return reply.code(204).send();
    if (r.retour && r.cle) return reply.setCookie(COOKIE, r.cle, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: r.secondes }).redirect(r.retour, 302);
    const l = langueDe(req); const t = (c: string) => dansLangue(tr(c), l);
    return reply.code(403).header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'").type('text/html; charset=utf-8').send(
      `<!doctype html><html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${t('preview.closed_title')}</title>` +
      '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef0ec;color:#101214;font:18px/1.5 system-ui,sans-serif}main{max-width:26rem;padding:2rem}h1{font-size:1.9rem;line-height:1.15;margin:0 0 .6rem}p{margin:0;color:#565c56}@media(prefers-color-scheme:dark){body{background:#17191c;color:#f3f5f1}p{color:#b4bab3}}</style>' +
      `</head><body><main><h1>${t('preview.closed_title')}</h1><p>${t('preview.closed_text')}</p></main></body></html>`);
  });
}
