import { entreeRefusee } from './porte.js';
import { menageVisites } from './cartes.js';
import { dansLangue, langue, langueConnue, langueDe, traduire, tr } from './langue.js';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { db, attendreBase } from './db.js';
import { migrer, migrationsAppliquees } from './migrate.js';
import { convertirAnciensTextes } from './anciens-textes.js';
import { chargerUtilisateur } from './auth.js';
import routesAuth from './routes/auth.js';
import routesUtilisateurs from './routes/utilisateurs.js';
import routesInvitations from './routes/invitations.js';
import routesEspaces from './routes/espaces.js';
import routesSites from './routes/sites.js';
import routesAgent from './routes/agent.js';
import routesFichiers from './routes/fichiers.js';
import routesGit from './routes/git.js';
import routesAdmin from './routes/admin.js';
import routesConfiguration from './routes/configuration.js';
import routesDossiers from './routes/dossiers.js';
import { menageTransferts } from './dossiers.js';
import { menageAlias } from './renommer.js';
import routesVolumes from './routes/volumes.js';
import routesSauvegardes from './routes/sauvegardes.js';
import { menageSauvegardes, planifier } from './sauvegardes.js';
import routesSupervision from './routes/supervision.js';
import routesApercu from './routes/apercu.js';
import { menageApercus } from './apercu.js';
import routesInstallation from './routes/installation.js';
import { chargerInstallation, constaterDomaine } from './installation.js';
import routesProxy from './routes/proxy.js';
import routesDomaines from './routes/domaines.js';
import { suivreDomaines } from './domaines.js';
import { menageMesures, surveiller } from './supervision.js';
import { preparerSecrets } from './secrets.js';
import { preparerGit } from './git.js';
import { viderTemp } from './fichiers.js';
import { menage } from './publication.js';

const politique = (nonce: string | null) =>
  `default-src 'self'; script-src 'self'; style-src 'self'${nonce ? ` 'nonce-${nonce}'` : ''}; img-src 'self' data:; connect-src 'self'; ` +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

const VERSION = (() => {
  try {
    return readFileSync('VERSION', 'utf8').trim();
  } catch {
    return 'inconnue';
  }
})();

// Agents d'avant la 021.2 : adresses en français, acceptées pour que Runtime continue de travailler (et se mette à jour) entre-temps.
const ANCIENS: Record<string, string> = { activite: 'activity', demarrage: 'startup', etat: 'status', paquet: 'package', taches: 'tasks', fichier: 'file', journal: 'log', originaux: 'originals', resultat: 'result', sauvegarde: 'backup', suivante: 'next' };
const adresseAgent = (url: string) => (url.startsWith('/api/agent/') ? url.split('/').map((x) => ANCIENS[x] ?? x).join('/') : url);

const app = Fastify({
  logger: { redact: ['req.headers.cookie', 'req.body.mot_de_passe'] },
  trustProxy: config.proxiesDeConfiance,
  bodyLimit: 64 * 1024,
  rewriteUrl: (req) => adresseAgent(req.url ?? '/')
});

async function demarrer(): Promise<void> {
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(multipart);

  // Depuis la machine des sites, seuls l'agent et la vérification des aperçus passent.
  app.addHook('onRequest', async (req, reply) => {
    if (entreeRefusee(req)) return reply.code(403).send({ erreur: tr('api.request_refused') });
  });

  // Une action ne peut venir que de l'interface elle-même. Les sites hébergés partagent le domaine : pour le navigateur, SameSite ne
  // les distingue pas de Hostrae. (Appels sans navigateur : pas d'en-tête Origin, mais pas de cookie volable non plus.)
  app.addHook('onRequest', async (req, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || /^\/api\/(agent|webhook)\//.test(req.url)) return;
    const origine = req.headers.origin; const site = req.headers['sec-fetch-site'];
    let hote: string | null = null;
    try { hote = origine ? new URL(origine).host : null; } catch { /* « null » */ }
    if ((origine !== undefined && hote !== req.host && origine !== new URL(config.urlPublique).origin) || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
      return reply.code(403).send({ erreur: tr('api.action_refused_it_doesnt_come_from_hostrae') });
    }
  });

  // Chaque requête : lecture de la session, en-têtes de sécurité.
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/agent/')) await chargerUtilisateur(req);
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    // L'éditeur (gros fichier qui ne change qu'avec une livraison, adresse versionnée) peut rester en cache.
    reply.header('Cache-Control', /^\/(editeur\.js|lang-[a-z]+\.js)\?v=/.test(_req.url) ? 'public, max-age=604800, immutable' : 'no-store');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Strict-Transport-Security', 'max-age=31536000');
    // Les téléchargements de fichiers des sites posent leur propre politique, plus stricte (sandbox).
    if (!reply.getHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', politique(null));
  });

  // Réponses JSON : textes neutres (clé + valeurs) traduits dans la langue de la personne. L'agent, lui, les reçoit tels quels.
  app.addHook('preSerialization', async (req, _reply, corps) => (req.url.startsWith('/api/agent/') ? corps : traduire(corps, langueDe(req))));

  // Les requêtes qui modifient quelque chose doivent être du JSON (protection contre les formulaires d'autres sites).
  app.addHook('preValidation', async (req, reply) => {
    // Webhook GitHub : appel d'un serveur, pas d'un navigateur (signature vérifiée par la route elle-même).
    if (req.url.startsWith('/api/webhook/')) return;
    // Agent de Runtime : jeton vérifié par ses routes ; il envoie aussi des archives (.tar.gz).
    if (req.url.startsWith('/api/agent/')) return;
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && req.body !== undefined) {
      const type = String(req.headers['content-type'] ?? '');
      const envoiArchive = type.startsWith('multipart/form-data') && /^\/api\/sites\/\d+\/(upload|import|kept-folders\/\d+\/import)$/.test(req.url);
      if (!type.startsWith('application/json') && !envoiArchive) {
        return reply.code(415).send({ erreur: tr('api.expected_format_json') });
      }
    }
  });

  // Erreurs : message clair pour une requête invalide, rien d'interne pour le reste.
  app.setErrorHandler((err: { statusCode?: number; validation?: unknown; message: string }, req, reply) => {
    if (err.validation) return reply.code(400).send({ erreur: tr('api.invalid_request'), detail: err.message });
    if (err.statusCode === 429) return reply.code(429).send({ erreur: tr('api.too_many_attempts_try_again_later') });
    if (err.statusCode === 415) return reply.code(415).send({ erreur: tr('api.expected_format_json') });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ erreur: tr('api.request_refused') });
    req.log.error(err);
    return reply.code(500).send({ erreur: tr('api.internal_error') });
  });

  app.get('/health', async (_request, reply) => {
    try {
      await db.query('SELECT 1');
      return { status: 'ok', service: 'hostrae-core', version: VERSION, database: 'ok', migrations: await migrationsAppliquees() };
    } catch {
      return reply.code(503).send({ status: 'error', service: 'hostrae-core', version: VERSION, database: 'unavailable' });
    }
  });

  // Interface : fichiers de web/ ; les adresses inconnues hors /api renvoient la page unique.
  // La page unique est servie avec un nonce tiré à chaque chargement : il autorise les seules feuilles de style
  // que l'éditeur de code ajoute lui-même (rien d'autre : pas de script, pas de style injecté sans ce nonce).
  const page = readFileSync(path.resolve(process.cwd(), 'web', 'index.html'), 'utf8');
  // Textes de l'interface : un fichier par langue, adresse versionnée (gardé en cache jusqu'à la prochaine livraison).
  app.get('/lang-:fichier', async (req, reply) => {
    const code = String((req.params as { fichier: string }).fichier).replace(/\.js$/, '');
    if (!langueConnue(code)) return reply.code(404).send({ erreur: tr('api.not_found') });
    const l = langue(code); const accepte = String(req.headers['accept-encoding'] ?? '');
    reply.type('text/javascript; charset=utf-8').header('Vary', 'Accept-Encoding');
    if (/\bbr\b/.test(accepte)) return reply.header('Content-Encoding', 'br').send(l.br);
    if (/\bgzip\b/.test(accepte)) return reply.header('Content-Encoding', 'gzip').send(l.gz);
    return reply.send(l.script);
  });
  // Miniature des liens collés dans une messagerie (WhatsApp, Signal…). Le code secret d'une invitation est après le « # » : il n'est jamais
  // envoyé au serveur, donc la miniature reste la même pour toutes.
  const partage = (req: FastifyRequest, code: string): { titre: string; balises: string } => {
    const chemin = ['/invitation', '/reset-password'].find((x) => x === req.url.split(/[?#]/)[0]) ?? '/';
    const [cleTitre, cleTexte] = chemin === '/invitation' ? [tr('link.invitation_title'), tr('link.invitation_text')]
      : chemin === '/reset-password' ? [tr('link.password_title'), tr('link.password_text')] : [tr('link.home_title'), tr('link.home_text')];
    const sur = (x: string) => x.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const titre = sur(dansLangue(cleTitre!, code)); const texte = sur(dansLangue(cleTexte!, code));
    const b = (nom: string, v: string) => `<meta property="og:${nom}" content="${v}">`;
    return { titre, balises: [b('type', 'website'), b('site_name', 'Hostrae'), b('title', titre), b('description', texte), b('url', sur(config.urlPublique + chemin)),
      b('image', sur(`${config.urlPublique}/partage.png`)), b('image:type', 'image/png'), b('image:width', '1200'), b('image:height', '630'), `<meta name="description" content="${texte}">`, '<meta name="twitter:card" content="summary_large_image">'].join('\n') };
  };
  const envoyerPage = (req: FastifyRequest, reply: FastifyReply) => {
    const l = langue(langueDe(req));
    const nonce = randomBytes(16).toString('base64'); const p = partage(req, l.code);
    reply.header('Content-Security-Policy', politique(nonce));
    return reply.type('text/html; charset=utf-8').send(page.replace('__TITRE__', () => p.titre).replace('__PARTAGE__', () => p.balises).replace('__NONCE__', nonce).replace('__DOMAINE__', config.domaineSites).replace('__SOURCE__', config.source).replace('__CODE__', l.code).replace('__LANGUE__', `/lang-${l.code}.js?v=${l.version}`).replace('__CHARGEMENT__', l.textes['ui.loading'] ?? '…'));
  };
  await app.register(fastifyStatic, { root: path.resolve(process.cwd(), 'web'), index: false, preCompressed: true });
  app.get('/', (req, reply) => envoyerPage(req, reply));
  app.get('/index.html', (req, reply) => envoyerPage(req, reply));
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/')) return envoyerPage(req, reply);
    return reply.code(404).send({ erreur: tr('api.not_found') });
  });

  await app.register(routesAuth);
  await app.register(routesUtilisateurs);
  await app.register(routesInvitations);
  await app.register(routesEspaces);
  await app.register(routesSites);
  await app.register(routesAgent);
  await app.register(routesFichiers);
  await app.register(routesGit);
  await app.register(routesAdmin);
  await app.register(routesConfiguration);
  await app.register(routesDossiers);
  await app.register(routesSauvegardes);
  await app.register(routesVolumes);
  await app.register(routesSupervision);
  await app.register(routesProxy);
  await app.register(routesDomaines);
  await app.register(routesInstallation);
  await app.register(routesApercu);

  await attendreBase();
  const n = await migrer(app.log);
  app.log.info({ applied: n }, 'migrations up to date');
  await convertirAnciensTextes().then((x) => { if (x) app.log.info({ texts: x }, 'old texts converted'); }, (e) => app.log.warn(e, 'old texts'));
  await viderTemp();
  await preparerGit();
  await preparerSecrets();
  await chargerInstallation();
  await constaterDomaine().then((x) => { if (x) app.log.warn({ sites: x }, 'domain changed: every site must be put back online'); });
  await menage().catch((e) => app.log.warn(e, 'file cleanup'));
  setInterval(() => { menageTransferts().catch(() => {}); menageAlias().catch(() => {}); menageSauvegardes().catch((e) => app.log.warn(e, 'backup cleanup')); }, 600 * 1000).unref();
  setInterval(() => { menageApercus().catch((e) => app.log.warn(e, 'preview cleanup')); }, 60 * 1000).unref();
  setInterval(() => { suivreDomaines().catch((e) => app.log.warn(e, 'custom domains')); }, Number(process.env.DOMAINS_MS ?? 60000)).unref();
  setInterval(() => { planifier(app.log).catch((e) => app.log.error(e, 'nightly backups')); }, 60 * 1000).unref();
  setInterval(() => { surveiller(app.log).catch((e) => app.log.error(e, 'monitoring')); }, Number(process.env.SURVEILLANCE_MS ?? 60000)).unref();
  setInterval(() => { menageMesures().catch(() => {}); menageVisites().catch(() => {}); }, 3600 * 1000).unref();
  // Ménage quotidien des sessions expirées.
  setInterval(() => { db.query('DELETE FROM sessions WHERE expire_le < NOW()').catch(() => {}); }, 24 * 3600 * 1000).unref();
  await app.listen({ host: '0.0.0.0', port: config.port });
}

demarrer().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
