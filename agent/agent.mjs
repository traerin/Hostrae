// Agent Hostrae (Runtime) : demande son travail à Core, pilote Docker, renvoie résultats et état.
// Aucune dépendance : Node.js 22 et les commandes « docker » et « unzip ».
import { execFile, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createGzip, createGunzip } from 'node:zlib';
import { mkdir, rm, readdir, stat, statfs, chmod, writeFile, readFile, mkdtemp, realpath, lstat, rename } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import os from 'node:os';
import { existsSync, createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';

// Noms en anglais depuis la 023 (voir agent.env.example) ; les anciens restent acceptés.
for (const [nouveau, ancien] of Object.entries({
  BUILD_DOCKERFILES: 'DOCKERFILE', SITES_DNS: 'DNS_SITES', BUILD_MAX_MINUTES: 'CONSTRUCTION_MAX_MIN', BUILD_MEMORY_MB: 'CONSTRUCTION_MEMOIRE_MO',
  DATABASE_MEMORY_MB: 'BDD_MEMOIRE_MO', IMAGE_MAX_MB: 'IMAGE_MAX_MO', UNPACKED_MAX_MB: 'ARCHIVE_MAX_DECOMPRESSEE_MO'
})) if (process.env[nouveau]) process.env[ancien] = process.env[nouveau];
if (!process.env.CORE_URL) { console.error('Missing setting in agent.env: CORE_URL (example: CORE_URL=http://10.0.0.20:3000)'); process.exit(1); }
const C = {
  core: process.env.CORE_URL.replace(/\/+$/, ''),
  jeton: process.env.AGENT_TOKEN ?? '',
  coreVuDeTraefik: (process.env.PREVIEW_CHECK_URL ?? process.env.CORE_URL).replace(/\/+$/, ''), // accès aux aperçus (028)
  sites: process.env.SITES_DIR ?? '/opt/hostrae/sites',
  runtime: process.env.RUNTIME ?? 'runsc',
  traefik: process.env.TRAEFIK ?? 'traefik',
  journalTraefik: process.env.TRAEFIK_LOG_DIR ?? '/opt/hostrae/traefik-journal', // requêtes reçues, effacées après chaque lecture (024)
  dossierTraefik: process.env.TRAEFIK_DIR ?? '/opt/hostrae/traefik', // relu par Traefik : limites par visiteur (livraison 022)
  imageStatique: process.env.STATIC_IMAGE ?? 'caddy:2-alpine',
  commandeStatique: JSON.parse(process.env.STATIC_CMD ?? '["caddy","file-server","--root","/srv","--listen",":8080"]'),
  portStatique: Number(process.env.STATIC_PORT ?? 8080),
  attente: Number(process.env.INTERVALLE_MS ?? 3000),
  etat: Number(process.env.ETAT_MS ?? 30000),
  archiveMaxOctets: Number(process.env.ARCHIVE_MAX_DECOMPRESSEE_MO ?? 500) * 1024 * 1024,
  constructionMaxMs: Number(process.env.CONSTRUCTION_MAX_MIN ?? 15) * 60000,
  // Base MariaDB partagée par les sites qui en demandent une (une base et un utilisateur par site).
  dns: (process.env.DNS_SITES ?? '1.1.1.1,9.9.9.9').split(',').map((x) => x.trim()).filter((x) => /^[\d.]+$/.test(x)),
  relaisImage: process.env.RELAIS_IMAGE ?? process.env.AGENT_IMAGE ?? 'hostrae-agent:local',
  bddImage: process.env.BDD_IMAGE ?? 'mariadb:11.4',
  bddRuntime: process.env.BDD_RUNTIME ?? process.env.RUNTIME ?? 'runsc',
  bddMemoireMo: Number(process.env.BDD_MEMOIRE_MO ?? 1024),
  // Image d'outils (tar, find) pour lire ou remplir un volume de données : l'image de l'agent elle-même.
  limiteCommune: process.env.LIMITE_COMMUNE !== 'non',
  imageAgent: process.env.AGENT_IMAGE ?? 'hostrae-agent:local',
  pauseMaxMs: Number(process.env.PAUSE_MAX_MS ?? 60000), // sauvegardes : pause du site au plus
  usage: Number(process.env.USAGE_MS ?? 300000), // mesure du disque
  outils: process.env.OUTILS_IMAGE ?? 'hostrae-agent:local',
  // Construction d'images depuis un Dockerfile (livraison 016) : BuildKit dans un conteneur gVisor jetable.
  // Désactivée tant que l'administrateur n'a pas vérifié qu'elle marche sur Runtime (DOCKERFILE=oui).
  dockerfile: /^(oui|yes|true|1)$/i.test(process.env.DOCKERFILE ?? ''),
  buildkit: process.env.BUILDKIT_IMAGE ?? 'moby/buildkit:v0.33.0',
  relaisRuntime: process.env.RELAIS_RUNTIME ?? 'runc',
  constructionRuntime: process.env.CONSTRUCTION_RUNTIME ?? process.env.RUNTIME ?? 'runsc',
  constructionMemoireMo: Number(process.env.CONSTRUCTION_MEMOIRE_MO ?? 1536),
  imageMaxMo: Number(process.env.IMAGE_MAX_MO ?? 3072)
};
const VERSIONS = { php: ['8.2', '8.3', '8.4'], node: ['20', '22', '24'] };
if (C.jeton.length < 32) { console.error('AGENT_TOKEN manquant ou trop court'); process.exit(1); }

const NOM = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
// Texte neutre (clé + valeurs), traduit par Core dans la langue de la personne qui le lit (livraison 021, voir src/langue.ts).
const tr = (cle, ...valeurs) => `\u0002${cle}\u001f${JSON.stringify(valeurs.map((v) => v ?? ''))}\u0003`;
const log = (...a) => console.log(new Date().toISOString(), ...a.map((x) => (typeof x === 'string' ? x.replace(/\u0002([a-z0-9_.]+)\u001f(\[[^\u0003]*\])\u0003/g, '$1 $2') : x)));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function docker(args, { timeout = 120000 } = {}) {
  return new Promise((ok, ko) => {
    execFile('docker', args, { timeout, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { const e = new Error((stderr || err.message).trim().slice(0, 800)); e.sortie = `${stdout}${stderr}`; ko(e); }
      else ok(`${stdout}${stderr}`);
    });
  });
}
function commande(bin, args, timeout = 120000) {
  return new Promise((ok, ko) => execFile(bin, args, { timeout, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) =>
    err ? ko(new Error((stderr || err.message).trim().slice(0, 800))) : ok(stdout)));
}

async function core(methode, chemin, corps, delai = 30000) { // delai couvre aussi la lecture d'un fichier
  const r = await fetch(`${C.core}${chemin}`, {
    method: methode,
    headers: { Authorization: `Bearer ${C.jeton}`, ...(corps ? { 'Content-Type': 'application/json' } : {}) },
    body: corps ? JSON.stringify(corps) : undefined,
    signal: AbortSignal.timeout(delai)
  });
  if (r.status === 204) return null;
  if (!r.ok) throw new Error(tr('runtime.core_responded_x_on_x', r.status, chemin));
  return r.headers.get('content-type')?.includes('json') ? r.json() : r;
}

const nomConteneur = (site) => `hostrae-site-${site}`;
// Noms et adresses (livraison 020.1). Sous gVisor, un conteneur ne joint pas le service de noms de Docker (127.0.0.11) : ni les noms
// publics, ni « bdd », ni les services d'un Compose ne sont trouvés. Hostrae donne donc lui-même les résolveurs publics
// (/etc/resolv.conf) et le nom des voisins (/etc/hosts), avec des adresses fixes prises dans la moitié haute de chaque réseau.
// Les réseaux d'avant (hostrae-esp-N, hostrae-c-site) n'acceptent pas d'adresse fixe : ils disparaissent à mesure des publications.
const nomReseau = (espace) => `hostrae-e-${Number(espace)}`;
const HOTE_BDD = 250; // dernier nombre de l'adresse de la base dans chaque réseau
async function adresseFixe(reseau, n) {
  const sous = (await docker(['network', 'inspect', '-f', '{{(index .IPAM.Config 0).Subnet}}', reseau])).trim();
  if (!/^\d+\.\d+\.\d+\.0\/24$/.test(sous)) throw new Error(tr('runtime.unexpected_network_x_x', reseau, sous));
  return sous.replace(/0\/24$/, String(n));
}
async function resolveurs() {
  const f = path.join(C.sites, '.outils', 'resolv.conf');
  const voulu = `${C.dns.map((x) => `nameserver ${x}`).join('\n')}\noptions timeout:3 attempts:2\n`;
  await mkdir(path.dirname(f), { recursive: true, mode: 0o755 });
  if (await readFile(f, 'utf8').catch(() => '') !== voulu) await writeFile(f, voulu, { mode: 0o644 });
  await chmod(f, 0o644);
  return f;
}

// Docker ne sait créer seul qu'une trentaine de réseaux. Hostrae choisit donc de petites plages (254 adresses) dans
// 172.24.0.0/13, déjà dans la zone que Docker utilise par défaut, en évitant celles qui sont prises : plus de 2 000 réseaux possibles.
const ipv4 = (x) => x.split('.').reduce((n, o) => n * 256 + Number(o), 0);
async function creerReseau(nom, options = [], fixe = false) {
  const ids = (await docker(['network', 'ls', '-q'])).trim().split('\n').filter(Boolean);
  const pris = (await docker(['network', 'inspect', '-f', '{{range .IPAM.Config}}{{.Subnet}} {{end}}', ...ids])).split(/\s+/).filter((x) => /^[\d.]+\/\d+$/.test(x))
    .map((x) => { const [a, m] = x.split('/'); const debut = ipv4(a); return [debut, debut + 2 ** (32 - Number(m)) - 1]; });
  let essais = 0;
  const plages = [];
  for (let i = 2047; i >= 0; i--) plages.push(`172.${24 + (i >> 8)}.${i & 255}.0`);
  for (let i = 255; i >= 0; i--) plages.push(`10.213.${i}.0`); // secours, si d'anciens réseaux occupent toute la zone
  for (const plage of plages) {
    if (essais >= 5) break;
    const debut = ipv4(plage);
    if (pris.some(([a, b]) => a <= debut + 255 && b >= debut)) continue;
    try { await docker(['network', 'create', '--subnet', `${plage}/24`, ...(fixe ? ['--ip-range', `${plage}/25`] : []), ...options, nom]); return; }
    catch (e) { if (!/overlap/i.test(e.message)) throw e; essais++; }
  }
  if (fixe) throw new Error(tr('runtime.no_free_address_range_left_for_this'));
  await docker(['network', 'create', ...options, nom]);
}
// Au démarrage : retire les réseaux dont l'espace ou le site n'a plus aucun conteneur, même arrêté.
async function nettoyerReseaux() {
  const noms = (await docker(['network', 'ls', '--format', '{{.Name}}'])).trim().split('\n');
  let n = 0;
  for (const nom of noms) {
    if (!/^hostrae-(c|r)-.+$|^hostrae-(esp|e)-\d+$/.test(nom)) continue;
    const presents = (await docker(['ps', '-a', '--filter', `network=${nom}`, '--format', '{{.Names}}'])).trim().split('\n').filter(Boolean);
    if (presents.some((x) => ![C.traefik, BDD, RELAIS].includes(x))) continue;
    await retirerReseau(nom); n++;
  }
  if (n) log(`${n} unused network(s) removed`);
}
async function retirerReseau(nom) {
  await docker(['network', 'disconnect', nom, C.traefik]).catch(() => {});
  for (const x of [BDD, RELAIS]) await docker(['network', 'disconnect', nom, x]).catch(() => {});
  await docker(['network', 'rm', nom]).catch(() => {});
}

// Réseau propre à l'espace, avec Traefik branché dessus (les espaces ne se voient pas entre eux).
async function reseau(espace) {
  const n = nomReseau(espace);
  try { await docker(['network', 'inspect', n]); }
  catch { await creerReseau(n, ['--label', `hostrae.espace=${Number(espace)}`], true); }
  try { await docker(['network', 'connect', n, C.traefik]); }
  catch (e) { if (!/already exists|endpoint with name/i.test(e.message)) throw e; }
  return n;
}

// Archive .zip d'un site statique : contrôlée (chemins, taille) puis extraite dans un dossier propre au déploiement.
// ---------- Limites communes d'un espace (livraison 017.1) ----------
// Tous les conteneurs d'un espace tournent dans un même groupe systemd de Runtime (hostrae-esp<N>.slice), qui porte
// la mémoire et le processeur de l'espace : ils se les partagent, quel que soit leur nombre (testé avec gVisor).
// Les réglages sont posés par systemctl sur la machine, depuis un conteneur jetable, et survivent à un redémarrage.
// 0 = pas de limite : toute la machine, moins une réserve (1 Go ou 15 %) pour le système, Traefik, l'agent et MariaDB.
function limitesReelles(l) {
  if (!l) return l;
  const totale = Math.floor(os.totalmem() / 1048576);
  const max = Math.max(512, totale - Math.max(1024, Math.round(totale * 0.15)));
  const memoire = Number(l.memoire_mo ?? 512); const processeur = Number(l.processeur ?? 0.5);
  return { memoire_mo: memoire > 0 ? memoire : max, processeur: processeur > 0 ? Math.min(processeur, os.cpus().length) : os.cpus().length, toute_la_memoire: !(memoire > 0) };
}
const slice = (espace) => `hostrae-esp${Number(espace)}.slice`;
let groupes = null; // true = groupes systemd utilisables sur cette machine
async function groupesActifs() {
  if (groupes === null) groupes = C.limiteCommune && (await docker(['info', '--format', '{{.CgroupDriver}} {{.CgroupVersion}}'])).trim() === 'systemd 2';
  return groupes;
}
const surMachine = (script, ...args) => docker(['run', '--rm', '--privileged', '--pid', 'host', '--network', 'none', '--runtime', 'runc',
  '--entrypoint', 'nsenter', C.imageAgent, '-t', '1', '-m', '-u', '-i', '-n', 'sh', '-c', script, 'sh', ...args.map(String)], { timeout: 60000 });
const limitesPosees = new Map();
// marge : pendant une mise en ligne, l'ancien et le nouveau conteneur coexistent quelques secondes.
async function poserLimites(espace, limites, marge = 1) {
  if (!Number.isInteger(Number(espace)) || Number(espace) < 1 || !(await groupesActifs())) return false;
  const memoire = Math.max(32, Math.round(Number(limites?.memoire_mo ?? 512))) * (limites?.toute_la_memoire ? 1 : marge);
  const cpu = Math.max(1, Math.round(Number(limites?.processeur ?? 0.5) * 100));
  const voulu = `${memoire}/${cpu}`;
  if (limitesPosees.get(Number(espace)) === voulu) return true;
  const lu = (await surMachine('systemctl start "$1" && systemctl set-property "$1" "MemoryMax=$2M" MemorySwapMax=0 "CPUQuota=$3%" && cat "/sys/fs/cgroup/hostrae.slice/$1/memory.max"',
    slice(espace), memoire, cpu)).trim();
  if (lu !== String(memoire * 1048576)) throw new Error(tr('runtime.shared_limit_not_applied_x', lu || tr('runtime.nothing_read')));
  limitesPosees.set(Number(espace), voulu);
  return true;
}
async function retirerLimites(espace) {
  limitesPosees.delete(Number(espace));
  if (await groupesActifs()) await surMachine('systemctl stop "$1"; systemctl revert "$1"', slice(espace)).catch(() => {});
}

// ---------- Variables d'environnement et base de données (livraison 013) ----------
// Les secrets sont demandés à Core au moment de la tâche, écrits dans un fichier temporaire (0600) passé à
// « docker run --env-file », puis effacés : ils n'apparaissent ni dans les arguments des commandes ni dans les tâches.
async function secrets(t) { return core('GET', `/api/agent/tasks/${t.id}/secrets`); }
async function fichierEnv(variables) {
  const dossier = await mkdtemp(path.join(os.tmpdir(), 'hostrae-env-'));
  const fichier = path.join(dossier, 'env');
  const lignes = Object.entries(variables).map(([k, v]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) || /[\r\n\u0000]/.test(String(v))) throw new Error(tr('runtime.invalid_variable_x', k));
    return `${k}=${v}`;
  });
  await writeFile(fichier, `${lignes.join('\n')}\n`, { mode: 0o600 });
  return { args: ['--env-file', fichier], effacer: () => rm(dossier, { recursive: true, force: true }) };
}

const BDD = 'hostrae-bdd';
const RESEAU_BDD = 'hostrae-bdd';
const dossierBdd = () => path.join(C.sites, '.bdd');
const NOM_BASE = /^s_[a-z0-9_]{3,40}$/;
const MDP = /^[A-Za-z0-9]{16,64}$/;

// Commandes SQL envoyées sur l'entrée standard du client, dans le conteneur de la base (mot de passe root lu sur place).
function sql(requete, timeout = 30000) {
  return new Promise((ok, ko) => {
    const p = spawn('docker', ['exec', '-i', BDD, 'sh', '-c', 'MYSQL_PWD="$(cat /run/secrets/root)" exec mariadb -uroot --batch --skip-column-names'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let sortie = ''; let erreurs = '';
    const minuteur = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', (d) => { sortie += d; });
    p.stderr.on('data', (d) => { erreurs += d; });
    p.on('error', (e) => { clearTimeout(minuteur); ko(e); });
    p.on('close', (code) => { clearTimeout(minuteur); code === 0 ? ok(sortie) : ko(new Error((erreurs || tr('runtime.code_x', code)).trim().slice(0, 800))); });
    p.stdin.end(requete);
  });
}

// Démarre la base si besoin (au premier usage : mot de passe root aléatoire, gardé sur Runtime uniquement).
async function assurerBdd() {
  const etat = (await docker(['inspect', '-f', '{{.State.Running}}', BDD]).catch(() => '')).trim();
  if (etat === 'true') return;
  if (etat === 'false') { await docker(['start', BDD]); }
  else {
    await mkdir(dossierBdd(), { recursive: true, mode: 0o700 });
    await chmod(dossierBdd(), 0o700);
    const fichierRoot = path.join(dossierBdd(), 'root');
    if (!existsSync(fichierRoot)) await writeFile(fichierRoot, randomBytes(24).toString('hex'), { mode: 0o644, flag: 'wx' });
    await chmod(fichierRoot, 0o644); // lisible par l'utilisateur mysql du conteneur ; le dossier parent reste en 0700
    try { await docker(['network', 'inspect', RESEAU_BDD]); } catch { await creerReseau(RESEAU_BDD, ['--internal', '--label', 'hostrae.bdd=1']); }
    await tirer(C.bddImage);
    await docker(['run', '-d', ...JOURNAL_BORNE, '--name', BDD, '--runtime', C.bddRuntime, '--restart', 'unless-stopped', '--network', RESEAU_BDD,
      '-m', `${C.bddMemoireMo}m`, '--memory-swap', `${C.bddMemoireMo}m`, '--cpus', '1', '--pids-limit', '512', '--security-opt', 'no-new-privileges',
      '--label', 'hostrae.bdd=1', '-v', 'hostrae-bdd-donnees:/var/lib/mysql', '-v', `${fichierRoot}:/run/secrets/root:ro`,
      '-e', 'MARIADB_ROOT_PASSWORD_FILE=/run/secrets/root', '-e', 'MARIADB_AUTO_UPGRADE=1',
      C.bddImage, '--innodb-use-native-aio=0', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci',
      '--max-connections=300', '--skip-name-resolve']);
    log('Sites database started');
  }
  for (let i = 0; i < 60; i++) {
    try { await sql('SELECT 1;', 5000); return; } catch { await dormir(2000); }
  }
  throw new Error(tr('runtime.the_database_isnt_responding_see_docker_logs'));
}

// Un conteneur gVisor ne voit pas un réseau ajouté pendant qu'il tourne : la base ne peut pas rejoindre un espace sans redémarrer.
// Un petit relais (runc, code de Hostrae, sans droits) est branché à sa place et transmet le port 3306, rien d'autre.
// Journal d'un conteneur : 30 Mo au plus. Sans cela, un site qui écrit en boucle remplirait le disque de la machine (livraison 025).
const JOURNAL_BORNE = ['--log-driver', 'json-file', '--log-opt', 'max-size=10m', '--log-opt', 'max-file=3'];
const RELAIS = 'hostrae-relais-bdd';
const CODE_RELAIS = "const n=require('net');n.createServer({allowHalfOpen:true},(a)=>{const b=n.connect({port:3306,host:process.argv[1],allowHalfOpen:true});const f=()=>{a.destroy();b.destroy()};for(const s of [a,b]){s.setNoDelay(true);s.setKeepAlive(true,60000);s.on('error',f);s.on('close',f)}a.pipe(b);b.pipe(a)}).listen(3306,'0.0.0.0')";
async function assurerRelais() {
  const version = createHash('sha256').update(CODE_RELAIS + C.relaisImage).digest('hex').slice(0, 12);
  const etat = (await docker(['inspect', '-f', '{{.State.Running}} {{index .Config.Labels "hostrae.relais"}}', RELAIS]).catch(() => '')).trim();
  if (etat === `true ${version}`) return;
  const avant = etat ? (await docker(['inspect', '-f', '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}', RELAIS])).trim().split(/\s+/).filter((x) => /^hostrae-[er]-/.test(x)) : [];
  await docker(['rm', '-f', RELAIS]).catch(() => {});
  await docker(['run', '-d', '--name', RELAIS, '--runtime', C.relaisRuntime, '--restart', 'unless-stopped', '--network', RESEAU_BDD, '-u', '1000:1000', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '-m', '96m', '--memory-swap', '96m', '--pids-limit', '64', '--label', `hostrae.relais=${version}`, '--entrypoint', 'node', C.relaisImage, '-e', CODE_RELAIS, BDD]);
  for (const r of avant) await brancherRelais(r).catch((e) => log('Database relay:', e.message));
}
async function brancherRelais(r) {
  try { await docker(['network', 'connect', '--ip', await adresseFixe(r, HOTE_BDD), r, RELAIS]); }
  catch (e) { if (!/already exists|endpoint with name/i.test(e.message)) throw e; }
}
// La base est joignable depuis ce réseau à une adresse fixe, sous le nom « bdd » (les autres espaces ne la voient pas par là).
async function connecterBdd(r) { await assurerRelais(); await brancherRelais(r); return adresseFixe(r, HOTE_BDD); }

function verifierBase(b, mdp) {
  if (!b || !NOM_BASE.test(b.nom) || !NOM_BASE.test(b.utilisateur)) throw new Error(tr('runtime.invalid_database_name'));
  if (mdp !== undefined && !MDP.test(mdp)) throw new Error(tr('runtime.invalid_database_password'));
}

async function bddCreer(t) {
  const b = t.donnees.base;
  const { mot_de_passe: mdp } = await secrets(t);
  verifierBase(b, mdp);
  await assurerBdd();
  await sql(`CREATE DATABASE IF NOT EXISTS \`${b.nom}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${b.utilisateur}'@'%' IDENTIFIED BY '${mdp}' WITH MAX_USER_CONNECTIONS 30;
ALTER USER '${b.utilisateur}'@'%' IDENTIFIED BY '${mdp}';
GRANT ALL PRIVILEGES ON \`${b.nom}\`.* TO '${b.utilisateur}'@'%';
FLUSH PRIVILEGES;`);
  await connecterBdd(await reseau(t.donnees.espace_id));
  return { message: tr('runtime.database_x_ready', b.nom) };
}

async function bddMotDePasse(t) {
  const b = t.donnees.base;
  const { mot_de_passe: mdp } = await secrets(t);
  verifierBase(b, mdp);
  await assurerBdd();
  await sql(`ALTER USER '${b.utilisateur}'@'%' IDENTIFIED BY '${mdp}';\nFLUSH PRIVILEGES;`);
  return { message: tr('runtime.database_password_changed') };
}

async function bddSupprimer(b) {
  verifierBase(b);
  if ((await docker(['inspect', '-f', '{{.State.Running}}', BDD]).catch(() => '')).trim() === '') return; // jamais créée
  await assurerBdd();
  await sql(`DROP DATABASE IF EXISTS \`${b.nom}\`;\nDROP USER IF EXISTS '${b.utilisateur}'@'%';`);
}

// Dossier donné à monter dans un conteneur : Docker suit les liens symboliques sur la machine. Du code d'utilisateur a pu en créer
// (construction npm…) : le chemin réel doit être exactement celui attendu, sous le dossier du site (livraison 020).
async function sansLien(racine, chemin) {
  const attendu = path.join(await realpath(racine), path.relative(racine, chemin));
  if ((await realpath(chemin)) !== attendu) throw new Error(tr('runtime.x_is_a_link_only_a_real', path.relative(racine, chemin)));
  return chemin;
}
async function preparerStatique(site, depId, deballer = true, source = `/api/agent/archives/${depId}`) {
  const dossierSite = path.join(C.sites, site);
  const cible = path.join(dossierSite, String(depId));
  const zip = path.join(dossierSite, `${depId}.zip`);
  await mkdir(dossierSite, { recursive: true });
  const r = await core('GET', source);
  await writeFile(zip, Buffer.from(await r.arrayBuffer()));
  const entrees = (await commande('unzip', ['-Z1', zip])).split('\n').filter(Boolean);
  if (!entrees.length) throw new Error(tr('runtime.empty_archive'));
  for (const e of entrees) {
    if (e.startsWith('/') || e.includes('\\') || e.split('/').includes('..')) throw new Error(tr('runtime.forbidden_path_in_the_archive_x', e));
  }
  const total = Number((await commande('unzip', ['-l', zip])).trim().split('\n').pop().trim().split(/\s+/)[0]);
  if (!(total >= 0) || total > C.archiveMaxOctets) throw new Error(tr('runtime.archive_too_large_once_unpacked'));
  await rm(cible, { recursive: true, force: true });
  await mkdir(cible, { recursive: true });
  await commande('unzip', ['-q', '-o', zip, '-d', cible], 300000);
  await rm(zip, { force: true });
  await commande('find', [cible, '-type', 'l', '-exec', 'rm', '-f', '{}', '+']); // Core n'en envoie jamais : seconde barrière
  // Si tout est dans un seul dossier (cas fréquent d'une archive faite depuis un dossier), on le prend comme racine.
  let racine = cible;
  const contenu = (await readdir(cible)).filter((f) => f !== '__MACOSX');
  if (deballer && contenu.length === 1 && (await stat(path.join(cible, contenu[0]))).isDirectory()) racine = path.join(cible, contenu[0]);
  await commande('chmod', ['-R', 'a+rX', cible]);
  const avertissement = existsSync(path.join(racine, 'index.html')) ? '' : tr('runtime.warning_no_index_html_file_at_the');
  return { racine, avertissement };
}

// Fichiers à ne jamais servir aux visiteurs (.env, .env.*, dossier .git) : retirés de la copie servie
// d'un site statique ou du dossier de sortie d'un site construit (les fichiers de l'explorateur ne changent pas).
async function retirerSecrets(dossier) {
  let n = 0;
  const parcourir = async (d, profondeur) => {
    if (profondeur > 30) return;
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.name === '.git' || e.name === '.env' || e.name.startsWith('.env.')) { await rm(p, { recursive: true, force: true }); n++; }
      else if (e.isDirectory() && !e.isSymbolicLink()) await parcourir(p, profondeur + 1);
    }
  };
  await parcourir(dossier, 0);
  return n;
}

async function nettoyerAnciensDossiers(site, garder) {
  const dossierSite = path.join(C.sites, site);
  if (!existsSync(dossierSite)) return;
  for (const f of await readdir(dossierSite)) if (f !== String(garder)) await rm(path.join(dossierSite, f), { recursive: true, force: true });
}

// Commande docker dont la sortie part dans le journal de construction de la version, au fil de l'eau.
function dockerJournal(args, tacheId, timeout) {
  return new Promise((ok, ko) => {
    const p = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tampon = ''; let fin = '';
    const vider = () => { if (!tampon) return; const t = tampon; tampon = ''; core('POST', `/api/agent/tasks/${tacheId}/log`, { texte: t.slice(-190000) }).catch(() => {}); };
    const minuteur = setInterval(vider, 2000);
    const lire = (d) => { const t = d.toString(); tampon += t; fin = (fin + t).slice(-4000); };
    p.stdout.on('data', lire); p.stderr.on('data', lire);
    const limite = setTimeout(() => { p.kill('SIGKILL'); }, timeout);
    p.on('close', (code, signal) => {
      clearInterval(minuteur); clearTimeout(limite); vider();
      if (code === 0) ok(); else ko(Object.assign(new Error(signal ? tr('runtime.build_stopped_it_took_too_long') : tr('runtime.the_build_failed_code_x', code)), { sortie: fin }));
    });
  });
}
const journal = (tacheId, texte) => core('POST', `/api/agent/tasks/${tacheId}/log`, { texte }).catch(() => {});

// Image PHP de Hostrae : l'image officielle + réécriture d'adresses (.htaccess) et extensions MySQL. Construite une fois.
async function imagePhp(version, tacheId) {
  const tag = `hostrae/php:${version}-2`; // « -2 » : refuse de servir .env et .git (livraison 014)
  try { await docker(['image', 'inspect', tag]); return tag; } catch { /* à construire */ }
  await journal(tacheId, tr('runtime.preparing_the_php_x_environment_first_time', version));
  const dockerfile = [`FROM php:${version}-apache`,
    'RUN a2enmod rewrite headers alias && sed -ri "s/AllowOverride None/AllowOverride All/" /etc/apache2/apache2.conf && docker-php-ext-install pdo_mysql mysqli',
    String.raw`RUN printf '%s\n' 'ServerName localhost' 'RedirectMatch 404 "/\.(env|git)(\.|/|$)"' > /etc/apache2/conf-enabled/hostrae.conf`].join('\n');
  await new Promise((ok, ko) => {
    const p = spawn('docker', ['build', '-t', tag, '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let fin = '';
    p.stdout.on('data', (d) => { fin = (fin + d).slice(-3000); }); p.stderr.on('data', (d) => { fin = (fin + d).slice(-3000); });
    p.on('close', (c) => (c === 0 ? ok() : ko(Object.assign(new Error(tr('runtime.the_php_environment_couldnt_be_prepared')), { sortie: fin }))));
    p.stdin.end(dockerfile);
  });
  return tag;
}

async function tirer(image) {
  // On récupère toujours la dernière version de l'image ; si le registre ne répond pas, une image déjà présente suffit.
  imagePermise(image);
  await docker(['pull', image], { timeout: 600000 }).catch(async (e) => {
    if (!await presenteSousCeNom(image)) throw new Error(tr('runtime.image_not_found_or_not_accessible_x', e.message));
  });
}
// Images de Hostrae et images construites pour les autres sites : jamais utilisables par leur nom. Une image déjà présente ne compte
// que sous son nom public complet : Docker accepterait aussi un début d'identifiant, donc l'image de n'importe qui (livraison 020).
const nomCourt = (image) => String(image).replace(/^(index\.|registry-1\.)?docker\.io\//i, '').replace(/^library\//, '');
function imagePermise(image) {
  if (/^hostrae(-construit|-agent)?([/:@]|$)/i.test(nomCourt(image))) throw new Error(tr('runtime.this_image_name_is_reserved_for_hostrae'));
}
async function presenteSousCeNom(image) {
  const n = nomCourt(image); const [base, empreinte] = n.split('@');
  const depot = base.replace(/:[^/:]*$/, ''); const etiquette = base === depot ? `${base}:latest` : base;
  try {
    const [tags, empreintes] = JSON.parse(await docker(['image', 'inspect', '-f', '[{{json .RepoTags}},{{json .RepoDigests}}]', image]));
    return empreinte ? (empreintes ?? []).map(nomCourt).includes(`${depot}@${empreinte}`) : (tags ?? []).map(nomCourt).includes(etiquette);
  } catch { return false; }
}

// Installation et construction (npm…) dans un conteneur isolé (gVisor), sous l'utilisateur 1000, limité en mémoire et en temps.
async function construire(t, racine, env, reseauEspace, image, argsEnv = []) {
  const etapes = [env.installer, env.construire].filter(Boolean);
  if (!etapes.length) return;
  await commande('chown', ['-R', '1000:1000', racine]);
  const memoire = Math.max(1024, Number(t.donnees.limites?.memoire_mo ?? 512));
  const nom = `hostrae-construction-${t.site}-${Number(t.donnees.deploiement_id)}`;
  await docker(['rm', '-f', nom]).catch(() => {});
  await journal(t.id, `$ ${etapes.join(' && ')}\n`);
  await dockerJournal(['run', '--rm', '--name', nom, '--runtime', C.runtime, '--network', reseauEspace,
    '-m', `${memoire}m`, '--memory-swap', `${memoire}m`, '--cpus', String(Math.max(1, Number(t.donnees.limites?.processeur ?? 0.5))),
    '--pids-limit', '512', '--security-opt', 'no-new-privileges', '-u', '1000:1000',
    '-e', 'HOME=/tmp', '-e', 'npm_config_cache=/tmp/.npm', '-e', 'CI=1', '-e', 'npm_config_update_notifier=false',
    ...argsEnv, '--label', `hostrae.construction=${t.site}`, '-w', '/app', '-v', `${racine}:/app`, image, 'sh', '-c', etapes.join(' && ')], t.id, C.constructionMaxMs)
    .catch((e) => { delete e.sortie; throw e; }) // la sortie est déjà dans le journal
    .finally(() => docker(['rm', '-f', nom]).catch(() => {})); // trop longue : le conteneur ne continue pas dans l'ombre
  await journal(t.id, tr('runtime.build_finished'));
}

// Site Docker : dossiers de configuration (depuis l'archive de la version, lecture seule) et de données (volumes gardés).
const NOM_DOSSIER = /^[a-z0-9][a-z0-9_-]{0,38}[a-z0-9]$|^[a-z0-9]$/; // « _ » : volumes Compose
const CHEMIN_DOSSIER = /^\/[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/;
async function volume(site, espace, nom) {
  const v = `hostrae-d-${site}-${nom}`;
  try { await docker(['volume', 'inspect', v]); }
  catch { await docker(['volume', 'create', '--label', `hostrae.site=${site}`, '--label', `hostrae.espace=${Number(espace)}`, '--label', `hostrae.dossier=${nom}`, v]); }
  return v;
}
// Utilisateur sous lequel tourne l'image (« 1000 », « node », « app:app »…), en numéros ; null = administrateur (root).
async function utilisateurImage(image, impose) { // impose : « user: » d'un service Compose
  const [u, g] = (impose ?? (await docker(['image', 'inspect', '-f', '{{.Config.User}}', image])).trim()).split(':');
  if (!u || u === '0' || u === 'root') return null;
  if (/^\d+$/.test(u) && (!g || /^\d+$/.test(g))) return `${u}:${g || 0}`;
  const id = (await docker(['create', '--network', 'none', image, 'true'])).trim();
  const temp = await mkdtemp(path.join(os.tmpdir(), 'hostrae-usr-'));
  try {
    const lire = async (f) => { await docker(['cp', '-L', `${id}:/etc/${f}`, path.join(temp, f)]).catch(() => {}); return (await readFile(path.join(temp, f), 'utf8').catch(() => '')).split('\n').map((l) => l.split(':')); };
    const p = (await lire('passwd')).find((l) => l[0] === u || l[2] === u);
    const groupe = !g ? p?.[3] : /^\d+$/.test(g) ? g : (await lire('group')).find((l) => l[0] === g)?.[2];
    const uid = /^\d+$/.test(u) ? u : p?.[2];
    return uid && uid !== '0' ? `${uid}:${groupe || 0}` : null;
  } finally { await docker(['rm', '-f', id]).catch(() => {}); await rm(temp, { recursive: true, force: true }); }
}
// Un dossier de données absent de l'image est créé vide par Docker au nom de root : une application qui tourne sous un autre
// compte ne pourrait pas y écrire. Il lui est donné tant qu'il est vide. (Présent dans l'image, Docker reprend contenu et droits.)
async function donnerVolume(v, proprietaire) {
  await docker(['run', '--rm', '--network', 'none', '--runtime', C.runtime, '-v', `${v}:/d`, '--entrypoint', 'sh', C.outils, '-c',
    'if [ -z "$(ls -A /d)" ] && [ "$(stat -c %u /d)" = 0 ]; then chown "$1" /d; fi', 'sh', proprietaire]);
}
async function montagesImage(t, site, d) {
  const dossiers = Array.isArray(d.dossiers) ? d.dossiers : [];
  if (!dossiers.length) return [];
  let racine = null; let proprietaire;
  if (d.archive && dossiers.some((x) => x.type === 'configuration')) racine = (await preparerStatique(site, d.deploiement_id, false)).racine;
  const args = [];
  for (const x of dossiers) {
    if (!NOM_DOSSIER.test(x.nom) || !CHEMIN_DOSSIER.test(x.chemin) || x.chemin.split('/').includes('..')) throw new Error(tr('runtime.invalid_kept_folder_x', x.chemin));
    if (x.type === 'configuration') {
      const dossier = path.join(racine ?? path.join(C.sites, site, String(d.deploiement_id)), x.nom);
      // Absent de cette version (dossier ajouté depuis) : pas branché, sinon il cacherait ce que l'image contient à cet endroit.
      if (!(await readdir(dossier).catch(() => [])).length) {
        d.remarque = tr('runtime.the_x_folder_isnt_in_this_version', x.nom);
        await journal(t.id, tr('runtime.the_x_folder_isnt_in_this_version_2', x.nom, x.chemin)).catch(() => {});
        continue;
      }
      await sansLien(path.join(C.sites, site), dossier);
      await commande('chmod', ['-R', 'a+rX', dossier]);
      args.push('-v', `${dossier}:${x.chemin}:ro`);
    } else if (x.type === 'donnees') {
      const v = await volume(site, d.espace_id, x.nom);
      if (proprietaire === undefined) { await tirer(d.image); proprietaire = await utilisateurImage(d.image).catch((e) => { log('Image user:', e.message); return null; }); }
      if (proprietaire) await donnerVolume(v, proprietaire).catch((e) => log('Volume permissions:', e.message));
      args.push('-v', `${v}:${x.chemin}`);
    }
  }
  return args;
}

async function deployer(t) {
  const fichiers = [];
  const d = t.donnees;
  // La mise en ligne échoue si la limite commune ne peut pas être posée : jamais de site hors limites en silence.
  // Un aperçu reste hors de la limite de l'espace : à court de mémoire, il ne doit pas faire tomber le site en ligne.
  const commune = d.apercu ? false : await poserLimites(d.espace_id, d.limites, 2);
  try { return await deployerAvec(t, fichiers, commune ? slice(d.espace_id) : null); }
  finally {
    for (const f of fichiers) await f.effacer().catch(() => {});
    if (commune) await poserLimites(d.espace_id, d.limites).catch((e) => log('Shared limit:', e.message));
  }
}

async function deployerAvec(t, fichiers, groupe) {
  const d = t.donnees;
  const site = t.site;
  const reseauEspace = await reseau(d.espace_id);
  // Variables du site (et de sa base) : demandées à Core maintenant, jamais stockées dans la tâche.
  const sec = await secrets(t);
  if (d.apercu) await preparerSecretsApercu(t, sec);
  const noms = ['-v', `${await resolveurs()}:/etc/resolv.conf:ro`];
  if (sec.bdd && d.type !== 'compose') { await assurerBdd(); noms.push('--add-host', `bdd:${await connecterBdd(reseauEspace)}`); }
  if (sec.illisibles?.length) await journal(t.id, tr('runtime.warning_unreadable_variables_ignored_x_enter', sec.illisibles.join(', '))).catch(() => {});
  if (d.type === 'compose') return deployerCompose(t, sec, fichiers, groupe);
  await composeArreter(site, true); // le site n'est plus un Compose : ses services sont retirés (volumes gardés)
  const avecEnv = async (base, imposees = {}) => {
    const f = await fichierEnv({ ...base, ...(sec.variables ?? {}), ...imposees });
    fichiers.push(f);
    return f.args;
  };
  const statique = d.type === 'statique';
  const env = statique ? (d.env ?? { type: 'statique' }) : null;
  let image = d.image; let port = d.port; let commandeSite = []; let montages = []; let avert = ''; let variables = [];
  let libelle = '';
  if (statique) {
    const p = await preparerStatique(site, d.deploiement_id, true, d.apercu ? `/api/agent/tasks/${t.id}/preview` : undefined);
    if (env.type === 'php') {
      if (!VERSIONS.php.includes(env.version)) throw new Error(tr('runtime.unknown_php_version'));
      image = await imagePhp(env.version, t.id); port = 80; libelle = ` (PHP ${env.version})`;
      variables = await avecEnv({});
      montages = ['-v', `${p.racine}:/var/www/html:ro`, '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/var/run/apache2', '--tmpfs', '/var/lock/apache2'];
    } else if (env.type === 'node' || env.type === 'construit') {
      if (!VERSIONS.node.includes(env.version)) throw new Error(tr('runtime.unknown_node_js_version'));
      const imageNode = `node:${env.version}-alpine`;
      await tirer(imageNode);
      await construire(t, p.racine, env, reseauEspace, imageNode, [...noms, ...
        await avecEnv({ NODE_ENV: 'production' }, { HOME: '/tmp', npm_config_cache: '/tmp/.npm', CI: '1', npm_config_update_notifier: 'false' })]);
      if (env.type === 'node') {
        image = imageNode; port = Number(env.port ?? 3000); libelle = tr('runtime.node_js_x', env.version);
        commandeSite = ['sh', '-c', env.demarrer || 'npm start'];
        variables = ['-u', '1000:1000', '-w', '/app', ...(await avecEnv({ NODE_ENV: 'production' }, { PORT: String(port), HOST: '0.0.0.0', HOME: '/tmp' }))];
        montages = ['-v', `${p.racine}:/app`, '--read-only', '--tmpfs', '/tmp'];
      } else {
        const sortie = path.join(p.racine, ...String(env.sortie || 'dist').split('/').filter((x) => x && x !== '..' && x !== '.'));
        if (existsSync(sortie)) await sansLien(p.racine, sortie);
        if (!existsSync(sortie) || !(await readdir(sortie)).length) throw new Error(tr('runtime.the_output_folder_x_is_empty_or', env.sortie || 'dist'));
        await commande('chmod', ['-R', 'a+rX', sortie]);
        const n = await retirerSecrets(sortie);
        if (n) await journal(t.id, tr('runtime.x_env_file_s_or_git_folder', n));
        image = C.imageStatique; port = C.portStatique; commandeSite = C.commandeStatique; libelle = tr('runtime.built_site');
        avert = existsSync(path.join(sortie, 'index.html')) ? '' : tr('runtime.warning_no_index_html_file_in_the');
        montages = ['-v', `${sortie}:/srv:ro`, '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/config', '--tmpfs', '/data'];
      }
    } else {
      avert = p.avertissement;
      const n = await retirerSecrets(p.racine);
      if (n) await journal(t.id, tr('runtime.x_env_file_s_or_git_folder_2', n));
      image = C.imageStatique; port = C.portStatique; commandeSite = C.commandeStatique;
      montages = ['-v', `${p.racine}:/srv:ro`, '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/config', '--tmpfs', '/data'];
    }
  }
  if (!statique) {
    variables = await avecEnv({});
    montages = await montagesImage(t, site, d);
  }
  if (!statique || env.type === 'statique' || env.type === 'construit') await tirer(image);

  const final = nomConteneur(site);
  const nouveau = `${final}-${d.deploiement_id}`;
  const routeur = `site-${site}`;
  const memoire = Math.max(32, Number(d.limites?.memoire_mo ?? 512));
  let detecte = null;
  if (d.type === 'image' && !port) { detecte = port = await portImage(image); await journal(t.id, tr('runtime.application_port_x_declared_by_the_image', port)).catch(() => {}); }
  const args = ['run', '-d', ...JOURNAL_BORNE, '--name', nouveau, '--runtime', C.runtime, '--network', reseauEspace, '--restart', 'unless-stopped',
    '-m', `${memoire}m`, '--memory-swap', `${memoire}m`, '--cpus', String(Number(d.limites?.processeur ?? 0.5)),
    '--pids-limit', '256', '--security-opt', 'no-new-privileges',
    '--label', `hostrae.site=${site}`, '--label', `hostrae.espace=${Number(d.espace_id)}`, '--label', `hostrae.deploiement=${Number(d.deploiement_id)}`,
    '--label', 'traefik.enable=true', '--label', `traefik.docker.network=${reseauEspace}`,
    '--label', `traefik.http.routers.${routeur}.rule=Host(\`${site}.${d.domaine}\`)`,
    '--label', `traefik.http.routers.${routeur}.entrypoints=web`,
    '--label', `traefik.http.services.${routeur}.loadbalancer.server.port=${Number(port)}`, ...(d.apercu ? etiquettesApercu(routeur) : []),
    ...(groupe ? ['--cgroup-parent', groupe] : []), ...noms, ...variables, ...montages, image, ...commandeSite];
  await docker(args);
  // Le nouveau conteneur doit tenir quelques secondes avant de remplacer l'ancien (plus longtemps pour Node.js).
  await dormir(env && env.type === 'node' ? 8000 : 4000);
  // En marche, pas en boucle de redémarrage, et jamais redémarré depuis son lancement.
  const etat = (await docker(['inspect', '-f', '{{.State.Running}}|{{.State.ExitCode}}|{{.State.Restarting}}|{{.RestartCount}}', nouveau])).trim();
  const [enMarche, , enBoucle, redemarrages] = etat.split('|');
  if (enMarche !== 'true' || enBoucle === 'true' || redemarrages !== '0') {
    const journalSite = await docker(['logs', '--tail', '40', nouveau]).catch(() => '');
    await docker(['rm', '-f', nouveau]).catch(() => {});
    throw Object.assign(new Error(tr('runtime.the_site_stops_as_soon_as_it', etat.split('|')[1])), { sortie: journalSite });
  }
  await docker(['rm', '-f', final]).catch(() => {});
  await docker(['rename', nouveau, final]);
  // Volumes de données qui ne sont plus liés (dossier retiré pendant que le site tournait) : effacés maintenant.
  if (!statique) {
    const gardes = new Set((d.volumes_gardes ?? (d.dossiers ?? []).filter((x) => x.type === 'donnees').map((x) => x.nom)).map((n) => `hostrae-d-${site}-${n}`));
    const tous = (await docker(['volume', 'ls', '-q', '--filter', `label=hostrae.site=${site}`]).catch(() => '')).trim().split('\n').filter(Boolean);
    for (const v of tous) if (!gardes.has(v)) await docker(['volume', 'rm', v]).catch(() => {});
  }
  // Dossier de la version en ligne gardé (fichiers du site statique ou de configuration du site Docker).
  await nettoyerAnciensDossiers(site, statique || d.dossiers?.length ? d.deploiement_id : '__aucun__');
  return { message: tr('runtime.online_at_https_x_x_x_x', site, d.domaine, detecte ? tr('runtime.port_x_found_in_the_image', detecte) : '', libelle, avert, d.remarque ?? ''), port: detecte };
}


// ---------- Docker Compose (livraison 015) ----------
// Core a contrôlé et réécrit le compose.yaml (aucune option dangereuse). L'agent y ajoute ses réglages : gVisor,
// réseau propre au site (les services s'y joignent par leur nom), limites de l'espace, volumes de données de
// Hostrae, variables du site, et le routage Traefik vers le seul service exposé.
const projet = (site) => `hostrae-${site}`;
const reseauCompose = (site) => `hostrae-r-${site}`;
const ancienReseauCompose = (site) => `hostrae-c-${site}`; // avant la 020.1
async function conteneursCompose(site) {
  return (await docker(['ps', '-aq', '--filter', `label=com.docker.compose.project=${projet(site)}`]).catch(() => '')).trim().split('\n').filter(Boolean);
}
// Retire les services d'un ancien Compose (garder = arrêter seulement). Les volumes ne sont jamais effacés ici.
async function composeArreter(site, retirer) {
  const ids = await conteneursCompose(site);
  if (!ids.length) {
    if (retirer) for (const r of [reseauCompose(site), ancienReseauCompose(site)]) await retirerReseau(r); // reste d'une mise en ligne ratée
    return false;
  }
  if (!retirer) { await docker(['stop', '-t', '10', ...ids]); return true; }
  await docker(['rm', '-f', ...ids]).catch(() => {});
  for (const r of [reseauCompose(site), ancienReseauCompose(site)]) await retirerReseau(r);
  return true;
}
// ${NOM}, ${NOM:-défaut}, ${NOM-défaut}, $NOM : remplacés par les variables du site seulement (jamais celles de
// l'agent) ; tout « $ » restant est doublé pour que Compose ne remplace rien lui-même.
function interpoler(texte, vars) {
  const r = String(texte).replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?-)([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, op, def, b) => {
    if (m === '$$') return '\u0000';
    const nom = a ?? b;
    const v = vars[nom];
    if (op === ':-') return v === undefined || v === '' ? def : v;
    if (op === '-') return v === undefined ? def : v;
    return v ?? '';
  });
  return r.replace(/\$/g, '$$$$').replace(/\u0000/g, '$$$$');
}
const interpolerTout = (v, vars) => (Array.isArray(v) ? v.map((x) => interpoler(x, vars)) : typeof v === 'string' ? interpoler(v, vars) : v);

async function deployerCompose(t, sec, fichiers, groupe) {
  const d = t.donnees; const site = t.site; const spec = d.compose;
  if (!spec?.services || !spec.expose?.service || !spec.services[spec.expose.service]) throw new Error(tr('runtime.invalid_compose_file'));
  const racine = (await preparerStatique(site, d.deploiement_id, false)).racine;
  await commande('chmod', ['-R', 'a+rX', racine]);
  const ancien = (await docker(['inspect', '-f', '{{index .Config.Labels "com.docker.compose.project"}}', nomConteneur(site)]).catch(() => '')).trim();
  if (ancien !== projet(site)) await docker(['rm', '-f', nomConteneur(site)]).catch(() => {}); // ancien site non Compose
  else {
    // Le service exposé a changé (ex. « app » → « web ») : l'ancien porte le nom réservé au service exposé.
    const service = (await docker(['inspect', '-f', '{{index .Config.Labels "com.docker.compose.service"}}', nomConteneur(site)]).catch(() => '')).trim();
    if (service && service !== spec.expose.service) await docker(['rm', '-f', nomConteneur(site)]).catch(() => {});
  }
  const vars = sec.variables ?? {};
  const memoire = Math.max(32, Number(d.limites?.memoire_mo ?? 512));
  const volumes = {};
  for (const v of spec.volumes ?? []) {
    if (!NOM_DOSSIER.test(v)) throw new Error(tr('runtime.invalid_volume_x', v));
    volumes[v] = { name: await volume(site, d.espace_id, v), external: true };
  }
  const services = {}; const sources = [];
  const construites = {};
  for (const [nom, s] of Object.entries(spec.services)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(nom)) throw new Error(tr('runtime.invalid_service_x', nom));
    if (s.build) construites[nom] = await construireDockerfile(t, racine, site, nom, s.build, vars);
  }
  // Réseau du site et adresse fixe de chaque service, connus avant le démarrage. Un service déjà en ligne garde la sienne.
  const reseauSite = reseauCompose(site);
  try { await docker(['network', 'inspect', reseauSite]); } catch { await creerReseau(reseauSite, ['--label', `hostrae.reseau-compose=${site}`], true); }
  const adresses = {}; const prises = new Set();
  for (const id of await conteneursCompose(site)) {
    const [nom, ip] = (await docker(['inspect', '-f', `{{index .Config.Labels "com.docker.compose.service"}}|{{with index .NetworkSettings.Networks "${reseauSite}"}}{{with .IPAMConfig}}{{.IPv4Address}}{{end}}{{end}}`, id]).catch(() => '|')).trim().split('|');
    if (/^[\d.]+$/.test(ip ?? '')) { prises.add(ip); if (spec.services[nom]) adresses[nom] = ip; }
  }
  let suivante = 130;
  for (const nom of Object.keys(spec.services)) while (!adresses[nom]) { const ip = await adresseFixe(reseauSite, suivante++); if (!prises.has(ip)) { prises.add(ip); adresses[nom] = ip; } }
  const hotes = { ...adresses };
  if (sec.bdd) { await assurerBdd(); const ip = await connecterBdd(reseauSite); hotes.bdd ??= ip; }
  const resolv = await resolveurs();
  for (const [nom, s] of Object.entries(spec.services)) {
    const expose = nom === spec.expose.service;
    const environnement = {};
    for (const [k, v] of Object.entries(s.environment ?? {})) environnement[k] = interpoler(v, vars);
    for (const [k, v] of Object.entries(vars)) environnement[k] = String(v).replace(/\$/g, '$$$$'); // l'onglet Variables l'emporte
    const etiquettes = { ...(s.labels ?? {}), 'hostrae.compose': site, 'hostrae.espace': String(Number(d.espace_id)), 'hostrae.deploiement': String(Number(d.deploiement_id)) };
    for (const k of Object.keys(etiquettes)) etiquettes[k] = String(etiquettes[k]).replace(/\$/g, '$$$$');
    if (expose) {
      const routeur = `site-${site}`;
      Object.assign(etiquettes, {
        'hostrae.site': site, 'traefik.enable': 'true', 'traefik.docker.network': reseauCompose(site),
        [`traefik.http.routers.${routeur}.rule`]: `Host(\`${site}.${d.domaine}\`)`, [`traefik.http.routers.${routeur}.entrypoints`]: 'web',
        [`traefik.http.services.${routeur}.loadbalancer.server.port`]: String(Number(spec.expose.port))
      });
    }
    const montages = (s.volumes ?? []).map((v) => {
      if (v.type === 'volume') { if (!volumes[v.source]) throw new Error(tr('runtime.undeclared_volume_x', v.source)); return { type: 'volume', source: v.source, target: v.target, read_only: !!v.read_only }; } // syntaxe longue : « d:/data » serait lu comme un chemin Windows
      const source = path.resolve(racine, v.source);
      if (source !== racine && !source.startsWith(`${racine}/`)) throw new Error(tr('runtime.mounted_file_outside_the_site_x', v.source));
      if (!existsSync(source)) throw new Error(tr('runtime.mounted_file_not_found_x', v.source));
      sources.push(source);
      return { type: 'bind', source, target: v.target, read_only: true };
    });
    montages.push({ type: 'bind', source: resolv, target: '/etc/resolv.conf', read_only: true });
    const x = {
      image: construites[nom] ?? s.image, environment: environnement, labels: etiquettes, volumes: montages, networks: { site: { ipv4_address: adresses[nom] } }, extra_hosts: hotes,
      runtime: C.runtime, restart: 'unless-stopped', mem_limit: `${memoire}m`, memswap_limit: `${memoire}m`,
      cpus: Number(d.limites?.processeur ?? 0.5), pids_limit: 256, security_opt: ['no-new-privileges:true'],
      logging: { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } }
    };
    for (const f of sources.splice(0)) await sansLien(racine, f);
    if (!construites[nom]) imagePermise(s.image);
    if (groupe) x.cgroup_parent = groupe;
    if (expose) x.container_name = nomConteneur(site);
    if (construites[nom]) x.pull_policy = 'never'; // image locale, construite à l'instant
    for (const k of ['command', 'entrypoint']) if (s[k] !== undefined) x[k] = interpolerTout(s[k], vars);
    for (const k of ['working_dir', 'user', 'depends_on', 'tmpfs', 'read_only', 'init', 'stop_grace_period', 'stop_signal', 'shm_size', 'group_add']) if (s[k] !== undefined) x[k] = s[k];
    if (s.healthcheck) x.healthcheck = { ...s.healthcheck, ...(s.healthcheck.test ? { test: interpolerTout(s.healthcheck.test, vars) } : {}) };
    services[nom] = x;
  }
  const fichier = await fichierEnv({}); fichiers.push(fichier); // dossier temporaire 0700, effacé après la tâche
  const chemin = path.join(path.dirname(fichier.args[1]), 'compose.json');
  await writeFile(chemin, JSON.stringify({ name: projet(site), services, networks: { site: { name: reseauCompose(site), external: true } }, volumes }), { mode: 0o600 });
  // Environnement minimal : Compose ne voit aucune variable de l'agent (jeton de Core compris).
  const envCompose = { PATH: process.env.PATH, HOME: os.tmpdir(), ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}) };
  const lancer = (args, delai = 600000) => new Promise((ok, ko) => execFile('docker', ['compose', '-p', projet(site), '-f', chemin, ...args],
    { env: envCompose, timeout: delai, maxBuffer: 16 * 1024 * 1024 }, (err, so, se) => (err ? ko(Object.assign(new Error(String(se || err.message).trim().slice(-1500)), { sortie: `${so}${se}` })) : ok(`${so}${se}`))));
  await journal(t.id, tr('runtime.compose_x_service_s_x_exposed_on', Object.keys(services).length, spec.expose.service, spec.expose.port)).catch(() => {});
  try {
    if (Object.keys(construites).length < Object.keys(services).length) await journal(t.id, await lancer(['pull', '--ignore-pull-failures', '--quiet', ...Object.keys(services).filter((n) => !construites[n])], 900000)).catch(() => {});
  } catch (e) { await journal(t.id, tr('runtime.pulling_images_x', e.message)).catch(() => {}); }
  for (const [n, s] of Object.entries(spec.services)) if (!construites[n] && !await presenteSousCeNom(s.image)) throw new Error(tr('runtime.image_not_found_or_not_accessible_x', s.image));
  // Droits des volumes encore vides : au compte du premier service qui peut y écrire (même règle que pour une image seule).
  for (const v of Object.keys(volumes)) {
    const [nom, s] = Object.entries(spec.services).find(([, x]) => (x.volumes ?? []).some((m) => m.type === 'volume' && m.source === v && !m.read_only)) ?? [];
    if (!nom) continue;
    try { const p = await utilisateurImage(services[nom].image, s.user); if (p) await donnerVolume(volumes[v].name, p); }
    catch (e) { log(`Volume permissions, ${v}:`, e.message); }
  }
  try {
    const sortie = await lancer(['up', '-d', '--remove-orphans', '--wait', '--wait-timeout', '120']);
    await journal(t.id, sortie).catch(() => {});
  } catch (e) {
    const journaux = [];
    for (const id of await conteneursCompose(site)) journaux.push(await docker(['logs', '--tail', '30', id]).catch(() => ''));
    throw Object.assign(new Error(tr('runtime.the_services_didnt_start_x', e.message.split('\n').slice(-3).join(' '))), { sortie: `${e.sortie ?? ''}\n${journaux.join('\n')}` });
  }
  await docker(['network', 'connect', reseauCompose(site), C.traefik]).catch((e) => { if (!/already exists|endpoint with name/i.test(e.message)) throw e; });
  await retirerReseau(ancienReseauCompose(site));
  const etat = (await docker(['inspect', '-f', '{{.State.Running}}', nomConteneur(site)]).catch(() => '')).trim();
  if (etat !== 'true') throw new Error(tr('runtime.the_exposed_service_x_isnt_running', spec.expose.service));
  await nettoyerAnciensDossiers(site, d.deploiement_id);
  await nettoyerImagesConstruites(site, Object.values(construites));
  return { message: tr('runtime.online_at_https_x_x_compose_x', site, d.domaine, Object.keys(services).length) };
}


// ---------- Construction depuis un Dockerfile (livraison 016) ----------
// Les commandes RUN du Dockerfile sont du code de l'utilisateur : elles ne tournent jamais hors de gVisor.
// BuildKit (buildctl-daemonless.sh) s'exécute dans un conteneur jetable sous gVisor ; les droits ajoutés
// (--cap-add ALL) n'existent que dans le bac à sable. Le résultat est une archive d'image chargée ensuite.
// « / » ne peut figurer ni dans un nom de site ni dans un nom de service : le préfixe d'un site est sans ambiguïté.
// runc lancé par BuildKit dans gVisor : sans trousseau de clés de session (keyctl) ni pivot_root, que gVisor
// refuse. Ce petit programme, monté en lecture seule à la place de « buildkit-runc », ajoute les deux options à
// « runc run/create » ; la barrière de sécurité reste gVisor (testé sur Runtime avec moby/buildkit:v0.33.0).
const ENVELOPPE_RUNC = '#!/bin/sh\nfait=\nfor a do shift; set -- "$@" "$a"; if [ -z "$fait" ] && { [ "$a" = run ] || [ "$a" = create ]; }; then set -- "$@" --no-new-keyring --no-pivot; fait=1; fi; done\nexec /usr/bin/buildkit-runc "$@"\n';
async function enveloppeRunc() {
  const f = path.join(C.sites, '.outils', 'buildkit-runc');
  await mkdir(path.dirname(f), { recursive: true, mode: 0o755 });
  const actuel = await readFile(f, 'utf8').catch(() => '');
  if (actuel !== ENVELOPPE_RUNC) await writeFile(f, ENVELOPPE_RUNC, { mode: 0o755 });
  await chmod(f, 0o755);
  return f;
}
// L'archive sort d'un conteneur où tourne le code de l'utilisateur : elle ne doit nommer que l'image attendue, sinon « docker load »
// pourrait remplacer sur Runtime l'image de l'agent, de Traefik ou d'un autre site (livraison 020).
async function controlerArchiveImage(archive, tag) {
  // Le même fichier présent deux fois (« manifest.json » et « ./manifest.json ») : Docker pourrait lire l'autre. Refusé.
  const entrees = (await commande('tar', ['-tf', archive], 300000)).split('\n').filter(Boolean);
  const lire = async (f) => {
    const l = entrees.filter((e) => path.posix.normalize(`/${e}`) === `/${f}`);
    if (l.length > 1) throw new Error('doublon');
    return l.length ? JSON.parse(await commande('tar', ['-xOf', archive, l[0]], 120000)) : null;
  };
  let manifeste; let index;
  try { manifeste = await lire('manifest.json'); index = await lire('index.json'); } catch { throw new Error(tr('runtime.built_image_is_unreadable')); }
  const noms = [...(Array.isArray(manifeste) ? manifeste : []).flatMap((m) => m.RepoTags ?? []),
    ...(index?.manifests ?? []).map((m) => m.annotations?.['io.containerd.image.name']).filter(Boolean)];
  if (!Array.isArray(manifeste) || manifeste.length !== 1 || !noms.length || noms.some((n) => nomCourt(n) !== tag)) throw new Error(tr('runtime.built_image_refused_its_name_isnt_the'));
}
const depotConstruit = (site, service) => `hostrae-construit/${site}/${service}`;
async function construireDockerfile(t, racine, site, service, b, vars) {
  if (!C.dockerfile) throw new Error(tr('runtime.building_from_a_dockerfile_isnt_enabled_on'));
  const dans = (rel) => { const p = path.resolve(racine, rel || '.'); if (p !== racine && !p.startsWith(`${racine}/`)) throw new Error(tr('runtime.path_outside_the_site_x', rel)); return p; };
  const contexte = dans(b.context);
  const fichier = dans(b.dockerfile);
  if (!existsSync(fichier)) throw new Error(tr('runtime.dockerfile_not_found_x', b.dockerfile));
  const sortie = path.join(C.sites, site, '.construction');
  await rm(sortie, { recursive: true, force: true });
  await mkdir(sortie, { recursive: true });
  const tag = `${depotConstruit(site, service)}:${Number(t.donnees.deploiement_id)}`;
  const args = ['run', '--rm', '--name', `hostrae-construction-${site}`, '--runtime', C.constructionRuntime, '--cap-add', 'ALL',
    '-m', `${C.constructionMemoireMo}m`, '--memory-swap', `${C.constructionMemoireMo}m`, '--cpus', '1.5', '--pids-limit', '4096',
    '--label', `hostrae.construction=${site}`, '-e', 'BUILDKITD_FLAGS=--oci-worker-no-process-sandbox',
    '-v', `${await enveloppeRunc()}:/usr/local/bin/buildkit-runc:ro`,
    '-v', `${contexte}:/contexte:ro`, '-v', `${path.dirname(fichier)}:/dockerfile:ro`, '-v', `${sortie}:/sortie`,
    '--entrypoint', 'buildctl-daemonless.sh', C.buildkit,
    'build', '--frontend', 'dockerfile.v0', '--local', 'context=/contexte', '--local', 'dockerfile=/dockerfile',
    '--opt', `filename=${path.basename(fichier)}`, '--progress', 'plain'];
  for (const [k, v] of Object.entries(b.args ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(k)) throw new Error(tr('runtime.invalid_argument_x', k));
    args.push('--opt', `build-arg:${k}=${interpoler(v, vars).replace(/\$\$/g, '$')}`);
  }
  if (b.target) args.push('--opt', `target=${b.target}`);
  args.push('--output', `type=docker,name=${tag},dest=/sortie/image.tar`);
  await journal(t.id, tr('runtime.building_x_from_x_buildkit_in_gvisor', service, b.dockerfile));
  await docker(['rm', '-f', `hostrae-construction-${site}`]).catch(() => {});
  try {
    await dockerJournal(args, t.id, C.constructionMaxMs);
    const archive = path.join(sortie, 'image.tar');
    const infos = await lstat(archive).catch(() => null);
    const taille = infos?.isFile() ? infos.size : 0;
    if (!taille) throw new Error(tr('runtime.the_build_didnt_produce_an_image'));
    if (taille > C.imageMaxMo * 1024 * 1024) throw new Error(tr('runtime.image_too_large_x_mb_x_mb', Math.round(taille / 1048576), C.imageMaxMo));
    await controlerArchiveImage(archive, tag);
    await docker(['load', '-i', archive]);
  } finally {
    await docker(['rm', '-f', `hostrae-construction-${site}`]).catch(() => {});
    await rm(sortie, { recursive: true, force: true });
  }
  await journal(t.id, tr('runtime.image_x_built', tag));
  return tag;
}
// Images construites d'un site : seule celle de la version en ligne est gardée (une remise en ligne reconstruit).
async function nettoyerImagesConstruites(site, garder) {
  const prefixe = `hostrae-construit/${site}/`;
  const l = (await docker(['images', '--format', '{{.Repository}}:{{.Tag}}']).catch(() => '')).trim().split('\n')
    .filter((i) => i.startsWith(prefixe));
  for (const i of new Set(l)) if (!garder.includes(i)) await docker(['rmi', '-f', i]).catch(() => {});
}

// ---------- Renommer un site (livraison 015) ----------
const NOM_SITE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
async function renommerSite(t) {
  const { ancien, nouveau } = t.donnees;
  if (!NOM_SITE.test(ancien) || !NOM_SITE.test(nouveau)) throw new Error(tr('runtime.invalid_name'));
  await docker(['rm', '-f', nomConteneur(ancien)]).catch(() => {});
  await composeArreter(ancien, true);
  await nettoyerImagesConstruites(ancien, []);
  if (existsSync(path.join(C.sites, ancien))) {
    await rm(path.join(C.sites, nouveau), { recursive: true, force: true });
    await commande('mv', [path.join(C.sites, ancien), path.join(C.sites, nouveau)]);
  }
  // Volumes de données : copiés sous le nouveau nom, puis l'ancien est retiré.
  const vols = (await docker(['volume', 'ls', '-q', '--filter', `label=hostrae.site=${ancien}`]).catch(() => '')).trim().split('\n').filter(Boolean);
  for (const v of vols) {
    const prefixe = `hostrae-d-${ancien}-`;
    if (!v.startsWith(prefixe)) continue;
    const dossier = v.slice(prefixe.length);
    const nv = await volume(nouveau, t.donnees.espace_id, dossier);
    await docker(['run', '--rm', '--network', 'none', '--runtime', C.runtime, '-v', `${v}:/a:ro`, '-v', `${nv}:/b`, '--entrypoint', 'sh', C.outils, '-c', 'cp -a /a/. /b/']);
    await docker(['volume', 'rm', v]);
  }
  if (t.donnees.alias) await creerAlias(ancien, nouveau, t.donnees.domaine);
  return { message: tr('runtime.site_renamed_x_x', ancien, nouveau) };
}

// Ancienne adresse : un minuscule conteneur ne sert qu'à porter la redirection Traefik vers la nouvelle adresse.
const RESEAU_ALIAS = 'hostrae-alias';
async function creerAlias(ancien, nouveau, domaine) {
  try { await docker(['network', 'inspect', RESEAU_ALIAS]); } catch { await creerReseau(RESEAU_ALIAS, ['--internal', '--label', 'hostrae.alias=1']); }
  await docker(['network', 'connect', RESEAU_ALIAS, C.traefik]).catch((e) => { if (!/already exists|endpoint with name/i.test(e.message)) throw e; });
  const n = `alias-${ancien}`;
  await docker(['rm', '-f', `hostrae-alias-${ancien}`]).catch(() => {});
  await docker(['run', '-d', '--name', `hostrae-alias-${ancien}`, '--restart', 'unless-stopped', '--runtime', C.runtime, '--network', RESEAU_ALIAS,
    '-m', '16m', '--pids-limit', '8', '--security-opt', 'no-new-privileges', '--label', `hostrae.alias=${ancien}`,
    '--label', 'traefik.enable=true', '--label', `traefik.docker.network=${RESEAU_ALIAS}`,
    '--label', `traefik.http.routers.${n}.rule=Host(\`${ancien}.${domaine}\`)`, '--label', `traefik.http.routers.${n}.entrypoints=web`,
    '--label', `traefik.http.routers.${n}.middlewares=${n}`,
    '--label', `traefik.http.middlewares.${n}.redirectregex.regex=^https?://[^/]+(.*)$`,
    '--label', `traefik.http.middlewares.${n}.redirectregex.replacement=https://${nouveau}.${domaine}\${1}`,
    '--label', `traefik.http.services.${n}.loadbalancer.server.port=8080`,
    '--entrypoint', 'sleep', C.outils, '2147483647']);
}
async function retirerAlias(nom) {
  if (!NOM_SITE.test(nom)) throw new Error(tr('runtime.invalid_name'));
  await docker(['rm', '-f', `hostrae-alias-${nom}`]).catch(() => {});
  return { message: tr('runtime.old_address_x_released', nom) };
}

// ---------- Aperçu avant publication (livraison 028) ----------
// Lancé comme un site, sous le nom « preview-… » donné par Core, avec ses propres limites et une copie de la base du site.
const NOM_APERCU = /^preview-[a-z0-9]{14}$/;
const BASE_COPIEE_MAX = 500 * 1024 * 1024;
const baseCopiee = (nom) => `s_${nom.replace(/-/g, '_')}`; // même calcul dans Core
// Chaque requête est d'abord soumise à Core, qui vérifie la clé du lien ; les moteurs de recherche sont tenus à l'écart.
const etiquettesApercu = (routeur) => ['--label', `traefik.http.routers.${routeur}.middlewares=${routeur}-acces,${routeur}-robots`,
  '--label', `traefik.http.middlewares.${routeur}-acces.forwardauth.address=${C.coreVuDeTraefik}/api/preview/check`,
  '--label', `traefik.http.middlewares.${routeur}-robots.headers.customresponseheaders.X-Robots-Tag=noindex, nofollow`];
async function lancerApercu(t) {
  if (!NOM_APERCU.test(t.site)) throw new Error(tr('runtime.invalid_name'));
  t.donnees.apercu = true; t.donnees.deploiement_id = t.id;
  return deployer(t);
}
async function preparerSecretsApercu(t, sec) {
  sec.variables = { ...(sec.variables ?? {}), HOSTRAE_PREVIEW: '1' };
  if (!sec.bdd) return;
  const source = t.donnees.bdd; const copie = baseCopiee(t.site); verifierBase(source); await assurerBdd();
  const taille = Number((await sql(`SELECT COALESCE(SUM(data_length + index_length), 0) FROM information_schema.tables WHERE table_schema = '${source.nom}';`)).trim());
  if (taille > BASE_COPIEE_MAX) throw new Error(tr('preview.the_database_is_too_large_to_copy', 500));
  await journal(t.id, tr('preview.copying_the_database'));
  const mdp = randomBytes(24).toString('hex');
  await bddSupprimer({ nom: copie, utilisateur: copie });
  await sql(`CREATE DATABASE \`${copie}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER '${copie}'@'%' IDENTIFIED BY '${mdp}' WITH MAX_USER_CONNECTIONS 10;
GRANT ALL PRIVILEGES ON \`${copie}\`.* TO '${copie}'@'%';
FLUSH PRIVILEGES;`);
  await copierBase(source, copie, mdp);
  Object.assign(sec.variables, { DB_NAME: copie, DB_USER: copie, DB_PASSWORD: mdp, DATABASE_URL: `mysql://${copie}:${mdp}@bdd:3306/${copie}` });
}
// Écrite avec le compte de la copie, jamais en root : ce qu'un site a rangé dans sa base (déclencheur, vue, procédure) ne peut rien
// toucher d'autre. Leur auteur devient ce compte, et la base citée par son nom devient la copie.
async function copierBase(source, copie, mdp) {
  const lu = spawn('docker', ['exec', BDD, 'sh', '-c', 'MYSQL_PWD="$(cat /run/secrets/root)" exec mariadb-dump -uroot --single-transaction --quick --routines --triggers --events --hex-blob "$1"', 'sh', source.nom], { stdio: ['ignore', 'pipe', 'pipe'] });
  let erreurs = ''; lu.stderr.on('data', (x) => { erreurs = (erreurs + x).slice(-800); });
  const fin = new Promise((ok) => lu.on('close', ok));
  const minuteur = setTimeout(() => lu.kill('SIGKILL'), 300000);
  const env = await fichierEnv({ MYSQL_PWD: mdp });
  try {
    await vers([lu.stdout, remplacer([[`\`${source.nom}\`.`, `\`${copie}\`.`], [` ${source.nom}.`, ` ${copie}.`]]), sansAuteur()], ['exec', '-i', ...env.args, BDD, 'mariadb', '-u', copie, copie]);
    const code = await fin; if (code !== 0) throw new Error(erreurs.trim() || tr('runtime.code_x', code));
  } catch (e) { throw new Error(tr('preview.the_database_could_not_be_copied_x', e.message)); }
  finally { clearTimeout(minuteur); lu.kill(); await env.effacer().catch(() => {}); }
}
// Remplace des textes dans un flux, même coupés entre deux morceaux.
function remplacer(paires) {
  const garde = Math.max(...paires.map(([a]) => a.length)) - 1; let reste = '';
  const changer = (x) => paires.reduce((r, [a, b]) => r.replaceAll(a, b), x);
  return new Transform({
    transform(x, _e, suite) { const s = changer(reste + x.toString('latin1')); reste = s.slice(-garde); suite(null, Buffer.from(s.slice(0, -garde), 'latin1')); },
    flush(suite) { suite(null, Buffer.from(changer(reste), 'latin1')); }
  });
}
async function retirerApercu(t) {
  if (!NOM_APERCU.test(t.site)) throw new Error(tr('runtime.invalid_name'));
  const espace = Number(t.donnees.espace_id) || Number((await docker(['inspect', '-f', '{{index .Config.Labels "hostrae.espace"}}', nomConteneur(t.site)]).catch(() => '')).trim());
  const enTrop = (await docker(['ps', '-aq', '--filter', `label=hostrae.site=${t.site}`]).catch(() => '')).trim().split('\n').filter(Boolean);
  if (enTrop.length) await docker(['rm', '-f', ...enTrop]).catch(() => {});
  await supprimer({ ...t, donnees: { ...t.donnees, espace_id: espace } });
  return { message: tr('preview.removed') };
}

async function supprimer(t) {
  await docker(['rm', '-f', nomConteneur(t.site)]).catch(() => {});
  await composeArreter(t.site, true);
  await nettoyerImagesConstruites(t.site, []);
  if (t.donnees.alias) await retirerAlias(t.donnees.alias).catch(() => {});
  const constructions = (await docker(['ps', '-aq', '--filter', `label=hostrae.construction=${t.site}`]).catch(() => '')).trim();
  if (constructions) await docker(['rm', '-f', ...constructions.split('\n')]).catch(() => {});
  await rm(path.join(C.sites, t.site), { recursive: true, force: true });
  if (t.donnees.bdd) await bddSupprimer(t.donnees.bdd);
  const volumes = (await docker(['volume', 'ls', '-q', '--filter', `label=hostrae.site=${t.site}`]).catch(() => '')).trim();
  if (volumes) await docker(['volume', 'rm', '-f', ...volumes.split('\n')]).catch(() => {});
  const espace = Number(t.donnees.espace_id);
  const restants = (await docker(['ps', '-aq', '--filter', `label=hostrae.espace=${espace}`])).trim();
  if (!restants) {
    for (const r of [nomReseau(espace), `hostrae-esp-${Number(espace)}`]) await retirerReseau(r);
    await retirerLimites(espace);
  }
  return { message: tr('runtime.site_deleted_from_runtime') };
}

// Export : tar.gz du volume, lu par un conteneur jetable sans réseau, envoyé à Core au fil de l'eau.
async function donneesExport(t) {
  const d = t.donnees;
  if (!NOM_DOSSIER.test(d.dossier) || d.volume !== `hostrae-d-${t.site}-${d.dossier}`) throw new Error(tr('runtime.invalid_folder'));
  const v = await volume(t.site, d.espace_id, d.dossier);
  const p = spawn('docker', ['run', '--rm', '--network', 'none', '--runtime', C.runtime, '-v', `${v}:/d:ro`, '--entrypoint', 'tar', C.outils, '-czf', '-', '-C', '/d', '.'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let erreurs = '';
  p.stderr.on('data', (x) => { erreurs = (erreurs + x).slice(-2000); });
  const fin = new Promise((ok) => p.on('close', ok));
  const r = await fetch(`${C.core}/api/agent/tasks/${t.id}/file`, {
    method: 'PUT', headers: { Authorization: `Bearer ${C.jeton}`, 'Content-Type': 'application/gzip' },
    body: Readable.toWeb(p.stdout), duplex: 'half', signal: AbortSignal.timeout(3600000)
  });
  const code = await fin;
  if (code !== 0) throw new Error(tr('runtime.export_failed_x', erreurs.trim() || tr('runtime.code_x', code)));
  if (!r.ok) throw new Error(r.status === 413 ? tr('runtime.export_too_large_for_the_sites_disk') : tr('runtime.core_refused_the_export_x', r.status));
  const { octets } = await r.json();
  return { message: tr('runtime.export_ready_x_bytes', octets) };
}

// Fichiers que l'image contient à l'emplacement d'un dossier de configuration (livraison 019). L'image n'est jamais lancée :
// conteneur créé puis supprimé, copie limitée à 50 Mo, tri (ni lien ni fichier spécial) dans un conteneur isolé sans réseau.
async function originaux(t) {
  const d = t.donnees; const MAX = 50 * 1024 * 1024;
  if (typeof d.image !== 'string' || !d.image || d.image.startsWith('-')) throw new Error(tr('runtime.invalid_image'));
  if (!CHEMIN_DOSSIER.test(d.chemin) || d.chemin.split('/').includes('..')) throw new Error(tr('runtime.invalid_path'));
  await tirer(d.image);
  const id = (await docker(['create', '--network', 'none', d.image, 'true'])).trim();
  const temp = await mkdtemp(path.join(os.tmpdir(), 'hostrae-ori-'));
  try {
    const brut = path.join(temp, 'brut.tar'); const net = path.join(temp, 'net.tar.gz');
    const cp = spawn('docker', ['cp', '-L', `${id}:${d.chemin}`, '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; let recu = 0; cp.stderr.on('data', (x) => { err = (err + x).slice(-1000); });
    const fin = new Promise((ok) => cp.on('close', ok));
    const limite = new Transform({ transform(m, _e, suite) { recu += m.length; if (recu > MAX) suite(new Error(tr('runtime.this_folder_of_the_image_is_too'))); else suite(null, m); } });
    try { await pipeline(cp.stdout, limite, createWriteStream(brut)); } catch (e) { cp.kill('SIGKILL'); throw e; }
    if (await fin !== 0) throw new Error(/could not find|no such/i.test(err) ? tr('runtime.the_image_doesnt_contain_x_add_your', d.chemin) : tr('runtime.copy_failed_x', err.trim()));
    const tri = spawn('docker', ['run', '--rm', '-i', '--network', 'none', '--runtime', C.runtime, '--memory', '256m', '--entrypoint', 'sh', C.outils, '-c',
      'mkdir /tri && cd /tri && tar -xf - 2>/dev/null; set -- /tri/*; [ -d "$1" ] || exit 9; cd "$1" && find . ! -type f ! -type d -exec rm -f {} + && tar -czf - .'], { stdio: ['pipe', 'pipe', 'pipe'] });
    err = ''; tri.stderr.on('data', (x) => { err = (err + x).slice(-1000); });
    const finTri = new Promise((ok) => tri.on('close', ok));
    await Promise.all([pipeline(createReadStream(brut), tri.stdin).catch(() => {}), pipeline(tri.stdout, createWriteStream(net))]);
    const code = await finTri;
    if (code === 9) throw new Error(tr('runtime.x_isnt_a_folder_in_the_image', d.chemin));
    if (code !== 0) throw new Error(tr('runtime.copy_failed_x', err.trim() || tr('runtime.code_x', code)));
    const r = await fetch(`${C.core}/api/agent/tasks/${t.id}/originals`, {
      method: 'PUT', headers: { Authorization: `Bearer ${C.jeton}`, 'Content-Type': 'application/gzip' },
      body: Readable.toWeb(createReadStream(net)), duplex: 'half', signal: AbortSignal.timeout(300000) });
    const rep = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(rep.erreur ?? tr('runtime.core_refused_the_copy_x', r.status));
    return { message: tr('runtime.x_file_x_from_the_image_copied', rep.fichiers, rep.fichiers > 1 ? 's' : '', rep.fichiers > 1 ? 's' : '') };
  } finally { await docker(['rm', '-f', id]).catch(() => {}); await rm(temp, { recursive: true, force: true }); }
}

// Import : le contenu du volume est REMPLACÉ par l'archive (site arrêté pendant l'opération, puis relancé).
async function donneesImport(t) {
  const d = t.donnees;
  if (!NOM_DOSSIER.test(d.dossier) || d.volume !== `hostrae-d-${t.site}-${d.dossier}`) throw new Error(tr('runtime.invalid_folder'));
  const v = await volume(t.site, d.espace_id, d.dossier);
  const conteneur = `hostrae-site-${t.site}`;
  const compose = await conteneursCompose(t.site);
  const enMarche = compose.length ? (await composeArreter(t.site, false)) : (await docker(['inspect', '-f', '{{.State.Running}}', conteneur]).catch(() => '')).trim() === 'true';
  if (enMarche && !compose.length) await docker(['stop', '-t', '10', conteneur]);
  try {
    const r = await core('GET', `/api/agent/tasks/${t.id}/file`, undefined, 3600000);
    await new Promise((ok, ko) => {
      const p = spawn('docker', ['run', '--rm', '-i', '--network', 'none', '--runtime', C.runtime, '-v', `${v}:/d`, '--entrypoint', 'sh', C.outils, '-c',
        // Dépliée à côté d'abord : une archive abîmée ne détruit pas le contenu actuel.
        `p=$(stat -c %u:%g /d); n=/d/.hostrae-import; rm -rf $n; mkdir $n && tar -xzf - -C $n ${d.sans_droits ? '&& chown -R $p $n ' : ''}|| { rm -rf $n; exit 1; }
${d.ajouter ? '' : 'find /d -mindepth 1 -maxdepth 1 ! -name .hostrae-import -exec rm -rf {} + && '}cd $n && find . -mindepth 1 -maxdepth 1 -exec ${d.ajouter ? 'cp -a' : 'mv'} {} /d/ \\; && cd / && rm -rf $n`], { stdio: ['pipe', 'ignore', 'pipe'] });
      let erreurs = '';
      p.stderr.on('data', (x) => { erreurs = (erreurs + x).slice(-2000); });
      p.on('close', (c) => (c === 0 ? ok() : ko(new Error(tr('runtime.import_failed_x', erreurs.trim() || tr('runtime.code_x', c))))));
      Readable.fromWeb(r.body).on('error', ko).pipe(p.stdin);
    });
  } finally {
    if (enMarche) await docker(['start', ...(compose.length ? compose : [conteneur])]).catch(() => {});
  }
  return { message: tr('runtime.data_imported') };
}

// ---------- Sauvegardes (livraison 018) ----------
async function envoyerPiece(t, piece, corps) {
  const r = await fetch(`${C.core}/api/agent/tasks/${t.id}/backup/${piece}`, { method: 'PUT', headers: { Authorization: `Bearer ${C.jeton}`, 'Content-Type': 'application/gzip' },
    body: Readable.toWeb(corps), duplex: 'half', signal: AbortSignal.timeout(3600000) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erreur ?? tr('runtime.core_refused_the_backup_x', r.status));
  return (await r.json()).octets;
}
async function conteneursDuSite(site, etat) {
  const ids = await conteneursCompose(site);
  const tous = ids.length ? ids : [nomConteneur(site)];
  const actifs = [];
  for (const id of tous) if ((await docker(['inspect', '-f', '{{.State.Status}}', id]).catch(() => '')).trim() === etat) actifs.push(id);
  return actifs;
}
async function reprendre(ids) {
  for (const id of ids) {
    for (let i = 0; i < 5; i++) {
      if ((await docker(['inspect', '-f', '{{.State.Paused}}', id]).catch(() => 'false')).trim() !== 'true') break;
      try { await docker(['unpause', id]); break; } catch (e) { log(`Resuming ${id}:`, e.message); await dormir(1000); }
    }
  }
}
// Au démarrage de l'agent : un site laissé en pause par une sauvegarde interrompue repart.
async function reprendreTout() {
  for (const e of ['hostrae.site', 'hostrae.compose']) {
    const ids = (await docker(['ps', '-q', '--filter', 'status=paused', '--filter', `label=${e}`]).catch(() => '')).trim().split('\n').filter(Boolean);
    if (ids.length) { log(`${ids.length} paused container(s) resumed`); await reprendre(ids); }
  }
}
function exportSql(t, nom) {
  const p = spawn('docker', ['exec', BDD, 'sh', '-c', 'MYSQL_PWD="$(cat /run/secrets/root)" exec mariadb-dump -uroot --single-transaction --quick --routines --triggers --events --hex-blob "$1"', 'sh', nom], { stdio: ['ignore', 'pipe', 'pipe'] });
  let erreurs = ''; let octets = 0;
  p.stderr.on('data', (x) => { erreurs = (erreurs + x).slice(-1500); });
  p.stdout.on('data', (x) => { octets += x.length; });
  const fin = new Promise((ok) => p.on('close', ok));
  const gz = createGzip({ level: 6 });
  p.stdout.pipe(gz);
  return (async () => {
    await envoyerPiece(t, 'bdd.sql.gz', gz);
    const code = await fin;
    if (code !== 0) throw new Error(tr('runtime.database_export_failed_x', erreurs.trim() || tr('runtime.code_x', code)));
    return octets;
  })();
}

// Port d'une image quand il n'est pas indiqué : celui que déclare l'image (EXPOSE) ; s'il y en a plusieurs, le plus courant du Web.
async function portImage(image) {
  const j = JSON.parse((await docker(['image', 'inspect', '-f', '{{json .Config.ExposedPorts}}', image])).trim() || 'null') ?? {};
  const ports = Object.keys(j).filter((x) => !x.endsWith('/udp')).map((x) => parseInt(x, 10)).filter((x) => x > 0 && x < 65536).sort((a, b) => a - b);
  if (!ports.length) throw new Error(tr('runtime.this_image_doesnt_declare_a_port_enter'));
  return [80, 8080, 3000, 8000].find((x) => ports.includes(x)) ?? ports.find((x) => x !== 443) ?? ports[0];
}

async function sauvegarder(t) {
  const d = t.donnees; const mesures = { coherente: true, pause_ms: 0, volumes: {}, bdd: null };
  if (d.base) { verifierBase(d.base); await assurerBdd(); mesures.bdd = await exportSql(t, d.base.nom); }
  const volumes = (d.volumes ?? []).filter((v) => { if (!NOM_DOSSIER.test(v)) throw new Error(tr('runtime.invalid_volume_x', v)); return true; });
  if (volumes.length) {
    const temp = path.join(C.sites, '.sauvegardes', String(Number(t.id)));
    const copieur = `hostrae-sauvegarde-${Number(t.id)}`;
    const nettoyer = async () => { await docker(['rm', '-f', copieur]).catch(() => {}); await rm(temp, { recursive: true, force: true }); };
    await nettoyer();
    await mkdir(temp, { recursive: true, mode: 0o700 });
    let enPause = [];
    try {
      const montages = [];
      for (const v of volumes) montages.push('-v', `${await volume(t.site, d.espace_id, v)}:/a/${v}:ro`);
      // Le conteneur de copie est prêt avant la pause : elle ne dure que le temps de la copie.
      await docker(['run', '-d', '--name', copieur, '--network', 'none', '--runtime', C.runtime, ...montages, '-v', `${temp}:/b`, '--entrypoint', 'sleep', C.outils, '7200']);
      const besoin = Number((await docker(['exec', copieur, 'du', '-sk', '/a'], { timeout: 600000 })).trim().split(/\s+/)[0]) * 1024;
      const f = await statfs(temp);
      if (f.bavail * f.bsize < besoin + 512 * 1048576) throw new Error(tr('runtime.not_enough_room_left_on_runtime_to'));
      const actifs = await conteneursDuSite(t.site, 'running');
      const debut = Date.now(); let minuteur = null; let fini = null;
      const relancer = async () => { if (!enPause.length) return; const ids = enPause; await reprendre(ids); enPause = []; fini = Date.now(); };
      if (actifs.length) {
        enPause = actifs;
        try { await docker(['pause', ...actifs]); }
        catch (e) { log('Cannot pause:', e.message); await reprendre(actifs); enPause = []; mesures.coherente = false; }
        if (enPause.length) minuteur = setTimeout(() => { mesures.coherente = false; relancer().catch((e) => log('Resuming:', e.message)); }, C.pauseMaxMs);
      }
      try {
        for (const v of volumes) {
          try { await docker(['exec', copieur, 'tar', '-cf', `/b/${v}.tar`, '-C', `/a/${v}`, '.'], { timeout: 3000000 }); }
          catch (e) { if (mesures.coherente) throw e; log(`Copying ${v}:`, e.message); } // fichiers modifiés pendant la copie
        }
      } finally { clearTimeout(minuteur); await relancer(); }
      if (actifs.length && fini) mesures.pause_ms = fini - debut;
      for (const v of volumes) {
        const tar = path.join(temp, `${v}.tar`);
        mesures.volumes[v] = (await stat(tar)).size;
        await envoyerPiece(t, `volume-${v}.tar.gz`, createReadStream(tar).on('error', () => {}).pipe(createGzip({ level: 6 })));
        await rm(tar, { force: true });
      }
    } finally { await reprendre(enPause); await nettoyer(); }
  }
  return { message: tr('runtime.backup_sent_x', mesures.pause_ms ? tr('runtime.x_ms_pause', mesures.pause_ms) : ''), sortie: JSON.stringify(mesures) };
}

// Vues, déclencheurs et routines : l'auteur (DEFINER) enregistré est retiré, ils appartiennent alors au compte du site qui importe.
// Seules les lignes de structure sont touchées : dans un export, les données n'ont jamais de retour à la ligne brut.
function sansAuteur() {
  let reste = '';
  const ligne = (l) => (/^(\/\*!\d+ |CREATE )/.test(l) ? l.replace(/ ?DEFINER=`[^`]*`@`[^`]*`/, '') : l);
  return new Transform({
    transform(m, _e, suite) { const l = (reste + m.toString('latin1')).split('\n'); reste = l.pop(); suite(null, l.length ? Buffer.from(`${l.map(ligne).join('\n')}\n`, 'latin1') : undefined); },
    flush(suite) { suite(null, Buffer.from(ligne(reste), 'latin1')); }
  });
}

// Envoie un flux dans une commande docker, et rapporte ce qu'elle a répondu en cas d'échec.
async function vers(flux, args) {
  const p = spawn('docker', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let erreurs = ''; p.stderr.on('data', (x) => { erreurs = (erreurs + x).slice(-1500); });
  const fin = new Promise((ok) => p.on('close', ok));
  const envoi = await pipeline(...flux, p.stdin).then(() => null, (e) => e);
  const code = await fin;
  if (code !== 0 || envoi) throw new Error(erreurs.trim() || envoi?.message || tr('runtime.code_x', code));
}

// Restaurer : données remplacées, site arrêté pendant l'opération ; Core relance ensuite la version sauvegardée.
async function restaurer(t) {
  const d = t.donnees;
  const lire = async (piece) => Readable.fromWeb((await core('GET', `/api/agent/tasks/${t.id}/backup/${piece}`, undefined, 3600000)).body);
  const ids = await conteneursDuSite(t.site, 'running');
  if (ids.length) await docker(['stop', '-t', '10', ...ids]);
  try {
    for (const v of d.volumes ?? []) {
      if (!NOM_DOSSIER.test(v)) throw new Error(tr('runtime.invalid_volume_x', v));
      const nom = await volume(t.site, d.espace_id, v);
      // L'archive est d'abord dépliée à côté, puis mise en place : une archive abîmée ne détruit pas les données actuelles.
      await vers([await lire(`volume-${v}.tar.gz`)], ['run', '--rm', '-i', '--network', 'none', '--runtime', C.runtime, '-v', `${nom}:/d`, '--entrypoint', 'sh', C.outils, '-c',
        'n=/d/.hostrae-restauration; rm -rf $n && mkdir $n && tar -xzf - -C $n && find /d -mindepth 1 -maxdepth 1 ! -name .hostrae-restauration -exec rm -rf {} + && chown $(stat -c %u:%g $n) /d && chmod $(stat -c %a $n) /d && find $n -mindepth 1 -maxdepth 1 -exec mv {} /d/ \\; && rmdir $n'])
        .catch((e) => { throw new Error(tr('runtime.volume_x_unreadable_archive_or_not_enough', v, e.message.split('\n')[0])); });
    }
    if (d.base) {
      verifierBase(d.base); await assurerBdd();
      const flux = await lire('bdd.sql.gz');
      const { mot_de_passe: mdp } = await secrets(t);
      const env = await fichierEnv({ MYSQL_PWD: mdp });
      try {
        await sql(`DROP DATABASE IF EXISTS \`${d.base.nom}\`;\nCREATE DATABASE \`${d.base.nom}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`, 120000);
        // Importée avec le compte du site, pas en root : elle ne peut rien toucher d'autre que sa base.
        await vers([flux, createGunzip(), sansAuteur()], ['exec', '-i', ...env.args, BDD, 'mariadb', '-u', d.base.utilisateur, d.base.nom]).catch((e) => { throw new Error(tr('runtime.database_x', e.message)); });
      } finally { await env.effacer().catch(() => {}); }
    }
  } finally {
    if (ids.length) await docker(['start', ...ids]).catch((e) => log('Restart after restore:', e.message));
  }
  return { message: tr('runtime.data_restored') };
}

// Le disque de Runtime ne doit jamais se remplir : une base qui n'arrive plus à écrire peut s'abîmer.
async function verifierDisque() {
  const f = await statfs(C.sites);
  if (f.bavail * f.bsize < 1024 ** 3) throw new Error(tr('runtime.the_servers_disk_is_almost_full_less'));
}

async function executer(t) {
  if (t.donnees?.limites) t.donnees.limites = limitesReelles(t.donnees.limites);
  if (['deployer', 'donnees_import', 'apercu'].includes(t.type)) await verifierDisque();
  if (!NOM.test(t.site)) throw new Error(tr('runtime.invalid_site_name'));
  switch (t.type) {
    case 'deployer': return deployer(t);
    case 'arreter':
      if (!(await composeArreter(t.site, false))) await docker(['stop', '-t', '5', nomConteneur(t.site)]);
      return { message: tr('site.site_stopped') };
    case 'demarrer': {
      const ids = await conteneursCompose(t.site);
      await docker(['start', ...(ids.length ? ids : [nomConteneur(t.site)])]);
      return { message: tr('site.site_started') };
    }
    case 'sauvegarder': return sauvegarder(t);
    case 'restaurer': return restaurer(t);
    case 'limites':
      return { message: (await poserLimites(t.donnees.espace_id, t.donnees.limites)) ? tr('runtime.space_limits_applied') : tr('runtime.shared_limit_unavailable_on_this_machine') };
    case 'renommer': return renommerSite(t);
    case 'alias_retirer': return retirerAlias(t.donnees.nom);
    case 'supprimer': return supprimer(t);
    case 'apercu': return lancerApercu(t);
    case 'apercu_retirer': return retirerApercu(t);
    case 'bdd_creer': return bddCreer(t);
    case 'originaux': return originaux(t);
    case 'donnees_export': return donneesExport(t);
    case 'donnees_import': return donneesImport(t);
    case 'donnees_supprimer':
      if (!NOM_DOSSIER.test(t.donnees.dossier)) throw new Error(tr('runtime.invalid_folder'));
      try { await docker(['volume', 'rm', `hostrae-d-${t.site}-${t.donnees.dossier}`]); }
      catch (e) {
        if (/no such volume/i.test(e.message)) return { message: tr('runtime.data_folder_already_gone') };
        if (/in use/i.test(e.message)) return { message: tr('runtime.data_folder_used_by_the_online_site') };
        throw e;
      }
      return { message: tr('runtime.data_folder_deleted') };
    case 'bdd_mdp': return bddMotDePasse(t);
    case 'bdd_supprimer': await bddSupprimer(t.donnees.base); return { message: tr('database.database_deleted') };
    case 'journaux': {
      const ids = await conteneursCompose(t.site);
      if (!ids.length) return { message: tr('ui.logs'), sortie: await docker(['logs', '--tail', '200', '--timestamps', nomConteneur(t.site)]) };
      const parties = [];
      for (const id of ids) {
        const service = (await docker(['inspect', '-f', '{{index .Config.Labels "com.docker.compose.service"}}', id]).catch(() => id)).trim();
        parties.push(`===== ${service} =====\n${await docker(['logs', '--tail', '120', '--timestamps', id]).catch((e) => e.message)}`);
      }
      return { message: tr('ui.logs'), sortie: parties.join('\n') };
    }
    default: throw new Error(tr('runtime.unknown_task_x', t.type));
  }
}

// Chaque site répond-il sur son port ? Simple ouverture de connexion depuis Traefik (le chemin des visiteurs), sans requête
// HTTP : rien n'apparaît dans les journaux du site. Sans résultat fiable, le site est absent de la réponse.
// Deux versions de nc existent : avec « -z » (connexion seule), ou sans. Sans, une connexion restée ouverte (coupée après
// 5 s) compte comme une réponse. Pas de « timeout » : dans ce conteneur, chaque appel laisserait un processus mort.
const ESSAI_PORTS = `command -v nc >/dev/null || exit 0
if nc -z -w 1 127.0.0.1 1 2>&1 </dev/null | grep -qiE 'usage|option'; then z=; else z=-z; fi
for x; do (
  if [ -n "$z" ]; then nc -z -w 3 "\${x%:*}" "\${x#*:}" </dev/null >/dev/null 2>&1; c=$?
  else
    nc -w 3 "\${x%:*}" "\${x#*:}" </dev/null >/dev/null 2>&1 & p=$!; i=0
    while [ $i -lt 5 ] && kill -0 $p 2>/dev/null; do sleep 1; i=$((i+1)); done
    if kill $p 2>/dev/null; then c=0; else c=; fi; wait $p 2>/dev/null; c=\${c:-$?}
  fi
  echo "$x $c"
) & done; wait`;
async function essayerPorts(noms) {
  const r = new Map();
  if (!noms.length) return r;
  const infos = JSON.parse(await docker(['inspect', ...noms.map(nomConteneur)]));
  const cibles = [];
  for (const c of infos) {
    const nom = c.Config.Labels['hostrae.site']; const port = Number(c.Config.Labels[`traefik.http.services.site-${nom}.loadbalancer.server.port`]);
    const ip = c.NetworkSettings.Networks[c.Config.Labels['traefik.docker.network']]?.IPAddress;
    if (port > 0 && /^[\d.]+$/.test(ip ?? '')) cibles.push([nom, `${ip}:${port}`]);
  }
  for (let i = 0; i < cibles.length; i += 20) { // par vingt, en parallèle
    const lot = cibles.slice(i, i + 20);
    const sortie = await docker(['exec', C.traefik, 'sh', '-c',
ESSAI_PORTS, 'sh', ...lot.map(([, x]) => x)], { timeout: 20000 });
    const codes = new Map(sortie.trim().split('\n').map((l) => l.split(' ')));
    for (const [nom, x] of lot) if (codes.has(x)) r.set(nom, codes.get(x) === '0');
  }
  return r;
}

// ---------- Limite de requêtes par visiteur (livraison 022) ----------
// Traefik relit tout seul le fichier écrit ici (agent/hostrae-limites l'a réglé pour cela). Chaque site en marche y reçoit une route
// prioritaire qui passe par sa limite puis par le service déjà déclaré par son conteneur : rien à republier. L'adresse du visiteur
// est la dernière de X-Forwarded-For, celle qu'a vue le reverse proxy : ce que le visiteur ajoute lui-même est ignoré.
let traefikVu = null; let limitesEcrites = null; let refusDepuis = new Date().toISOString();
async function lireTraefik() {
  const [c] = JSON.parse(await docker(['inspect', C.traefik]));
  const actif = (c.Config.Cmd ?? []).some((x) => /^--providers\.file\.directory=/i.test(x)) && (c.Mounts ?? []).some((m) => m.Source === C.dossierTraefik);
  // Traefik recréé : Docker ne le rebranche pas sur les réseaux des sites.
  if (c.Id !== traefikVu) {
    const reseaux = new Set((await docker(['ps', '--filter', 'label=traefik.enable=true', '--format', '{{.Label "traefik.docker.network"}}'])).split('\n').filter((x) => /^hostrae-/.test(x)));
    for (const r of reseaux) if (!c.NetworkSettings.Networks[r]) await docker(['network', 'connect', r, C.traefik]).catch((e) => { if (!/already exists|endpoint with name/i.test(e.message)) log(`Traefik on ${r}:`, e.message); });
    traefikVu = c.Id;
  }
  return { actif, fichier: (c.Config.Cmd ?? []).some((x) => /^--accesslog\.filepath=/i.test(x)) && (c.Mounts ?? []).some((m) => m.Source === C.journalTraefik) };
}
// Noms de domaine des utilisateurs (030) : même route que l'adresse du site. Avec une adresse principale, les autres y renvoient.
const NOM_DOMAINE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
async function ecrireLimites({ domaine, limites, domaines = {} }, enMarche) {
  if (!domaine || !/^[a-z0-9.-]+$/i.test(domaine) || !limites || !existsSync(C.dossierTraefik)) return;
  const routers = {}; const middlewares = {};
  for (const nom of enMarche.filter((x) => NOM_SITE.test(x)).sort()) {
    const n = Math.floor(Number(limites[nom])); const propre = `${nom}.${domaine}`;
    const ajoutes = (Array.isArray(domaines[nom]?.noms) ? domaines[nom].noms : []).filter((x) => NOM_DOMAINE.test(x) && x !== domaine && !x.endsWith(`.${domaine}`));
    if (!(n > 0) && !ajoutes.length) continue;
    const principal = ajoutes.includes(domaines[nom]?.principal) ? domaines[nom].principal : null; const tous = [propre, ...ajoutes]; const regle = (l) => l.map((x) => `Host(\`${x}\`)`).join(' || ');
    const cle = n > 0 ? `limite-${nom}` : `domaine-${nom}`;
    routers[cle] = { rule: regle(principal ? [principal] : tous), entryPoints: ['web'], priority: 100000, ...(n > 0 ? { middlewares: [cle] } : {}), service: `site-${nom}@docker` };
    if (principal) {
      routers[`renvoi-${nom}`] = { rule: regle(tous.filter((x) => x !== principal)), entryPoints: ['web'], priority: 100001, middlewares: [`renvoi-${nom}`], service: `site-${nom}@docker` };
      middlewares[`renvoi-${nom}`] = { redirectRegex: { regex: '^https?://[^/]+(.*)', replacement: `https://${principal}\${1}`, permanent: false } };
    }
    if (n > 0) middlewares[cle] = { rateLimit: { average: n, burst: n * 4, sourceCriterion: { ipStrategy: { depth: 1 } } } };
  }
  const texte = `${JSON.stringify(Object.keys(routers).length ? { http: { routers, ...(Object.keys(middlewares).length ? { middlewares } : {}) } } : {}, null, 1)}\n`; // du JSON est aussi du YAML
  if (texte === limitesEcrites) return;
  const f = path.join(C.dossierTraefik, 'limites.yml');
  await writeFile(`${f}.tmp`, texte, { mode: 0o644 }); await rename(`${f}.tmp`, f);
  limitesEcrites = texte;
}
// Requêtes reçues depuis la dernière lecture (livraison 024) : visites, et refus de la limite. Le journal de Traefik est mis de côté,
// Traefik en rouvre un neuf (signal USR1), puis l'ancien est effacé : les adresses des visiteurs ne restent pas sur le disque.
// Avant la 024 (hostrae-limites pas encore relancé) : refus seulement, lus dans la sortie de Traefik.
async function lireJournal(fichier) {
  if (!fichier) {
    const fin = new Date().toISOString();
    const texte = await docker(['logs', '--since', refusDepuis, '--until', fin, C.traefik], { timeout: 20000 });
    refusDepuis = fin; return texte.split('\n');
  }
  const f = path.join(C.journalTraefik, 'acces.log'); const lu = path.join(C.journalTraefik, 'lu.log');
  if (!existsSync(lu)) { // sinon : reste d'une lecture interrompue, à finir d'abord
    if (!existsSync(f) || (await stat(f)).size === 0) return [];
    await rename(f, lu);
    // Par « exec », jamais « docker kill » : Docker croirait à un arrêt voulu et ne relancerait plus Traefik au démarrage de la machine (030.3).
    await docker(['exec', C.traefik, 'kill', '-USR1', '1']); await new Promise((ok) => setTimeout(ok, 500));
  }
  return lu;
}
const ROBOTS = /bot|crawl|spider|slurp|preview|headless|monitor|scan|lighthouse|python|curl|wget/i;
const visiteurs = new Map(); const sel = randomBytes(16); // empreinte du visiteur → dernière page ; en mémoire seulement, 30 minutes
const refusEnAttente = new Map(); const visitesEnAttente = new Map();
async function compterRequetes(fichier) {
  const source = await lireJournal(fichier); const maintenant = Date.now();
  const lignes = typeof source === 'string' ? createInterface({ input: createReadStream(source), crlfDelay: Infinity }) : source;
  for await (const l of lignes) {
    if (!l.includes('"RouterName"')) continue;
    let x; try { x = JSON.parse(l); } catch { continue; }
    const nom = /^(?:(?:limite|domaine)-(.+)@file|site-(.+)@docker)$/.exec(x.RouterName)?.slice(1).find(Boolean);
    if (!nom || !NOM_SITE.test(nom)) continue;
    const adresse = String(x.ClientHost ?? '').split(',').pop().trim();
    const statut = Number(x.DownstreamStatus ?? 429);
    // OriginStatus à 0 : le site n'a pas été sollicité (un 429 venu du site lui-même n'est pas un refus).
    if (statut === 429 && x.RouterName.startsWith('limite-') && Number(x.OriginStatus ?? 0) === 0) {
      const s = refusEnAttente.get(nom) ?? { nombre: 0, adresses: new Map() }; refusEnAttente.set(nom, s); s.nombre++;
      if (/^[0-9a-fA-F:.]{3,45}$/.test(adresse) && (s.adresses.has(adresse) || s.adresses.size < 20000)) s.adresses.set(adresse, (s.adresses.get(adresse) ?? 0) + 1);
      continue;
    }
    // Une page ouverte par un navigateur : Sec-Fetch-Dest vaut « document » (ni image, ni script, ni la plupart des robots).
    const ua = String(x['request_User-Agent'] ?? '');
    if (x.RequestMethod !== 'GET' || x['request_Sec-Fetch-Dest'] !== 'document' || /prefetch/i.test(String(x['request_Sec-Purpose'] ?? '')) || !(statut === 304 || (statut >= 200 && statut < 300)) || !ua || ROBOTS.test(ua)) continue;
    const cle = createHash('sha256').update(sel).update(`${nom}|${adresse}|${ua}`).digest('base64');
    const t = Date.parse(x.StartUTC ?? x.time) || maintenant; const avant = visiteurs.get(cle);
    if (avant === undefined || t - avant > 30 * 60000) visitesEnAttente.set(nom, (visitesEnAttente.get(nom) ?? 0) + 1);
    visiteurs.set(cle, Math.max(t, avant ?? 0));
  }
  if (typeof source === 'string') await rm(source, { force: true });
  for (const [k, t] of visiteurs) if (maintenant - t > 31 * 60000) visiteurs.delete(k);
}

async function envoyerEtat() {
  const sortie = await docker(['ps', '-a', '--filter', 'label=hostrae.site', '--format', '{{.Label "hostrae.site"}}|{{.State}}|{{.Status}}|{{.Names}}']);
  const sites = sortie.split('\n').filter(Boolean).map((l) => l.split('|'))
    .filter(([nom, , , conteneur]) => conteneur === nomConteneur(nom))
    .map(([nom, etat, detail]) => ({ nom, enMarche: etat === 'running', detail: detail.slice(0, 255) }));
  const reponses = await essayerPorts(sites.filter((s) => s.enMarche).map((s) => s.nom)).catch((e) => { log('Checking ports:', e.message); return new Map(); });
  for (const s of sites) if (reponses.has(s.nom)) s.repond = reponses.get(s.nom);
  let protection = false; let comptage = false;
  try { const t = await lireTraefik(); protection = t.actif; comptage = t.actif && t.fichier; if (protection) await compterRequetes(t.fichier); } catch (e) { log('Limits and visits:', e.message); }
  const refus = [...refusEnAttente].slice(0, 1000).map(([nom, s]) => { const [a] = [...s.adresses].sort((x, y) => y[1] - x[1]); return { nom, nombre: s.nombre, ...(a ? { adresse: a[0], adresse_nombre: a[1] } : {}) }; });
  const visites = [...visitesEnAttente].slice(0, 1000).map(([nom, nombre]) => ({ nom, nombre }));
  const r = await core('POST', '/api/agent/status', { sites, protection, comptage, domaines: true, refus, visites, reglages: { dockerfile: C.dockerfile, dns: C.dns } });
  // Réglés dans l'interface (026) : l'emportent sur agent.env. Les DNS valent pour les sites mis en ligne ensuite.
  if (typeof r?.reglages?.dockerfile === 'boolean') C.dockerfile = r.reglages.dockerfile;
  if (Array.isArray(r?.reglages?.dns) && r.reglages.dns.length && r.reglages.dns.every((x) => /^[\d.]{7,15}$/.test(x))) C.dns = r.reglages.dns;
  refusEnAttente.clear(); visitesEnAttente.clear(); // reçus par Core ; s'il n'a pas répondu, ils repartent au prochain envoi
  await ecrireLimites(r, sites.filter((s) => s.enMarche).map((s) => s.nom)).catch((e) => log('Limits not written:', e.message));
}

// ---------- Place occupée sur Runtime (livraison 017) ----------
// Lue directement dans l'API de Docker (tailles exactes en octets), sans lancer de conteneur.
const precedents = new Map(); let cpuMachine = null;
function dockerApi(chemin) {
  return new Promise((ok, ko) => {
    const r = http.request({ socketPath: '/var/run/docker.sock', path: `/v1.44${chemin}`, timeout: 15000 }, (rep) => {
      let t = ''; rep.setEncoding('utf8'); rep.on('data', (x) => { t += x; }).on('error', ko).on('end', () => { try { if (rep.statusCode !== 200) throw new Error(tr('runtime.docker_responded_x', rep.statusCode)); ok(JSON.parse(t)); } catch (e) { ko(e); } });
    });
    r.on('timeout', () => r.destroy(new Error(tr('runtime.docker_is_too_slow')))).on('error', ko); r.end();
  });
}
// Mémoire, processeur (100 = un cœur) et trafic réseau de chaque site depuis la mesure précédente (livraison 019).
async function mesurerActivite() {
  const conteneurs = (await dockerApi(`/containers/json?filters=${encodeURIComponent(JSON.stringify({ status: ['running'] }))}`))
    .map((c) => ({ id: c.Id, site: c.Labels?.['hostrae.site'] ?? c.Labels?.['hostrae.compose'] })).filter((c) => c.site && NOM_SITE.test(c.site));
  const sites = new Map(); const vus = new Set();
  await Promise.all(conteneurs.map(async ({ id, site }) => {
    const s = await dockerApi(`/containers/${id}/stats?stream=false&one-shot=true`).catch(() => null);
    if (!s?.read) return;
    vus.add(id);
    const m = { t: Date.parse(s.read), cpu: Number(s.cpu_stats?.cpu_usage?.total_usage ?? 0), net: Object.values(s.networks ?? {}).reduce((n, x) => n + Number(x.rx_bytes ?? 0) + Number(x.tx_bytes ?? 0), 0) };
    const avant = precedents.get(id); precedents.set(id, m);
    const memoire = Math.max(0, Number(s.memory_stats?.usage ?? 0) - Number(s.memory_stats?.stats?.inactive_file ?? s.memory_stats?.stats?.total_inactive_file ?? 0));
    const duree = avant ? (m.t - avant.t) * 1e6 : 0; // en nanosecondes
    const x = sites.get(site) ?? { nom: site, memoire: 0, cpu: 0, trafic: 0 };
    x.memoire += memoire;
    if (duree > 0) { x.cpu += Math.max(0, (100 * (m.cpu - avant.cpu)) / duree); x.trafic += Math.max(0, m.net - avant.net); }
    sites.set(site, x);
  }));
  for (const id of precedents.keys()) if (!vus.has(id)) precedents.delete(id);
  const temps = os.cpus().reduce((a, c) => { const n = Object.values(c.times).reduce((p, q) => p + q, 0); return { total: a.total + n, libre: a.libre + c.times.idle }; }, { total: 0, libre: 0 });
  const cpu = cpuMachine && temps.total > cpuMachine.total ? 100 * (1 - (temps.libre - cpuMachine.libre) / (temps.total - cpuMachine.total)) : 0;
  cpuMachine = temps;
  const libre = Number((await readFile('/proc/meminfo', 'utf8')).match(/^MemAvailable:\s+(\d+)/m)?.[1] ?? os.freemem() / 1024) * 1024;
  const f = await statfs(C.sites);
  await core('POST', '/api/agent/activity', { sites: [...sites.values()].map((x) => ({ ...x, cpu: Math.round(x.cpu * 100) / 100 })),
    runtime: { memoire: Math.max(0, os.totalmem() - libre), memoire_totale: os.totalmem(), cpu: Math.max(0, Math.round(cpu * 10) / 10), disque: (f.blocks - f.bfree) * f.bsize, disque_total: (f.blocks - f.bfree + f.bavail) * f.bsize } });
}
// À part de la boucle des tâches : une longue construction ne fait pas croire que Runtime est en panne.
function lancerActivite() {
  let actif = false;
  const tour = async () => { if (actif) return; actif = true; try { await mesurerActivite(); } catch (e) { log('Measuring sites:', e.message); } finally { actif = false; } };
  tour(); setInterval(tour, Number(process.env.ACTIVITE_MS ?? 60000));
}
function dockerDf() {
  return new Promise((ok, ko) => {
    const r = http.request({ socketPath: '/var/run/docker.sock', path: '/v1.44/system/df?type=container&type=image&type=volume', timeout: 240000 }, (rep) => {
      let t = ''; rep.setEncoding('utf8');
      rep.on('data', (x) => { t += x; }).on('error', ko).on('end', () => {
        if (rep.statusCode !== 200) { ko(new Error(tr('runtime.docker_responded_x_x', rep.statusCode, t.slice(0, 200)))); return; }
        try { ok(JSON.parse(t)); } catch (e) { ko(e); }
      });
    });
    r.on('timeout', () => r.destroy(new Error(tr('runtime.measurement_took_too_long')))).on('error', ko);
    r.end();
  });
}
async function mesurerUsage() {
  const df = await dockerDf();
  const sites = new Map();
  const site = (nom) => { if (!sites.has(nom)) sites.set(nom, { nom, volumes: {}, images: 0, conteneurs: 0 }); return sites.get(nom); };
  const entier = (n) => Math.max(0, Math.round(Number(n) || 0));
  for (const v of df.Volumes ?? []) {
    const nom = v.Labels?.['hostrae.site']; const dossier = v.Labels?.['hostrae.dossier'];
    if (nom && dossier) site(nom).volumes[dossier] = entier(v.UsageData?.Size);
  }
  for (const c of df.Containers ?? []) {
    const nom = c.Labels?.['hostrae.site'] ?? c.Labels?.['hostrae.compose'];
    if (nom) site(nom).conteneurs += entier(c.SizeRw);
  }
  for (const i of df.Images ?? []) {
    const noms = new Set((i.RepoTags ?? []).filter((x) => x.startsWith('hostrae-construit/')).map((x) => x.split('/')[1]));
    for (const nom of noms) site(nom).images += entier(i.Size - Math.max(0, i.SharedSize ?? 0));
  }
  const corps = { sites: [...sites.values()].filter((x) => NOM.test(x.nom)) };
  // Bases : seulement si la base tourne (sinon Core garde la dernière taille connue).
  const etat = (await docker(['inspect', '-f', '{{.State.Running}}', BDD]).catch(() => '')).trim();
  if (etat === 'true') {
    try {
      const l = await sql("SELECT table_schema, SUM(COALESCE(data_length,0)+COALESCE(index_length,0)+COALESCE(data_free,0)) FROM information_schema.tables WHERE table_schema LIKE 's\\_%' GROUP BY table_schema;");
      corps.bases = l.split('\n').filter(Boolean).map((x) => x.split('\t')).filter(([n]) => NOM_BASE.test(n)).map(([nom, n]) => ({ nom, octets: entier(n) }));
    } catch (e) { log('Database sizes not measured:', e.message); }
  }
  await core('POST', '/api/agent/usage', corps);
}
// En arrière-plan : une mesure longue ne retarde pas les tâches ; jamais deux à la fois.
let mesureEnCours = false; let derniereMesure = 0;
function lancerMesure() {
  if (mesureEnCours) return;
  mesureEnCours = true; derniereMesure = Date.now();
  mesurerUsage().catch((e) => log('Cannot measure disk usage:', e.message)).finally(() => { mesureEnCours = false; });
}
const CHANGE_LE_DISQUE = new Set(['deployer', 'supprimer', 'renommer', 'donnees_import', 'restaurer', 'donnees_supprimer', 'bdd_creer', 'bdd_supprimer']);

// Au démarrage de l'agent, donc de la machine : sans Traefik, aucun site ne répond.
async function relancerTraefik() {
  if ((await docker(['ps', '-aq', '--filter', `name=^/${C.traefik}$`, '--filter', 'status=exited'])).trim()) { await docker(['start', C.traefik]); log('Traefik was stopped: started again'); }
}

async function boucle() {
  log(`Hostrae agent started (Core: ${C.core}, runtime: ${C.runtime})`);
  await relancerTraefik().catch((e) => log('Traefik:', e.message));
  for (;;) { try { await core('POST', '/api/agent/startup'); break; } catch (e) { log('Core unreachable:', e.message); await dormir(10000); } }
  await reprendreTout();
  await nettoyerReseaux().catch((e) => log('Networks:', e.message));
  lancerActivite();
  let dernierEtat = 0;
  for (;;) {
    try {
      if (Date.now() - dernierEtat > C.etat) { await envoyerEtat(); dernierEtat = Date.now(); }
      if (Date.now() - derniereMesure > C.usage) lancerMesure();
      const t = await core('POST', '/api/agent/tasks/next');
      if (!t) { await dormir(C.attente); continue; }
      log(`Task ${t.id}: ${t.type} ${t.site}`);
      try {
        const r = await executer(t);
        await core('POST', `/api/agent/tasks/${t.id}/result`, { ok: true, message: r.message?.slice(0, 1900), sortie: r.sortie?.slice(-200000), port: r.port ?? undefined });
        log(`Task ${t.id} done`);
      } catch (e) {
        log(`Task ${t.id} failed:`, e.message);
        await core('POST', `/api/agent/tasks/${t.id}/result`, { ok: false, message: e.message.slice(0, 1900), sortie: e.sortie?.slice(-200000) });
      }
      dernierEtat = 0;
      if (CHANGE_LE_DISQUE.has(t.type)) derniereMesure = 0;
    } catch (e) { log('Error:', e.message); await dormir(10000); }
  }
}
boucle();
