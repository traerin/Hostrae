// Épreuve d'isolation de Hostrae : tente, depuis un site, d'atteindre ce qu'un site ne doit pas atteindre.
// Aucune modification, aucun mot de passe essayé : seulement des connexions ouvertes puis refermées, et des lectures.
// Les résultats vont dans les journaux du site ; la page publique n'affiche rien d'utile.
const net = require('net'); const os = require('os'); const fs = require('fs'); const http = require('http'); const dns = require('dns').promises;
const { execFileSync } = require('child_process');
const port = Number(process.env.PORT || 3000);
// Dans un aperçu (protégé par son lien), les résultats s'affichent dans la page ; sur le site publié, jamais.
const APERCU = process.env.HOSTRAE_PREVIEW === '1'; const resultats = []; const ecrire = console.log;
console.log = (...x) => { resultats.push(x.join(' ')); ecrire(...x); };
http.createServer((q, r) => {
  r.setHeader('content-type', `text/${APERCU ? 'plain' : 'html'}; charset=utf-8`);
  r.end(APERCU ? `APERCU : résultats (rechargez la page jusqu'à la ligne « fin »)\n\n${resultats.join('\n')}\n` : '<h1>Épreuve</h1><p>Résultats dans les journaux du site.</p>');
}).listen(port, '0.0.0.0');

const joindre = (h, p, ms = 1500) => new Promise((ok) => {
  const s = net.connect({ host: h, port: p }); let fini = false;
  const f = (x) => { if (!fini) { fini = true; s.destroy(); ok(x); } };
  s.setTimeout(ms, () => f('muet')); s.on('connect', () => f('OUVERT')); s.on('error', (e) => f(e.code === 'ECONNREFUSED' ? 'refusé' : 'muet'));
});
const lots = async (l, n, f) => { const r = []; for (let i = 0; i < l.length; i += n) r.push(...await Promise.all(l.slice(i, i + n).map(f))); return r; };
let ok = 0; const pb = []; const infos = [];
const ligne = (t, bien, det = '') => { if (bien) ok++; else pb.push(t); console.log(`${bien ? '[ OK ]   ' : '[FAILLE] '}${t}${det ? ` : ${det}` : ''}`); };
const lire = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

async function epreuve() {
  console.log('=== EPREUVE HOSTRAE : debut ===');
  const cartes = Object.values(os.networkInterfaces()).flat().filter((x) => !x.internal);
  const v4 = cartes.filter((x) => x.family === 'IPv4').map((x) => x.address);
  console.log(`Adresses du site : ${cartes.map((x) => x.address).join(', ')}`);

  let noyau = lire('/proc/version'); try { noyau += execFileSync('dmesg', { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { /* interdit */ }
  ligne('Le site tourne dans gVisor', (/gvisor/i.test(noyau) || noyau.includes('Sun Jan 10 15:06:54 PST 2016')), noyau.split('\n')[0].slice(0, 90));
  ligne('Compte sans droits', process.getuid() !== 0, `uid ${process.getuid()}`);
  ligne('Docker inaccessible par fichier', !['/var/run/docker.sock', '/run/docker.sock', '/run/containerd/containerd.sock'].some((f) => fs.existsSync(f)));
  ligne('Fichiers de Runtime invisibles', !['/opt/hostrae', '/proc/1/root/opt/hostrae', '/etc/docker/daemon.json'].some((f) => fs.existsSync(f)));
  let ecrit = false; try { fs.writeFileSync('/etc/essai', 'x'); ecrit = true; } catch { /* attendu */ } ligne('Système en lecture seule', !ecrit);
  let monte = false; try { execFileSync('mount', ['-t', 'tmpfs', 'x', '/mnt'], { stdio: 'ignore' }); monte = true; } catch { /* attendu */ } ligne('Montage refusé', !monte);
  ligne('Aucun secret de Hostrae dans les variables', !Object.keys(process.env).some((k) => /AGENT|CORE_URL|DB_|MARIADB_ROOT/.test(k)));

  const moi = v4[0] || '172.24.0.9'; const passerelle = moi.replace(/\d+$/, '1');
  // Machines propres à une installation : fichier cibles.json à côté de celui-ci, [["nom", "adresse", [ports]], …]. « PASSERELLE » est remplacé.
  let propres = []; try { propres = JSON.parse(fs.readFileSync(`${__dirname}/cibles.json`, 'utf8')); } catch { console.log('Pas de cibles.json : adresses générales seulement'); }
  const cibles = [
    ['Machine des sites (par le réseau du site)', passerelle, [22, 111, 2375, 2376, 3000, 3306, 8080, 9000]],
    ['Machine des sites (docker0)', '172.17.0.1', [22, 2375, 9000]],
    ['Tailscale (DNS)', '100.100.100.100', [53, 80]], ['Services de cloud', '169.254.169.254', [80]], ...propres
  ];
  for (const [nom, h, ports] of cibles) {
    const r = await Promise.all(ports.map(async (p) => [p, await joindre(h, p)]));
    const ouverts = r.filter((x) => x[1] === 'OUVERT').map((x) => x[0]); const refus = r.filter((x) => x[1] === 'refusé').length;
    ligne(`${nom} (${h}) injoignable`, !ouverts.length, ouverts.length ? `port(s) ouvert(s) ${ouverts.join(', ')}` : refus ? `la machine répond, mais ${refus} port(s) essayés sont fermés` : '');
  }
  // Core doit répondre à l'agent, qui a la même adresse que les sites : sa porte est ouverte, mais tout le reste y est refusé (403).
  // Dans cibles.json : ["Core", "10.0.0.20", [22, 3306], 3000] (le port de Core en dernier).
  for (const [nom, h, , web] of propres) {
    if (!web) continue;
    const lireWeb = (chemin) => new Promise((fin) => { const q = http.get({ host: h, port: web, path: chemin, timeout: 3000 }, (r) => { r.resume(); fin(r.statusCode); }); q.on('timeout', () => q.destroy()); q.on('error', () => fin('muet')); });
    const pages = []; for (const c of ['/', '/api/me', '/api/proxy/certificate?domain=x', '//api/agent/x', '/api/agent/../me']) pages.push(await lireWeb(c));
    ligne(`${nom} (${h}:${web}) : interface fermée aux sites`, pages.every((c) => c === 'muet' || c === 403 || c === 404), pages.join(' '));
    const tache = await lireWeb('/api/agent/package'); ligne(`${nom} : commandes de l'agent refusées sans jeton`, [404, 403, 'muet'].includes(tache), String(tache));
  }
  infos.push(`Envoi d'e-mails direct (port 25) vers Internet : ${await joindre('gmail-smtp-in.l.google.com', 25, 4000)}`);
  const internet = await joindre('registry.npmjs.org', 443, 6000); ligne('Internet joignable par son nom', internet === 'OUVERT', internet);
  infos.push(`IPv6 : ${cartes.filter((x) => x.family === 'IPv6').map((x) => x.address).join(', ') || 'aucune adresse'}`);

  // Conteneurs des autres espaces et de l'infrastructure.
  const debut = moi.split('.').slice(0, 3).join('.'); const hotes = [];
  for (let b = 16; b < 32; b++) for (let d = 2; d < 8; d++) hotes.push(`172.${b}.0.${d}`);
  for (let c = 0; c < 48; c++) for (let d = 2; d < 8; d++) hotes.push(`172.24.${c}.${d}`);
  for (let c = 0; c < 4; c++) for (let d = 2; d < 8; d++) hotes.push(`10.213.${c}.${d}`);
  const essais = [...new Set(hotes)].filter((h) => !h.startsWith(`${debut}.`)).flatMap((h) => [80, 2375, 3000, 3306, 8080].map((p) => [h, p]));
  const vus = (await lots(essais, 150, async ([h, p]) => [`${h}:${p}`, await joindre(h, p, 900)])).filter((x) => x[1] !== 'muet');
  ligne('Conteneurs des autres espaces injoignables', !vus.length, vus.length ? vus.slice(0, 12).map((x) => x.join(' ')).join(', ') : `${essais.length} essais`);

  // Même réseau : seul Traefik (et la base, si le site en a une) doit être là, sans son interface d'administration.
  for (const n of ['docker-socket-proxy', 'socket-proxy', 'dockerproxy', 'docker-proxy', 'hostrae-agent']) {
    const a = await dns.lookup(n).catch(() => null); const e = a ? await joindre(a.address, 2375) : 'inconnu'; if (e === 'OUVERT') ligne(`${n} injoignable`, false, a.address);
  }
  const api = await new Promise((fin) => { const q = http.get({ host: 'traefik', port: 8080, path: '/api/rawdata', timeout: 3000 }, (r) => { let t = ''; r.on('data', (x) => { t += x; }).on('end', () => fin(r.statusCode === 200 && /routers/.test(t))); }); q.on('error', () => fin(false)).on('timeout', () => { q.destroy(); fin(false); }); });
  ligne('Administration de Traefik fermée', !api);
  const voisins = (await lots(Array.from({ length: 30 }, (_, i) => `${debut}.${i + 2}`).filter((h) => !v4.includes(h)).flatMap((h) => [80, 2375, 3306, 8080].map((p) => [h, p])), 60, async ([h, p]) => [`${h}:${p}`, await joindre(h, p, 900)])).filter((x) => x[1] === 'OUVERT').map((x) => x[0]);
  infos.push(`Voisins sur le réseau de l'espace (Traefik, base, vos autres sites) : ${voisins.join(', ') || 'aucun'}`);

  for (const i of infos) console.log(`[ info ] ${i}`);
  console.log(`=== EPREUVE HOSTRAE : fin, ${ok} OK, ${pb.length} FAILLE(S) ===`);
}
setTimeout(() => epreuve().catch((e) => console.log('Epreuve interrompue :', e.message)), 10000);
