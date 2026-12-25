import { domainesDuSite, manque, PAR_SITE } from '../domaines.js';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { cartesDe, CONTENUS, COULEURS, dossierImages, imageCarte, visitesComptees, visitesDe } from '../cartes.js';
import { tr, libelleSource } from '../langue.js';
import type { FastifyInstance } from 'fastify';
import { imageReservee } from '../compose.js';
import { db } from '../db.js';
import { roles, type Utilisateur, connecte, estAdmin } from '../auth.js';
import { journaliser } from '../journal.js';
import { ajouterTache, type TypeTache } from '../taches.js';
import { limiteGenerale, REQUETES_MAX } from '../protection.js';
import { config } from '../config.js';
import { siteAutorise, TOUS } from '../acces.js';
import { nettoyerVersion, dossierPublie, publierImage, dossiersAPublier } from '../publication.js';
import { effectif, VERSIONS, validerCommande } from '../environnement.js';
import { nettoyerDossier } from '../git.js';
import { existe, fichierArchive, ErreurFichier } from '../fichiers.js';
import { renommer, libererAlias, aliasDe } from '../renommer.js';
import { disqueEspace } from '../disque.js';
import { decrire, peutSuspendre, peutLever, type Suspension } from '../suspensions.js';

// Une image Docker publique : nom[:étiquette], avec registre et dossiers facultatifs (ex. ghcr.io/org/app:1.2).
export const FORMAT_IMAGE = /^(?:[a-z0-9.-]+(?::\d+)?\/)?[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?$/;
// Suspension du site et de son espace, telles que la personne connectée doit les voir.
async function infoSuspensions(u: Utilisateur, siteId: number) {
  const [l] = await db.query(
    `SELECT s.suspendu_le, s.suspendu_par, s.suspendu_role, s.suspension_motif,
            e.suspendu_le AS e_le, e.suspendu_par AS e_par, e.suspendu_role AS e_role, e.suspension_motif AS e_motif, e.statut AS e_statut,
            e.proprietaire_id, p.role AS proprietaire_role
       FROM sites s JOIN espaces e ON e.id = s.espace_id JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE s.id = ?`, [siteId]);
  const x = (l as Record<string, never>[])[0] as Record<string, unknown>;
  const site = await decrire(u, x as unknown as Suspension, Number(x.proprietaire_id), String(x.proprietaire_role));
  const espace = x.e_statut === 'suspendu' ? await decrire(u, { suspendu_le: (x.e_le as Date) ?? new Date(0), suspendu_par: x.e_par as number | null, suspendu_role: x.e_role as string | null, suspension_motif: x.e_motif as string | null }, Number(x.proprietaire_id), String(x.proprietaire_role)) : null;
  return { site: estAdmin(u) || site.active ? site : { active: false }, espace };
}

async function resumeDisque(espaceId: number, disqueGo: number) {
  const { octets, limite_octets, niveau } = await disqueEspace(espaceId, disqueGo);
  return { octets, limite_octets, niveau };
}

async function configAAppliquer(siteId: number): Promise<boolean> {
  const [l] = await db.query(
    `SELECT s.config_modifiee_le > d.cree_le AS a FROM sites s JOIN deploiements d ON d.id = s.deploiement_actif WHERE s.id = ? AND s.config_modifiee_le IS NOT NULL`, [siteId]);
  return !!(l as { a: number }[])[0]?.a;
}
const paramsSite = { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } } as const;

export default async function routesSites(app: FastifyInstance) {
  app.get('/api/sites/:id', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const s = ok.s;
    const [deps] = await db.query(
      `SELECT d.id, d.numero, d.version, d.notes, d.git_commit, d.git_message, d.environnement, d.journal IS NOT NULL AS a_journal, d.type, d.origine, d.restaure_de, d.image, d.port, d.port_detecte, d.statut, d.message, d.cree_le, d.fini_le,
              d.archive IS NOT NULL AS archive, u.nom AS auteur, r.numero AS restaure_numero
         FROM deploiements d LEFT JOIN utilisateurs u ON u.id = d.cree_par LEFT JOIN deploiements r ON r.id = d.restaure_de
        WHERE d.site_id = ? ORDER BY d.id DESC LIMIT 30`, [s.id]);
    const liste = deps as { id: number; type: string; archive: number; statut: string }[];
    const versions = [];
    for (const d of liste) {
      versions.push({ ...d, actif: d.id === s.deploiement_actif, restaurable: d.statut === 'reussi' && (d.type === 'image'
      ? s.source === 'image' && (!d.archive || !!(await existe(fichierArchive(d.id))))
      : s.source !== 'image' && !!d.archive && !!(await existe(fichierArchive(d.id)))) });
    }
    const [pr] = await db.query('SELECT id, nom FROM utilisateurs WHERE id = ?', [s.proprietaire_id]);
    return {
      proprietaire: (pr as { id: number; nom: string }[])[0],
      site: {
        id: s.id, espace_id: s.espace_id, nom: s.nom, statut: s.statut, type: s.type, image: s.image, port: s.port, source: s.source,
        publication_auto: !!s.publication_auto, deploiement_actif: s.deploiement_actif, etat_detail: s.etat_detail, etat_le: s.etat_le, muet_depuis: s.muet_depuis
      },
      git: s.source === 'git' ? {
        url: s.git_url, branche: s.git_branche, dossier: s.git_dossier, commit: s.git_commit, message: s.git_message, commit_le: s.git_commit_le,
        recupere_le: s.git_recupere_le, erreur: s.git_erreur, cle: s.git_cle_publique, auto: !!s.git_auto,
        webhook: s.git_webhook ? `${config.urlPublique}/api/webhook/git/${s.git_webhook}` : null, webhook_le: s.git_webhook_le,
        conflits: (() => { try { return JSON.parse(s.git_conflits ?? '[]'); } catch { return []; } })()
      } : null,
      environnement: s.source === 'image' ? null : {
        reglages: { type: s.env_type, version: s.env_version, installer: s.env_installer, construire: s.env_construire, demarrer: s.env_demarrer, port: s.env_port, sortie: s.env_sortie },
        effectif: await effectif(s, await dossierPublie(s)), versions: VERSIONS
      },
      config_a_appliquer: await configAAppliquer(s.id), base_prete: ((await db.query("SELECT 1 FROM site_bases WHERE site_id = ? AND statut = 'prete'", [s.id]))[0] as unknown[]).length > 0, dossiers_a_publier: await dossiersAPublier(s),
      suspension: await infoSuspensions(req.utilisateur!, s.id), disque: await resumeDisque(s.espace_id, s.disque_go), alias: (await aliasDe(s.id)) ?? null, domaines: { actif: !!config.domaines.mode, manque: config.domaines.mode ? manque() : null, max: PAR_SITE, liste: await domainesDuSite(s.id, s.nom) },
      requetes: { site: s.limite_requetes, generale: await limiteGenerale() },
      carte: (await cartesDe(req.utilisateur!.id, [s.id])).get(s.id), visites: (await visitesDe([s.id], 30)).get(s.id), comptage: visitesComptees(),
      adresse: `https://${s.nom}.${config.domaineSites}`, acces: ok.a, espace_actif: s.espace_statut === 'actif', deploiements: versions,
      envoi_max_mo: config.envoiMaxMo
    };
  });

  // Apparence de la carte (livraison 024). Contenu : pour la personne connectée. Couleur : pour tous ceux qui voient le site.
  app.patch('/api/sites/:id/card', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { contenu: { type: 'string', enum: CONTENUS }, couleur: { type: 'string', enum: COULEURS } } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const { contenu, couleur } = req.body as { contenu?: string; couleur?: string };
    if (contenu) await db.query('INSERT INTO cartes (utilisateur_id, site_id, contenu) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE contenu = VALUES(contenu)', [req.utilisateur!.id, ok.s.id, contenu]);
    if (couleur) await db.query('UPDATE sites SET couleur = ? WHERE id = ?', [couleur, ok.s.id]);
    return { ok: true };
  });

  // Image de la carte : déjà réduite par le navigateur, en JPEG. Commune au site.
  app.put('/api/sites/:id/card/image', {
    preHandler: connecte, bodyLimit: 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: '10 minutes' } },
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['image'], properties: { image: { type: 'string', maxLength: 900000, pattern: '^[A-Za-z0-9+/]+={0,2}$' } } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const octets = Buffer.from((req.body as { image: string }).image, 'base64');
    if (octets.length < 100 || octets[0] !== 0xff || octets[1] !== 0xd8 || octets[2] !== 0xff) return reply.code(400).send({ erreur: tr('card.this_file_isnt_an_image') });
    await mkdir(dossierImages(), { recursive: true });
    await writeFile(`${imageCarte(ok.s.id)}.tmp`, octets); await rename(`${imageCarte(ok.s.id)}.tmp`, imageCarte(ok.s.id));
    await db.query('UPDATE sites SET image_carte = NOW() WHERE id = ?', [ok.s.id]);
    return { ok: true };
  });
  app.delete('/api/sites/:id/card/image', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    await rm(imageCarte(ok.s.id), { force: true });
    await db.query('UPDATE sites SET image_carte = NULL WHERE id = ?', [ok.s.id]);
    return { ok: true };
  });
  app.get('/api/sites/:id/card/image', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const octets = await readFile(imageCarte(ok.s.id)).catch(() => null);
    if (!octets) return reply.code(404).send({ erreur: tr('api.not_found') });
    return reply.type('image/jpeg').header('Content-Security-Policy', "default-src 'none'; sandbox").send(octets);
  });

  // Limite de requêtes par visiteur de ce site (administrateurs) : null = valeur générale, 0 = aucune.
  app.patch('/api/sites/:id/visitor-limit', {
    preHandler: roles('super_admin', 'admin'),
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['requetes'], properties: { requetes: { type: ['integer', 'null'], minimum: 0, maximum: REQUETES_MAX } } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const n = (req.body as { requetes: number | null }).requetes;
    await db.query('UPDATE sites SET limite_requetes = ? WHERE id = ?', [n, ok.s.id]);
    await journaliser(req.utilisateur!.id, 'site_limite', `${ok.s.nom}.${config.domaineSites}`, n === null ? tr('site.general_value') : String(n), req.ip);
    return { ok: true };
  });

  // Réglages du site : publication automatique (tout membre), source (propriétaire ou administrateur).
  app.patch('/api/sites/:id', {
    preHandler: connecte,
    schema: {
      params: paramsSite,
      body: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: {
          publication_auto: { type: 'boolean' }, source: { type: 'string', enum: ['fichiers', 'git', 'image', 'compose'] },
          env: {
            type: 'object', additionalProperties: false,
            properties: {
              type: { type: 'string', enum: ['auto', 'statique', 'php', 'node', 'construit'] }, version: { type: ['string', 'null'], maxLength: 10 },
              installer: { type: ['string', 'null'], maxLength: 300 }, construire: { type: ['string', 'null'], maxLength: 300 },
              demarrer: { type: ['string', 'null'], maxLength: 300 }, port: { type: ['integer', 'null'], minimum: 1, maximum: 65535 },
              sortie: { type: ['string', 'null'], maxLength: 300 }
            }
          }
        }
      }
    }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const b = req.body as { publication_auto?: boolean; source?: 'fichiers' | 'image'; env?: { type?: string; version?: string | null; installer?: string | null; construire?: string | null; demarrer?: string | null; port?: number | null; sortie?: string | null } };
    if (b.source !== undefined && ok.a === 'collaborateur') return reply.code(403).send({ erreur: tr('site.only_the_owner_of_the_space_can_2') });
    if (b.source !== undefined && ok.s.statut === 'deploiement') return reply.code(409).send({ erreur: tr('site.a_publication_is_in_progress') });
    if (b.publication_auto !== undefined) await db.query('UPDATE sites SET publication_auto = ? WHERE id = ?', [b.publication_auto ? 1 : 0, ok.s.id]);
    if (b.env) {
      try {
        const e = b.env;
        const version = e.version ?? null;
        if (version && ![...VERSIONS.php, ...VERSIONS.node].includes(version)) return reply.code(400).send({ erreur: tr('site.unknown_version') });
        await db.query(
          `UPDATE sites SET env_type = ?, env_version = ?, env_installer = ?, env_construire = ?, env_demarrer = ?, env_port = ?, env_sortie = ? WHERE id = ?`,
          [e.type ?? 'auto', version, validerCommande(e.installer, tr('site.install_command')), validerCommande(e.construire, tr('site.build_command')),
            validerCommande(e.demarrer, tr('site.start_command')), e.port ?? null, nettoyerDossier(e.sortie), ok.s.id]);
      } catch (x) { if (x instanceof ErreurFichier) return reply.code(x.code).send({ erreur: x.message }); throw x; }
      await journaliser(req.utilisateur!.id, 'site_environnement', `${ok.s.nom}.${config.domaineSites}`, b.env.type ?? 'auto', req.ip);
    }
    if (b.source !== undefined && b.source !== ok.s.source) {
      await db.query("UPDATE sites SET source = ?, git_branche = COALESCE(git_branche, 'main') WHERE id = ?", [b.source, ok.s.id]);
      await journaliser(req.utilisateur!.id, 'site_source', `${ok.s.nom}.${config.domaineSites}`, `${libelleSource(ok.s.source)} → ${libelleSource(b.source)}`, req.ip);
    }
    return { ok: true };
  });

  // Mise en ligne d'une image Docker publique, sur le port interne indiqué, ou celui que l'image déclare.
  app.post('/api/sites/:id/image', {
    preHandler: connecte,
    schema: {
      params: paramsSite,
      body: {
        type: 'object', additionalProperties: false, required: ['image'],
        properties: { image: { type: 'string', minLength: 1, maxLength: 255 }, port: { type: 'integer', minimum: 1, maximum: 65535 }, version: { type: 'string', maxLength: 60 }, notes: { type: 'string', maxLength: 500 } }
      }
    }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    if (ok.s.source !== 'image') return reply.code(409).send({ erreur: tr('site.this_site_isnt_published_from_a_docker') });
    if (ok.s.espace_statut !== 'actif') return reply.code(409).send({ erreur: tr('variables.suspended_by_an_administrator_nothing_can_be') });
    if (ok.s.statut === 'deploiement') return reply.code(409).send({ erreur: tr('publish.a_publication_is_already_in_progress_wait') });
    const port = (req.body as { port?: number }).port ?? null;
    const image = (req.body as { image: string }).image.trim();
    if (!FORMAT_IMAGE.test(image)) return reply.code(400).send({ erreur: tr('folders.invalid_image_name_example_nginx_1_27') });
    if (imageReservee(image)) return reply.code(400).send({ erreur: tr('runtime.this_image_name_is_reserved_for_hostrae') });
    let dep;
    try {
      const b = req.body as { version?: string; notes?: string };
      dep = await publierImage(ok.s.id, image, port, req.utilisateur!.id, req.ip, { version: nettoyerVersion(b.version), notes: b.notes ?? null });
    } catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
    return reply.code(202).send({ deploiement: dep.id, numero: dep.numero, version: dep.version });
  });

  // Journal de construction d'une version (installation, construction, démarrage).
  app.get('/api/sites/:id/deployments/:dep/log', {
    preHandler: connecte,
    schema: { params: { type: 'object', required: ['id', 'dep'], properties: { id: { type: 'integer', minimum: 1 }, dep: { type: 'integer', minimum: 1 } } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, TOUS);
    if (!ok) return;
    const [l] = await db.query('SELECT version, statut, environnement, journal FROM deploiements WHERE id = ? AND site_id = ?', [(req.params as { dep: number }).dep, ok.s.id]);
    const d = (l as { version: string; statut: string; environnement: string | null; journal: string | null }[])[0];
    if (!d) return reply.code(404).send({ erreur: tr('publish.version_not_found') });
    return d;
  });

  // Renommer : propriétaire ou administrateur ; l'ancienne adresse redirige 30 jours vers la nouvelle.
  app.post('/api/sites/:id/rename', {
    preHandler: connecte,
    schema: { params: paramsSite, body: { type: 'object', additionalProperties: false, required: ['nom'], properties: { nom: { type: 'string', minLength: 1, maxLength: 60 } } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    try { return await renommer(ok.s.id, (req.body as { nom: string }).nom, req.utilisateur!.id, req.ip); }
    catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
  });
  app.delete('/api/sites/:id/alias', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin', 'proprietaire']);
    if (!ok) return;
    try { await libererAlias(ok.s.id, req.utilisateur!.id, req.ip); return { ok: true }; }
    catch (e) { if (e instanceof ErreurFichier) return reply.code(e.code).send({ erreur: e.message }); throw e; }
  });

  // Suspendre un site seul : arrêté, et ni son propriétaire ni ses collaborateurs ne peuvent le relancer ou le modifier.
  app.post('/api/sites/:id/suspension', {
    preHandler: roles('super_admin', 'admin'),
    schema: { params: paramsSite, body: { type: ['object', 'null'], additionalProperties: false, properties: { motif: { type: 'string', maxLength: 255 } } } }
  }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin']);
    if (!ok) return;
    const [l] = await db.query('SELECT s.suspendu_le, p.role FROM sites s JOIN espaces e ON e.id = s.espace_id JOIN utilisateurs p ON p.id = e.proprietaire_id WHERE s.id = ?', [ok.s.id]);
    const x = (l as { suspendu_le: Date | null; role: string }[])[0];
    if (x.suspendu_le) return reply.code(409).send({ erreur: tr('site.this_site_is_already_suspended') });
    if (!peutSuspendre(req.utilisateur!, x.role)) return reply.code(403).send({ erreur: tr('site.only_the_super_administrator_can_suspend_the') });
    const motif = ((req.body as { motif?: string } | null)?.motif ?? '').trim() || null;
    await db.query('UPDATE sites SET suspendu_le = NOW(), suspendu_par = ?, suspendu_role = ?, suspension_motif = ? WHERE id = ?', [req.utilisateur!.id, req.utilisateur!.role, motif, ok.s.id]);
    if (ok.s.type) await ajouterTache('arreter', ok.s.nom, { espace_id: ok.s.espace_id }, req.utilisateur!.id);
    await journaliser(req.utilisateur!.id, 'site_suspendu', `${ok.s.nom}.${config.domaineSites}`, motif, req.ip);
    return { ok: true };
  });

  app.delete('/api/sites/:id/suspension', { preHandler: roles('super_admin', 'admin'), schema: { params: paramsSite } }, async (req, reply) => {
    const ok = await siteAutorise(req, reply, ['admin']);
    if (!ok) return;
    const [l] = await db.query(
      `SELECT s.suspendu_le, s.suspendu_par, s.suspendu_role, s.suspension_motif, e.proprietaire_id, e.statut AS e_statut
         FROM sites s JOIN espaces e ON e.id = s.espace_id WHERE s.id = ?`, [ok.s.id]);
    const x = (l as (Suspension & { proprietaire_id: number; e_statut: string })[])[0];
    if (!x.suspendu_le) return reply.code(409).send({ erreur: tr('site.this_site_isnt_suspended') });
    if (!peutLever(req.utilisateur!, x, x.proprietaire_id)) {
      return reply.code(403).send({ erreur: x.suspendu_role === 'super_admin' ? tr('space.suspended_by_the_super_administrator_only_th') : tr('space.another_administrator_must_lift_a_suspension') });
    }
    await db.query('UPDATE sites SET suspendu_le = NULL, suspendu_par = NULL, suspendu_role = NULL, suspension_motif = NULL WHERE id = ?', [ok.s.id]);
    if (ok.s.type && ok.s.deploiement_actif && x.e_statut === 'actif') await ajouterTache('demarrer', ok.s.nom, { espace_id: ok.s.espace_id }, req.utilisateur!.id);
    await journaliser(req.utilisateur!.id, 'site_reactive', `${ok.s.nom}.${config.domaineSites}`, null, req.ip);
    return { ok: true };
  });

    // Arrêter, démarrer, demander les journaux : tâches pour l'agent.
  const actions: [string, TypeTache, string][] = [['stop', 'arreter', 'site_arrete'], ['start', 'demarrer', 'site_demarre'], ['logs', 'journaux', 'site_journaux']];
  for (const [chemin, type, action] of actions) {
    app.post(`/api/sites/:id/${chemin}`, { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
      const ok = await siteAutorise(req, reply, TOUS);
      if (!ok) return;
      if (!ok.s.type) return reply.code(409).send({ erreur: tr('site.this_site_has_never_been_online') });
      if (type === 'demarrer' && ok.s.espace_statut !== 'actif') return reply.code(409).send({ erreur: tr('variables.suspended_by_an_administrator_nothing_can_be') });
      const tache = await ajouterTache(type, ok.s.nom, { espace_id: ok.s.espace_id }, req.utilisateur!.id);
      if (type !== 'journaux') await journaliser(req.utilisateur!.id, action, `${ok.s.nom}.${config.domaineSites}`, null, req.ip);
      return reply.code(202).send({ tache });
    });
  }

  // Suivi d'une tâche (journaux notamment) par la personne qui l'a demandée, ou un administrateur.
  app.get('/api/tasks/:id', { preHandler: connecte, schema: { params: paramsSite } }, async (req, reply) => {
    const [l] = await db.query('SELECT id, type, statut, resultat, cree_par FROM taches WHERE id = ?', [(req.params as { id: number }).id]);
    const t = (l as { id: number; type: string; statut: string; resultat: string | null; cree_par: number }[])[0];
    if (!t || (t.cree_par !== req.utilisateur!.id && !estAdmin(req.utilisateur))) return reply.code(404).send({ erreur: tr('runtime.task_not_found') });
    return { id: t.id, type: t.type, statut: t.statut, resultat: t.resultat };
  });
}
