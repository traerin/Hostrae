// Textes enregistrés en français avant la 021 (journal, états, alertes, journaux de construction) : rendus neutres (clé + valeurs)
// une seule fois, pour être lus ensuite dans la langue de chacun. Une ligne qui n'est pas un texte de Hostrae reste telle quelle.
import { db } from './db.js';
import { langue, tr } from './langue.js';

type Modele = { cle: string; re: RegExp; ordre: number[]; poids: number };
let modeles: Modele[] | null = null;
function lister(): Modele[] {
  if (modeles) return modeles;
  const ech = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  modeles = Object.entries(langue('fr').textes).filter(([k]) => !k.startsWith('unit.')).flatMap(([cle, texte]) => {
    const ordre: number[] = []; const poids = texte.replace(/\{\d+\}/g, '').replace(/[^\p{L}]/gu, '').length;
    if (poids < 6 || texte.trim().includes('\n')) return [];
    const re = texte.split(/(\{\d+\})/).map((p) => { const m = p.match(/^\{(\d+)\}$/); if (!m) return ech(p); ordre.push(Number(m[1])); return '([^\\n]*?)'; }).join('');
    return [{ cle, re: new RegExp(`^${re}$`), ordre, poids }];
  }).sort((a, b) => b.poids - a.poids); // le plus précis d'abord
  return modeles;
}
export function neutraliser(texte: string, profondeur = 0): string {
  if (!texte || texte.includes('\u0002') || profondeur > 3 || !/\p{L}{3}/u.test(texte)) return texte;
  for (const m of lister()) {
    const x = m.re.exec(texte);
    if (!x) continue;
    const valeurs: string[] = [];
    m.ordre.forEach((n, i) => { valeurs[n] = neutraliser(x[i + 1], profondeur + 1); });
    return tr(m.cle, ...Array.from(valeurs, (v) => v ?? ''));
  }
  return texte;
}
// Plusieurs lignes : chacune à part (avec sa fin de ligne, qui fait partie de certains textes).
const lignes = (t: string) => t.replace(/[^\n]*\n|[^\n]+$/g, (l) => { const n = neutraliser(l); if (n !== l || !l.endsWith('\n')) return n; const s = l.slice(0, -1); const m = neutraliser(s); return m === s ? l : `${m}\n`; });

const CHAMPS: [string, string, string[]][] = [['journal', 'id', ['cible', 'details']], ['sites', 'id', ['etat_detail', 'git_erreur']], ['deploiements', 'id', ['message', 'environnement', 'journal']],
  ['sauvegardes', 'id', ['message', 'restauration_message']], ['site_bases', 'site_id', ['message']], ['alertes', 'id', ['titre', 'detail']]];
export async function convertirAnciensTextes(): Promise<number> {
  const [f] = await db.query("SELECT 1 FROM reglages WHERE cle = 'textes.neutres'");
  if ((f as unknown[]).length) return 0;
  let n = 0;
  for (const [table, id, champs] of CHAMPS) for (const c of champs) {
    let dernier = 0;
    for (;;) {
      const [l] = await db.query(`SELECT ${id} AS id, ${c} AS texte FROM ${table} WHERE ${id} > ? AND ${c} IS NOT NULL ORDER BY ${id} LIMIT 200`, [dernier]);
      const rangs = l as { id: number; texte: string }[];
      if (!rangs.length) break;
      dernier = rangs[rangs.length - 1].id;
      for (const x of rangs) {
        const t = x.texte.includes('\n') ? lignes(x.texte) : neutraliser(x.texte);
        // Colonne trop courte pour la forme neutre : l'ancien texte reste.
        if (t !== x.texte) { try { await db.query(`UPDATE ${table} SET ${c} = ? WHERE ${id} = ?`, [t, x.id]); n++; } catch { /* gardé en français */ } }
      }
    }
  }
  await db.query("INSERT INTO reglages (cle, valeur) VALUES ('textes.neutres', '1')");
  return n;
}
