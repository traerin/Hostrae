// Volumes d'un site Compose depuis le formulaire (livraison 018.1).
// Une seule source de vérité : le compose.yaml du brouillon. Le formulaire y écrit les lignes, après un aperçu ; commentaires
// et ordre sont gardés. Un Dockerfile seul reçoit un compose.yaml.
import { tr } from './langue.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { isAlias, isMap, isScalar, isSeq, parse, parseDocument, type Document, type Node, type Pair, type ToStringOptions, type YAMLMap, type YAMLSeq } from 'yaml';
import { analyserCompose, NOM_VOLUME, trouverCompose, type Compose } from './compose.js';
import { ErreurFichier } from './fichiers.js';

export interface Usage { service: string; chemin: string; lecture: boolean }
export const empreinte = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 32);
const refus = (m: string, code = 409) => new ErreurFichier(code, m);
const A_LA_MAIN = tr('volumes.edit_it_in_the_files_tab');

export function decrireVolumes(c: Pick<Compose, 'services' | 'volumes' | 'fichier'>) {
  return {
    fichier: c.fichier,
    services: Object.entries(c.services).map(([nom, s]) => ({ nom, image: s.image ?? null, dockerfile: s.build?.dockerfile ?? null })),
    volumes: c.volumes.map((nom) => ({
      nom,
      usages: Object.entries(c.services).flatMap(([service, s]) => s.volumes.filter((v) => v.type === 'volume' && v.source === nom).map((v) => ({ service, chemin: v.target, lecture: v.read_only })))
    }))
  };
}

// Mise en forme du fichier d'origine : celle des options qui le réécrit avec le moins de lignes changées.
function miseEnForme(texte: string, doc: Document): ToStringOptions {
  const lignes = texte.split('\n');
  let meilleure: ToStringOptions = {}; let ecart = Infinity;
  for (const indent of [2, 4]) for (const indentSeq of [true, false]) for (const flowCollectionPadding of [false, true]) {
    const o: ToStringOptions = { indent, indentSeq, flowCollectionPadding, lineWidth: 0, nullStr: '' };
    const sortie = doc.toString(o).split('\n');
    let n = Math.abs(sortie.length - lignes.length);
    for (let i = 0; i < Math.min(sortie.length, lignes.length); i++) if (sortie[i] !== lignes[i]) n++;
    if (n < ecart) { ecart = n; meilleure = o; }
  }
  return meilleure;
}

const texteDe = (n: unknown): string => String(isScalar(n) ? n.value : n);
function sourceDe(item: unknown): string | null {
  if (isScalar(item) && typeof item.value === 'string') return item.value.split(':')[0];
  if (isMap(item)) return item.get('type') === 'volume' ? String(item.get('source') ?? '') : null;
  return null;
}

// Même modification, faite directement dans le texte : seules les lignes concernées bougent, le reste est intact au
// caractère près. Écritures inhabituelles (« [a, b] », « {…} ») : null, et ecrireVolume passe par la réécriture complète.
function parLignes(texte: string, nom: string, usages: Usage[]): string | null {
  const t = texte.endsWith('\n') ? texte : `${texte}\n`;
  const doc = parseDocument(t);
  const debutLigne = (i: number) => t.lastIndexOf('\n', i - 1) + 1;
  const finLigne = (i: number) => (i > 0 && t[i - 1] === '\n' ? i : t.indexOf('\n', i) + 1); // après le saut de ligne
  const finDe = (x: Pair | Node): number => {
    const v = ('key' in x ? ((x as Pair).value as Node | null) : x) as Node | null;
    const vide = isScalar(v) && v.value === null && (v.range?.[0] === v.range?.[1]);
    const n = (!v || vide) && 'key' in x ? ((x as Pair).key as Node) : v;
    if (isMap(n) && !n.flow && n.items.length) return finDe(n.items[n.items.length - 1]);
    if (isSeq(n) && !n.flow && n.items.length) return finDe(n.items[n.items.length - 1] as Node);
    return finLigne(n!.range![1]);
  };
  const debutPaire = (p: Pair) => (p.key as Node).range![0];
  const marge = (i: number) => { const d = debutLigne(i); const m = t.slice(d, i); return /^ *$/.test(m) ? m : null; };
  const edits: { de: number; a: number; texte: string }[] = [];
  const services = doc.get('services', true);
  if (!isMap(services) || services.flow) return null;
  let retrait = '  ';
  for (const paire of services.items) {
    const lignes = usages.filter((u) => u.service === texteDe(paire.key)).map((u) => `${nom}:${u.chemin}${u.lecture ? ':ro' : ''}`);
    const sv = paire.value;
    if (!isMap(sv)) { if (lignes.length) return null; continue; }
    const vol = sv.items.find((x) => texteDe(x.key) === 'volumes');
    const seq = vol?.value;
    const anciens = isSeq(seq) ? seq.items.filter((x) => sourceDe(x) === nom) as Node[] : [];
    if (!lignes.length && !anciens.length) continue;
    if (sv.flow || !sv.items.length) return null;
    const m = marge(debutPaire(sv.items[0])); const ms = marge(debutPaire(paire));
    if (m === null || ms === null) return null;
    retrait = m.slice(ms.length) || '  ';
    if (!vol) { const f = finDe(sv.items[sv.items.length - 1]); edits.push({ de: f, a: f, texte: `${m}volumes:\n${lignes.map((l) => `${m}  - ${l}\n`).join('')}` }); continue; }
    if (!isSeq(seq) || seq.flow || anciens.some((x) => !isScalar(x))) return null;
    if (!lignes.length && anciens.length === seq.items.length) { edits.push({ de: debutLigne(debutPaire(vol)), a: finDe(vol), texte: '' }); continue; }
    for (const [i, x] of anciens.entries()) {
      if (i < lignes.length) edits.push({ de: x.range![0], a: x.range![1], texte: lignes[i] });
      else edits.push({ de: debutLigne(x.range![0]), a: finDe(x), texte: '' });
    }
    if (lignes.length > anciens.length) {
      const dernier = seq.items[seq.items.length - 1] as Node; const f = finDe(dernier);
      const tiret = t.slice(debutLigne((seq.items[0] as Node).range![0])).match(/^( *)- /)?.[1];
      if (tiret === undefined) return null;
      edits.push({ de: f, a: f, texte: lignes.slice(anciens.length).map((l) => `${tiret}- ${l}\n`).join('') });
    }
  }
  const racine = doc.contents;
  if (!isMap(racine) || racine.flow) return null;
  const bloc = racine.items.find((x) => texteDe(x.key) === 'volumes');
  const liste = isMap(bloc?.value) ? bloc.value : null;
  if (liste?.flow) return null;
  const declare = liste?.items.find((x) => texteDe(x.key) === nom);
  if (usages.length && !declare) {
    if (bloc && !liste) { const f = finLigne((bloc.key as Node).range![1]); edits.push({ de: f, a: f, texte: `${retrait}${nom}:\n` }); }
    else if (liste) { const m = marge(debutPaire(liste.items[0])); if (m === null) return null; const f = finDe(liste.items[liste.items.length - 1]); edits.push({ de: f, a: f, texte: `${m}${nom}:\n` }); }
    else { const f = finDe(racine.items[racine.items.length - 1]); edits.push({ de: f, a: f, texte: `volumes:\n${retrait}${nom}:\n` }); }
  } else if (!usages.length && declare && bloc) {
    const x = liste!.items.length === 1 ? bloc : declare;
    edits.push({ de: debutLigne(debutPaire(x)), a: finDe(x), texte: '' });
  }
  let sortie = t;
  for (const e of edits.map((x, i) => ({ ...x, i })).sort((a, b) => b.de - a.de || b.i - a.i)) sortie = sortie.slice(0, e.de) + e.texte + sortie.slice(e.a);
  return sortie;
}

// Réécrit les usages d'un volume. Liste vide : le volume est retiré du fichier (ses données restent sur Hostrae).
export function ecrireVolume(texte: string, nom: string, usages: Usage[]): string {
  const crlf = texte.includes('\r\n');
  const source = crlf ? texte.replace(/\r\n/g, '\n') : texte;
  const doc = parseDocument(source);
  if (doc.errors.length) throw refus(tr('volumes.the_file_contains_an_error_x', doc.errors[0].message.split('\n')[0]));
  const forme = miseEnForme(source, doc);
  const services = doc.get('services', true) as unknown;
  if (!isMap(services)) throw refus(tr('volumes.the_services_block_cant_be_edited_automatica', A_LA_MAIN));
  for (const paire of (services as YAMLMap).items) {
    const service = texteDe(paire.key);
    const voulu = usages.filter((u) => u.service === service);
    const s = paire.value;
    if (isAlias(s) || !isMap(s)) { if (voulu.length) throw refus(tr('volumes.the_service_x_uses_a_yaml_alias', service, A_LA_MAIN)); continue; }
    const liste = s.get('volumes', true) as unknown;
    if (liste !== undefined && !isSeq(liste)) { if (isScalar(liste) && liste.value === null) s.delete('volumes'); else throw refus(tr('volumes.the_volumes_of_x_use_a_yaml', service, A_LA_MAIN)); }
    const seq = isSeq(liste) ? (liste as YAMLSeq) : null;
    const anciens = seq ? seq.items.filter((x) => sourceDe(x) === nom) : [];
    if (seq?.anchor && (anciens.length || voulu.length)) throw refus(tr('volumes.the_volumes_of_x_are_shared_by', service, A_LA_MAIN));
    const lignes = voulu.map((u) => `${nom}:${u.chemin}${u.lecture ? ':ro' : ''}`);
    if (!lignes.length && !anciens.length) continue;
    if (!seq) { s.set('volumes', doc.createNode(lignes)); continue; }
    // Les lignes existantes sont modifiées sur place (leur commentaire reste), les nouvelles vont à la fin.
    for (const [i, x] of anciens.entries()) {
      if (i >= lignes.length) seq.items.splice(seq.items.indexOf(x), 1);
      else if (isScalar(x)) x.value = lignes[i];
      else { const m = x as YAMLMap; m.set('target', voulu[i].chemin); if (voulu[i].lecture) m.set('read_only', true); else m.delete('read_only'); }
    }
    for (const l of lignes.slice(anciens.length)) seq.add(doc.createNode(l));
    if (!seq.items.length) s.delete('volumes');
  }
  const declares = doc.get('volumes', true) as unknown;
  if (isAlias(declares)) throw refus(tr('volumes.the_volumes_block_uses_a_yaml_alias', A_LA_MAIN));
  if (usages.length) {
    if (!isMap(declares)) doc.set('volumes', doc.createNode({ [nom]: null }));
    else if (!declares.has(nom)) declares.set(doc.createNode(nom), null);
  } else if (isMap(declares)) {
    declares.delete(nom);
    if (!declares.items.length) doc.delete('volumes');
  }
  const complet = doc.toString(forme);
  // La version ligne à ligne n'est retenue que si elle veut dire exactement la même chose.
  let sortie = complet;
  try { const l = parLignes(source, nom, usages); if (l !== null && isDeepStrictEqual(parse(l), parse(complet))) sortie = l; } catch { /* réécriture complète */ }
  return crlf ? sortie.replace(/\n/g, '\r\n') : sortie;
}

export interface Modification { fichier: string; avant: string; apres: string; empreinte: string; avertissements: string[] }

// Prépare la modification et contrôle le résultat comme le ferait Publier. N'écrit rien.
export async function preparer(base: string, nom: string, usages: Usage[], nouveau: boolean): Promise<Modification> {
  if (!NOM_VOLUME.test(nom)) throw refus(tr('volumes.invalid_name_lowercase_letters_digits_and_40'), 400);
  const fichier = await trouverCompose(base);
  const actuel = await analyserCompose(base); // un fichier en erreur n'est jamais modifié : son message est renvoyé
  if (nouveau && actuel.volumes.includes(nom)) throw refus(tr('volumes.the_volume_x_already_exists_edit_it', nom));
  if (!nouveau && !actuel.volumes.includes(nom)) throw refus(tr('volumes.the_volume_x_is_no_longer_in', nom));
  if (nouveau && !usages.length) throw refus(tr('volumes.select_at_least_one_service'), 400);
  for (const u of usages) if (!actuel.services[u.service]) throw refus(tr('volumes.no_service_named_x_in_the_file', u.service), 400);
  // « : » sépare source, chemin et options dans un compose.yaml : jamais dans un chemin saisi ici.
  for (const u of usages) if (!/^\/[A-Za-z0-9._@+/ -]+$/.test(u.chemin)) throw refus(tr('volumes.invalid_path_x_it_starts_with_e', u.chemin), 400);
  const avant = fichier ? await readFile(path.join(base, fichier), 'utf8') : '';
  const depart = fichier ? avant : `services:\n  app:\n    build: .\n    ports:\n      - "${actuel.expose.port}"\n`;
  const apres = ecrireVolume(depart, nom, usages);
  const cible = fichier ?? 'compose.yaml';
  const controle = await analyserCompose(base, { fichier: cible, texte: apres });
  const ecrits = decrireVolumes(controle).volumes.find((v) => v.nom === nom)?.usages ?? [];
  if (ecrits.length !== usages.length) throw refus(tr('volumes.the_change_couldnt_be_made_automatically_x', A_LA_MAIN));
  const redacteurs = new Set(usages.filter((u) => !u.lecture).map((u) => u.service));
  const avertissements = [];
  if (redacteurs.size > 1) avertissements.push(tr('volumes.several_services_can_write_to_this_volume'));
  if (usages.length && !redacteurs.size) avertissements.push(tr('volumes.no_service_can_write_to_this_volume'));
  return { fichier: cible, avant, apres, empreinte: empreinte(avant), avertissements };
}
