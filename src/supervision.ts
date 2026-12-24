// Supervision (livraison 019) : mesures de l'agent, alertes ouvertes et fermées toutes les minutes, e-mails.
import { dansLangue, tr } from './langue.js';
import { statfs } from 'node:fs/promises';
import { config } from './config.js';
import { db } from './db.js';
import { disqueEspace } from './disque.js';
import { envoyerMail, reglageMail } from './mail.js';
import { sitesSubmerges } from './protection.js';

// ---------- Mesures ----------
let contact = Date.now(); // un démarrage de Core n'est pas une panne de l'agent
export const contactAgent = (): void => { contact = Date.now(); };
export const agentPresent = (): boolean => Date.now() - contact < 180000;
export const dernierContact = (): Date => new Date(contact);

const TRANCHE = 'FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP() / 300) * 300)';
export interface MesureActivite { nom: string; memoire: number; cpu: number; trafic: number }
export interface MesureRuntime { memoire: number; memoire_totale: number; cpu: number; disque: number; disque_total: number }

export async function enregistrerActivite(sites: MesureActivite[], r: MesureRuntime): Promise<void> {
  // Moyenne de la tranche pour la mémoire et le processeur, somme pour le trafic.
  await db.query(
    `INSERT INTO mesures_runtime (le, n, memoire, memoire_totale, cpu, disque, disque_total) VALUES (${TRANCHE}, 1, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE memoire = (memoire * n + VALUES(memoire)) / (n + 1), cpu = (cpu * n + VALUES(cpu)) / (n + 1), memoire_totale = VALUES(memoire_totale),
       disque = VALUES(disque), disque_total = VALUES(disque_total), n = n + 1`, [r.memoire, r.memoire_totale, Math.min(100, r.cpu), r.disque, r.disque_total]);
  for (const s of sites) {
    await db.query(
      `INSERT INTO mesures_sites (site_id, le, n, memoire, cpu, trafic) SELECT id, ${TRANCHE}, 1, ?, ?, ? FROM sites WHERE nom = ?
       ON DUPLICATE KEY UPDATE memoire = (mesures_sites.memoire * mesures_sites.n + VALUES(memoire)) / (mesures_sites.n + 1),
         cpu = (mesures_sites.cpu * mesures_sites.n + VALUES(cpu)) / (mesures_sites.n + 1), trafic = mesures_sites.trafic + VALUES(trafic), n = mesures_sites.n + 1`,
      [s.memoire, Math.min(99999, s.cpu), s.trafic, s.nom]);
  }
}
export async function menageMesures(): Promise<void> {
  await db.query('DELETE FROM mesures_sites WHERE le < NOW() - INTERVAL 8 DAY');
  await db.query('DELETE FROM mesures_runtime WHERE le < NOW() - INTERVAL 8 DAY');
  await db.query('DELETE FROM refus_sites WHERE le < NOW() - INTERVAL 8 DAY');
  await db.query('DELETE FROM alertes WHERE fin < NOW() - INTERVAL 30 DAY');
}

export type Periode = '24h' | '7d';
// 24 h : tranches de 5 minutes ; 7 jours : moyennes par heure. trafic : octets par tranche.
export async function courbeSite(siteId: number, periode: Periode) {
  const pas = periode === '7d' ? 3600 : 300;
  const [l] = await db.query(
    `SELECT FLOOR(UNIX_TIMESTAMP(le) / ?) * ? AS t, AVG(memoire) AS memoire, AVG(cpu) AS cpu, SUM(trafic) AS trafic FROM mesures_sites
      WHERE site_id = ? AND le > NOW() - INTERVAL ? HOUR GROUP BY t ORDER BY t`, [pas, pas, siteId, periode === '7d' ? 168 : 24]);
  return { pas, points: (l as Record<string, unknown>[]).map((x) => ({ t: Number(x.t), memoire: Math.round(Number(x.memoire)), cpu: Number(x.cpu), trafic: Number(x.trafic) })) };
}
export async function courbeRuntime(periode: Periode) {
  const pas = periode === '7d' ? 3600 : 300;
  const [l] = await db.query(
    `SELECT FLOOR(UNIX_TIMESTAMP(le) / ?) * ? AS t, AVG(memoire) AS memoire, AVG(cpu) AS cpu, AVG(disque) AS disque FROM mesures_runtime
      WHERE le > NOW() - INTERVAL ? HOUR GROUP BY t ORDER BY t`, [pas, pas, periode === '7d' ? 168 : 24]);
  return { pas, points: (l as Record<string, unknown>[]).map((x) => ({ t: Number(x.t), memoire: Math.round(Number(x.memoire)), cpu: Number(x.cpu), disque: Math.round(Number(x.disque)) })) };
}
export async function disqueCore(): Promise<{ disque: number; disque_total: number }> {
  const f = await statfs(config.dossierFichiers);
  return { disque: (f.blocks - f.bfree) * f.bsize, disque_total: (f.blocks - f.bfree + f.bavail) * f.bsize };
}
export async function dernierRuntime(): Promise<(MesureRuntime & { le: Date }) | null> {
  const [l] = await db.query('SELECT * FROM mesures_runtime ORDER BY le DESC LIMIT 1');
  const x = (l as Record<string, unknown>[])[0];
  return x ? { le: x.le as Date, memoire: Number(x.memoire), memoire_totale: Number(x.memoire_totale), cpu: Number(x.cpu), disque: Number(x.disque), disque_total: Number(x.disque_total) } : null;
}

// ---------- Alertes ----------
interface Condition { cle: string; type: string; site_id?: number; espace_id?: number; titre: string; detail?: string }
const pc = (a: number, b: number) => Math.round((100 * a) / b);

async function conditions(): Promise<{ actives: Condition[]; gelees: (cle: string) => boolean }> {
  const c: Condition[] = [];
  const agent = agentPresent();
  if (!agent) c.push({ cle: 'agent', type: 'agent', titre: tr('monitoring.runtime_is_not_responding'), detail: tr('monitoring.the_agent_hasnt_been_in_touch_for') });
  // Sites : seulement ceux qui devraient être en ligne.
  const [l] = await db.query(
    `SELECT s.id, s.nom, s.statut, s.etat_detail, s.port, s.espace_id, s.etat_le < NOW() - INTERVAL 2 MINUTE AS erreur_dure, s.muet_depuis < NOW() - INTERVAL 5 MINUTE AS muet_dure
       FROM sites s JOIN espaces e ON e.id = s.espace_id WHERE s.deploiement_actif IS NOT NULL AND s.suspendu_le IS NULL AND e.statut = 'actif' AND s.statut IN ('erreur','en_ligne')`);
  for (const s of l as { id: number; nom: string; statut: string; etat_detail: string | null; port: number | null; espace_id: number; erreur_dure: number; muet_dure: number }[]) {
    const adresse = `${s.nom}.${config.domaineSites}`;
    // Une publication ratée laisse l'ancienne version en ligne : ce n'est pas une panne.
    if (s.statut === 'erreur' && s.erreur_dure) c.push({ cle: `site:${s.id}`, type: 'site', site_id: s.id, titre: tr('monitoring.x_is_stopped', adresse), detail: s.etat_detail ?? undefined });
    else if (s.statut === 'en_ligne' && s.muet_dure) c.push({ cle: `site:${s.id}`, type: 'site', site_id: s.id, titre: tr('monitoring.x_is_not_responding', adresse), detail: tr('monitoring.the_container_is_running_but_nothing_is', s.port ? tr('site.on_port_x', s.port) : '') });
  }
  const [b] = await db.query(
    `SELECT s.id, s.nom, x.message FROM sauvegardes x JOIN sites s ON s.id = x.site_id
      WHERE x.id = (SELECT MAX(y.id) FROM sauvegardes y WHERE y.site_id = x.site_id AND y.statut <> 'en_cours') AND x.statut = 'echec'`);
  for (const s of b as { id: number; nom: string; message: string | null }[]) c.push({ cle: `sauvegarde:${s.id}`, type: 'sauvegarde', site_id: s.id, titre: tr('monitoring.backup_failed_for_x_x', s.nom, config.domaineSites), detail: s.message ?? undefined });
  const [e] = await db.query("SELECT id, disque_go FROM espaces WHERE disque_go > 0 AND statut = 'actif'");
  for (const x of e as { id: number; disque_go: number }[]) {
    const d = await disqueEspace(x.id, x.disque_go);
    if (d.octets >= 0.9 * d.limite_octets) c.push({ cle: `espace:${x.id}`, type: 'espace', espace_id: x.id, titre: d.niveau === 'plein' ? tr('monitoring.disk_space_full') : tr('monitoring.disk_space_almost_full'), detail: tr('monitoring.x_percent_of_x_gb_used_x', pc(d.octets, d.limite_octets), x.disque_go, d.niveau === 'plein' ? tr('monitoring.uploads_and_publishing_are_blocked_the_sites') : '') });
  }
  for (const s of await sitesSubmerges()) c.push({ cle: `limite:${s.id}`, type: 'limite', site_id: s.id, titre: tr('monitoring.x_receives_too_many_requests', `${s.nom}.${config.domaineSites}`), detail: tr('monitoring.x_requests_refused_in_10_minutes', s.nombre, s.adresse ? tr('monitoring.mostly_from_x', s.adresse) : '') });
  const core = await disqueCore();
  if (core.disque > 0.9 * core.disque_total) c.push({ cle: 'disque:core', type: 'disque', titre: tr('monitoring.cores_disk_is_almost_full'), detail: tr('monitoring.x_percent_used', pc(core.disque, core.disque_total)) });
  const r = await dernierRuntime();
  if (agent && r) {
    if (r.disque > 0.9 * r.disque_total) c.push({ cle: 'disque:runtime', type: 'disque', titre: tr('monitoring.runtimes_disk_is_almost_full'), detail: tr('monitoring.x_percent_used', pc(r.disque, r.disque_total)) });
    const [m] = await db.query('SELECT MIN(memoire / memoire_totale) AS m, COUNT(*) AS n FROM mesures_runtime WHERE le > NOW() - INTERVAL 16 MINUTE');
    const x = (m as { m: number | null; n: number }[])[0];
    if (Number(x.n) >= 3 && Number(x.m) > 0.95) c.push({ cle: 'memoire:runtime', type: 'memoire', titre: tr('monitoring.runtime_is_out_of_memory'), detail: tr('monitoring.more_than_95_percent_used_for_15', pc(r.memoire, r.memoire_totale)) });
  }
  // Rien ne se ferme sur un état qu'on ne connaît plus : agent absent, ou site en cours de mise en ligne.
  const [dep] = await db.query("SELECT id FROM sites WHERE statut = 'deploiement'");
  const enCours = new Set((dep as { id: number }[]).map((x) => `site:${x.id}`));
  return { actives: c, gelees: (cle) => enCours.has(cle) || (!agent && /^site:|^limite:|:runtime$/.test(cle)) };
}

let enCours = false;
export async function surveiller(log: { warn: (o: object, m: string) => void }): Promise<void> {
  if (enCours) return;
  enCours = true;
  try {
    const { actives, gelees } = await conditions();
    const [l] = await db.query('SELECT id, cle, titre, detail FROM alertes WHERE fin IS NULL');
    const ouvertes = new Map((l as { id: number; cle: string; titre: string; detail: string | null }[]).map((x) => [x.cle, x]));
    for (const c of actives) {
      const o = ouvertes.get(c.cle);
      if (o) { if (o.titre !== c.titre || o.detail !== (c.detail ?? null)) await db.query('UPDATE alertes SET titre = ?, detail = ? WHERE id = ?', [c.titre, c.detail?.slice(0, 1900) ?? null, o.id]); continue; }
      // Même problème revenu en moins de 30 minutes : l'alerte est rouverte, sans nouvel e-mail.
      const [r] = await db.query('UPDATE alertes SET fin = NULL, titre = ?, detail = ? WHERE cle = ? AND fin > NOW() - INTERVAL 30 MINUTE AND mail_fin IS NULL ORDER BY id DESC LIMIT 1', [c.titre, c.detail?.slice(0, 1900) ?? null, c.cle]);
      if (!(r as { affectedRows: number }).affectedRows) {
        await db.query('INSERT INTO alertes (cle, type, site_id, espace_id, titre, detail) VALUES (?, ?, ?, ?, ?, ?)', [c.cle, c.type, c.site_id ?? null, c.espace_id ?? null, c.titre, c.detail?.slice(0, 1900) ?? null]);
      }
    }
    const cles = new Set(actives.map((x) => x.cle));
    for (const [cle, o] of ouvertes) if (!cles.has(cle) && !gelees(cle)) await db.query('UPDATE alertes SET fin = NOW() WHERE id = ?', [o.id]);
    await prevenir(log);
  } finally { enCours = false; }
}

const dejaEnvoyes = new Set<string>(); // alerte:personne, pour ne pas écrire deux fois après un échec partiel
let prochainEssai = 0; // après un échec du serveur d'envoi : 10 minutes d'attente
type AlerteMail = { id: number; titre: string; detail: string | null; site_id: number | null; type: string; proprietaire_id: number | null; fini: number };
async function prevenir(log: { warn: (o: object, m: string) => void }): Promise<void> {
  // Problèmes nouveaux, et fins de problèmes déjà annoncés (après 5 minutes de calme, pour ne pas écrire à chaque sursaut).
  const [l] = await db.query(
    `SELECT a.id, a.titre, a.detail, a.site_id, a.type, COALESCE(es.proprietaire_id, e.proprietaire_id) AS proprietaire_id, a.fin IS NOT NULL AS fini
       FROM alertes a LEFT JOIN sites s ON s.id = a.site_id LEFT JOIN espaces es ON es.id = s.espace_id LEFT JOIN espaces e ON e.id = a.espace_id
      WHERE (a.mail_debut IS NULL AND a.fin IS NULL) OR (a.mail_debut IS NOT NULL AND a.mail_fin IS NULL AND a.fin < NOW() - INTERVAL 5 MINUTE)`);
  await db.query('UPDATE alertes SET mail_debut = NOW(), mail_fin = NOW() WHERE mail_debut IS NULL AND fin IS NOT NULL'); // réglé avant l'e-mail
  const alertes = l as AlerteMail[];
  if (!alertes.length || Date.now() < prochainEssai) return;
  const traiter = async (a: AlerteMail) => { await db.query(`UPDATE alertes SET ${a.fini ? 'mail_fin' : 'mail_debut'} = NOW() WHERE id = ?`, [a.id]); };
  if (!(await reglageMail()).actif) { for (const a of alertes) await traiter(a); return; }
  const [u] = await db.query('SELECT id, email, role, langue FROM utilisateurs WHERE actif = 1 AND alertes_email = 1');
  // Le super administrateur reçoit tout ; les autres, ce qui concerne leurs propres sites.
  const echecs = new Set<number>();
  for (const x of u as { id: number; email: string; role: string; langue: string | null }[]) {
    const siennes = alertes.filter((a) => x.role === 'super_admin' || a.proprietaire_id === x.id).filter((a) => !dejaEnvoyes.has(`${a.id}:${a.fini}:${x.id}`));
    if (!siennes.length) continue;
    const debut = siennes.filter((a) => !a.fini); const fin = siennes.filter((a) => a.fini);
    const lien = (a: AlerteMail) => (a.site_id ? `${config.urlPublique}/#/site/${a.site_id}` : x.role === 'super_admin' ? `${config.urlPublique}/#/admin/monitoring` : config.urlPublique);
    const bloc = (a: AlerteMail) => `- ${a.titre}\n${a.detail ? `  ${a.detail}\n` : ''}  ${lien(a)}\n`;
    const texte = tr('monitoring.x_x_hostrae_to_stop_receiving_these', debut.length ? `${debut.length > 1 ? tr('monitoring.problems_detected') : tr('monitoring.problem_detected')}\n\n${debut.map(bloc).join('\n')}\n` : '', fin.length ? tr('monitoring.back_to_normal_x', fin.map((a) => tr('monitoring.x_resolved', a.titre)).join('')) : '', config.urlPublique);
    const sujet = siennes.length > 1 ? tr('monitoring.hostrae_x_alerts', siennes.length) : fin.length ? tr('monitoring.resolved_x', fin[0].titre) : tr('monitoring.alert_x', debut[0].titre);
    try { await envoyerMail(x.email, sujet, texte, x.langue); for (const a of siennes) dejaEnvoyes.add(`${a.id}:${a.fini}:${x.id}`); }
    catch (e) {
      log.warn({ erreur: dansLangue((e as Error).message, 'en') }, 'alert not sent');
      if ((e as { adresse?: boolean }).adresse) continue; // adresse refusée : inutile d'insister, les autres sont prévenus
      for (const a of alertes) echecs.add(a.id);
      prochainEssai = Date.now() + 600000; break;
    }
  }
  for (const a of alertes) if (!echecs.has(a.id)) await traiter(a);
  if (!echecs.size) dejaEnvoyes.clear();
}
