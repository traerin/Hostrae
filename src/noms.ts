import { tr } from './langue.js';
import { db } from './db.js';
import { config } from './config.js';
import { NOM_APERCU } from './apercu.js';

// Un nom de site : minuscules, chiffres et tirets, 3 à 40 caractères, sans tiret au début ni à la fin.
export const FORMAT_NOM = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;

export interface Verdict { disponible: boolean; raison?: string }

// Interroge le DNS Cloudflare de la zone : un nom déjà présent (quel que soit le type d'enregistrement) est refusé.
async function existeDansDns(nom: string): Promise<boolean> {
  const { jeton, zoneId, api } = config.cloudflare;
  if (!jeton && !zoneId) return false; // Cloudflare non utilisé (livraison 023)
  if (!jeton || !zoneId) throw new Error(tr('names.dns_check_not_configured_cloudflare_dns_toke'));
  const url = `${api}/zones/${encodeURIComponent(zoneId)}/dns_records?name=${encodeURIComponent(`${nom}.${config.domaineSites}`)}&per_page=5`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${jeton}` }, signal: AbortSignal.timeout(8000) });
  const d = (await r.json().catch(() => ({}))) as { success?: boolean; result?: unknown[] };
  if (!r.ok || !d.success) throw new Error(tr('names.cloudflare_isnt_responding_properly_cant_che'));
  return (d.result ?? []).length > 0;
}

export async function verifierNom(nomBrut: string): Promise<Verdict> {
  const nom = nomBrut.trim().toLowerCase();
  if (!FORMAT_NOM.test(nom) || nom.includes('--')) {
    return { disponible: false, raison: tr('names.invalid_format_3_to_40_characters_lowercase') };
  }
  if (`${nom}.${config.domaineSites}` === new URL(config.urlPublique).hostname) return { disponible: false, raison: tr('names.this_name_is_reserved') }; // Hostrae lui-même
  if (nom === config.domaines.cible) return { disponible: false, raison: tr('names.this_name_is_reserved') }; // origine des noms de domaine
  if (NOM_APERCU.test(nom)) return { disponible: false, raison: tr('names.this_name_is_reserved') }; // adresses des aperçus
  const [res] = await db.query('SELECT nom FROM noms_reserves WHERE nom = ?', [nom]);
  if ((res as unknown[]).length) return { disponible: false, raison: tr('names.this_name_is_reserved') };
  const [pris] = await db.query('SELECT id FROM sites WHERE nom = ?', [nom]);
  if ((pris as unknown[]).length) return { disponible: false, raison: tr('names.this_name_is_already_taken_by_another') };
  const [alias] = await db.query('SELECT 1 FROM site_alias WHERE nom = ? AND expire_le > NOW()', [nom]);
  if ((alias as unknown[]).length) return { disponible: false, raison: tr('names.old_address_of_a_renamed_site_still') };
  if (await existeDansDns(nom)) return { disponible: false, raison: tr('names.this_name_is_already_used_in_the') };
  return { disponible: true };
}
