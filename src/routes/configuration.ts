// Variables d'environnement et base de données d'un site (livraison 013).
// Tout membre de l'espace gère les variables et voit le mot de passe de la base (son code y a accès de toute façon) ;
// créer, changer le mot de passe ou supprimer la base : propriétaire ou administrateur.
import { tr } from '../langue.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { connecte } from '../auth.js';
import { siteAutorise, TOUS } from '../acces.js';
import { ErreurFichier } from '../fichiers.js';
import { journaliser } from '../journal.js';
import {
  etatConfiguration, enregistrerVariable, supprimerVariable, creerBase, nouveauMotDePasse, supprimerBase, motDePasseBase, appliquer,
  validerNom, validerValeur, MAX_VALEUR, MAX_VARIABLES, marquerModifiee
} from '../configuration.js';
import { db } from '../db.js';
import { dechiffrer, chiffrer } from '../secrets.js';
import { stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { dossierPublie, type Site } from '../publication.js';

const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;
const paramsVar = { type: 'object', required: ['id', 'variable'], properties: { id: { type: 'integer', minimum: 1 }, variable: { type: 'integer', minimum: 1 } } } as const;
const corpsVariable = {
  type: 'object', additionalProperties: false, required: ['nom'],
  properties: { nom: { type: 'string', maxLength: 64 }, valeur: { type: 'string', maxLength: MAX_VALEUR }, secret: { type: 'boolean' } }
} as const;

async function avecErreurs(reply: FastifyReply, fn: () => Promise<unknown>) {
  try { return await fn(); }
  catch (e) {
    if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message });
    throw e;
  }
}

// Lecture tolérante pour l'aperçu : chaque ligne utile, avec son erreur éventuelle (rien n'est refusé en bloc).
interface LigneEnv { ligne: number; nom: string; valeur: string; erreur: string | null }
export function analyserTexte(texte: string): LigneEnv[] {
  const r: LigneEnv[] = [];
  texte.split(/\r?\n/).forEach((brute, i) => {
    const ligne = brute.trim();
    if (!ligne || ligne.startsWith('#')) return;
    const m = ligne.match(/^(?:export\s+)?([^=\s]+)\s*=\s*(.*)$/);
    if (!m) { r.push({ ligne: i + 1, nom: ligne.slice(0, 40), valeur: '', erreur: tr('variables.expected_format_name_value') }); return; }
    let v = m[2];
    if (/^"(.*)"$/.test(v) || /^'(.*)'$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '');
    let erreur: string | null = null;
    try { validerNom(m[1]); validerValeur(v); } catch (e) { erreur = (e as Error).message; }
    r.push({ ligne: i + 1, nom: m[1], valeur: v, erreur });
  });
  return r;
}
const FICHIERS_ENV = ['.env', '.env.production', '.env.local'];
const SECRET_PROBABLE = /KEY|SECRET|PASSWORD|PASSWD|TOKEN|PASS|PRIVATE|CREDENTIAL/i;

// Texte à analyser : collé (ou lu dans le navigateur), ou un fichier .env de la racine du site dans l'explorateur.
async function texteSource(s: Site, b: { texte?: string; fichier?: string }): Promise<string> {
  if (typeof b.texte === 'string') return b.texte;
  if (!b.fichier || !FICHIERS_ENV.includes(b.fichier)) throw new ErreurFichier(400, tr('variables.file_not_supported'));
  const f = path.join(await dossierPublie(s), b.fichier);
  const st = await stat(f).catch(() => null);
  if (!st || !st.isFile()) throw new ErreurFichier(404, tr('variables.x_not_found_in_the_sites_files', b.fichier));
  if (st.size > 200000) throw new ErreurFichier(413, tr('variables.file_too_large'));
  return readFile(f, 'utf8');
}

async function analyser(s: Site, texte: string) {
  const lignes = analyserTexte(texte);
  const [ex] = await db.query('SELECT id, nom, valeur, secret FROM site_variables WHERE site_id = ?', [s.id]);
  const existantes = new Map((ex as { id: number; nom: string; valeur: string; secret: number }[]).map((x) => [x.nom.toUpperCase(), x]));
  const derniere = new Map<string, number>();
  lignes.forEach((l, i) => { if (!l.erreur) derniere.set(l.nom.toUpperCase(), i); });
  const resultat = lignes.map((l, i) => {
    if (l.erreur) return { ligne: l.ligne, nom: l.nom, statut: 'ignoree', raison: l.erreur };
    const cle = l.nom.toUpperCase();
    if (derniere.get(cle) !== i) return { ligne: l.ligne, nom: l.nom, statut: 'ignoree', raison: tr('variables.replaced_by_a_line_further_down_in') };
    const doublon = lignes.some((x, j) => j < i && !x.erreur && x.nom.toUpperCase() === cle);
    const e = existantes.get(cle);
    if (!e) return { ligne: l.ligne, nom: l.nom, statut: 'nouvelle', valeur: l.valeur, secret_suggere: SECRET_PROBABLE.test(l.nom), doublon };
    let actuelle: string | null = null;
    try { actuelle = dechiffrer(e.valeur); } catch { actuelle = null; }
    const identique = actuelle === l.valeur;
    return {
      ligne: l.ligne, nom: l.nom, statut: identique ? 'identique' : 'differente', secret: !!e.secret, doublon,
      // Une valeur secrète enregistrée ne quitte jamais Core ; celle du fichier est montrée (c'est le fichier de la personne).
      valeur: l.valeur, actuelle: e.secret ? null : actuelle
    };
  });
  const n = (st: string) => resultat.filter((x) => x.statut === st).length;
  return { lignes: resultat, resume: { nouvelles: n('nouvelle'), identiques: n('identique'), differentes: n('differente'), ignorees: n('ignoree') }, max: MAX_VARIABLES };
}

export default async function routesConfiguration(app: FastifyInstance) {
  app.get('/api/sites/:id/configuration', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return { ...(await etatConfiguration(ok.s.id)), gere: ok.a !== 'collaborateur' };
  });

  app.post('/api/sites/:id/variables', { preHandler: connecte, schema: { params: paramsSite, body: corpsVariable } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const b = req.body as { nom: string; valeur?: string; secret?: boolean };
    return avecErreurs(reply, async () => {
      await enregistrerVariable(ok.s.id, b.nom.trim(), b.valeur ?? '', !!b.secret, req.utilisateur!.id, req.ip);
      return reply.code(201).send({ ok: true });
    });
  });

  // Modification : sans « valeur », la valeur actuelle est gardée (utile pour une variable secrète, jamais renvoyée).
  app.put('/api/sites/:id/variables/:variable', { preHandler: connecte, schema: { params: paramsVar, body: corpsVariable } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const id = (req.params as { variable: number }).variable;
    const b = req.body as { nom: string; valeur?: string; secret?: boolean };
    return avecErreurs(reply, async () => {
      let valeur = b.valeur;
      const [l] = await db.query('SELECT valeur, secret FROM site_variables WHERE id = ? AND site_id = ?', [id, ok.s.id]);
      const v = (l as { valeur: string; secret: number }[])[0];
      if (!v) throw new ErreurFichier(404, tr('variables.variable_not_found'));
      if (valeur === undefined) {
        try { valeur = dechiffrer(v.valeur); } catch { throw new ErreurFichier(409, tr('variables.current_value_unreadable_enter_it_again')); }
      }
      // Une variable secrète le reste : on ne la rend pas lisible sans ressaisir sa valeur.
      const secret = b.secret ?? !!v.secret;
      if (v.secret && !secret && b.valeur === undefined) throw new ErreurFichier(400, tr('variables.to_make_a_secret_variable_visible_enter'));
      await enregistrerVariable(ok.s.id, b.nom.trim(), valeur, secret, req.utilisateur!.id, req.ip, id);
      return { ok: true };
    });
  });

  app.delete('/api/sites/:id/variables/:variable', { preHandler: connecte, schema: { params: paramsVar } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return avecErreurs(reply, async () => {
      await supprimerVariable(ok.s.id, (req.params as { variable: number }).variable, req.utilisateur!.id, req.ip);
      return { ok: true };
    });
  });

  // Fichiers .env présents à la racine des fichiers du site (pour proposer leur import).
  app.get('/api/sites/:id/variables/env-files', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const base = await dossierPublie(ok.s);
    const trouves = [];
    for (const f of FICHIERS_ENV) {
      const st = await stat(path.join(base, f)).catch(() => null);
      if (st?.isFile() && st.size <= 200000) trouves.push({ fichier: f, taille: st.size });
    }
    return { fichiers: trouves, source: ok.s.source };
  });

  const corpsSource = { texte: { type: 'string', maxLength: 200000 }, fichier: { type: 'string', maxLength: 40 } } as const;
  app.post('/api/sites/:id/variables/analyze', {
    preHandler: connecte, schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, properties: corpsSource } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return avecErreurs(reply, async () => analyser(ok.s, await texteSource(ok.s, req.body as { texte?: string; fichier?: string })));
  });

  // Import des seules variables choisies dans l'aperçu (ajout ou remplacement) ; tout ou rien.
  // Une variable remplacée qui était secrète le reste ; les variables absentes du fichier ne sont jamais touchées.
  app.post('/api/sites/:id/variables/import', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['choix'], properties: {
      ...corpsSource,
      choix: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'object', additionalProperties: false, required: ['nom'], properties: { nom: { type: 'string', maxLength: 64 }, secret: { type: 'boolean' } } } }
    } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const b = req.body as { texte?: string; fichier?: string; choix: { nom: string; secret?: boolean }[] };
    return avecErreurs(reply, async () => {
      const lignes = analyserTexte(await texteSource(ok.s, b)).filter((l) => !l.erreur);
      const valeurs = new Map<string, LigneEnv>();
      for (const l of lignes) valeurs.set(l.nom.toUpperCase(), l); // la dernière ligne compte
      const [ex] = await db.query('SELECT id, nom, secret FROM site_variables WHERE site_id = ?', [ok.s.id]);
      const existantes = new Map((ex as { id: number; nom: string; secret: number }[]).map((x) => [x.nom.toUpperCase(), x]));
      const vus = new Set<string>();
      let ajoutees = 0; let remplacees = 0;
      for (const c of b.choix) {
        const cle = c.nom.toUpperCase();
        if (vus.has(cle)) throw new ErreurFichier(400, tr('variables.x_is_chosen_twice', c.nom));
        vus.add(cle);
        if (!valeurs.has(cle)) throw new ErreurFichier(400, tr('variables.x_isnt_a_valid_variable_in_this', c.nom));
        if (existantes.has(cle)) remplacees++; else ajoutees++;
      }
      if (existantes.size + ajoutees > MAX_VARIABLES) throw new ErreurFichier(409, tr('variables.x_variables_per_site_at_most', MAX_VARIABLES));
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        for (const c of b.choix) {
          const l = valeurs.get(c.nom.toUpperCase())!;
          const e = existantes.get(c.nom.toUpperCase());
          if (e) await conn.query('UPDATE site_variables SET valeur = ?, secret = ? WHERE id = ?', [chiffrer(l.valeur), e.secret || c.secret ? 1 : 0, e.id]);
          else await conn.query('INSERT INTO site_variables (site_id, nom, valeur, secret) VALUES (?, ?, ?, ?)', [ok.s.id, l.nom, chiffrer(l.valeur), c.secret ? 1 : 0]);
        }
        await conn.commit();
      } catch (e) { await conn.rollback().catch(() => {}); throw e; } finally { conn.release(); }
      await marquerModifiee(ok.s.id);
      await journaliser(req.utilisateur!.id, 'site_variables', String(ok.s.id), tr('variables.import_x_x_added_x_replaced', b.fichier ? tr('variables.from_x', b.fichier) : '', ajoutees, remplacees), req.ip);
      return { ok: true, ajoutees, remplacees };
    });
  });

  app.post('/api/sites/:id/apply', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    if (ok.s.espace_statut !== 'actif') return reply.code(409).send({ erreur: tr('variables.suspended_by_an_administrator_nothing_can_be') });
    return avecErreurs(reply, async () => ({ ok: true, deploiement: await appliquer(ok.s.id, req.utilisateur!.id, req.ip) }));
  });

  app.post('/api/sites/:id/database', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    return avecErreurs(reply, async () => { await creerBase(ok.s.id, req.utilisateur!.id, req.ip); return reply.code(202).send({ ok: true }); });
  });

  app.post('/api/sites/:id/database/password', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    return avecErreurs(reply, async () => { await nouveauMotDePasse(ok.s.id, req.utilisateur!.id, req.ip); return reply.code(202).send({ ok: true }); });
  });

  app.get('/api/sites/:id/database/password', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    return avecErreurs(reply, async () => {
      const m = await motDePasseBase(ok.s.id);
      await journaliser(req.utilisateur!.id, 'site_bdd', ok.s.nom, tr('variables.password_shown'), req.ip);
      reply.header('Cache-Control', 'no-store');
      return { mot_de_passe: m };
    });
  });

  app.delete('/api/sites/:id/database', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    return avecErreurs(reply, async () => { await supprimerBase(ok.s.id, req.utilisateur!.id, req.ip); return { ok: true }; });
  });
}
