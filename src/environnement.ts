// Environnement d'un site publié depuis ses fichiers : statique, PHP, Node.js (serveur) ou site construit par Node.js.
// Détecté d'après les fichiers du dossier publié ; chaque réglage peut être imposé dans les Réglages du site.
// Les commandes sont exécutées par l'agent dans un conteneur isolé (gVisor) sur Runtime, jamais sur Core.
import { tr } from './langue.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { existe, ErreurFichier } from './fichiers.js';

export type TypeEnv = 'statique' | 'php' | 'node' | 'construit';
export const VERSIONS: Record<'php' | 'node', string[]> = { php: ['8.2', '8.3', '8.4'], node: ['20', '22', '24'] };
const DEFAUT = { php: '8.3', node: '22' };

export interface Environnement {
  type: TypeEnv; version: string | null; installer: string | null; construire: string | null; demarrer: string | null;
  port: number | null; sortie: string | null; libelle: string; raison: string;
}
export interface ReglagesEnv {
  env_type: 'auto' | TypeEnv; env_version: string | null; env_installer: string | null; env_construire: string | null;
  env_demarrer: string | null; env_port: number | null; env_sortie: string | null;
}

async function paquet(dossier: string): Promise<{ scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null> {
  try { return JSON.parse(await readFile(path.join(dossier, 'package.json'), 'utf8')); } catch { return null; }
}

// Ce que les fichiers suggèrent.
export async function detecter(dossier: string): Promise<{ type: TypeEnv; raison: string; installer?: string; construire?: string; sortie?: string }> {
  const p = await paquet(dossier);
  if (p) {
    const installer = (await existe(path.join(dossier, 'package-lock.json'))) ? 'npm ci' : 'npm install';
    const deps = { ...(p.dependencies ?? {}), ...(p.devDependencies ?? {}) };
    const statiqueConnu = ['vite', 'astro', '@11ty/eleventy', 'react-scripts', 'gatsby', 'parcel'].find((x) => deps[x]);
    if (p.scripts?.build && (statiqueConnu || !p.scripts?.start)) {
      const sortie = deps['react-scripts'] ? 'build' : deps.gatsby ? 'public' : deps['@11ty/eleventy'] ? '_site' : 'dist';
      return { type: 'construit', raison: tr('site.package_json_with_a_build_script_x', statiqueConnu ? ` (${statiqueConnu})` : ''), installer, construire: 'npm run build', sortie };
    }
    if (p.scripts?.start) return { type: 'node', raison: tr('site.package_json_with_a_start_script'), installer, construire: p.scripts.build ? 'npm run build' : undefined };
  }
  if (await existe(path.join(dossier, 'index.php'))) return { type: 'php', raison: tr('site.index_php_file') };
  if (await existe(path.join(dossier, 'composer.json'))) return { type: 'php', raison: tr('site.composer_json_file') };
  return { type: 'statique', raison: tr('site.html_css_and_image_files') };
}

// Environnement effectif : réglages du site, complétés par la détection.
export async function effectif(r: ReglagesEnv, dossier: string): Promise<Environnement> {
  const det = await detecter(dossier);
  const type: TypeEnv = r.env_type === 'auto' ? det.type : r.env_type;
  const meme = type === det.type;
  const v = type === 'php' ? (r.env_version && VERSIONS.php.includes(r.env_version) ? r.env_version : DEFAUT.php)
    : type === 'node' || type === 'construit' ? (r.env_version && VERSIONS.node.includes(r.env_version) ? r.env_version : DEFAUT.node) : null;
  const e: Environnement = {
    type, version: v, installer: null, construire: null, demarrer: null, port: null, sortie: null,
    libelle: type === 'statique' ? tr('site.static_site') : type === 'php' ? `PHP ${v}` : type === 'node' ? `Node.js ${v}` : tr('site.site_built_with_node_js_x', v),
    raison: r.env_type === 'auto' ? tr('site.detected_x', det.raison) : tr('site.chosen_in_the_settings')
  };
  if (type === 'node' || type === 'construit') {
    e.installer = r.env_installer ?? (meme ? det.installer : null) ?? 'npm install';
    e.construire = r.env_construire ?? (meme ? det.construire : null) ?? (type === 'construit' ? 'npm run build' : null);
  }
  if (type === 'node') { e.demarrer = r.env_demarrer ?? 'npm start'; e.port = r.env_port ?? 3000; }
  if (type === 'construit') e.sortie = r.env_sortie ?? (meme ? det.sortie : null) ?? 'dist';
  return e;
}

export function validerCommande(c: unknown, nom: string): string | null {
  if (c === undefined || c === null) return null;
  if (typeof c !== 'string') throw new ErreurFichier(400, `${nom} invalide`);
  const t = c.trim();
  if (!t) return null;
  if (t.length > 300 || /[\u0000-\u001f\u007f]/.test(t)) throw new ErreurFichier(400, tr('site.x_invalid_a_single_line_300_characters', nom));
  return t;
}
