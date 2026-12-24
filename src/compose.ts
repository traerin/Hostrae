// Docker Compose contrôlé (livraison 015, phase 6).
// Core lit le compose.yaml du site, refuse tout ce qui donnerait prise sur Runtime, et produit une description
// réécrite (JSON) que l'agent exécute avec ses propres réglages : environnement gVisor, réseau du site, limites,
// volumes de données de Hostrae, routage Traefik vers le seul service exposé. Seules des images existantes sont
// acceptées, ou construites depuis un Dockerfile des fichiers du site (livraison 016 : BuildKit dans gVisor).
import { tr } from './langue.js';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { parse, YAMLParseError } from 'yaml';
import { ErreurFichier } from './fichiers.js';

export const FICHIERS_COMPOSE = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
export const MAX_SERVICES = 10;
const NOM_SERVICE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
export const NOM_VOLUME = /^[a-z0-9][a-z0-9_-]{0,38}[a-z0-9]$|^[a-z0-9]$/;
const NOM_VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._\/:@-]{0,254}$/;
// Noms des images de Hostrae sur Runtime (agent, PHP, images construites des sites) : jamais utilisables par un site.
export const imageReservee = (image: string) => /^hostrae(-construit|-agent)?([/:@]|$)/i.test(image.replace(/^(index\.|registry-1\.)?docker\.io\//i, '').replace(/^library\//, ''));
const DUREE = /^\d+(\.\d+)?(ns|us|ms|s|m|h)(\d+(\.\d+)?(ns|us|ms|s|m|h))*$/;
const CIBLES_INTERDITES = ['/proc', '/sys', '/dev', '/run/docker.sock', '/var/run/docker.sock', '/etc/hosts', '/etc/resolv.conf'];

// Ce qui donne prise sur Runtime ou sort de l'espace : refusé, avec la raison.
const REFUSES: Record<string, string> = {
  privileged: tr('compose.privileged_mode_would_give_control_over_runt'),
  cap_add: tr('compose.adding_capabilities_to_the_container_isnt_al'),
  devices: tr('compose.access_to_runtimes_devices_isnt_allowed'),
  device_cgroup_rules: tr('compose.access_to_runtimes_devices_isnt_allowed'),
  network_mode: tr('compose.the_network_is_managed_by_hostrae_one'),
  pid: tr('compose.sharing_runtimes_processes_isnt_allowed'), ipc: tr('compose.sharing_runtimes_memory_isnt_allowed'),
  uts: tr('compose.not_allowed_2'), userns_mode: tr('compose.not_allowed_2'), cgroup: tr('compose.not_allowed_2'), cgroup_parent: tr('compose.not_allowed_2'),
  security_opt: tr('compose.security_options_are_set_by_hostrae'), sysctls: tr('compose.not_allowed_2'), runtime: tr('compose.the_runtime_is_set_by_hostrae_gvisor'),
  volumes_from: tr('compose.not_allowed_declare_a_shared_named_volume'), links: tr('compose.not_needed_services_reach_each_other_by'),
  external_links: tr('compose.not_allowed_2'), extends: tr('compose.not_supported_write_the_service_in_full'), secrets: tr('compose.not_supported_use_the_variables_tab'),
  configs: tr('compose.not_supported_use_a_mounted_file_file'), gpus: tr('compose.not_allowed_2'), isolation: tr('compose.not_allowed_2'), platform: tr('compose.not_allowed_2'),
  oom_kill_disable: tr('compose.not_allowed_2'), oom_score_adj: tr('compose.not_allowed_2'), privileged_mode: tr('compose.not_allowed_2'), dns: tr('compose.not_allowed_2'), dns_search: tr('compose.not_allowed_2'), extra_hosts: tr('compose.not_allowed_2'),
  mac_address: tr('compose.not_allowed_2'), storage_opt: tr('compose.not_allowed_2'), ulimits: tr('compose.not_allowed_2'), cpuset: tr('compose.not_allowed_2'), domainname: tr('compose.not_allowed_2'), profiles: tr('compose.not_supported')
};
// Sans effet sur Hostrae : ignoré, avec un avertissement.
const IGNORES: Record<string, string> = {
  restart: tr('compose.hostrae_always_restarts_services_unless_stop'), ports: tr('compose.nothing_is_published_on_runtime_only_the'),
  container_name: tr('compose.hostrae_names_the_containers'), networks: tr('compose.each_site_has_its_own_network_where'),
  deploy: tr('compose.the_resources_are_those_of_the_space'), mem_limit: tr('compose.the_resources_are_those_of_the_space'), memswap_limit: tr('compose.the_resources_are_those_of_the_space'),
  mem_reservation: tr('compose.the_resources_are_those_of_the_space'), cpus: tr('compose.the_resources_are_those_of_the_space'), cpu_shares: tr('compose.the_resources_are_those_of_the_space'),
  cpu_quota: tr('compose.the_resources_are_those_of_the_space'), pids_limit: tr('compose.set_by_hostrae'), logging: tr('compose.logs_are_managed_by_hostrae'), hostname: tr('compose.no_effect'),
  pull_policy: tr('compose.hostrae_pulls_the_image_if_it_is'), stdin_open: tr('compose.no_effect'), tty: tr('compose.no_effect'), expose: tr('compose.no_effect'), scale: tr('compose.one_container_per_service')
};
const PERMIS = new Set(['image', 'build', 'command', 'entrypoint', 'environment', 'env_file', 'working_dir', 'user', 'depends_on', 'healthcheck',
  'volumes', 'tmpfs', 'read_only', 'init', 'stop_grace_period', 'stop_signal', 'labels', 'shm_size', 'group_add']);

export interface VolumeService { type: 'volume' | 'bind'; source: string; target: string; read_only: boolean }
export interface Construction { context: string; dockerfile: string; args: Record<string, string>; target?: string }
export const MAX_CONSTRUCTIONS = 3;
export interface ServiceCompose {
  image?: string; build?: Construction; command?: string | string[]; entrypoint?: string | string[]; environment: Record<string, string>;
  working_dir?: string; user?: string; depends_on?: Record<string, { condition: string }>; healthcheck?: Record<string, unknown>;
  volumes: VolumeService[]; tmpfs?: string[]; read_only?: boolean; init?: boolean; stop_grace_period?: string; stop_signal?: string;
  labels?: Record<string, string>; shm_size?: string; group_add?: string[];
}
export interface Compose { services: Record<string, ServiceCompose>; volumes: string[]; expose: { service: string; port: number }; fichier: string; avertissements: string[] }

const erreur = (m: string) => new ErreurFichier(400, tr('compose.compose_x', m));
const chaine = (v: unknown, ou: string, max = 4096): string => {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v !== 'string' || v.length > max || v.includes('\u0000')) throw erreur(tr('compose.x_text_expected', ou));
  return v;
};
const commande = (v: unknown, ou: string): string | string[] => {
  if (typeof v === 'string') return chaine(v, ou);
  if (Array.isArray(v) && v.length <= 200) return v.map((x, i) => chaine(x, `${ou}[${i}]`));
  throw erreur(tr('compose.x_text_or_list_expected', ou));
};
function cle(objet: unknown, ou: string): Record<string, unknown> {
  if (!objet || typeof objet !== 'object' || Array.isArray(objet)) throw erreur(tr('compose.x_block_expected', ou));
  return objet as Record<string, unknown>;
}
function cheminCible(c: unknown, ou: string): string {
  const t = chaine(c, ou, 255);
  if (!t.startsWith('/') || t.split('/').includes('..')) throw erreur(tr('compose.x_absolute_path_in_the_container_expected', ou));
  const n = path.posix.normalize(t).replace(/\/+$/, '') || '/';
  if (n === '/' || CIBLES_INTERDITES.some((x) => n === x || n.startsWith(`${x}/`))) throw erreur(tr('compose.x_x_cant_be_replaced', ou, n));
  return n;
}
// Fichier ou dossier lié : relatif aux fichiers du site, jamais en dehors.
function sourceLiee(s: string, ou: string): string {
  if (path.posix.isAbsolute(s) || s.startsWith('~')) throw erreur(tr('compose.x_runtimes_folders_arent_accessible_mount_a', ou));
  const n = path.posix.normalize(s);
  if (n === '..' || n.startsWith('../')) throw erreur(tr('compose.x_x_is_outside_the_sites_files', ou, s));
  return n === '.' ? '' : n.replace(/\/+$/, '');
}

function environnement(v: unknown, ou: string): Record<string, string> {
  const r: Record<string, string> = {};
  if (v === undefined || v === null) return r;
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = chaine(x, ou);
      const i = s.indexOf('=');
      const k = i < 0 ? s : s.slice(0, i);
      if (!NOM_VARIABLE.test(k)) throw erreur(tr('compose.x_invalid_variable_name_x', ou, k));
      if (i >= 0) r[k] = s.slice(i + 1); // « NOM » seul (sans =) : pris de l'onglet Variables s'il y est
    }
    return r;
  }
  for (const [k, x] of Object.entries(cle(v, ou))) {
    if (!NOM_VARIABLE.test(k)) throw erreur(tr('compose.x_invalid_variable_name_x', ou, k));
    if (x !== null && x !== undefined) r[k] = chaine(x, `${ou}.${k}`);
  }
  return r;
}

async function lireEnvFile(base: string, s: string, ou: string): Promise<Record<string, string>> {
  const rel = sourceLiee(s, ou);
  const f = path.join(base, rel);
  const st = await stat(f).catch(() => null);
  if (!st?.isFile() || st.size > 200000) throw erreur(tr('compose.x_x_not_found_in_the_sites', ou, s));
  const r: Record<string, string> = {};
  for (const brute of (await readFile(f, 'utf8')).split(/\r?\n/)) {
    const l = brute.trim();
    if (!l || l.startsWith('#')) continue;
    const m = l.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2];
    if (/^"(.*)"$/.test(v) || /^'(.*)'$/.test(v)) v = v.slice(1, -1);
    r[m[1]] = v;
  }
  return r;
}

function volumeService(v: unknown, ou: string, volumesDeclares: Set<string>, avert: string[]): VolumeService {
  let source: string | undefined; let target: string; let lecture = false; let type: 'volume' | 'bind';
  if (typeof v === 'string') {
    const morceaux = v.split(':');
    if (morceaux.length < 2 || morceaux.length > 3) throw erreur(tr('compose.x_source_target_expected_an_anonymous_volume', ou));
    [source, target] = morceaux;
    const mode = morceaux[2] ?? '';
    if (mode && !/^(ro|rw|z|Z|ro,z|ro,Z)$/.test(mode)) throw erreur(tr('compose.x_option_x_not_supported', ou, mode));
    lecture = mode.startsWith('ro');
    type = /^[.~/]/.test(source) ? 'bind' : 'volume';
  } else {
    const o = cle(v, ou);
    for (const k of Object.keys(o)) if (!['type', 'source', 'target', 'read_only'].includes(k)) throw erreur(tr('compose.x_x_option_not_supported', ou, k));
    if (o.type !== 'volume' && o.type !== 'bind') throw erreur(tr('compose.x_type_only_volume_or_bind', ou));
    type = o.type; source = o.source === undefined ? undefined : chaine(o.source, `${ou}.source`, 255); target = chaine(o.target, `${ou}.target`, 255); lecture = o.read_only === true;
  }
  target = cheminCible(target, ou);
  if (!source) throw erreur(tr('compose.x_anonymous_volume_not_kept_give_it', ou));
  if (type === 'bind') {
    if (!lecture) avert.push(tr('compose.x_file_mounted_read_only_the_sites', ou));
    return { type, source: sourceLiee(source, ou), target, read_only: true };
  }
  if (!NOM_VOLUME.test(source)) throw erreur(tr('compose.x_invalid_volume_name_x_lowercase_letters', ou, source));
  if (!volumesDeclares.has(source)) throw erreur(tr('compose.x_the_volume_x_must_be_declared', ou, source));
  return { type, source, target, read_only: lecture };
}

function exposeDepuis(services: Record<string, Record<string, unknown>>, xHostrae: unknown): { service: string; port: number } {
  if (xHostrae !== undefined) {
    const x = cle(xHostrae, 'x-hostrae');
    const service = chaine(x.service, 'x-hostrae.service', 63);
    const port = Number(x.port);
    if (!services[service]) throw erreur(tr('compose.x_hostrae_service_no_service_named_x', service));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw erreur(tr('compose.x_hostrae_port_port_number_expected'));
    return { service, port };
  }
  // Sans x-hostrae : le seul service qui déclare des « ports », sur le port du conteneur (« 8080:80 » → 80).
  const avecPorts = Object.entries(services).filter(([, s]) => Array.isArray(s.ports) && s.ports.length);
  if (avecPorts.length === 1) {
    const p = (avecPorts[0][1].ports as unknown[])[0];
    const brut = typeof p === 'object' && p ? (p as { target?: unknown }).target : String(p).split('/')[0].split(':').pop();
    const port = Number(brut);
    if (Number.isInteger(port) && port > 0 && port < 65536) return { service: avecPorts[0][0], port };
  }
  if (Object.keys(services).length === 1) {
    throw erreur(tr('compose.specify_the_port_of_x_add_ports', Object.keys(services)[0]));
  }
  throw erreur(tr('compose.specify_the_service_that_receives_visits_an'));
}

// « build » : contexte et Dockerfile pris dans les fichiers du site ; arguments et étape cible. Le reste
// (ssh, secrets, réseau, caches, contextes supplémentaires…) est refusé.
async function construction(base: string, b: unknown, ou: string): Promise<Construction> {
  let context = '.'; let dockerfile = 'Dockerfile'; let args: Record<string, string> = {}; let target: string | undefined;
  if (typeof b === 'string') context = b;
  else {
    const o = cle(b, ou);
    for (const k of Object.keys(o)) if (!['context', 'dockerfile', 'args', 'target'].includes(k)) throw erreur(tr('compose.x_x_build_option_not_supported', ou, k));
    if (o.context !== undefined) context = chaine(o.context, `${ou}.context`, 255);
    if (o.dockerfile !== undefined) dockerfile = chaine(o.dockerfile, `${ou}.dockerfile`, 255);
    if (o.args !== undefined) args = environnement(o.args, `${ou}.args`);
    if (o.target !== undefined) { target = chaine(o.target, `${ou}.target`, 64); if (!/^[A-Za-z0-9._-]+$/.test(target)) throw erreur(tr('compose.x_target_invalid_stage_name', ou)); }
  }
  if (/^[a-z]+:\/\//i.test(context) || context.startsWith('git@')) throw erreur(tr('compose.x_context_only_a_folder_from_the', ou));
  const ctx = sourceLiee(context, `${ou}.context`);
  if (!(await stat(path.join(base, ctx)).catch(() => null))?.isDirectory()) throw erreur(tr('compose.x_context_folder_x_not_found_in', ou, ctx));
  const df = sourceLiee(path.posix.join(ctx, dockerfile), `${ou}.dockerfile`);
  if (!(await stat(path.join(base, df)).catch(() => null))?.isFile()) throw erreur(tr('compose.x_dockerfile_x_not_found_in_the', ou, df));
  return { context: ctx, dockerfile: df, args, ...(target ? { target } : {}) };
}

// Un Dockerfile seul à la racine (sans compose.yaml) : un service « app » construit, exposé sur le port de EXPOSE.
async function depuisDockerfile(base: string): Promise<Compose | null> {
  const f = path.join(base, 'Dockerfile');
  if (!(await stat(f).catch(() => null))?.isFile()) return null;
  const m = (await readFile(f, 'utf8')).match(/^\s*EXPOSE\s+(\d+)/mi);
  if (!m) throw erreur(tr('compose.dockerfile_add_expose_port_the_port_the'));
  const port = Number(m[1]);
  if (port < 1 || port > 65535) throw erreur(tr('compose.dockerfile_invalid_expose_port'));
  return { services: { app: { build: { context: '', dockerfile: 'Dockerfile', args: {} }, environment: {}, volumes: [] } }, volumes: [], expose: { service: 'app', port }, fichier: 'Dockerfile', avertissements: [] };
}

export async function trouverCompose(base: string): Promise<string | null> {
  for (const f of FICHIERS_COMPOSE) if ((await stat(path.join(base, f)).catch(() => null))?.isFile()) return f;
  return null;
}

// base : dossier des fichiers du site (brouillon), pour les fichiers liés et les env_file.
// essai : contenu à contrôler avant de l'écrire (formulaire Volumes).
export async function analyserCompose(base: string, essai?: { fichier: string; texte: string }): Promise<Compose> {
  const fichier = essai?.fichier ?? await trouverCompose(base);
  if (!fichier) {
    const seul = await depuisDockerfile(base);
    if (seul) return seul;
    throw new ErreurFichier(409, tr('compose.add_a_compose_yaml_or_a_dockerfile'));
  }
  const texte = essai?.texte ?? await readFile(path.join(base, fichier), 'utf8');
  if (texte.length > 200000) throw erreur(tr('compose.file_too_large'));
  let doc: unknown;
  try { doc = parse(texte, { maxAliasCount: 100, uniqueKeys: true }); }
  catch (e) { throw erreur(e instanceof YAMLParseError ? tr('compose.x_is_unreadable_x', fichier, e.message.split('\n')[0]) : tr('compose.x_is_unreadable', fichier)); }
  const racine = cle(doc, fichier);
  const avert: string[] = [];
  for (const k of Object.keys(racine)) {
    if (k === 'networks') avert.push(tr('compose.networks_ignored_each_site_has_its_own'));
    else if (k === 'secrets' || k === 'configs') throw erreur(`${k} : ${REFUSES[k]}`);
    else if (!['services', 'volumes', 'name', 'version', 'x-hostrae'].includes(k) && !k.startsWith('x-')) throw erreur(tr('compose.x_not_supported', k));
  }
  const servicesBruts = cle(racine.services, 'services') as Record<string, Record<string, unknown>>;
  const noms = Object.keys(servicesBruts);
  if (!noms.length) throw erreur(tr('compose.no_services'));
  if (noms.length > MAX_SERVICES) throw erreur(tr('compose.x_services_at_most', MAX_SERVICES));

  const volumesDeclares = new Set<string>();
  if (racine.volumes !== undefined && racine.volumes !== null) {
    for (const [n, o] of Object.entries(cle(racine.volumes, 'volumes'))) {
      if (!NOM_VOLUME.test(n)) throw erreur(tr('compose.volumes_invalid_name_x_lowercase_letters_dig', n));
      if (o && typeof o === 'object' && Object.keys(o).length) throw erreur(tr('compose.volumes_x_options_not_supported_hostrae_mana', n));
      volumesDeclares.add(n);
    }
  }

  const services: Record<string, ServiceCompose> = {};
  for (const [nom, brut] of Object.entries(servicesBruts)) {
    const ou = `services.${nom}`;
    if (!NOM_SERVICE.test(nom)) throw erreur(tr('compose.x_invalid_service_name_lowercase_letters_dig', ou));
    const s = cle(brut, ou);
    for (const k of Object.keys(s)) {
      if (REFUSES[k]) throw erreur(`${ou}.${k} : ${REFUSES[k]}`);
      if (IGNORES[k]) { if (k !== 'ports' && k !== 'expose') avert.push(tr('compose.x_x_ignored_x', ou, k, IGNORES[k])); continue; }
      if (!PERMIS.has(k) && !k.startsWith('x-')) throw erreur(tr('compose.x_x_option_not_supported', ou, k));
    }
    const sv: ServiceCompose = { environment: {}, volumes: [] };
    if (s.build !== undefined) {
      sv.build = await construction(base, s.build, `${ou}.build`);
      if (s.image !== undefined) avert.push(tr('compose.x_image_ignored_the_image_is_built', ou));
    } else {
      if (typeof s.image !== 'string' || !IMAGE.test(s.image)) throw erreur(tr('compose.x_image_image_expected_e_g_nginx', ou));
      if (imageReservee(s.image)) throw erreur(tr('compose.x_image_this_image_name_is_reserved', ou));
      sv.image = s.image;
    }
    if (s.command !== undefined) sv.command = commande(s.command, `${ou}.command`);
    if (s.entrypoint !== undefined) sv.entrypoint = commande(s.entrypoint, `${ou}.entrypoint`);
    if (s.env_file !== undefined) {
      const liste = Array.isArray(s.env_file) ? s.env_file : [s.env_file];
      for (const [i, f] of liste.entries()) Object.assign(sv.environment, await lireEnvFile(base, chaine(typeof f === 'object' && f ? (f as { path?: unknown }).path : f, `${ou}.env_file[${i}]`, 255), `${ou}.env_file`));
    }
    Object.assign(sv.environment, environnement(s.environment, `${ou}.environment`));
    if (s.working_dir !== undefined) sv.working_dir = cheminCible(s.working_dir, `${ou}.working_dir`);
    if (s.user !== undefined) sv.user = chaine(s.user, `${ou}.user`, 64);
    if (s.depends_on !== undefined) {
      const d: Record<string, { condition: string }> = {};
      const entrees = Array.isArray(s.depends_on) ? s.depends_on.map((x) => [chaine(x, `${ou}.depends_on`, 63), {}]) : Object.entries(cle(s.depends_on, `${ou}.depends_on`));
      for (const [n, o] of entrees as [string, Record<string, unknown>][]) {
        if (!servicesBruts[n]) throw erreur(tr('compose.x_depends_on_no_service_named_x', ou, n));
        const c = (o && typeof o === 'object' && o.condition) || 'service_started';
        if (!['service_started', 'service_healthy', 'service_completed_successfully'].includes(String(c))) throw erreur(tr('compose.x_depends_on_x_condition_value_not', ou, n));
        d[n] = { condition: String(c) };
      }
      sv.depends_on = d;
    }
    if (s.healthcheck !== undefined) {
      const h = cle(s.healthcheck, `${ou}.healthcheck`);
      const r: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(h)) {
        if (k === 'test') r.test = commande(v, `${ou}.healthcheck.test`);
        else if (['interval', 'timeout', 'start_period', 'start_interval'].includes(k)) { const t = chaine(v, `${ou}.healthcheck.${k}`, 20); if (!DUREE.test(t)) throw erreur(tr('compose.x_healthcheck_x_duration_expected_e_g', ou, k)); r[k] = t; }
        else if (k === 'retries') { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 100) throw erreur(tr('compose.x_healthcheck_retries_number_expected', ou)); r.retries = n; }
        else if (k === 'disable') r.disable = v === true;
        else throw erreur(tr('compose.x_healthcheck_x_option_not_supported', ou, k));
      }
      sv.healthcheck = r;
    }
    if (s.volumes !== undefined) {
      if (!Array.isArray(s.volumes) || s.volumes.length > 20) throw erreur(tr('compose.x_volumes_list_expected_20_at_most', ou));
      sv.volumes = s.volumes.map((v, i) => volumeService(v, `${ou}.volumes[${i}]`, volumesDeclares, avert));
      const cibles = new Set<string>();
      for (const v of sv.volumes) { if (cibles.has(v.target)) throw erreur(tr('compose.x_volumes_x_is_mounted_twice', ou, v.target)); cibles.add(v.target); }
      for (const v of sv.volumes.filter((x) => x.type === 'bind')) {
        if (!(await stat(path.join(base, v.source)).catch(() => null))) throw erreur(tr('compose.x_volumes_x_not_found_in_the', ou, v.source));
      }
    }
    if (s.tmpfs !== undefined) sv.tmpfs = (Array.isArray(s.tmpfs) ? s.tmpfs : [s.tmpfs]).map((x, i) => cheminCible(chaine(x, `${ou}.tmpfs[${i}]`, 255).split(':')[0], `${ou}.tmpfs`));
    if (s.read_only !== undefined) sv.read_only = s.read_only === true;
    if (s.init !== undefined) sv.init = s.init === true;
    if (s.stop_grace_period !== undefined) { const t = chaine(s.stop_grace_period, `${ou}.stop_grace_period`, 20); if (!DUREE.test(t)) throw erreur(tr('compose.x_stop_grace_period_duration_expected', ou)); sv.stop_grace_period = t; }
    if (s.stop_signal !== undefined) { const t = chaine(s.stop_signal, `${ou}.stop_signal`, 20); if (!/^SIG[A-Z0-9]+$/.test(t)) throw erreur(tr('compose.x_stop_signal_signal_expected_e_g', ou)); sv.stop_signal = t; }
    if (s.shm_size !== undefined) { const t = chaine(s.shm_size, `${ou}.shm_size`, 10); if (!/^\d{1,3}[kmKM]?[bB]?$/.test(t)) throw erreur(tr('compose.x_shm_size_size_expected_e_g', ou)); sv.shm_size = t; }
    if (s.group_add !== undefined) sv.group_add = (Array.isArray(s.group_add) ? s.group_add : [s.group_add]).map((x) => chaine(x, `${ou}.group_add`, 32));
    if (s.labels !== undefined) {
      const l = environnementLibre(s.labels, `${ou}.labels`);
      const gardes = Object.fromEntries(Object.entries(l).filter(([k]) => !/^(traefik|hostrae|com\.docker)\./i.test(k)));
      if (Object.keys(gardes).length !== Object.keys(l).length) avert.push(tr('compose.x_labels_traefik_hostrae_and_com_docker', ou));
      if (Object.keys(gardes).length) sv.labels = gardes;
    }
    services[nom] = sv;
  }
  if (Object.values(services).filter((x) => x.build).length > MAX_CONSTRUCTIONS) throw erreur(tr('compose.x_services_built_from_a_dockerfile_at', MAX_CONSTRUCTIONS));
  const expose = exposeDepuis(servicesBruts, racine['x-hostrae']);
  const utilises = new Set(Object.values(services).flatMap((s) => s.volumes.filter((v) => v.type === 'volume').map((v) => v.source)));
  for (const v of volumesDeclares) if (!utilises.has(v)) avert.push(tr('compose.volumes_x_declared_but_not_used_by', v));
  return { services, volumes: [...volumesDeclares], expose, fichier, avertissements: avert };
}

function environnementLibre(v: unknown, ou: string): Record<string, string> {
  const r: Record<string, string> = {};
  if (Array.isArray(v)) { for (const x of v) { const s = chaine(x, ou, 1024); const i = s.indexOf('='); r[i < 0 ? s : s.slice(0, i)] = i < 0 ? '' : s.slice(i + 1); } return r; }
  for (const [k, x] of Object.entries(cle(v, ou))) r[chaine(k, ou, 255)] = x === null ? '' : chaine(x, `${ou}.${k}`, 1024);
  return r;
}
