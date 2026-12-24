// npm run langues : mêmes clés et mêmes valeurs {0} dans chaque langue, chaque clé du code existe, aucune clé inutile.
import { readFileSync, readdirSync } from 'node:fs';
const lire = (f) => readFileSync(new URL(f, import.meta.url), 'utf8'); let fautes = 0; const dire = (m) => { fautes++; console.error(m); };
const langues = Object.fromEntries(readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), JSON.parse(lire(f))]));
const code = ['../web/app.js', '../agent/agent.mjs', '../web-src/editeur.js', ...readdirSync(new URL('../src', import.meta.url), { recursive: true }).filter((f) => String(f).endsWith('.ts')).map((f) => `../src/${f}`), '../migrations/021_langues.sql'].map(lire).join('\n');
const utilisees = new Set([...code.matchAll(/'((?:[a-z]+)\.[a-z0-9_]+)'/g)].map((m) => m[1]).filter((k) => langues.fr[k] !== undefined || new RegExp(`(tr|pluriel)\\([^\\n]*'${k.replace('.', '\\.')}'`).test(code)));
const valeurs = (t) => new Set(t.match(/\{\d+\}/g) ?? []);
for (const k of utilisees) if (langues.fr[k] === undefined && !/^format\.number$|\.html$/.test(k) && new RegExp(`\\b(tr|pluriel)\\((?:[^\\n]*, )?'${k.replace('.', '\\.')}'`).test(code)) dire(`Clé absente : ${k}`);
for (const [c, l] of Object.entries(langues)) {
  for (const k of Object.keys(langues.fr)) if (l[k] === undefined) dire(`${c}.json : clé manquante ${k}`);
  for (const [k, t] of Object.entries(l)) {
    if (k === '_meta') continue;
    if (langues.fr[k] === undefined) { dire(`${c}.json : clé en trop ${k}`); continue; }
    if (!t.trim()) dire(`${c}.json : texte vide ${k}`);
    for (const v of valeurs(t)) if (!valeurs(langues.fr[k]).has(v)) dire(`${c}.json : valeur ${v} inconnue dans ${k}`);
    if (k.startsWith('unit.') && t.split('|').length !== 2) dire(`${c}.json : ${k} attend « un|plusieurs »`);
  }
}
for (const k of Object.keys(langues.fr)) if (k !== '_meta' && !utilisees.has(k)) dire(`Clé inutilisée : ${k}`);
console.log(`${Object.keys(langues).join(', ')} : ${Object.keys(langues.fr).length - 1} textes, ${fautes} problème(s)`); process.exit(fautes ? 1 : 0);
