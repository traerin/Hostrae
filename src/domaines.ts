// Noms de domaine des utilisateurs (livraison 030) : www.align.com affiche le site align, et l'adresse reste www.align.com.
// L'utilisateur crée chez son vendeur un enregistrement CNAME vers l'adresse de SON site (align.hostrae.org) : c'est à la fois ce qui amène
// les visiteurs et la preuve que le domaine est à lui et destiné à ce site. Si le CNAME n'est pas visible (domaine nu, proxy), un TXT le dit.
// Deux façons de servir le HTTPS, au choix du super administrateur :
//   cloudflare : « Cloudflare for SaaS » crée le certificat et reste devant ; l'adresse du serveur n'est pas dévoilée ;
//   direct     : le reverse proxy fourni crée le certificat à la première visite (serveur joignable depuis Internet).
import { domainToASCII } from 'node:url';
import { config } from './config.js';
import { db } from './db.js';
import { ErreurFichier } from './fichiers.js';
import { journaliser } from './journal.js';
import { tr } from './langue.js';
import { protectionEnPlace } from './protection.js';

export const PAR_SITE = 5;
type Statut = 'dns' | 'certificat' | 'actif' | 'erreur' | 'retrait';
interface Ligne { id: number; site_id: number | null; domaine: string; statut: Statut; message: string | null; cloudflare_id: string | null; principal: number; age: number; site: string | null; alias: string | null }

let agentPret: boolean | null = null; // l'agent sait écrire les routes des domaines (030)
export const noterAgentDomaines = (x: boolean | undefined): void => { agentPret = x === true; };
export const cibleDomaines = (): string => `${config.domaines.cible}.${config.domaineSites}`;
export const adresseDuSite = (nom: string): string => `${nom}.${config.domaineSites}`;
// Ce qui manque côté serveur ; null si tout est prêt.
export function manque(): string | null {
  if (!config.domaines.mode) return tr('domains.not_enabled');
  if (config.domaines.mode === 'cloudflare' && !(config.cloudflare.jeton && config.cloudflare.zoneId)) return tr('domains.cloudflare_not_set_up');
  if (agentPret === null) return tr('domains.agent_not_heard_yet');
  if (!agentPret) return tr('domains.agent_must_be_updated');
  if (protectionEnPlace() !== true) return tr('domains.traefik_must_be_prepared');
  return null;
}

// « https://WWW.Été.fr/page » → « www.xn--t-9ia8c.fr ». null : ce n'est pas un nom de domaine utilisable.
export function normaliser(brut: string): string | null {
  const x = brut.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
  const d = domainToASCII(x);
  if (!d || d.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(d)) return null;
  return d;
}
const appartient = (d: string, zone: string) => d === zone || d.endsWith(`.${zone}`);
const refuse = (d: string): boolean => appartient(d, config.domaineSites) || d === new URL(config.urlPublique).hostname || /\.(?:local|localhost|internal|lan|home|arpa|onion|invalid)$/.test(d);
// Domaine nu (align.com, align.co.uk) : beaucoup de vendeurs n'y acceptent pas de CNAME. Sert seulement à conseiller.
export const estNu = (d: string): boolean => { const p = d.split('.'); return p.length === 2 || (p.length === 3 && /^(?:co|com|net|org|gov|gouv|ac|edu|asso|or|ne)$/.test(p[1]!) && p[2]!.length === 2); };
// Ce que demandent les vendeurs qui ajoutent eux-mêmes la fin : « www » pour www.align.com, « @ » pour align.com.
const debutDuNom = (d: string): string => { const p = d.split('.'); for (let i = 1; i < p.length; i++) if (estNu(p.slice(i).join('.'))) return p.slice(0, i).join('.'); return '@'; };
export const enregistrements = (d: string, site: string) => ({ cname: { type: 'CNAME', nom: d, valeur: adresseDuSite(site) }, txt: { type: 'TXT', nom: `_hostrae.${d}`, valeur: adresseDuSite(site) } });

// ---------- DNS, lu par HTTPS : pas de cache local, et aucun port de plus à ouvrir ----------
interface Reponse { name: string; type: number; data: string }
async function dns(nom: string, type: 'A' | 'TXT'): Promise<Reponse[]> {
  let derniere: unknown; // plusieurs services : un filtre de publicités (AdGuard, Pi-hole) en bloque souvent un
  for (const service of config.domaines.dns) {
    try {
      const r = await fetch(`${service.trim()}?name=${encodeURIComponent(nom)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`DNS ${r.status}`);
      const d = (await r.json()) as { Status?: number; Answer?: Reponse[] };
      if (d.Status !== 0 && d.Status !== 3) throw new Error(`DNS ${d.Status}`); // 3 : le nom n'existe pas
      return d.Answer ?? [];
    } catch (e) { derniere = e; }
  }
  throw derniere;
}
const nu = (x: string) => x.trim().toLowerCase().replace(/^"|"$/g, '').replace(/\.$/, '');
// À quel site le DNS du domaine le destine-t-il ? « pointe » : il mène bien ici.
async function lireDns(domaine: string, noms: string[]): Promise<{ prouve: boolean; pointe: boolean; vu: string | null }> {
  const a = await dns(domaine, 'A'); const cnames = a.filter((x) => x.type === 5).map((x) => nu(x.data)); const adresses = a.filter((x) => x.type === 1).map((x) => x.data);
  const voulus = noms.map(adresseDuSite);
  if (cnames.some((c) => voulus.includes(c))) return { prouve: true, pointe: true, vu: null };
  const txt = (await dns(`_hostrae.${domaine}`, 'TXT')).filter((x) => x.type === 16).map((x) => nu(x.data));
  const prouve = txt.some((t) => voulus.includes(t)); const vu = cnames[0] ?? adresses[0] ?? null;
  if (!prouve) return { prouve, pointe: false, vu };
  // Avec le TXT seulement : Cloudflare vérifie lui-même que le domaine mène chez lui. Sans Cloudflare, les adresses doivent être les mêmes.
  if (config.domaines.mode === 'cloudflare') return { prouve, pointe: adresses.length > 0, vu };
  const ici = (await dns(voulus[0]!, 'A')).filter((x) => x.type === 1).map((x) => x.data);
  return { prouve, pointe: adresses.some((x) => ici.includes(x)), vu };
}

// ---------- Cloudflare ----------
interface NomCf { id: string; hostname: string; status: string; verification_errors?: string[]; ssl?: { status?: string; validation_errors?: { message?: string }[] } }
class ErreurCf extends Error { constructor(public code: number, public http: number, message: string) { super(message); } }
export async function cloudflare<T>(methode: string, chemin: string, corps?: unknown, jeton = config.cloudflare.jeton, zone = config.cloudflare.zoneId): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${config.cloudflare.api}/zones/${encodeURIComponent(zone)}${chemin}`, {
      method: methode, headers: { Authorization: `Bearer ${jeton}`, ...(corps ? { 'content-type': 'application/json' } : {}) }, body: corps ? JSON.stringify(corps) : undefined, signal: AbortSignal.timeout(15000)
    });
  } catch { throw new ErreurCf(0, 0, tr('settings.cloudflare_cant_be_reached')); }
  const d = (await r.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: { code?: number; message?: string }[] };
  if (!r.ok || !d.success) throw new ErreurCf(Number(d.errors?.[0]?.code ?? 0), r.status, String(d.errors?.[0]?.message ?? `HTTP ${r.status}`).slice(0, 300));
  return d.result as T;
}
const chercher = async (d: string) => (await cloudflare<NomCf[]>('GET', `/custom_hostnames?hostname=${encodeURIComponent(d)}`)).find((x) => x.hostname === d);
async function creerCf(d: string): Promise<NomCf> {
  const deja = await chercher(d); if (deja) return deja;
  // custom_origin_server : Cloudflare se présente alors avec ce nom, couvert par le certificat du domaine des sites. L'en-tête Host reste celui du visiteur.
  return cloudflare<NomCf>('POST', '/custom_hostnames', { hostname: d, custom_origin_server: cibleDomaines(), ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } } });
}

// ---------- Suivi ----------
const SELECTION = `SELECT d.id, d.site_id, d.domaine, d.statut, d.message, d.cloudflare_id, d.principal, TIMESTAMPDIFF(MINUTE, d.cree_le, NOW()) AS age, s.nom AS site,
  (SELECT a.nom FROM site_alias a WHERE a.site_id = d.site_id AND a.expire_le > NOW()) AS alias FROM domaines d LEFT JOIN sites s ON s.id = d.site_id`;
const enCours = new Set<number>();
async function noter(l: Ligne, statut: Statut, message: string | null, minutes: number): Promise<void> {
  await db.query('UPDATE domaines SET statut = ?, message = ?, verifie_le = NOW(), prochaine_le = NOW() + INTERVAL ? MINUTE, actif_le = IF(? = \'actif\', COALESCE(actif_le, NOW()), actif_le) WHERE id = ? AND statut <> \'retrait\'',
    [statut, message?.slice(0, 500) ?? null, minutes, statut, l.id]);
}
const attente = (age: number) => (age < 60 ? 1 : age < 1440 ? 10 : 60); // de moins en moins souvent

export async function verifier(id: number): Promise<void> {
  if (enCours.has(id)) return; enCours.add(id);
  try {
    const [r] = await db.query(`${SELECTION} WHERE d.id = ?`, [id]); const l = (r as Ligne[])[0]; if (!l) return;
    if (l.statut === 'retrait' || !l.site_id || !l.site) return await finirRetrait(l);
    if (manque()) return;
    let dns_;
    try { dns_ = await lireDns(l.domaine, [l.site, ...(l.alias ? [l.alias] : [])]); } catch { return await noter(l, l.statut, l.statut === 'actif' ? l.message : tr('domains.dns_cant_be_read'), l.statut === 'actif' ? 60 : 5); }
    if (l.statut === 'actif') { // une fois par jour : prévenir, sans rien couper
      if (config.domaines.mode === 'cloudflare' && l.cloudflare_id && dns_.prouve) {
        const perdu = await cloudflare('GET', `/custom_hostnames/${encodeURIComponent(l.cloudflare_id)}`).then(() => false, (e) => (e as ErreurCf).http === 404);
        if (perdu) { await db.query('UPDATE domaines SET cloudflare_id = NULL WHERE id = ?', [id]); return await noter(l, 'certificat', null, 0); } // effacé chez Cloudflare : recréé
      }
      await noter(l, 'actif', dns_.prouve ? null : tr('domains.no_longer_points_here', adresseDuSite(l.site)), 1440); return;
    }
    if (!dns_.prouve || !dns_.pointe) {
      if (l.age > 14 * 1440) return await noter(l, 'erreur', tr('domains.not_found_after_14_days'), 525600);
      return await noter(l, 'dns', dns_.prouve ? tr('domains.txt_found_but_not_pointing') : dns_.vu ? tr('domains.points_elsewhere_x', dns_.vu) : null, attente(l.age));
    }
    // Le DNS désigne ce site : s'il servait un autre site d'ici, il change de site.
    const [autres] = await db.query("SELECT id, cloudflare_id FROM domaines WHERE domaine = ? AND id <> ? AND (cloudflare_id IS NOT NULL OR statut IN ('certificat','actif'))", [l.domaine, id]);
    for (const a of autres as { id: number; cloudflare_id: string | null }[]) { l.cloudflare_id ??= a.cloudflare_id; await db.query('DELETE FROM domaines WHERE id = ?', [a.id]); }
    if (config.domaines.mode === 'direct') return await noter(l, 'actif', null, 1440);
    let cf: NomCf;
    try {
      if (!l.cloudflare_id) {
        const [n] = await db.query('SELECT COUNT(*) AS n FROM domaines WHERE cloudflare_id IS NOT NULL');
        if (Number((n as { n: number }[])[0]!.n) >= config.domaines.max) return await noter(l, 'erreur', tr('domains.limit_reached_x', config.domaines.max), 1440);
      }
      cf = l.cloudflare_id ? await cloudflare<NomCf>('GET', `/custom_hostnames/${encodeURIComponent(l.cloudflare_id)}`) : await creerCf(l.domaine);
      await db.query('UPDATE domaines SET cloudflare_id = ? WHERE id = ?', [cf.id, id]);
    } catch (e) {
      const x = e as ErreurCf;
      if (x.http === 404) await db.query('UPDATE domaines SET cloudflare_id = NULL WHERE id = ?', [id]); // retiré à la main : recréé au prochain essai
      return await noter(l, x.http >= 400 && x.http < 500 && x.http !== 404 && x.http !== 429 ? 'erreur' : 'certificat', tr('domains.cloudflare_says_x', x.message), x.http >= 400 && x.http < 500 ? 30 : 5);
    }
    if (cf.status === 'active' && cf.ssl?.status === 'active') return await noter(l, 'actif', null, 1440);
    const probleme = cf.ssl?.validation_errors?.map((x) => x.message).find(Boolean) ?? cf.verification_errors?.[0];
    await noter(l, 'certificat', probleme && l.age > 30 ? tr('domains.cloudflare_says_x', probleme) : null, attente(l.age));
  } finally { enCours.delete(id); }
}

// Retiré de Cloudflare avant d'être oublié ici, pour ne pas laisser un domaine compté pour rien. Réessayé jusqu'à y parvenir.
async function finirRetrait(l: Ligne): Promise<void> {
  if (l.cloudflare_id && config.cloudflare.jeton) {
    try { await cloudflare('DELETE', `/custom_hostnames/${encodeURIComponent(l.cloudflare_id)}`); }
    catch (e) { if ((e as ErreurCf).http !== 404) { await db.query("UPDATE domaines SET statut = 'retrait', prochaine_le = NOW() + INTERVAL 10 MINUTE WHERE id = ?", [l.id]); return; } }
  }
  await db.query('DELETE FROM domaines WHERE id = ?', [l.id]);
}
export async function suivreDomaines(): Promise<void> {
  const [l] = await db.query("SELECT id FROM domaines WHERE prochaine_le <= NOW() OR site_id IS NULL ORDER BY prochaine_le LIMIT 50");
  for (const x of l as { id: number }[]) await verifier(x.id);
}

// ---------- Actions ----------
export async function domainesDuSite(siteId: number, nom: string) {
  const [l] = await db.query("SELECT id, domaine, statut, message, principal, cree_le, actif_le, verifie_le FROM domaines WHERE site_id = ? AND statut <> 'retrait' ORDER BY domaine", [siteId]);
  return (l as { id: number; domaine: string; statut: Statut; principal: number }[]).map((d) => ({ ...d, principal: !!d.principal, nu: estNu(d.domaine), debut: debutDuNom(d.domaine), ...enregistrements(d.domaine, nom) }));
}
export async function ajouterDomaine(siteId: number, brut: string, auteur: number, ip: string | null): Promise<{ id: number; domaine: string }> {
  const probleme = manque(); if (probleme) throw new ErreurFichier(409, probleme);
  const d = normaliser(brut);
  if (!d) throw new ErreurFichier(400, tr('domains.invalid_example'));
  if (refuse(d)) throw new ErreurFichier(400, tr('domains.this_domain_cant_be_used'));
  const [n] = await db.query("SELECT COUNT(*) AS n, SUM(domaine = ?) AS deja FROM domaines WHERE site_id = ? AND statut <> 'retrait'", [d, siteId]); const x = (n as { n: number; deja: number | null }[])[0]!;
  if (Number(x.deja)) throw new ErreurFichier(409, tr('domains.already_added'));
  if (Number(x.n) >= PAR_SITE) throw new ErreurFichier(409, tr('domains.at_most_x_per_site', PAR_SITE));
  await db.query("DELETE FROM domaines WHERE site_id = ? AND domaine = ? AND cloudflare_id IS NULL AND statut = 'retrait'", [siteId, d]);
  const [r] = await db.query("INSERT INTO domaines (site_id, domaine, cree_par, prochaine_le) VALUES (?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE statut = 'dns', message = NULL, principal = 0, cree_par = VALUES(cree_par), cree_le = NOW(), prochaine_le = NOW(), id = LAST_INSERT_ID(id)", [siteId, d, auteur]);
  await journaliser(auteur, 'domaine_ajoute', d, null, ip);
  return { id: (r as { insertId: number }).insertId, domaine: d };
}
async function duSite(siteId: number, id: number): Promise<{ id: number; domaine: string; statut: Statut }> {
  const [l] = await db.query("SELECT id, domaine, statut FROM domaines WHERE id = ? AND site_id = ? AND statut <> 'retrait'", [id, siteId]);
  const d = (l as { id: number; domaine: string; statut: Statut }[])[0]; if (!d) throw new ErreurFichier(404, tr('domains.not_found')); return d;
}
export async function reverifier(siteId: number, id: number): Promise<void> {
  const d = await duSite(siteId, id); const probleme = manque(); if (probleme) throw new ErreurFichier(409, probleme);
  if (d.statut === 'erreur') await db.query("UPDATE domaines SET statut = 'dns', cree_le = NOW() WHERE id = ?", [id]);
  await verifier(id);
}
export async function retirerDomaine(siteId: number, id: number, auteur: number, ip: string | null): Promise<void> {
  const d = await duSite(siteId, id);
  await db.query("UPDATE domaines SET statut = 'retrait', principal = 0, prochaine_le = NOW() WHERE id = ?", [id]);
  await journaliser(auteur, 'domaine_retire', d.domaine, null, ip); await verifier(id);
}
// Adresse principale : les autres y renvoient. null : l'adresse Hostrae, et chaque adresse répond sans renvoi.
export async function choisirPrincipal(siteId: number, id: number | null, auteur: number, ip: string | null): Promise<void> {
  const d = id === null ? null : await duSite(siteId, id);
  if (d && d.statut !== 'actif') throw new ErreurFichier(409, tr('domains.not_active_yet'));
  await db.query('UPDATE domaines SET principal = (id = ?) WHERE site_id = ?', [id ?? 0, siteId]);
  await journaliser(auteur, 'domaine_principal', d?.domaine ?? tr('domains.hostrae_address'), null, ip);
}

// Pour l'agent : les domaines que Traefik doit accepter, par site.
export async function domainesPourAgent(): Promise<Record<string, { noms: string[]; principal?: string }>> {
  if (!config.domaines.mode) return {};
  const [l] = await db.query("SELECT s.nom, d.domaine, d.principal FROM domaines d JOIN sites s ON s.id = d.site_id WHERE d.statut IN ('certificat','actif') ORDER BY d.domaine");
  const r: Record<string, { noms: string[]; principal?: string }> = {};
  for (const x of l as { nom: string; domaine: string; principal: number }[]) { const s = (r[x.nom] ??= { noms: [] }); s.noms.push(x.domaine); if (x.principal) s.principal = x.domaine; }
  return r;
}
// Le reverse proxy fourni peut-il créer un certificat pour ce nom ?
export async function certificatPermis(d: string): Promise<boolean> {
  if (config.domaines.mode === 'cloudflare') return d === cibleDomaines();
  if (config.domaines.mode !== 'direct') return false;
  const [l] = await db.query("SELECT 1 FROM domaines WHERE domaine = ? AND statut = 'actif' AND site_id IS NOT NULL LIMIT 1", [d]); return (l as unknown[]).length > 0;
}

// ---------- Réglage par le super administrateur ----------
// Essaie tout ce dont le service a besoin, et choisit l'origine par défaut chez Cloudflare. Renvoie le problème, ou null.
export async function preparerCloudflare(cible: string): Promise<string | null> {
  if (!(config.cloudflare.jeton && config.cloudflare.zoneId)) return tr('domains.cloudflare_not_set_up');
  const nom = `${cible}.${config.domaineSites}`; const [pris] = await db.query('SELECT 1 FROM sites WHERE nom = ? UNION SELECT 1 FROM site_alias WHERE nom = ?', [cible, cible]);
  if ((pris as unknown[]).length) return tr('domains.name_used_by_a_site_x', nom);
  try {
    const e = await cloudflare<{ type: string; proxied?: boolean }[]>('GET', `/dns_records?name=${encodeURIComponent(nom)}&per_page=5`);
    if (!e.some((x) => ['A', 'AAAA', 'CNAME'].includes(x.type) && x.proxied)) return tr('domains.create_the_dns_record_x', nom);
  } catch (e) { return tr('domains.cloudflare_says_x', (e as Error).message); }
  try { await cloudflare('GET', '/custom_hostnames?per_page=5'); }
  catch (e) { const x = e as ErreurCf; return x.http === 401 || x.http === 403 ? tr('domains.token_needs_permission') : tr('domains.cloudflare_says_x', x.message); }
  try {
    const f = await cloudflare<{ origin?: string }>('GET', '/custom_hostnames/fallback_origin').catch(() => null);
    if (f?.origin !== nom) await cloudflare('PUT', '/custom_hostnames/fallback_origin', { origin: nom });
  } catch (e) { const x = e as ErreurCf; return x.http === 401 || x.http === 403 ? tr('domains.token_needs_permission') : tr('domains.enable_saas_first_x', x.message); }
  return null;
}
export async function compterDomaines(): Promise<number> { const [l] = await db.query("SELECT COUNT(DISTINCT domaine) AS n FROM domaines WHERE site_id IS NOT NULL AND statut <> 'retrait'"); return Number((l as { n: number }[])[0]!.n); }
