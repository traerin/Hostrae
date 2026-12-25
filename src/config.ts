// Configuration read from the environment (.env), checked once at startup. See .env.example.
const env = process.env;

// Noms d'avant la 023, toujours acceptés.
const ANCIENS: Record<string, string> = {
  SITES_DOMAIN: 'HOSTRAE_DOMAINE_SITES', DEFAULT_LANGUAGE: 'LANGUE_DEFAUT', FILES_DIR: 'FICHIERS_DIR',
  UPLOAD_MAX_MB: 'ENVOI_MAX_MO', ARCHIVE_MAX_MB: 'ARCHIVE_MAX_MO', KEPT_VERSIONS: 'VERSIONS_CONSERVEES'
};
const lire = (nom: string): string | undefined => env[nom]?.trim() || env[ANCIENS[nom] ?? '']?.trim() || undefined;

function requis(nom: string, exemple = ''): string {
  const valeur = lire(nom);
  if (!valeur) throw new Error(`Missing setting in .env: ${nom}${exemple ? ` (example: ${nom}=${exemple})` : ''}`);
  return valeur;
}
const refuser = (nom: string, attendu: string): never => { throw new Error(`Invalid setting in .env: ${nom} (${attendu})`); };

function domaineSites(): string {
  const d = requis('SITES_DOMAIN', 'example.com').toLowerCase();
  if (d.length > 200 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(d)) refuser('SITES_DOMAIN', 'expected a domain name such as example.com, without https://');
  return d;
}
function urlPublique(): string {
  const u = requis('HOSTRAE_URL', 'https://app.example.com').replace(/\/+$/, '');
  try { const x = new URL(u); if (!/^https?:$/.test(x.protocol) || x.origin !== u.toLowerCase()) throw new Error(); } catch { refuser('HOSTRAE_URL', 'expected an address such as https://app.example.com, without a path'); }
  return u.toLowerCase();
}
function fuseau(): string {
  const f = lire('TIMEZONE') ?? 'Europe/Paris';
  try { new Intl.DateTimeFormat('en', { timeZone: f }); } catch { refuser('TIMEZONE', 'expected a name such as Europe/Paris or UTC'); }
  return f;
}
const nombre = (nom: string, defaut: number): number => { const n = Number(lire(nom) ?? defaut); return Number.isFinite(n) && n > 0 ? n : refuser(nom, 'expected a number'); };

export const config = {
  // Code source proposé aux utilisateurs (AGPL, article 13) : à changer si vous modifiez Hostrae.
  source: /^https?:\/\/[^\s"'<>]+$/.test(lire('SOURCE_URL') ?? '') ? lire('SOURCE_URL')! : 'https://github.com/traerin/hostrae',
  port: Number(process.env.PORT ?? 3000),
  // Adresse publique de l'interface (liens d'invitation).
  urlPublique: urlPublique(),
  // Cookies « Secure » (HTTPS seulement) : à ne désactiver que pour des tests locaux.
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  // Seul le reverse proxy est cru pour l'adresse d'origine des visiteurs.
  proxiesDeConfiance: requis('TRUSTED_PROXIES', '10.0.0.5').split(',').map((s) => s.trim()).filter(Boolean),
  domaineSites: domaineSites(),
  // Heure des sauvegardes de la nuit.
  fuseau: fuseau(),
  // Facultatif : refuse un nom de site déjà utilisé dans la zone DNS. Sans jeton : noms des sites et noms réservés seulement.
  cloudflare: {
    jeton: lire('CLOUDFLARE_DNS_TOKEN') ?? '',
    zoneId: lire('CLOUDFLARE_ZONE_ID') ?? '',
    api: process.env.CLOUDFLARE_API_URL ?? 'https://api.cloudflare.com/client/v4'
  },
  // Noms de domaine des utilisateurs (réglés dans l'interface) : '' = désactivé, « cloudflare » ou « direct ».
  domaines: { mode: '' as '' | 'cloudflare' | 'direct', cible: 'domains', max: nombre('CUSTOM_DOMAINS_MAX', 100), dns: (process.env.DNS_CHECK_URL ?? 'https://cloudflare-dns.com/dns-query,https://1.1.1.1/dns-query,https://dns.google/resolve').split(',') },
  // Jeton partagé avec l'agent de Runtime (vide = agent désactivé).
  agentToken: process.env.AGENT_TOKEN ?? '',
  dossierArchives: process.env.ARCHIVES_DIR ?? '/app/archives',
  archiveMaxMo: nombre('ARCHIVE_MAX_MB', 50),
  // Fichiers des sites « Mes fichiers » (brouillons), et taille maximale d'un fichier ou d'une archive envoyés.
  dossierFichiers: lire('FILES_DIR') ?? '/app/fichiers',
  envoiMaxMo: nombre('UPLOAD_MAX_MB', 200),
  // Versions conservées par site (archives), en plus de celle qui est en ligne.
  versionsConservees: nombre('KEPT_VERSIONS', 10),
  db: {
    host: process.env.MARIADB_HOST ?? 'db',
    user: requis('MARIADB_USER'),
    password: requis('MARIADB_PASSWORD'),
    database: requis('MARIADB_DATABASE')
  }
};
