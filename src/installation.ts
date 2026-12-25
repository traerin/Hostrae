// Réglages de l'installation (livraison 026). Le super administrateur les change dans l'interface ; ils sont rangés dans « reglages »
// et l'emportent sur .env (Core) et agent.env (Runtime), qui servent tant que rien n'a été enregistré ici. Restent dans ces fichiers :
// ce qui est nécessaire au démarrage ou protège l'accès (domaine, adresse, base, jeton de l'agent, reverse proxy).
import { config } from './config.js';
import { db } from './db.js';
import { manque, preparerCloudflare } from './domaines.js';
import { definirLangueDefaut, LANGUE_DEFAUT, tr } from './langue.js';
import { journaliser } from './journal.js';
import { chiffrer, dechiffrer } from './secrets.js';

export interface ReglagesAgent { dockerfile: boolean; dns: string[] }
export interface Changements {
  fuseau?: string; langue?: string; envoi_max_mo?: number; versions?: number;
  cloudflare?: { actif: boolean; zone?: string; jeton?: string }; dockerfile?: boolean; dns?: string[];
  domaines?: { mode: '' | 'cloudflare' | 'direct'; cible?: string };
}

async function lus(): Promise<Record<string, string>> {
  const [l] = await db.query("SELECT cle, valeur FROM reglages WHERE cle LIKE 'installation.%'");
  return Object.fromEntries((l as { cle: string; valeur: string }[]).map((x) => [x.cle.slice(13), x.valeur]));
}
const poser = (cle: string, valeur: string) => db.query('INSERT INTO reglages (cle, valeur) VALUES (?, ?) ON DUPLICATE KEY UPDATE valeur = VALUES(valeur)', [`installation.${cle}`, valeur]);

export const fuseauValable = (f: string): boolean => { try { new Intl.DateTimeFormat('en', { timeZone: f }); return true; } catch { return false; } };
export const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

let agentActuel: ReglagesAgent | null = null; // ce que l'agent utilise, d'après son dernier état
export const noterReglagesAgent = (r: ReglagesAgent | undefined): void => { if (r) agentActuel = r; };
let agentVoulu: Partial<ReglagesAgent> = {};
export const reglagesPourAgent = (): Partial<ReglagesAgent> => agentVoulu;

// Au démarrage, et après chaque changement.
export async function chargerInstallation(): Promise<void> {
  const r = await lus();
  if (r.fuseau && fuseauValable(r.fuseau)) config.fuseau = r.fuseau;
  if (r.langue) definirLangueDefaut(r.langue);
  if (r.envoi_max_mo) config.envoiMaxMo = Number(r.envoi_max_mo);
  if (r.versions) config.versionsConservees = Number(r.versions);
  if (r.cloudflare === '0') Object.assign(config.cloudflare, { jeton: '', zoneId: '' });
  else if (r.cloudflare === '1') {
    // Clé de chiffrement perdue : la vérification échoue avec un message clair au lieu de laisser passer un nom déjà pris.
    let jeton = ''; try { jeton = dechiffrer(r.cloudflare_jeton ?? ''); } catch { /* à ressaisir */ }
    Object.assign(config.cloudflare, { zoneId: r.cloudflare_zone ?? '', jeton });
  }
  config.domaines.mode = r.domaines === 'cloudflare' || r.domaines === 'direct' ? r.domaines : ''; if (r.domaines_cible) config.domaines.cible = r.domaines_cible;
  agentVoulu = { ...(r.dockerfile ? { dockerfile: r.dockerfile === '1' } : {}), ...(r.dns ? { dns: r.dns.split(',') } : {}) };
}

// Domaine changé dans .env depuis le dernier démarrage : chaque site répond encore à son ancienne adresse jusqu'à sa remise en ligne.
export async function constaterDomaine(): Promise<number> {
  const avant = (await lus()).domaine;
  if (avant === config.domaineSites) return 0;
  await poser('domaine', config.domaineSites);
  if (!avant) return 0;
  const [r] = await db.query('UPDATE sites SET config_modifiee_le = NOW() WHERE deploiement_actif IS NOT NULL');
  await journaliser(null, 'domaine_change', config.domaineSites, tr('settings.old_domain_x', avant));
  return (r as { affectedRows: number }).affectedRows;
}

// Sites en marche dont la version en ligne date d'avant leur dernier changement de réglages.
export async function sitesAAppliquer(): Promise<{ id: number; nom: string }[]> {
  const [l] = await db.query(
    `SELECT s.id, s.nom FROM sites s JOIN deploiements d ON d.id = s.deploiement_actif JOIN espaces e ON e.id = s.espace_id
      WHERE s.config_modifiee_le > d.cree_le AND s.statut = 'en_ligne' AND s.suspendu_le IS NULL AND e.statut = 'actif' ORDER BY s.nom`);
  return l as { id: number; nom: string }[];
}

export function etatInstallation() {
  return {
    domaine: config.domaineSites, adresse: config.urlPublique, fuseau: config.fuseau, langue: LANGUE_DEFAUT, envoi_max_mo: config.envoiMaxMo, versions: config.versionsConservees,
    cloudflare: { actif: !!(config.cloudflare.zoneId || config.cloudflare.jeton), zone: config.cloudflare.zoneId, jeton_defini: !!config.cloudflare.jeton },
    domaines: { mode: config.domaines.mode, cible: config.domaines.cible, max: config.domaines.max, manque: config.domaines.mode ? manque() : null },
    agent: agentActuel ? { ...agentActuel, ...agentVoulu } : null
  };
}

// Le jeton doit pouvoir lire la zone, et la zone être celle du domaine des sites. Renvoie le problème, ou null.
async function essayerCloudflare(zone: string, jeton: string): Promise<string | null> {
  const lire = async (chemin: string) => {
    const r = await fetch(`${config.cloudflare.api}/zones/${encodeURIComponent(zone)}${chemin}`, { headers: { Authorization: `Bearer ${jeton}` }, signal: AbortSignal.timeout(8000) });
    const d = (await r.json().catch(() => ({}))) as { success?: boolean; result?: { name?: string } };
    return r.ok && d.success ? d : null;
  };
  try {
    if (!await lire(`/dns_records?per_page=1&name=${encodeURIComponent(config.domaineSites)}`)) return tr('settings.cloudflare_refuses_this_token_or_zone');
    const nom = (await lire(''))?.result?.name; // refusé à un jeton limité au DNS : sans importance
    if (nom && config.domaineSites !== nom && !config.domaineSites.endsWith(`.${nom}`)) return tr('settings.this_zone_is_x_not_x', nom, config.domaineSites);
    return null;
  } catch { return tr('settings.cloudflare_cant_be_reached'); }
}

export async function enregistrerInstallation(b: Changements): Promise<string | null> {
  if (b.cloudflare?.actif) {
    const zone = b.cloudflare.zone ?? config.cloudflare.zoneId;
    // Autre zone sans nouveau jeton : le jeton actuel est essayé, il peut couvrir les deux.
    const jeton = b.cloudflare.jeton || config.cloudflare.jeton;
    if (!zone || !jeton) return tr('settings.enter_the_zone_id_and_the_token');
    const probleme = await essayerCloudflare(zone, jeton); if (probleme) return probleme;
    await poser('cloudflare_zone', zone); await poser('cloudflare_jeton', chiffrer(jeton)); await poser('cloudflare', '1');
  } else if (b.cloudflare) { await poser('cloudflare', '0'); await poser('cloudflare_jeton', ''); }
  if (b.domaines) {
    const cible = b.domaines.cible ?? config.domaines.cible;
    if (b.domaines.mode === 'cloudflare') { const probleme = await preparerCloudflare(cible); if (probleme) return probleme; await poser('domaines_cible', cible); }
    await poser('domaines', b.domaines.mode);
  }
  if (b.fuseau) await poser('fuseau', b.fuseau);
  if (b.langue) await poser('langue', b.langue);
  if (b.envoi_max_mo) await poser('envoi_max_mo', String(b.envoi_max_mo));
  if (b.versions) await poser('versions', String(b.versions));
  if (b.dockerfile !== undefined) await poser('dockerfile', b.dockerfile ? '1' : '0');
  if (b.dns) await poser('dns', b.dns.join(','));
  await chargerInstallation();
  return null;
}
