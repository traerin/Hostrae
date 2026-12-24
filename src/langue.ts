// Langues (livraison 021). Chaque texte a une clé (« files.new_folder ») ; une langue = un fichier lang/<code>.json, mêmes clés
// partout, valeurs insérées {0}, {1}… et « _meta » (nom, locale). Clé absente : anglais, puis français. Contrôle : npm run langues.
//
// Côté Core et agent, tr() ne traduit pas : il produit un texte neutre (clé + valeurs) qui peut être enregistré en base (journal,
// alertes, états, journaux de construction). Il est traduit au dernier moment, dans la langue de la personne qui le lit :
// réponses de l'API (preSerialization, index.ts) et e-mails (dansLangue). Les textes enregistrés avant la 021 restent en français.
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import type { FastifyRequest } from 'fastify';

const DEBUT = '\u0002'; const MILIEU = '\u001f'; const FIN = '\u0003';
const JETON = /\u0002([a-z0-9_.]+)\u001f(\[[^\u0003]*\])\u0003/g;
const COUPE = /\u0002([a-z0-9_.]*)[^\u0003]*$/; // texte enregistré coupé avant sa fin

export interface Langue { code: string; nom: string; locale: string; textes: Record<string, string>; script: Buffer; gz: Buffer; br: Buffer; version: string }
const langues = new Map<string, Langue>();
const defaut = process.env.DEFAULT_LANGUAGE || process.env.LANGUE_DEFAUT || '';
export let LANGUE_DEFAUT = /^[a-z]{2,3}$/.test(defaut) ? defaut : 'fr';

(() => {
  const dossier = path.resolve(process.cwd(), 'lang');
  const bruts = readdirSync(dossier).filter((f) => /^[a-z]{2,3}\.json$/.test(f)).map((f) => [f.slice(0, -5), JSON.parse(readFileSync(path.join(dossier, f), 'utf8'))] as const);
  const lire = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => k !== '_meta' && typeof v === 'string')) as Record<string, string>;
  const de = (code: string) => lire(bruts.find(([c]) => c === code)?.[1]);
  const liste = bruts.map(([code, o]) => ({ code, nom: String(o._meta?.name ?? code), locale: String(o._meta?.locale ?? code) }));
  for (const l of liste) {
    const textes = { ...de('fr'), ...de('en'), ...de(l.code) };
    const script = Buffer.from(`window.LANGUE=${JSON.stringify({ code: l.code, locale: l.locale, langues: liste.map(({ code, nom }) => ({ code, nom })), textes }).replace(/</g, '\\u003c')};\n`);
    langues.set(l.code, { ...l, textes, script, gz: gzipSync(script), br: brotliCompressSync(script), version: createHash('sha256').update(script).digest('hex').slice(0, 12) });
  }
  if (!langues.has(LANGUE_DEFAUT)) throw new Error(`Default language not found: lang/${LANGUE_DEFAUT}.json`);
})();

export const definirLangueDefaut = (code: string): void => { if (langues.has(code)) LANGUE_DEFAUT = code; };
export const langueConnue = (code: unknown): code is string => typeof code === 'string' && langues.has(code);
export const langue = (code: string) => langues.get(code) ?? langues.get(LANGUE_DEFAUT)!;
export const codesLangues = () => [...langues.keys()];

export function tr(cle: string, ...valeurs: unknown[]): string { return `${DEBUT}${cle}${MILIEU}${JSON.stringify(valeurs.map((v) => (v === undefined ? '' : v)))}${FIN}`; }
// Nombre à écrire selon la langue (2,5 ou 2.5). À réserver aux quantités, jamais à un port ou un identifiant.
export const nombre = (n: number) => tr('format.number', Number(n));

export function dansLangue(texte: string, code: string): string {
  if (!texte.includes(DEBUT)) return texte;
  const l = langue(code);
  const r = texte.replace(JETON, (_m, cle: string, brut: string) => {
    let valeurs: unknown[] = [];
    try { valeurs = JSON.parse(brut); } catch { /* valeurs perdues */ }
    if (cle === 'format.number') return Number(valeurs[0]).toLocaleString(l.locale, { maximumFractionDigits: 2 });
    return (l.textes[cle] ?? cle).replace(/\{(\d+)\}/g, (m, i) => (valeurs[Number(i)] === undefined ? m : dansLangue(String(valeurs[Number(i)] ?? ''), code)));
  });
  return r.replace(COUPE, (_m, cle: string) => (l.textes[cle] ? `${l.textes[cle].replace(/\{\d+\}/g, '…')}` : '…'));
}
// Réponse de l'API : tous ses textes, à n'importe quelle profondeur, sauf le contenu d'un fichier (« contenu »), rendu à l'octet près.
export function traduire<T>(v: T, code: string): T {
  if (typeof v === 'string') return dansLangue(v, code) as T;
  if (Array.isArray(v)) return v.map((x) => traduire(x, code)) as T;
  if (v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null || v.constructor?.name === 'TextRow')) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'contenu' && typeof x === 'string' ? x : traduire(x, code)])) as T;
  }
  return v; // dates, tampons…
}

// Langue d'une requête : celle du compte ; sinon celle choisie sur la page de connexion (cookie), celle du navigateur, celle de l'installation.
export const COOKIE_LANGUE = 'hostrae_langue';
export function langueDe(req: FastifyRequest): string {
  if (langueConnue(req.utilisateur?.langue)) return req.utilisateur!.langue!;
  if (langueConnue(req.cookies?.[COOKIE_LANGUE])) return req.cookies[COOKIE_LANGUE]!;
  const navigateur = String(req.headers['accept-language'] ?? '').split(',').map((x) => x.trim().slice(0, 2).toLowerCase()).filter((c) => /^[a-z]{2}$/.test(c));
  return navigateur.find(langueConnue) ?? (navigateur.length && langueConnue('en') ? 'en' : LANGUE_DEFAUT); // langue sans fichier : anglais
}

// Nom lisible de la source d'un site, pour le journal d'activité.
export function libelleSource(source: string): string {
  if (source === 'git') return tr('ui.git_repository');
  if (source === 'image') return tr('admin.docker_image');
  if (source === 'compose') return tr('ui.dockerfile_or_compose');
  return tr('space.files');
}
