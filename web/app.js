'use strict';
// Interface Hostrae : page unique, sans dépendance. Tout texte venant du serveur est inséré via textContent.
// Textes : tr('clé', valeurs…), pris dans lang/<code>.json (window.LANGUE, chargé avant ce fichier dans la langue de la personne).
const LANGUE = window.LANGUE;
const tr = (cle, ...v) => (LANGUE.textes[cle] ?? cle).replace(/\{(\d+)\}/g, (m, i) => (v[i] === undefined ? m : String(v[i] ?? '')));

const ROLES = { super_admin: tr('ui.super_administrator'), admin: tr('ui.administrator'), utilisateur: tr('ui.user'), collaborateur: tr('ui.collaborator') };
const etat = { moi: null };

function h(tag, attrs, ...enfants) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'css') el.style.cssText = v; // par le script : la politique de sécurité refuse les attributs « style »
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const e of enfants.flat()) if (e !== null && e !== undefined && e !== false) el.append(e instanceof Node ? e : String(e));
  return el;
}

async function api(methode, url, corps) {
  const r = await fetch(url, {
    method: methode,
    credentials: 'same-origin',
    headers: corps ? { 'Content-Type': 'application/json' } : {},
    body: corps ? JSON.stringify(corps) : undefined
  });
  let donnees = {};
  try { donnees = await r.json(); } catch { /* réponse vide */ }
  if (!r.ok) { const e = new Error(donnees.erreur || tr('ui.error_x', r.status)); e.status = r.status; throw e; }
  return donnees;
}

const date = (d) => (d ? new Date(d).toLocaleString(LANGUE.locale, { dateStyle: 'short', timeStyle: 'short' }) : '');
const [DEUX_POINTS, POUR_CENT] = LANGUE.code === 'fr' ? [' : ', ' %'] : [': ', '%'];
const citer = (x) => (LANGUE.code === 'fr' ? `« ${x} »` : `“${x}”`);
const estAdmin = () => ['super_admin', 'admin'].includes(etat.moi?.role);
const racine = () => document.getElementById('app');
function afficher(...noeuds) { racine().replaceChildren(...noeuds.filter((n) => n != null && n !== false)); montrerOnglets(); }
// Sur un petit écran, les onglets défilent : celui de la page affichée doit être visible.
function montrerOnglets() { for (const n of document.querySelectorAll('.onglets')) { const a = n.querySelector('.actif'); if (a) n.scrollLeft = a.offsetLeft - n.offsetLeft - (n.clientWidth - a.offsetWidth) / 2; } }

// Formulaire générique : désactive le bouton pendant l'envoi et affiche l'erreur.
function formulaire(champs, libelle, action) {
  const msg = h('p', { class: 'erreur', role: 'alert' });
  const bouton = h('button', { class: 'principal', type: 'submit' }, libelle);
  const f = h('form', {
    onsubmit: async (ev) => {
      ev.preventDefault(); msg.textContent = ''; msg.className = 'erreur'; bouton.disabled = true;
      try { await action(new FormData(f), msg); } catch (e) { msg.textContent = e.message; } finally { bouton.disabled = false; }
    }
  }, champs, msg, bouton);
  return f;
}
const champ = (libelle, attrs) => h('label', {}, libelle, h('input', attrs));

// Dessins : tracés dans une boîte de 24 par défaut.
function dessin(classe, formes, boite = '0 0 24 24') {
  const ns = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', boite); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', classe);
  for (const [nom, attrs] of formes) { const e = document.createElementNS(ns, nom); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); svg.append(e); }
  return svg;
}
const logo = () => dessin('logo', [['rect', { width: 30, height: 38, rx: 7, class: 'logo-boite' }], ['rect', { x: 5, y: 5, width: 20, height: 15, rx: 4, fill: '#ff6a2b' }], ['circle', { cx: 15, cy: 28.5, r: 3, fill: '#4dff9a' }]], '0 0 30 38');
const ICONES = {
  sites: [['rect', { x: 3, y: 3, width: 8, height: 8, rx: 2 }], ['rect', { x: 13, y: 3, width: 8, height: 8, rx: 2 }], ['rect', { x: 3, y: 13, width: 8, height: 8, rx: 2 }], ['rect', { x: 13, y: 13, width: 8, height: 8, rx: 2 }]],
  reglages: [['path', { d: 'M3 7h8M17 7h4M3 17h4M13 17h8' }], ['circle', { cx: 14, cy: 7, r: 3 }], ['circle', { cx: 10, cy: 17, r: 3 }]],
  compte: [['circle', { cx: 12, cy: 8, r: 4.5 }], ['path', { d: 'M4 21q0-7 8-7t8 7' }]],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]], coche: [['path', { d: 'm5 12.5 4.5 5L19 7' }]], croix: [['path', { d: 'M6 6l12 12M18 6 6 18' }]], info: [['path', { d: 'M12 11v6M12 7v.01' }]], chevron: [['path', { d: 'm6 9.500 6 6 6-6' }]],
  lune: [['path', { d: 'M20.500 14.500A9 9 0 0 1 9.500 3.500a9 9 0 1 0 11 11z', class: 'plein' }]],
  soleil: [['circle', { cx: 12, cy: 12, r: 4.5, class: 'plein' }], ['path', { d: 'M12 2v2M12 20v2M2 12h2M20 12h2M4.900 4.900l1.400 1.400M17.700 17.700l1.400 1.400M4.900 19.100l1.400-1.400M17.700 6.300l1.400-1.400' }]]
};
const ico = (nom) => dessin('trait', ICONES[nom]);
const themeActuel = () => (document.documentElement.dataset.theme === 'sombre' ? 'sombre' : 'clair');
function changerTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('hostrae-theme', t); } catch { /* stockage indisponible : le choix vaut pour cette page */ }
  window.dispatchEvent(new CustomEvent('hostrae-theme', { detail: t }));
}

// ---------- Langue (livraison 021) ----------
// Les textes sont chargés avec la page : si la personne qui se connecte lit une autre langue, la page est rechargée une fois.
function langueAChanger(moi) {
  if (!moi?.langue || moi.langue === LANGUE.code || !LANGUE.langues.some((l) => l.code === moi.langue)) { try { sessionStorage.removeItem('hostrae-langue'); } catch { /* navigation privée */ } return false; }
  let essai = ''; try { essai = sessionStorage.getItem('hostrae-langue') || ''; sessionStorage.setItem('hostrae-langue', moi.langue); } catch { /* navigation privée */ }
  if (essai === moi.langue) return false; // déjà rechargée pour cette langue : pas de boucle
  location.reload(); return true;
}
// Une langue de plus dans lang/ = une ligne de plus ici. Hors connexion : choix gardé sur cet appareil, qu'un nouveau compte reprend.
async function choisirLangue(code, adresse) {
  if (code === LANGUE.code) return;
  if (etat.moi) { try { await api('PATCH', '/api/me/language', { langue: code }); } catch (e) { notifier(e.message, true); return; } }
  else { document.cookie = `hostrae_langue=${code}; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`; if (adresse) history.replaceState(null, '', adresse); }
  location.reload();
}
const listeLangues = (adresse) => h('div', { class: 'liste-langues' }, LANGUE.langues.map((l) => h('button', { type: 'button', lang: l.code, 'aria-pressed': String(l.code === LANGUE.code), onclick: () => choisirLangue(l.code, adresse) }, l.nom, l.code === LANGUE.code && ico('coche'))));
const menuLangue = (adresse) => h('details', { class: 'menu-langue' }, h('summary', { 'aria-label': tr('ui.language_x', LANGUE.langues.find((l) => l.code === LANGUE.code)?.nom ?? LANGUE.code) }, LANGUE.code.toUpperCase(), ico('chevron')), listeLangues(adresse));
document.addEventListener('click', (e) => { for (const d of document.querySelectorAll('details.menu-langue[open]')) if (!d.contains(e.target)) d.open = false; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') for (const d of document.querySelectorAll('details.menu-langue[open]')) { d.open = false; d.querySelector('summary').focus(); } });

// ---------- Pages hors connexion ----------
// adresse : celle à garder si la langue change (le jeton d'un lien a quitté la barre d'adresse).
// AGPL, article 13 : le code source est proposé à toute personne qui utilise Hostrae.
const lienSource = () => h('p', { class: 'doux petit source' }, tr('ui.hostrae_is_free_software'), ' ', h('a', { href: document.documentElement.dataset.source, target: '_blank', rel: 'noopener' }, tr('ui.source_code')));
function pageDehors(titre, adresse, ...contenu) {
  afficher(h('div', { class: 'dehors' },
    h('main', { class: 'dehors-page' }, h('div', { class: 'dehors-tete' }, h('span', { class: 'marque' }, logo(), 'Hostrae'), h('div', { class: 'outils' }, boutonTheme(), menuLangue(adresse))),
      h('div', { class: 'dehors-corps' }, h('h1', {}, titre), contenu), lienSource()),
    h('div', { class: 'dehors-image', 'aria-hidden': 'true' })));
}
function pageConnexion() {
  document.title = tr('auth.sign_in_hostrae');
  pageDehors(tr('auth.sign_in'), null,
    formulaire([
      champ(tr('auth.email'), { name: 'email', type: 'email', autocomplete: 'username', required: true }),
      champ(tr('auth.password'), { name: 'mot_de_passe', type: 'password', autocomplete: 'current-password', required: true })
    ], tr('auth.sign_in_2'), async (d) => {
      const r = await api('POST', '/api/login', { email: d.get('email'), mot_de_passe: d.get('mot_de_passe') });
      etat.moi = r.utilisateur; location.hash = '#/'; if (!langueAChanger(etat.moi)) demarrer();
    }),
    h('p', {}, h('button', { type: 'button', class: 'lien-bouton', onclick: pageOubli }, tr('auth.forgot_password'))),
    h('p', { class: 'doux' }, tr('auth.no_account_yet_hostrae_is_invitation_only')));
}

// Mot de passe oublié (livraison 024) : un lien par e-mail, si l'envoi est réglé.
async function pageOubli() {
  document.title = tr('auth.forgot_password_hostrae');
  const { possible } = await api('GET', '/api/forgot-password').catch(() => ({ possible: false }));
  const retour = h('p', {}, h('button', { type: 'button', class: 'lien-bouton', onclick: pageConnexion }, tr('auth.back_to_sign_in')));
  if (!possible) return pageDehors(tr('auth.forgot_password'), null, h('p', {}, tr('auth.ask_an_administrator_for_a_link')), retour);
  return pageDehors(tr('auth.forgot_password'), null, h('p', { class: 'doux' }, tr('auth.we_will_email_you_a_link')),
    formulaire([champ(tr('auth.email'), { name: 'email', type: 'email', autocomplete: 'username', required: true })], tr('auth.send_the_link'), async (d, msg) => {
      await api('POST', '/api/forgot-password', { email: d.get('email') });
      msg.className = 'succes'; msg.textContent = tr('auth.if_an_account_uses_this_address');
      msg.parentNode.querySelector('button[type=submit]').hidden = true;
    }), retour);
}

function pageInvitation() {
  document.title = tr('auth.invitation_hostrae');
  const jeton = location.hash.slice(1);
  history.replaceState(null, '', '/invitation'); // le jeton quitte la barre d'adresse
  pageDehors(tr('auth.create_your_account'), `/invitation#${jeton}`,
    h('p', { class: 'doux' }, tr('auth.choose_your_name_and_a_password_of')),
    formulaire([
      champ(tr('auth.your_name'), { name: 'nom', autocomplete: 'name', required: true, maxlength: 100 }),
      champ(tr('auth.password'), { name: 'mdp', type: 'password', autocomplete: 'new-password', required: true, minlength: 12 }),
      champ(tr('auth.confirm_password'), { name: 'mdp2', type: 'password', autocomplete: 'new-password', required: true, minlength: 12 })
    ], tr('auth.create_my_account'), async (d) => {
      if (d.get('mdp') !== d.get('mdp2')) throw new Error(tr('auth.the_two_passwords_dont_match'));
      const r = await api('POST', '/api/invitations/accept', { jeton, nom: d.get('nom'), mot_de_passe: d.get('mdp') });
      etat.moi = r.utilisateur; history.replaceState(null, '', '/#/'); if (!langueAChanger(etat.moi)) demarrer();
    }));
}

function pageReinitialisation() {
  document.title = tr('auth.new_password_hostrae');
  const jeton = location.hash.slice(1);
  history.replaceState(null, '', '/reset-password'); // le jeton quitte la barre d'adresse
  pageDehors(tr('auth.choose_a_new_password'), `/reset-password#${jeton}`,
    h('p', { class: 'doux' }, tr('auth.at_least_12_characters_your_other_devices')),
    formulaire([
      champ(tr('auth.new_password'), { name: 'mdp', type: 'password', autocomplete: 'new-password', required: true, minlength: 12 }),
      champ(tr('auth.confirm_password'), { name: 'mdp2', type: 'password', autocomplete: 'new-password', required: true, minlength: 12 })
    ], tr('auth.save'), async (d, msg) => {
      if (!jeton) throw new Error(tr('auth.incomplete_link_open_the_link_you_received'));
      if (d.get('mdp') !== d.get('mdp2')) throw new Error(tr('auth.the_two_passwords_dont_match'));
      await api('POST', '/api/password-reset', { jeton, mot_de_passe: d.get('mdp') });
      msg.className = 'succes'; msg.replaceChildren(tr('auth.password_saved'), h('a', { href: '/' }, tr('auth.sign_in_2')));
      msg.parentNode.querySelector('button[type=submit]').hidden = true;
    }));
}

// ---------- Espace connecté ----------
const PAGES = {
  '/': { titre: tr('ui.my_sites'), page: pageAccueil },
  '/account': { titre: tr('ui.my_account'), page: pageCompte }
};

// Bouton clair / sombre : la lune en mode clair (passer en sombre), le soleil en mode sombre (passer en clair).
function boutonTheme() {
  const b = h('button', { type: 'button', class: 'bouton-theme', onclick: () => { changerTheme(themeActuel() === 'sombre' ? 'clair' : 'sombre'); dessiner(); } });
  const dessiner = () => {
    const sombre = themeActuel() === 'sombre';
    b.replaceChildren(ico(sombre ? 'soleil' : 'lune')); b.setAttribute('aria-label', sombre ? tr('ui.switch_to_light_mode') : tr('ui.switch_to_dark_mode')); b.title = sombre ? tr('ui.light_mode') : tr('ui.dark_mode');
  };
  dessiner();
  window.addEventListener('hostrae-theme', () => { if (b.isConnected) dessiner(); });
  return b;
}
async function seDeconnecter() { await api('POST', '/api/logout').catch(() => {}); etat.moi = null; pageConnexion(); }

// Barre de menu : « Mes sites » pour tout le monde, « Administration » à part pour les administrateurs,
// avec son propre sous-menu ; le compte, le thème et la déconnexion à droite.
function cadre(chemin, contenu, large = false) {
  const admin = chemin.startsWith('/admin');
  const lien = (href, texte, actif) => h('a', { href, class: actif ? 'actif' : '', 'aria-current': actif ? 'page' : false }, texte);
  const compte = chemin === '/account';
  const menuAdmin = (classe) => h('nav', { class: classe, 'aria-label': tr('ui.administration_menu') }, Object.entries(PAGES_ADMIN).map(([c, p]) => lien(`#${c}`, p.titre, c === chemin || (c !== '/admin' && chemin.startsWith(`${c}/`)))));
  const bas = (href, nom, texte, actif) => h('a', { href, class: actif ? 'actif' : '', 'aria-current': actif ? 'page' : false }, ico(nom), texte);
  return [
    h('header', { class: 'entete' }, h('div', { class: 'entete-in' },
      h('a', { class: 'marque', href: '#/' }, logo(), 'Hostrae'),
      h('nav', { class: 'menu-haut', 'aria-label': tr('ui.main_menu') },
        lien('#/', tr('ui.my_sites'), !admin && !compte),
        estAdmin() && lien('#/admin', tr('ui.administration'), admin)),
      h('div', { class: 'outils' }, boutonTheme(), menuLangue(),
        h('a', { class: `qui${compte ? ' actif' : ''}`, href: '#/account', title: tr('ui.my_account') }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, (etat.moi.nom || '?').trim().charAt(0).toUpperCase()), h('span', {}, etat.moi.nom)))
    )),
    h('main', { class: large ? 'large' : '' },
      admin && menuAdmin('onglets onglets-haut'), contenu),
    // Téléphone : la navigation est en bas, à portée de pouce ; celle de l'administration juste au-dessus du menu principal.
    h('div', { class: 'bas-page' }, admin && menuAdmin('onglets onglets-bas'), h('nav', { class: 'menu-bas', 'aria-label': tr('ui.main_menu') }, bas('#/', 'sites', tr('ui.my_sites'), !admin && !compte), estAdmin() && bas('#/admin', 'reglages', tr('ui.administration'), admin), bas('#/account', 'compte', tr('ui.account'), compte)))
  ];
}

// Même adresse que la page affichée : elle est redessinée sur place, sans « Chargement… », sans remonter en haut et en
// gardant ouverts les menus dépliés. partiel : seuls l'en-tête et les bandeaux changent (une saisie est en cours).
let affichage = { adresse: null, zone: null, tour: 0 };
function redessiner(zone, contenu, partiel) {
  if (partiel) {
    const neuf = h('div', {}, contenu);
    for (const vieux of zone.querySelectorAll('[data-vif]')) {
      const n = neuf.querySelector(`[data-vif="${vieux.dataset.vif}"]`);
      if (!n) continue;
      if (vieux.matches('button')) { vieux.disabled = n.disabled; vieux.textContent = n.textContent; } else vieux.replaceWith(n);
    }
    return;
  }
  const y = window.scrollY;
  const ouverts = new Set([...zone.querySelectorAll('details[open] > summary')].map((x) => x.textContent));
  zone.replaceChildren(...contenu);
  for (const x of zone.querySelectorAll('details > summary')) if (ouverts.has(x.textContent)) x.parentElement.open = true;
  window.scrollTo(0, y);
}
// Une saisie est en cours : champ actif, fenêtre ouverte, ou formulaire commencé.
function saisieEnCours() {
  if (document.querySelector('dialog[open]') || document.activeElement?.matches('main input:not([type=radio]):not([type=checkbox]), main select, main textarea')) return true;
  return [...document.querySelectorAll('main form input, main form textarea, main form select')].some((e) => (e.type === 'file' ? false : ['checkbox', 'radio'].includes(e.type) ? e.checked !== e.defaultChecked
    : e.tagName === 'SELECT' ? [...e.options].some((o, i) => o.selected !== o.defaultSelected && !(i === 0 && ![...e.options].some((p) => p.defaultSelected))) : e.value !== e.defaultValue));
}

async function routeur(options) {
  const partiel = options?.partiel === true;
  let chemin = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const actuelle = adresseActuelle(chemin); if (actuelle !== chemin) { location.replace(`#${actuelle}`); return; }
  const surPlace = affichage.adresse === location.hash && affichage.zone?.isConnected && !!etat.moi;
  const zone = surPlace ? affichage.zone : h('div', {}, h('p', { class: 'chargement' }, tr('ui.loading')));
  affichage = { adresse: location.hash, zone, tour: affichage.tour + 1 }; const { tour } = affichage;
  let charge; let titre; let large = false; let section = chemin;
  const m = chemin.match(/^\/(space|site)\/(\d+)(?:\/([a-z]+))?$/);
  const fiche = chemin.match(/^\/admin\/users\/(\d+)$/);
  if (m) {
    titre = m[1] === 'site' ? tr('ui.site') : tr('ui.space'); large = m[1] === 'site'; section = '/';
    charge = () => (m[1] === 'site' ? pageSite(Number(m[2]), m[3]) : pageEspace(Number(m[2])));
  } else if (chemin.startsWith('/admin') && estAdmin()) {
    if (fiche) { titre = tr('ui.user'); charge = () => pageUtilisateurAdmin(Number(fiche[1])); }
    else { const def = PAGES_ADMIN[chemin] || PAGES_ADMIN['/admin']; section = PAGES_ADMIN[chemin] ? chemin : '/admin'; titre = tr('ui.x_administration', def.titre); charge = def.page; }
  } else {
    const def = PAGES[chemin] || PAGES['/']; section = PAGES[chemin] ? chemin : '/'; titre = def.titre; charge = def.page;
  }
  document.title = `${titre} · Hostrae`;
  if (!surPlace) afficher(...cadre(section, zone, large));
  try {
    const contenu = [await charge()].flat().filter((x) => x !== null && x !== undefined && x !== false);
    if (affichage.tour !== tour) return; // une demande plus récente a pris le relais
    if (surPlace) redessiner(zone, contenu, partiel); else { zone.replaceChildren(...contenu); window.scrollTo(0, 0); }
    if (!partiel) montrerOnglets();
  } catch (e) {
    if (affichage.tour !== tour) return;
    if (partiel && e.status !== 401) return;
    if (e.status === 401) { etat.moi = null; pageConnexion(); } else zone.replaceChildren(h('p', { class: 'erreur' }, e.message)); }
}

const DOMAINE = document.documentElement.dataset.domaine; // domaine des sites (SITES_DOMAIN)
const STATUTS = { en_attente: tr('ui.awaiting_approval'), actif: tr('ui.active'), refuse: tr('ui.declined'), suspendu: tr('ui.suspended') };
const STATUTS_SITE = { reserve: tr('ui.address_reserved'), deploiement: tr('ui.deploying'), arrete: tr('ui.stopped'), en_ligne: tr('ui.online'), erreur: tr('ui.error') };

// Muet : le conteneur tourne mais rien ne répond sur son port. Deux minutes de patience, le temps qu'une application démarre.
const muet = (s) => s.statut === 'en_ligne' && !!s.muet_depuis;
const muetLongtemps = (s) => muet(s) && Date.now() - new Date(s.muet_depuis).getTime() > 120000;
const texteEtat = (s) => (muetLongtemps(s) ? tr('ui.not_responding') : muet(s) ? tr('ui.starting') : STATUTS_SITE[s.statut]);

// Champ « nom de site » : le domaine des sites est affiché à droite du texte saisi, les règles en dessous,
// et la disponibilité est vérifiée pendant la saisie.
// Un seul encadré sous le champ dit où on en est : règles, vérification, libre ou pris. Le champ prend la même couleur.
// Au renommage, « site » donne le nom actuel et l'ancienne adresse encore redirigée, que ce site peut reprendre.
function champNom(nomChamp, { titre = tr('site.site_address'), exemple = tr('site.name_example'), site = null, note = null } = {}) {
  const etatNom = h('div', { class: 'etat-nom', role: 'status', id: `etat-${nomChamp}` });
  const boite = h('div', { class: 'champ-nom' });
  let minuteur; let tour = 0;
  const montrer = (etatVu, icone, fort, texte) => {
    boite.dataset.etat = etatVu;
    etatNom.replaceChildren(h('span', { class: 'etat-nom-signe', 'aria-hidden': 'true' }, icone && ico(icone)), h('div', {}, h('strong', {}, fort), texte && h('span', {}, texte)));
    input.setCustomValidity(etatVu === 'pris' ? texte || fort : ''); // un nom refusé ne part pas
  };
  const regles = () => montrer('regles', 'info', tr('site.3_to_40_characters'), tr('site.lowercase_letters_digits_and_hyphens'));
  const libre = (texte) => montrer('libre', 'coche', tr('site.address_available'), texte);
  const verifier = async (nom, t) => {
    try {
      const r = await api('GET', `/api/names/${encodeURIComponent(nom)}`);
      if (t !== tour) return; // le nom a changé entre-temps
      if (r.disponible) libre(`${nom}.${DOMAINE}`); else montrer('pris', 'croix', tr('site.address_unavailable'), r.raison);
    } catch (e) { if (t === tour) montrer('inconnu', 'info', tr('site.check_not_possible'), e.message); }
  };
  const input = h('input', { name: nomChamp, id: `champ-${nomChamp}`, required: true, minlength: 3, maxlength: 40,
    placeholder: exemple, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
    'aria-describedby': `etat-${nomChamp}`, oninput: () => {
      input.value = input.value.toLowerCase().replace(/[^a-z0-9-]/g, '');
      clearTimeout(minuteur); const t = ++tour; const nom = input.value;
      if (nom.length < 3) return regles();
      if (site && nom === site.nom) return montrer('pris', 'croix', tr('site.address_unavailable'), tr('site.this_is_already_its_address'));
      if (site && nom === site.ancien) return libre(tr('site.this_sites_old_address_you_can_take_it_back'));
      montrer('verification', null, tr('site.checking'), `${nom}.${DOMAINE}`);
      minuteur = setTimeout(() => verifier(nom, t), 350);
    } });
  boite.append(h('label', { for: `champ-${nomChamp}` }, titre),
    h('div', { class: 'suffixe' }, input, h('span', { 'aria-hidden': 'true' }, `.${DOMAINE}`)), etatNom);
  if (note) boite.append(h('p', { class: 'doux petit' }, note));
  regles();
  return boite;
}

// ---------- Cartes des sites (livraison 024) ----------
const COULEURS = ['orange', 'rose', 'bleu', 'jaune', 'vert', 'gris'];
const NOMS_COULEURS = { orange: tr('card.orange'), rose: tr('card.pink'), bleu: tr('card.blue'), jaune: tr('card.yellow'), vert: tr('card.green'), gris: tr('card.grey') };
const CONTENUS = [['visites', tr('card.visits')], ['image', tr('card.a_picture')], ['ressources', tr('card.resources')], ['activite', tr('card.recent_activity')], ['rien', tr('card.nothing')]];
let carteOuverte = null; // carte dont on choisit l'apparence
let suiviAccueil;

// Rangée de crans remplis selon une proportion.
const crans = (part, n, teinte) => { const plein = part > 0 ? Math.max(1, Math.min(n, Math.round(part * n))) : 0; return h('div', { class: `crans teinte-${teinte}`, 'aria-hidden': 'true' }, Array.from({ length: n }, (_, i) => h('span', { class: i < plein ? 'plein' : '' }))); };
const ETATS_VOYANT = { en_ligne: 'vert', deploiement: 'jaune', erreur: 'rouge', arrete: 'gris', reserve: 'gris' };
const voyant = (s) => h('span', { class: 'voyant-etat' }, h('span', { class: `voyant ${s.suspendu || muetLongtemps(s) ? 'rouge' : muet(s) ? 'jaune' : ETATS_VOYANT[s.statut]}`, 'aria-hidden': 'true' }), s.suspendu ? tr('ui.suspended') : texteEtat(s));

function interrupteurSite(s, possible = true) {
  const op = operations.get(s.id); const allume = op ? op === 'start' : ['en_ligne', 'deploiement'].includes(s.statut);
  const action = allume ? 'stop' : 'start';
  if (!s.type || s.statut === 'reserve') return null;
  return h('button', { type: 'button', role: 'switch', class: `bascule${op || s.statut === 'deploiement' ? ' occupee' : ''}`, 'aria-checked': String(allume), disabled: !possible || !!op || s.statut === 'deploiement',
    'aria-label': tr('card.x_online', s.nom), title: op ? (op === 'stop' ? tr('site.stopping') : tr('ui.starting')) : allume ? tr('site.stop') : tr('site.start'), onclick: () => basculerSite(s.id, action) }, h('span', { class: 'voyant', 'aria-hidden': 'true' }), h('span', { class: 'bouton-rond', 'aria-hidden': 'true' }));
}

const jourCourt = (j) => new Date(`${j}T12:00:00Z`).toLocaleDateString(LANGUE.locale, { weekday: 'short', timeZone: 'UTC' });
const jourLong = (j) => new Date(`${j}T12:00:00Z`).toLocaleDateString(LANGUE.locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
function barresVisites(v, etiquettes) {
  const max = Math.max(1, ...v.map((x) => x.n));
  return h('div', { class: `barres${etiquettes ? '' : ' serrees'}`, role: 'img', 'aria-label': v.map((x) => `${jourLong(x.jour)}${DEUX_POINTS}${x.n}`).join(', ') },
    v.map((x, i) => h('div', { class: i === v.length - 1 ? 'aujourdhui' : '', title: `${jourLong(x.jour)}${DEUX_POINTS}${pluriel(x.n, 'unit.visit')}` }, h('div', { class: 'colonne' }, etiquettes && h('span', {}, nombre(x.n, 0)), h('i', { css: `--v:${x.n ? Math.max(0.03, x.n / max).toFixed(3) : 0}` })), etiquettes && h('span', {}, i === v.length - 1 ? tr('card.today') : jourCourt(x.jour)))));
}
const totalVisites = (v) => v.reduce((n, x) => n + x.n, 0);
function graphiqueVisites(v, comptage) {
  const max = Math.max(...v.map((x) => x.n));
  return [h('div', { class: 'ecran-tete' }, h('strong', { class: 'grand' }, comptage === false && !totalVisites(v) ? tr('card.visits') : pluriel(totalVisites(v), 'unit.visit')), h('span', { class: 'doux' }, tr('card.last_30_days'))),
    comptage === false && !totalVisites(v) ? h('p', { class: 'doux' }, tr('card.visits_not_counted_yet')) : h('div', { class: 'trente-jours' }, h('div', { class: 'echelle', 'aria-hidden': 'true' }, h('span', {}, nombre(max, 0)), h('span', {}, '0')), barresVisites(v, false),
      h('div', { class: 'dates' }, h('span', {}, jourLong(v[0].jour)), h('span', {}, `${tr('card.today_long')}${DEUX_POINTS}${nombre(v[v.length - 1].n, 0)}`)))];
}

// Image choisie : réduite ici (720 × 400 au plus près), puis envoyée en JPEG.
async function envoyerImage(id) {
  const fichier = await new Promise((ok) => { const i = h('input', { type: 'file', accept: 'image/*', onchange: () => ok(i.files[0] ?? null) }); i.addEventListener('cancel', () => ok(null)); i.click(); });
  if (!fichier) return false;
  let img; try { img = await createImageBitmap(fichier); } catch { throw new Error(tr('card.this_file_isnt_an_image')); }
  const toile = document.createElement('canvas'); toile.width = 720; toile.height = 400; const c = toile.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, 720, 400);
  const e = Math.max(720 / img.width, 400 / img.height); c.drawImage(img, (720 - img.width * e) / 2, (400 - img.height * e) / 2, img.width * e, img.height * e);
  await api('PUT', `/api/sites/${id}/card/image`, { image: toile.toDataURL('image/jpeg', 0.85).split(',')[1] });
  return true;
}

const pastilles = (choisie, choisir, groupe) => h('div', { class: 'couleurs', role: 'group', 'aria-label': groupe }, COULEURS.map((c) => h('button', { type: 'button', class: `couleur teinte-${c}`, 'aria-label': NOMS_COULEURS[c], title: NOMS_COULEURS[c], 'aria-pressed': String(c === choisie), onclick: () => choisir(c) })));

// Choix de l'apparence : le contenu est propre à chaque personne, la couleur et l'image sont communes au site.
function choixApparence(id, carte, apres) {
  const agir = async (fn) => { try { if (await fn() !== false) await apres(); } catch (e) { notifier(e.message, true); } };
  const enregistrer = (x) => api('PATCH', `/api/sites/${id}/card`, x);
  return h('div', { class: 'apparence' },
    h('div', { class: 'choix-contenu', role: 'group', 'aria-label': tr('card.show_on_the_card') }, CONTENUS.map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(carte.contenu === k), onclick: () => agir(async () => {
      if (k === 'image' && (!carte.image || carte.contenu === 'image') && !await envoyerImage(id)) return false;
      return enregistrer({ contenu: k });
    }) }, k === 'image' && carte.contenu === 'image' && carte.image ? tr('card.change_the_picture') : t))),
    pastilles(carte.couleur, (c) => agir(() => enregistrer({ couleur: c })), tr('card.colour')));
}
const blocApparence = (d) => h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('card.card_appearance')), h('p', { class: 'doux' }, tr('card.the_content_is_your_own_choice')), choixApparence(d.site.id, d.carte, () => { notifier(tr('card.saved')); return routeur(); }));

const ETAPES = { en_attente: tr('card.waiting_for_its_turn'), en_cours: tr('card.going_online') };
const nomVersion = (v) => (v.version ? tr('card.version_x', v.version) : tr('card.version_x', v.numero));
function ecranCarte(s) {
  const c = s.carte; const message = (titre, texte, ...x) => ({ classe: 'message', contenu: [h('strong', {}, titre), texte && h('p', { class: 'doux' }, texte), ...x] });
  const journaux = h('a', { href: `#/site/${s.id}/logs` }, tr('site.view_logs'));
  if (carteOuverte === s.id) return { classe: 'reglage', contenu: [h('strong', {}, tr('card.card_appearance')), choixApparence(s.id, c, () => { carteOuverte = null; return routeur({ partiel: saisieEnCours() }); })] };
  // L'état du site passe avant le contenu choisi : un problème n'est jamais caché derrière une image.
  if (s.suspendu || c.suspendu) return message(tr('ui.suspended'), tr('card.visitors_cannot_open_it'));
  if (c.en_cours || s.statut === 'deploiement') return message(c.en_cours ? nomVersion(c.en_cours) : tr('ui.deploying'), ETAPES[c.en_cours?.statut] ?? tr('card.building_the_site'), h('div', { class: 'attente', 'aria-hidden': 'true' }, h('span', {})));
  if (s.statut === 'erreur') return message(tr('card.the_site_is_down'), c.etat_detail || tr('card.see_what_happened'), journaux);
  if (muetLongtemps(s)) return message(tr('ui.not_responding'), tr('card.running_but_not_answering'), journaux);
  if (s.statut === 'arrete') return message(tr('card.visitors_cannot_open_it'), tr('card.use_the_switch_to_put_it_back_online'));
  if (s.statut === 'reserve') return message(tr('card.the_site_has_been_created'), tr('card.add_your_files_to_publish_it'));
  if (c.contenu === 'rien') return null;
  if (c.contenu === 'image' && c.image) return { classe: 'image', contenu: [h('img', { src: `/api/sites/${s.id}/card/image?v=${c.image}`, alt: tr('card.picture_of_x', s.nom) })] };
  if (c.contenu === 'ressources') {
    const r = c.ressources; const ligne = (t, v, max, texte) => h('div', {}, h('p', {}, h('strong', {}, t), h('span', { class: 'doux' }, v === null ? '—' : texte)), h('div', { class: 'piste' }, h('span', { css: `width:${v === null || !max ? 0 : Math.max(2, pourcent(v, max))}%` })));
    const sur = (a, b) => (b ? tr('monitoring.x_of_x', a, b) : a);
    return { classe: 'ressources', contenu: [ligne(tr('admin.memory'), r.memoire, r.memoire_mo * 1048576, sur(octets(r.memoire ?? 0), r.memoire_mo ? octets(r.memoire_mo * 1048576) : null)), ligne(tr('admin.processor'), r.cpu, r.processeur * 100, `${nombre(r.processeur ? (r.cpu ?? 0) / r.processeur : r.cpu ?? 0)}${POUR_CENT}`), ligne(tr('admin.disk'), r.disque, r.disque_go * 1073741824, sur(octets(r.disque ?? 0), r.disque_go ? octets(r.disque_go * 1073741824) : null))] };
  }
  if (c.contenu === 'activite') return { classe: 'activite', contenu: c.activite.length ? c.activite.map((a) => h('p', {}, h('strong', {}, libelleAction(a.action)), h('br', {}), h('span', { class: 'doux' }, [date(a.le), a.auteur].filter(Boolean).join(', ')))) : [h('p', { class: 'doux' }, tr('card.no_recent_activity'))] };
  if (!c.compte && !totalVisites(c.visites)) return message(tr('card.visits'), tr('card.visits_not_counted_yet'));
  return { classe: 'visites', contenu: [h('div', { class: 'ecran-tete' }, h('strong', {}, pluriel(totalVisites(c.visites), 'unit.visit')), h('span', { class: 'doux' }, tr('card.last_7_days'))), barresVisites(c.visites, true)] };
}

function carteSite(s) {
  const c = s.carte; const eteinte = s.suspendu || c.suspendu || ['arrete', 'reserve'].includes(s.statut);
  const e = ecranCarte(s); const reglable = s.statut === 'en_ligne' && !c.en_cours && !c.suspendu && !s.suspendu;
  return h('section', { class: `site-carte teinte-${eteinte ? 'eteinte' : c.couleur}`, 'data-vif': `carte-${s.id}` },
    h('div', { class: 'site-carte-tete' }, h('div', {}, h('h2', {}, h('a', { href: `#/site/${s.id}` }, s.nom)), h('p', {}, s.suspendu || c.suspendu ? tr('ui.suspended') : texteEtat(s))), interrupteurSite(s, !s.suspendu && !c.suspendu)),
    e ? h('div', { class: `ecran ecran-${e.classe}` }, e.contenu) : h('div', { class: 'sans-ecran' }),
    h('div', { class: 'site-carte-pied' }, h('span', {}, c.version ? `${nomVersion(c.version)}, ${jourLong(String(c.version.le).slice(0, 10))}` : tr('site.never_published')),
      reglable && h('button', { type: 'button', class: 'voile carre', 'aria-label': tr('card.appearance_of_x', s.nom), title: tr('card.card_appearance'), 'aria-expanded': String(carteOuverte === s.id), onclick: () => { carteOuverte = carteOuverte === s.id ? null : s.id; routeur({ partiel: true }); } }, ico('reglages')),
      h('a', { class: 'bouton noir', href: `#/site/${s.id}`, 'aria-label': tr('card.manage_x', s.nom) }, tr('share.manage'))));
}

// Emplacement libre : au clic, le nouveau site s'y prépare.
function carteCreation(d) {
  const emplacement = h('div', { class: 'emplacement-zone' });
  const vide = () => { emplacement.replaceChildren(h('button', { type: 'button', class: 'emplacement', onclick: ouvrir }, h('span', { class: 'emplacement-plus' }, ico('plus')), h('strong', {}, tr('space.create_a_site')),
    d.espace.sites_max > 0 && h('span', { class: 'doux' }, tr('card.x_left', pluriel(d.espace.sites_max - d.sites.length, 'unit.site'))))); };
  function ouvrir() {
    let couleur = COULEURS[d.sites.length % 5];
    const boite = h('section', { class: `site-carte teinte-${couleur} en-creation` }); const couleurs = h('div', {});
    const peindre = (c) => { couleur = c; boite.className = `site-carte teinte-${c} en-creation`; couleurs.replaceChildren(pastilles(c, peindre, tr('card.colour'))); };
    const sources = [['fichiers', tr('site.my_files'), tr('site.drop_your_files_in_a_file_explorer')], ['git', tr('site.a_github_repository'), tr('site.hostrae_fetches_your_code_from_github_read')], ['image', tr('site.a_ready_made_application_docker_image'), tr('site.someone_has_already_built_and_published_it')], ['compose', tr('site.your_own_recipe_dockerfile_or_compose'), tr('site.you_bring_the_files_a_dockerfile_to')]];
    const aide = h('p', { class: 'petit' }, sources[0][2]);
    const source = h('select', { name: 'source', onchange: () => { aide.textContent = sources.find(([v]) => v === source.value)[2]; } }, sources.map(([v, t]) => h('option', { value: v }, t)));
    boite.append(formulaire([h('div', { class: 'ecran' }, champNom('nom', { note: tr('site.you_can_change_it_later') })), couleurs, h('label', {}, tr('site.how_do_you_want_to_create_this'), source), aide], tr('space.create_the_site'), async (f) => {
      const r = await api('POST', `/api/spaces/${d.espace.id}/sites`, { nom: f.get('nom'), source: f.get('source'), couleur });
      location.hash = `#/site/${r.id}`;
    }), h('button', { type: 'button', class: 'voile', onclick: () => { vide(); emplacement.querySelector('button').focus(); } }, tr('share.cancel')));
    peindre(couleur); emplacement.replaceChildren(boite); boite.querySelector('input').focus(); boite.scrollIntoView({ block: 'nearest' });
  }
  vide();
  return emplacement;
}

function resumeEspace(d) {
  const e = d.espace; const n = d.sites.filter((s) => s.statut === 'en_ligne' && !s.carte.suspendu && !muetLongtemps(s)).length;
  const cours = d.sites.filter((s) => s.carte.en_cours).length; const arretes = d.sites.filter((s) => s.statut === 'arrete').length; const pannes = d.sites.filter((s) => s.statut === 'erreur' || muetLongtemps(s)).length;
  const detail = [pannes && pluriel(pannes, 'unit.site_down'), cours && pluriel(cours, 'unit.publication'), arretes && pluriel(arretes, 'unit.site_stopped')].filter(Boolean).join(', ');
  const jauge = (t, v, max, teinte, texte) => h('div', { class: 'jauge-espace' }, h('p', {}, h('strong', {}, t), h('span', { class: 'doux' }, texte ?? (max ? `${pourcent(v, max)}${POUR_CENT}` : tr('card.no_limit')))), crans(max ? v / max : 0, 12, teinte));
  return h('div', { class: 'resume', 'data-vif': 'resume' }, h('div', {}, h('h1', {}, d.sites.length ? pluriel(n, 'unit.site_online') : tr('ui.my_sites')), h('p', { class: 'doux' }, detail || (d.sites.length ? tr('card.everything_is_fine') : tr('card.create_your_first_site')))),
    jauge(tr('admin.memory'), d.utilisation.memoire, e.memoire_mo * 1048576, 'orange'), jauge(tr('admin.disk'), d.disque.octets, d.disque.limite_octets, 'bleu'), jauge(tr('share.sites'), d.sites.length, e.sites_max, 'jaune', e.sites_max ? `${d.sites.length} / ${e.sites_max}` : String(d.sites.length)));
}
const bandeauComptage = (d) => estAdmin() && d.comptage === false && h('div', { class: 'bandeau info' }, h('p', {}, h('strong', {}, tr('card.visits_not_counted_yet')), ' ', tr('protection.traefik_must_be_set_up_once')));

// « Mes sites » : les siens d'abord, puis ceux que d'autres partagent avec moi, réunis par propriétaire (018.1).
async function pageAccueil() {
  const [{ espaces }, partages, { alertes }] = await Promise.all([api('GET', '/api/spaces?mine=1'), api('GET', '/api/shared'), api('GET', '/api/alerts')]);
  const mien = espaces.find((e) => e.proprietaire_id === etat.moi.id);
  const partage = blocPartages(partages);
  accueilOccupe = partages.sites.some((x) => x.carte.en_cours); suivreAccueil();
  if (mien) return pageEspace(mien.id, { accueil: true, partage, alertes });
  return [h('h1', {}, tr('ui.my_sites')), partage || h('p', { class: 'doux' }, tr('site.no_site_is_shared_with_you_yet'))];
}
// Les cartes se mettent à jour seules : souvent pendant une publication, sinon de temps en temps.
let accueilOccupe = false;
function suivreAccueil() {
  clearTimeout(suiviAccueil);
  suiviAccueil = setTimeout(() => {
    if (!['', '#', '#/'].includes(location.hash) || !etat.moi) return;
    if (document.hidden || carteOuverte !== null || operations.size) { suivreAccueil(); return; }
    routeur({ partiel: true });
  }, accueilOccupe ? 4000 : 30000);
}

function blocPartages({ sites }) {
  if (!sites.length) return null;
  const groupes = new Map();
  for (const x of sites) { if (!groupes.has(x.proprietaire_id)) groupes.set(x.proprietaire_id, { nom: x.proprietaire, sites: [] }); groupes.get(x.proprietaire_id).sites.push(x); }
  return h('section', { class: 'partages' }, h('h2', {}, tr('share.shared_with_me')), h('p', { class: 'doux' }, tr('share.other_peoples_sites_that_you_can_edit')),
    [...groupes.values()].flatMap((g) => [h('h3', {}, tr('share.by_x', g.nom)), h('div', { class: 'cartes-sites' }, g.sites.map((x) => carteSite(x)))]));
}

// Cases à cocher des sites ouverts à un collaborateur.
function choixSites(sites, domaine, coches = []) {
  return h('fieldset', { class: 'choix-sites' }, h('legend', {}, tr('share.sites_this_person_can_access')),
    sites.map((x) => h('label', { class: 'case' }, h('input', { type: 'checkbox', name: 'sites', value: x.id, checked: coches.includes(x.id) }), h('span', {}, `${x.nom}.${domaine}`))));
}
const sitesCoches = (f) => {
  const l = f.getAll('sites').map(Number);
  if (!l.length) throw new Error(tr('ui.select_at_least_one_site'));
  return l;
};

let invitationRecente = null; // gardée le temps de réafficher la page : son lien n'est donné qu'une fois
function blocCollaborateurs(d) {
  const e = d.espace; const recente = invitationRecente?.espace === e.id ? invitationRecente.r : null; invitationRecente = null;
  const noms = (ids) => d.sites.filter((x) => ids.includes(x.id)).map((x) => x.nom).join(', ') || '—';
  const agir = async (fn) => { try { await fn(); } catch (x) { notifier(x.message, true); } routeur(); };
  const modifier = (m) => {
    const dlg = h('dialog', { class: 'dialogue', 'aria-labelledby': 'dlg-membre' }, h('h2', { id: 'dlg-membre' }, tr('share.sites_of_x', m.nom)),
      formulaire([choixSites(d.sites, d.domaine, m.sites)], tr('auth.save'), async (f) => {
        await api('PUT', `/api/spaces/${e.id}/members/${m.id}`, { sites: sitesCoches(f) }); dlg.close(); dlg.remove(); routeur();
      }), h('button', { type: 'button', class: 'annuler', onclick: () => { dlg.close(); dlg.remove(); } }, tr('share.cancel')));
    dlg.addEventListener('cancel', () => dlg.remove()); document.body.append(dlg); dlg.showModal();
  };
  const lignes = [
    ...d.membres.map((m) => h('tr', {}, h('td', {}, m.nom, h('br'), h('span', { class: 'doux petit' }, m.email)), h('td', {}, noms(m.sites)),
      h('td', {}, h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => modifier(m) }, tr('share.change_sites')),
        h('button', { type: 'button', class: 'danger', onclick: async () => {
          if (await confirmer(tr('share.remove_x', m.nom), tr('share.this_person_will_no_longer_have_access', noms(m.sites)), tr('share.remove'))) agir(() => api('DELETE', `/api/spaces/${e.id}/members/${m.id}`));
        } }, tr('share.remove')))))),
    ...d.invitations.map((i) => h('tr', {}, h('td', {}, i.email, h('br'), h('span', { class: 'doux petit' }, new Date(i.expire_le) < new Date() ? tr('share.invitation_expired') : tr('share.invitation_pending_until_x', date(i.expire_le))),
      (i.envoye_le || !!i.envoi_echoue) && h('br'), (i.envoye_le || !!i.envoi_echoue) && h('span', { class: 'doux petit' }, i.envoye_le ? tr('invitations.emailed_on_x', date(i.envoye_le)) : tr('invitations.email_not_sent'))), h('td', {}, noms(i.sites)),
      h('td', {}, h('div', { class: 'actions' }, h('button', { type: 'button', onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        try { invitationRecente = { espace: e.id, r: await api('POST', `/api/spaces/${e.id}/invitations/${i.id}/resend`) }; } catch (x) { notifier(x.message, true); }
        routeur();
      } }, d.mail ? tr('invitations.resend') : tr('invitations.new_link')), h('button', { type: 'button', class: 'danger', onclick: async () => {
        if (await confirmer(tr('share.cancel_the_invitation_for_x', i.email), tr('share.the_link_you_sent_will_stop_working'), tr('share.cancel_the_invitation'))) agir(() => api('DELETE', `/api/spaces/${e.id}/invitations/${i.id}`));
      } }, tr('share.cancel'))))))];
  return h('section', {}, h('h2', {}, tr('share.collaborators')),
    h('p', { class: 'doux' }, tr('share.they_can_edit_and_publish_the_sites')),
    recente && carteInvitation(recente),
    lignes.length ? h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('share.person'), tr('share.sites'), ''].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, lignes))) : h('p', {}, tr('share.no_collaborators')),
    d.sites.length ? h('details', { class: 'carte repli' }, h('summary', {}, tr('share.add_a_collaborator')),
      formulaire([champ(tr('auth.email'), { name: 'email', type: 'email', required: true }), choixSites(d.sites, d.domaine, d.sites.length === 1 ? [d.sites[0].id] : [])], tr('share.add'), async (f) => {
        const r = await api('POST', `/api/spaces/${e.id}/members`, { email: f.get('email'), sites: sitesCoches(f) });
        if (r.ajoute) { notifier(tr('share.collaborator_added')); routeur(); return; }
        invitationRecente = { espace: e.id, r }; routeur();
      })) : h('p', { class: 'doux' }, tr('share.create_a_site_first_a_collaborator_is')));
}

// ---------- Sauvegardes (livraison 018) ----------
const GENRES_SAUVEGARDE = { auto: tr('ui.nightly'), manuelle: tr('ui.manual'), avant_restauration: tr('ui.before_restore') };
const STATUTS_SAUVEGARDE = { en_cours: tr('ui.in_progress'), prete: tr('ui.ready'), incomplete: tr('ui.incomplete'), echec: tr('ui.failed') };
async function ongletSauvegardes(d) {
  const s = d.site;
  const r = await api('GET', `/api/sites/${s.id}/backups`);
  if (r.en_cours) {
    clearTimeout(rafraichissement);
    rafraichissement = setTimeout(() => { if (location.hash.startsWith(`#/site/${s.id}/backups`) && !document.querySelector('dialog[open]')) routeur(); }, 3000);
  }
  const agir = async (fn, texte) => { try { await fn(); if (texte) notifier(texte); } catch (e) { notifier(e.message, true); } routeur(); };
  const decrire = (c) => [c.fichiers ? pluriel(c.fichiers, 'unit.file') : tr('backup.no_files'), c.bdd !== null && tr('backup.database'),
    Object.keys(c.volumes).length && `${pluriel(Object.keys(c.volumes).length, 'unit.volume')} (${Object.keys(c.volumes).join(', ')})`, c.variables && pluriel(c.variables, 'unit.variable')].filter(Boolean).join(', ');
  const ligne = (b) => h('tr', {},
    h('td', { class: 'nowrap' }, date(b.cree_le), h('br'), h('span', { class: 'doux petit' }, GENRES_SAUVEGARDE[b.genre], b.auteur && b.genre === 'manuelle' ? ` · ${b.auteur}` : '')),
    h('td', {}, h('span', { class: `pastille${b.statut === 'echec' ? ' suspendue' : b.statut === 'incomplete' ? ' statut-import-differente' : ''}` }, STATUTS_SAUVEGARDE[b.statut]),
      b.message && h('p', { class: 'doux petit' }, b.message),
      b.restauration === 'en_cours' && h('p', { class: 'petit' }, tr('backup.restore_in_progress')),
      b.restauration === 'reussie' && h('p', { class: 'doux petit' }, tr('backup.restored_on_x', date(b.restauree_le))),
      b.restauration === 'echec' && h('p', { class: 'erreur petit' }, tr('backup.restore_failed_x_to_go_back_to', b.restauration_message))),
    h('td', {}, b.statut === 'echec' ? '—' : decrire(b.contenu), b.version && b.statut !== 'echec' && h('span', { class: 'doux petit' }, tr('backup.version_x', b.version)),
      b.pause_ms ? h('span', { class: 'doux petit' }, tr('backup.x_s_pause', (b.pause_ms / 1000).toLocaleString(LANGUE.locale, { maximumFractionDigits: 1 }))) : ''),
    h('td', { class: 'nowrap' }, b.taille ? octets(b.taille) : '—'),
    h('td', {}, r.gere && h('div', { class: 'actions' },
      ['prete', 'incomplete'].includes(b.statut) && r.actif && h('button', { type: 'button', disabled: r.en_cours, onclick: async () => {
        if (!await confirmer(tr('backup.restore_the_backup_from_x', date(b.cree_le)), tr('backup.the_files_the_settings_x_x_and', b.contenu.bdd !== null ? tr('backup.the_database') : '', Object.keys(b.contenu.volumes).length ? tr('backup.the_volumes') : '', b.statut === 'incomplete' ? tr('backup.warning_this_backup_is_incomplete') : ''), tr('backup.restore'))) return;
        agir(() => api('POST', `/api/sites/${s.id}/backups/${b.id}/restore`), tr('backup.restore_started'));
      } }, tr('backup.restore')),
      b.statut !== 'en_cours' && h('button', { type: 'button', class: 'danger', disabled: r.en_cours, onclick: async () => {
        if (await confirmer(tr('backup.delete_this_backup'), tr('backup.it_can_no_longer_be_restored'), tr('backup.delete'))) agir(() => api('DELETE', `/api/sites/${s.id}/backups/${b.id}`));
      } }, tr('backup.delete')))));
  return h('section', { class: 'carte' },
    h('div', { class: 'titre-ligne' }, h('h2', { class: 'sans-marge' }, tr('backup.backups')),
      h('button', { type: 'button', class: 'principal', disabled: r.en_cours, onclick: () => agir(() => api('POST', `/api/sites/${s.id}/backups`), tr('backup.backup_started')) }, tr('backup.back_up_now'))),
    h('p', { class: 'doux' }, tr('backup.every_night_around_x_00_files_online', r.heure)),
    h('p', { class: 'doux petit' }, tr('backup.kept_the_last_7_nights_one_per')),
    r.sauvegardes.length ? h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('backup.date'), tr('share.status'), tr('backup.contents'), tr('backup.size'), ''].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, r.sauvegardes.map(ligne))))
      : h('p', { class: 'doux' }, tr('backup.no_backups_yet')));
}

// ---------- Disque de l'espace (livraison 017) ----------
const pourcentReel = (a, b) => (b > 0 ? Math.round((100 * a) / b) : 0);
function bandeauDisque(q) {
  if (!q || q.niveau === 'normal') return null;
  const plein = q.niveau === 'plein';
  return h('div', { class: `bandeau ${plein ? 'suspension' : 'brouillon'}`, role: plein ? 'alert' : 'status' }, h('p', {},
    h('strong', {}, plein ? tr('space.the_spaces_disk_is_full') : tr('space.the_spaces_disk_is_almost_full')), tr('space.x_of_x_x_percent', octets(q.octets), octets(q.limite_octets), pourcentReel(q.octets, q.limite_octets)),
    plein ? tr('space.file_uploads_and_publishing_are_blocked_your')
      : tr('space.at_100_percent_file_uploads_and_publishing')));
}
function detailDisque(q) {
  const colonnes = [['fichiers', tr('space.files')], ['volumes', tr('space.data_volumes')], ['bdd', tr('space.database')], ['images', tr('space.built_images')], ['conteneurs', tr('space.written_by_the_site')]];
  const mesures = q.sites.map((x) => x.mesure_le).filter(Boolean).sort();
  return h('div', { class: 'disque-espace' },
    h('p', {}, h('strong', {}, tr('space.disk')), q.limite_octets ? tr('space.x_of_x_x_percent_2', octets(q.octets), octets(q.limite_octets), pourcentReel(q.octets, q.limite_octets)) : tr('space.x_used_no_limit', octets(q.octets))), q.limite_octets && jaugeUsage(q.octets, q.limite_octets),
    q.sites.length > 0 && h('details', {}, h('summary', {}, tr('space.details_by_site')),
      h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('ui.site'), ...colonnes.map(([, t]) => t), tr('space.total')].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, [...q.sites].sort((a, b) => b.total - a.total).map((x) => h('tr', {}, h('td', {}, h('a', { href: `#/site/${x.id}` }, x.nom)),
          colonnes.map(([c]) => h('td', { class: x[c] ? '' : 'doux' }, x[c] ? octets(x[c]) : '—')), h('td', {}, h('strong', {}, octets(x.total)))))))),
      h('p', { class: 'doux petit' }, tr('space.files_are_counted_live_the_rest_is', mesures.length ? tr('space.last_measured_x', date(mesures[mesures.length - 1])) : tr('space.not_measured_yet')))));
}

async function pageEspace(espaceId, options = {}) {
  const d = await api('GET', `/api/spaces/${espaceId}`);
  const e = d.espace;
  const infos = h('div', { class: 'carte' },
    (!options.accueil || e.statut !== 'actif') && h('p', {}, h('span', { class: 'pastille' }, STATUTS[e.statut]), ' ', tr('space.owner_x_x', d.proprietaire.nom, d.proprietaire.email)),
    e.motif && h('p', { class: 'doux' }, tr('space.reason_x', e.motif)),
    h('p', { class: 'doux' }, tr('space.limits_shared_by_all_sites_x_x', e.memoire_mo ? tr('space.x_mb_of_memory', e.memoire_mo) : tr('space.unlimited_memory'), Number(e.processeur) ? tr('space.x_cpu', Number(e.processeur).toLocaleString(LANGUE.locale)) : tr('space.unlimited_cpu'), e.disque_go ? tr('space.x_gb_of_disk', e.disque_go) : tr('space.unlimited_disk'), e.sites_max ? pluriel(e.sites_max, 'unit.site') : tr('space.unlimited_number_of_sites'))),
    detailDisque(d.disque));
  if (options.accueil && d.sites.some((x) => x.carte.en_cours || muet(x))) { accueilOccupe = true; suivreAccueil(); }
  const libre = e.statut === 'actif' && (!e.sites_max || d.sites.length < e.sites_max);
  const sites = h('div', { class: 'cartes-sites' }, d.sites.map((x) => carteSite(x)), libre && carteCreation(d));
  return [!options.accueil && h('p', { class: 'fil' }, h('a', { href: `#/admin/users/${e.proprietaire_id}` }, tr('space.details_for_x', d.proprietaire.nom))),
    !options.accueil && h('h1', {}, tr('space.x_s_space', d.proprietaire.nom)), options.accueil && resumeEspace(d), options.alertes?.length > 0 && listeAlertes(options.alertes), bandeauDisque(d.disque), bandeauComptage(d), sites, options.partage, blocCollaborateurs(d),
    h('h2', {}, tr('space.resources')), infos].filter(Boolean);
}

// ---------- Page d'un site ----------
const SOURCES = { fichiers: tr('site.my_files'), git: tr('ui.git_repository'), image: tr('ui.ready_made_application_docker_image'), compose: tr('ui.dockerfile_or_compose') };
const ONGLETS = {
  fichiers: [['files', tr('space.files')], ['logs', tr('ui.logs')], ['history', tr('ui.history')], ['activity', tr('ui.activity')], ['variables', tr('ui.variables')], ['database', tr('space.database')], ['backups', tr('backup.backups')], ['settings', tr('ui.settings')]],
  image: [['image', tr('ui.image')], ['files', tr('space.files')], ['logs', tr('ui.logs')], ['history', tr('ui.history')], ['activity', tr('ui.activity')], ['variables', tr('ui.variables')], ['database', tr('space.database')], ['backups', tr('backup.backups')], ['settings', tr('ui.settings')]],
  compose: [['files', tr('space.files')], ['volumes', tr('ui.volumes')], ['logs', tr('ui.logs')], ['history', tr('ui.history')], ['activity', tr('ui.activity')], ['variables', tr('ui.variables')], ['database', tr('space.database')], ['backups', tr('backup.backups')], ['settings', tr('ui.settings')]],
  git: [['repository', tr('ui.fetched_from_github')], ['files', tr('space.files')], ['logs', tr('ui.logs')], ['history', tr('ui.history')], ['activity', tr('ui.activity')], ['variables', tr('ui.variables')], ['database', tr('space.database')], ['backups', tr('backup.backups')], ['settings', tr('ui.settings')]]
};
const RESULTATS = { en_attente: tr('ui.waiting'), en_cours: tr('ui.in_progress_2'), reussi: tr('ui.successful'), echec: tr('ui.failed') };
const fixe = (n, d) => n.toLocaleString(LANGUE.locale, { minimumFractionDigits: d, maximumFractionDigits: d });
const octets = (n) => (n < 1024 ? tr('ui.x_b', n) : n < 1024 ** 2 ? tr('ui.x_kb', fixe(n / 1024, n < 10240 ? 1 : 0))
  : n < 1024 ** 3 ? tr('ui.x_mb', fixe(n / 1024 ** 2, 1)) : tr('ui.x_gb', fixe(n / 1024 ** 3, 2)));
const pluriel = (n, cle) => { const [un, plusieurs] = tr(cle).split('|'); return `${n} ${(LANGUE.code === 'fr' ? n > 1 : n !== 1) ? plusieurs : un}`; }; // « fichier|fichiers »

// Fenêtre de dialogue (remplace prompt/confirm) : renvoie la valeur saisie, true, ou null si annulé.
function dialogue({ titre, texte, champ: c, choix, ok = tr('ui.confirm'), danger = false, contenu }) {
  return new Promise((fin) => {
    const msg = h('p', { class: 'erreur', role: 'alert' });
    const saisie = c && (c.options
      ? h('select', { id: 'dlg-champ' }, c.options.map(([v, l]) => h('option', { value: v, selected: v === c.valeur }, l)))
      : h('input', { id: 'dlg-champ', value: c.valeur || '', spellcheck: 'false', autocomplete: 'off' }));
    const radios = choix && h('fieldset', { class: 'choix' }, choix.map(([v, l, d], i) => h('label', { class: 'option' },
      h('input', { type: 'radio', name: 'dlg-choix', value: v, checked: i === 0 }), h('span', {}, h('strong', {}, l), d && h('span', { class: 'doux' }, d)))));
    const dlg = h('dialog', { class: 'dialogue', 'aria-labelledby': 'dlg-titre' },
      h('form', { method: 'dialog', onsubmit: (ev) => {
        ev.preventDefault();
        const v = saisie ? saisie.value.trim() : radios ? dlg.querySelector('input[name="dlg-choix"]:checked').value : true;
        if (saisie && !v && !c.facultatif) { msg.textContent = tr('ui.this_field_is_required'); return; }
        dlg.close(); dlg.remove(); fin(v);
      } },
        h('h2', { id: 'dlg-titre' }, titre), texte && h('p', {}, texte), contenu,
        saisie && h('label', { for: 'dlg-champ' }, c.libelle, saisie), radios, msg,
        h('div', { class: 'actions fin' },
          h('button', { type: 'button', onclick: () => { dlg.close(); dlg.remove(); fin(null); } }, tr('share.cancel')),
          h('button', { type: 'submit', class: danger ? 'principal danger-plein' : 'principal' }, ok))));
    dlg.addEventListener('cancel', () => { dlg.remove(); fin(null); });
    document.body.append(dlg); dlg.showModal();
    if (saisie) { saisie.focus(); if (saisie.select) saisie.select(); }
  });
}
const confirmer = (titre, texte, ok, danger = true, contenu) => dialogue({ titre, texte, ok, danger, contenu });

// Envoi multipart avec progression (XMLHttpRequest : fetch ne donne pas l'avancement de l'envoi).
function envoiAvecProgression(url, fd, progres) {
  return new Promise((ok, ko) => {
    const x = new XMLHttpRequest();
    x.open('POST', url); x.withCredentials = true;
    x.upload.onprogress = (e) => { if (e.lengthComputable) progres(e.loaded / e.total); };
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch { /* vide */ }
      if (x.status >= 200 && x.status < 300) ok(d); else { const e = new Error(d.erreur || tr('ui.error_x', x.status)); e.status = x.status; ko(e); }
    };
    x.onerror = () => ko(new Error(tr('ui.upload_interrupted_check_your_connection')));
    x.send(fd);
  });
}

// Fichiers et dossiers glissés depuis l'ordinateur : parcours des dossiers (chemins relatifs conservés).
async function lireDepot(dt) {
  const liste = [];
  const entrees = [...(dt.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entrees.length) return [...dt.files].map((file) => ({ file, chemin: file.name }));
  const fichierDe = (e) => new Promise((ok, ko) => e.file(ok, ko));
  const lireTout = (lecteur) => new Promise((ok, ko) => { const tout = []; const suite = () => lecteur.readEntries((l) => { if (!l.length) ok(tout); else { tout.push(...l); suite(); } }, ko); suite(); });
  async function visiter(e) {
    if (e.isFile) liste.push({ file: await fichierDe(e), chemin: e.fullPath.replace(/^\//, '') });
    else if (e.isDirectory) for (const x of await lireTout(e.createReader())) await visiter(x);
  }
  for (const e of entrees) await visiter(e);
  return liste;
}

// Différences ligne à ligne (plus longue sous-suite commune), affichées par blocs avec 3 lignes de contexte.
function vueDifferences(avant, apres) {
  const A = avant.split('\n'); const Bl = apres.split('\n');
  let debut = 0; while (debut < A.length && debut < Bl.length && A[debut] === Bl[debut]) debut++;
  let finA = A.length; let finB = Bl.length;
  while (finA > debut && finB > debut && A[finA - 1] === Bl[finB - 1]) { finA--; finB--; }
  const a = A.slice(debut, finA); const b = Bl.slice(debut, finB);
  const ops = [];
  if (a.length * b.length <= 4_000_000) {
    const n = a.length; const m = b.length; const t = new Uint16Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * (m + 1) + j] = a[i] === b[j] ? t[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(t[(i + 1) * (m + 1) + j], t[i * (m + 1) + j + 1]);
    let i = 0; let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) { ops.push([' ', a[i]]); i++; j++; }
      else if (j < m && (i >= n || t[i * (m + 1) + j + 1] >= t[(i + 1) * (m + 1) + j])) { ops.push(['+', b[j]]); j++; }
      else { ops.push(['-', a[i]]); i++; }
    }
  } else { for (const x of a) ops.push(['-', x]); for (const x of b) ops.push(['+', x]); }
  const tout = [...A.slice(0, debut).map((x) => [' ', x]), ...ops, ...Bl.slice(finB).map((x) => [' ', x])];
  const garder = tout.map((_, k) => tout.slice(Math.max(0, k - 3), k + 4).some(([o]) => o !== ' '));
  const lignes = []; let saut = false;
  tout.forEach(([o, x], k) => {
    if (!garder[k]) { if (!saut) lignes.push(h('div', { class: 'diff-saut' }, '⋯')); saut = true; return; }
    saut = false;
    lignes.push(h('div', { class: o === '+' ? 'diff-plus' : o === '-' ? 'diff-moins' : 'diff-pareil' }, `${o === ' ' ? ' ' : o} ${x}`));
  });
  if (!tout.some(([o]) => o !== ' ')) lignes.push(h('div', { class: 'diff-pareil' }, tr('ui.the_two_versions_are_identical')));
  return h('div', { class: 'differences', role: 'region', 'aria-label': tr('ui.differences') }, lignes);
}

// Éditeur de code (CodeMirror), chargé à la première ouverture d'un fichier ; null s'il n'a pas pu l'être.
let promesseEditeur = null;
function chargerEditeur() {
  if (window.HostraeEditeur) return Promise.resolve(window.HostraeEditeur);
  if (!promesseEditeur) {
    promesseEditeur = fetch('/health').then((r) => r.json()).catch(() => ({})).then((sante) => new Promise((ok) => {
      const sc = document.createElement('script');
      sc.src = `/editeur.js?v=${encodeURIComponent(sante.version || 'x')}`;
      sc.onload = () => ok(window.HostraeEditeur || null);
      sc.onerror = () => { promesseEditeur = null; ok(null); };
      document.head.append(sc);
    }));
  }
  return promesseEditeur;
}

const TEXTES = new Set(['html', 'htm', 'css', 'js', 'mjs', 'cjs', 'json', 'txt', 'md', 'yml', 'yaml', 'xml', 'svg', 'php', 'env', 'ini', 'conf', 'toml', 'csv', 'ts', 'jsx', 'tsx', 'vue', 'scss', 'sass', 'less', 'htaccess', 'sh', 'py', 'rb', 'sql', 'log', 'gitignore', 'webmanifest', 'map', 'twig', 'tpl']);
const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico']);
const extension = (nom) => (nom.includes('.') ? nom.split('.').pop().toLowerCase() : '');
const urlFichier = (siteId, chemin, apercu) => `/api/sites/${siteId}/download?path=${encodeURIComponent(chemin)}${apercu ? '&preview=1' : ''}`;
function telecharger(siteId, chemin) { const a = h('a', { href: urlFichier(siteId, chemin), download: chemin.split('/').pop() }); document.body.append(a); a.click(); a.remove(); }

function icone(type) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', `ico ico-${type}`);
  const d = { dossier: 'M3 7h6l2 2h10v10H3z', image: 'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4', fichier: 'M6 3h8l4 4v14H6zM14 3v4h4', info: '' }[type];
  if (type === 'info') {
    const c = document.createElementNS(svg.namespaceURI, 'circle'); c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '9.5'); svg.append(c);
    const p = document.createElementNS(svg.namespaceURI, 'path'); p.setAttribute('d', 'M12 11v6M12 7.5v.5'); svg.append(p);
  } else { const p = document.createElementNS(svg.namespaceURI, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}

let rafraichissement;
// Dernière publication lancée depuis cette page : message « Version N publiée · Revenir à la version M ».
const suivi = { siteId: null, numero: null, version: null, remise: false, precedente: null, resultat: null, message: null };

// Suivi d'un site : l'état est relu en arrière-plan, et la page ne change que s'il y a du nouveau.
const signature = (d) => JSON.stringify([d.site.statut, d.site.etat_detail, muet(d.site), muetLongtemps(d.site), d.site.deploiement_actif, d.config_a_appliquer, d.dossiers_a_publier,
  d.deploiements[0]?.id, d.deploiements[0]?.statut, d.disque?.niveau, d.suspension?.site?.active, !!d.suspension?.espace, d.alias]);
function delaiSuivi(d) {
  if (d.site.statut === 'deploiement') return 3000;
  if (muet(d.site)) return 10000;
  const actif = d.deploiements.find((x) => x.actif);
  return actif && d.site.statut === 'en_ligne' && Date.now() - new Date(actif.fini_le).getTime() < 15000 ? 5000 : null;
}
function suivreSite(siteId, vue, delai) {
  clearTimeout(rafraichissement);
  if (!delai) return;
  rafraichissement = setTimeout(async () => {
    const ici = () => location.hash.startsWith(`#/site/${siteId}`);
    if (!ici()) return;
    const d = await api('GET', `/api/sites/${siteId}`).catch(() => null);
    if (!ici()) return;
    if (!d || signature(d) === vue) suivreSite(siteId, vue, d ? delaiSuivi(d) : 5000);
    else routeur({ partiel: saisieEnCours() });
  }, delai);
}

const operations = new Map(); // arrêt ou démarrage en cours, par site
// Suit l'opération jusqu'à sa fin, quelle que soit sa durée ; l'interrupteur reste grisé pendant ce temps.
async function basculerSite(siteId, action) {
  if (operations.has(siteId)) return;
  const depuis = location.hash; const redessine = () => { if (location.hash === depuis || location.hash.startsWith(`#/site/${siteId}`)) routeur({ partiel: saisieEnCours() }); };
  operations.set(siteId, action); redessine();
  try {
    const { tache: id } = await api('POST', `/api/sites/${siteId}/${action}`);
    for (let i = 0; i < 120; i++) {
      await new Promise((ok) => setTimeout(ok, 1000));
      const t = await api('GET', `/api/tasks/${id}`).catch(() => null);
      if (t?.statut === 'echec') throw new Error(t.resultat || tr('site.the_operation_failed'));
      if (t?.statut === 'terminee') { notifier(action === 'stop' ? tr('site.site_stopped') : tr('site.site_started')); break; }
      if (i === 119) notifier(tr('site.the_operation_is_taking_longer_than_expected'), true);
    }
  } catch (x) { notifier(x.message, true); }
  operations.delete(siteId); redessine();
}
async function pageSite(siteId, onglet) {
  clearTimeout(rafraichissement);
  const d = await api('GET', `/api/sites/${siteId}`);
  const s = d.site;
  const onglets = ONGLETS[s.source] || ONGLETS.fichiers;
  if (!onglets.some(([c]) => c === onglet)) onglet = onglets[0][0];
  const gere = d.acces !== 'collaborateur';
  const domainePrincipal = d.domaines?.liste.find((l) => l.principal && l.statut === 'actif')?.domaine; const publique = domainePrincipal ? `https://${domainePrincipal}` : d.adresse;
  const actif = d.deploiements.find((x) => x.actif);
  if (onglet !== 'files') suivreSite(siteId, signature(d), delaiSuivi(d));

  const infoVersion = actif ? tr('site.version_x_x_on_x', actif.version, actif.origine === 'restauration' ? tr('site.restored') : tr('site.published'), date(actif.fini_le || actif.cree_le)) : tr('site.never_published');
  const entete = h('div', { class: 'site-entete', 'data-vif': 'entete' },
    h('p', { class: 'fil' }, d.acces === 'admin' && d.proprietaire.id !== etat.moi.id ? h('a', { href: `#/space/${s.espace_id}` }, tr('space.x_s_space', d.proprietaire.nom)) : h('a', { href: '#/' }, tr('ui.my_sites')), ' › ', s.nom,
      d.acces === 'collaborateur' && tr('site.shared_by_x', d.proprietaire.nom)),
    h('section', { class: `heros teinte-${d.carte.couleur}` },
      h('div', { class: 'heros-texte' },
        h('div', {}, h('h1', {}, s.nom), h('p', { class: 'heros-adresse' }, publique.replace('https://', ''))),
        h('p', {}, h('strong', {}, texteEtat(s)), h('br'), tr('site.source_x_x_x', SOURCES[s.source], actif?.environnement ? ` · ${actif.environnement}` : '', infoVersion)),
        h('div', { class: 'actions' }, interrupteurSite(s, d.espace_actif && !d.suspension?.site?.active),
          s.statut === 'en_ligne' && h('a', { class: 'bouton noir', href: publique, target: '_blank', rel: 'noopener' }, tr('site.open_the_site')),
          d.suspension?.site?.peut_suspendre && h('button', { type: 'button', class: 'voile', onclick: async () => {
            try { if (await suspendre('site', siteId, d.adresse.replace('https://', ''))) setTimeout(routeur, 600); } catch (e) { notifier(e.message, true); }
          } }, tr('site.suspend')))),
      h('div', { class: 'ecran' }, graphiqueVisites(d.visites, d.comptage))),
    s.etat_detail && h('p', { class: 'erreur' }, s.etat_detail),
    muet(s) && (muetLongtemps(s)
      ? h('div', { class: 'bandeau suspension', role: 'alert' }, h('p', {}, h('strong', {}, tr('site.the_container_is_running_but_nothing_has', s.port ? tr('site.on_port_x', s.port) : '', date(s.muet_depuis))),
        tr('site.your_visitors_see_a_502_error_common'), ' ', h('a', { href: `#/site/${siteId}/logs` }, tr('site.view_logs'))))
      : h('p', { class: 'doux petit' }, tr('site.the_application_is_starting_nothing_is_respo', s.port ? tr('site.on_port_x', s.port) : ''))),
    bandeauDisque(d.disque),
    d.suspension?.espace && bandeauSuspension(d.suspension.espace, 'espace', s.espace_id, routeur),
    d.suspension?.site?.active && bandeauSuspension(d.suspension.site, 'site', siteId, routeur),
    d.config_a_appliquer && !['variables', 'database', 'image'].includes(onglet) && h('p', { class: 'doux petit' }, tr('site.settings_changed_since_the_last_deployment_v'), h('a', { href: `#/site/${siteId}/variables` }, tr('site.apply_them'))));
  const barre = h('nav', { class: 'onglets', 'aria-label': tr('site.site_sections') }, onglets.map(([c, l]) =>
    h('a', { href: `#/site/${siteId}/${c}`, class: c === onglet ? 'actif' : '', 'aria-current': c === onglet ? 'page' : false }, l)));

  let corps;
  if (onglet === 'files') corps = await explorateur(d);
  else if (onglet === 'repository') corps = ongletDepot(d, gere);
  else if (onglet === 'image') corps = h('div', { class: 'pile' }, ongletImage(d), await blocDossiersLies(d));
  else if (onglet === 'logs') corps = h('div', { class: 'pile' }, journalConstruction(d), ongletJournaux(siteId, s));
  else if (onglet === 'history') corps = ongletHistorique(d);
  else if (onglet === 'activity') corps = await ongletActivite(d);
  else if (onglet === 'variables') corps = await ongletVariables(d);
  else if (onglet === 'volumes') corps = await ongletVolumes(d);
  else if (onglet === 'backups') corps = await ongletSauvegardes(d);
  else if (onglet === 'database') corps = await ongletBdd(d);
  else corps = h('div', { class: 'pile' }, blocAdresse(d), blocDomaines(d), blocApparence(d), ongletReglages(d, gere));
  return [entete, barre, corps];
}

// Petit message temporaire en bas de l'écran.
function notifier(texte, erreur = false) {
  let pile = document.querySelector('.notifications');
  if (!pile) { pile = h('div', { class: 'notifications' }); document.body.append(pile); }
  const n = h('div', { class: `notification${erreur ? ' en-erreur' : ''}`, role: erreur ? 'alert' : 'status' }, texte);
  pile.append(n); setTimeout(() => n.remove(), erreur ? 8000 : 4000);
}

// Suit une publication jusqu'à son résultat (succès ou échec), puis rappelle « fini ».
async function suivrePublication(siteId, numero, fini) {
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if (!location.hash.startsWith(`#/site/${siteId}`)) return;
    const d = await api('GET', `/api/sites/${siteId}`).catch(() => null);
    const dep = d?.deploiements.find((x) => x.numero === numero);
    if (dep && ['reussi', 'echec'].includes(dep.statut)) {
      suivi.resultat = dep.statut; suivi.message = dep.message;
      fini(); return;
    }
  }
}

async function explorateur(d) {
  const s = d.site; const siteId = s.id;
  const ecriture = d.espace_actif;
  const estGit = s.source === 'git';
  const zone = h('div', { class: 'explorateur-zone' });
  let courant = sessionStorage.getItem(`hostrae-dossier-${siteId}`) || '';
  const selection = new Set();
  let editeur = null; // { chemin, original, zone }
  let etat;

  async function charger(dossier = courant) {
    try { etat = await api('GET', `/api/sites/${siteId}/files?folder=${encodeURIComponent(dossier)}`); }
    catch (e) { if (e.status === 404 && dossier) { courant = ''; return charger(''); } throw e; }
    courant = etat.dossier; sessionStorage.setItem(`hostrae-dossier-${siteId}`, courant);
    for (const c of [...selection]) if (!etat.elements.some((x) => x.chemin === c)) selection.delete(c);
    dessiner(); suivreApercu();
  }
  const recharger = () => charger().catch((e) => notifier(e.message, true));
  const action = async (fn, succes) => {
    try { const r = await fn(); if (succes) notifier(succes); if (r && r.publication_auto) notifier(tr('files.automatic_publishing_in_a_few_seconds')); }
    catch (e) { notifier(e.message, true); }
    await recharger();
  };
  const ouvrir = (dossier) => { selection.clear(); courant = dossier; recharger(); };
  const parentDe = (c) => (c.includes('/') ? c.slice(0, c.lastIndexOf('/')) : '');
  const dans = (dossier, nom) => (dossier ? `${dossier}/${nom}` : nom);

  // ----- Aperçu avant publication (livraison 028) -----
  let attenteApercu;
  function suivreApercu() {
    clearTimeout(attenteApercu);
    if (etat?.apercu?.statut !== 'preparation') return;
    attenteApercu = setTimeout(() => { if (zone.isConnected) recharger(); }, 2500);
  }
  async function lancerApercu() {
    if (d.base_prete && !await confirmer(tr('preview.preview_with_a_copy_of_the_database'), tr('preview.the_real_database_is_not_touched'), tr('preview.start'), false)) return;
    await action(() => api('POST', `/api/sites/${siteId}/preview`, {}));
  }
  function bandeauApercu(a) {
    const arreter = h('button', { type: 'button', onclick: () => action(() => api('DELETE', `/api/sites/${siteId}/preview`), tr('preview.stopped')) }, a.statut === 'erreur' ? tr('preview.close') : tr('preview.stop'));
    if (a.statut === 'preparation') return h('div', { class: 'bandeau info essai', role: 'status' }, h('div', { class: 'bandeau-texte' }, h('p', {}, h('strong', {}, tr('preview.being_prepared'))), h('div', { class: 'attente', 'aria-hidden': 'true' }, h('span', {}))), ecriture && arreter);
    if (a.statut === 'erreur') return h('div', { class: 'bandeau info essai', role: 'alert' }, h('div', { class: 'bandeau-texte' }, h('p', {}, h('strong', {}, tr('preview.failed'))), h('p', { class: 'erreur' }, a.message),
      h('p', { class: 'petit' }, tr('preview.the_online_site_is_not_affected')), a.journal && h('details', {}, h('summary', {}, tr('preview.build_log')), h('pre', { class: 'journaux' }, a.journal))),
      ecriture && h('button', { type: 'button', onclick: lancerApercu }, tr('logs.try_again')));
    const heure = new Date(a.expire_le).toLocaleTimeString(LANGUE.locale, { hour: '2-digit', minute: '2-digit' });
    return h('div', { class: 'bandeau info essai' }, h('div', { class: 'bandeau-texte' }, h('p', {}, h('strong', {}, a.depasse ? tr('preview.your_latest_changes_are_not_in_it') : tr('preview.ready'))),
      h('p', { class: 'petit' }, tr('preview.anyone_with_the_link_until_x', heure), a.avec_base ? ` ${tr('preview.uses_a_copy_of_the_database')}` : '')),
      ecriture && arreter,
      h('button', { type: 'button', onclick: async (ev) => { const b = ev.currentTarget; try { await navigator.clipboard.writeText(a.adresse); b.textContent = tr('preview.link_copied'); setTimeout(() => { b.textContent = tr('preview.copy_the_link'); }, 1800); } catch { notifier(a.adresse); } } }, tr('preview.copy_the_link')),
      ecriture && a.depasse && h('button', { type: 'button', onclick: lancerApercu }, tr('preview.update')),
      h('a', { class: 'bouton principal', href: a.adresse, target: '_blank', rel: 'noopener' }, tr('preview.open')));
  }

  // ----- Actions -----
  async function publier() {
    const precedente = d.deploiements.find((x) => x.actif) || null;
    const choix = await dialoguePublier(etat.version_suivante, s.source === 'git' && d.git?.commit ? tr('files.commit_x_x', d.git.commit.slice(0, 7), d.git.message || '') : null);
    if (!choix) return;
    try {
      const r = await api('POST', `/api/sites/${siteId}/publish`, choix);
      if (r.avertissements?.length) confirmer(tr('files.compose_things_to_know'), tr('files.publishing_has_started_these_settings_in_you'), tr('files.got_it'), false,
        h('ul', { class: 'liste-simple' }, r.avertissements.map((a) => h('li', {}, a))));
      Object.assign(suivi, { siteId, numero: r.numero, version: r.version, remise: false, precedente: precedente && precedente.restaurable ? precedente : null, resultat: null, message: null });
      await recharger();
      suivrePublication(siteId, r.numero, () => routeur());
    } catch (e) { notifier(e.message, true); }
  }
  async function revenir(version) {
    if (!await confirmer(tr('files.put_version_x_back_online', version.version), texteRemise(s, version), tr('files.restore_version_x', version.version), false)) return;
    try {
      const precedente = d.deploiements.find((x) => x.actif) || null;
      const r = await api('POST', `/api/sites/${siteId}/versions/${version.id}/restore`);
      Object.assign(suivi, { siteId, numero: r.numero, version: r.version, remise: true, precedente: precedente && precedente.restaurable ? precedente : null, resultat: null, message: null });
      if (location.hash !== `#/site/${siteId}/files`) location.hash = `#/site/${siteId}/files`; else await recharger();
      suivrePublication(siteId, r.numero, () => routeur());
    } catch (e) { notifier(e.message, true); }
  }
  async function annulerTout() {
    const m = etat.modifications;
    const liste = h('ul', { class: 'liste-courte' }, [...m.ajoutes.map((c) => tr('files.x_will_be_deleted', c)), ...m.modifies.map((c) => tr('files.x_will_go_back_to_its_published', c)), ...m.supprimes.map((c) => tr('files.x_will_be_restored', c))].slice(0, 12).map((t) => h('li', {}, t)));
    if (!await confirmer(tr('files.discard_changes'), m.reference ? tr('files.the_files_go_back_exactly_to_version', m.reference.numero) : tr('files.the_site_has_never_been_published_all'), tr('files.discard_changes_2'), true, liste)) return;
    action(() => api('POST', `/api/sites/${siteId}/discard`, {}), tr('files.changes_discarded'));
  }
  async function nouveauDossier() {
    const nom = await dialogue({ titre: tr('files.new_folder'), champ: { libelle: tr('files.folder_name'), valeur: '' }, ok: tr('files.create') });
    if (nom) action(() => api('POST', `/api/sites/${siteId}/folders`, { chemin: dans(courant, nom) }));
  }
  async function nouveauFichier() {
    const nom = await dialogue({ titre: tr('files.new_file'), champ: { libelle: tr('files.file_name_with_its_extension_for_example'), valeur: '' }, ok: tr('files.create') });
    if (!nom) return;
    try { await api('PUT', `/api/sites/${siteId}/file`, { chemin: dans(courant, nom), contenu: '', nouveau: true }); await recharger(); ouvrirEditeur(dans(courant, nom)); }
    catch (e) { notifier(e.message, true); }
  }
  async function renommer(el) {
    const nom = await dialogue({ titre: tr('files.rename_x', el.nom), champ: { libelle: tr('files.new_name'), valeur: el.nom }, ok: tr('files.rename') });
    if (nom && nom !== el.nom) action(() => api('POST', `/api/sites/${siteId}/move`, { elements: [{ de: el.chemin, vers: dans(parentDe(el.chemin), nom) }] }));
  }
  async function deplacer(chemins) {
    const interdits = chemins.filter((c) => etat.elements.find((x) => x.chemin === c)?.type === 'dossier');
    const options = [['', tr('files.root_of_x', s.nom)], ...etat.dossiers.filter((x) => !interdits.some((i) => x === i || x.startsWith(`${i}/`))).map((x) => [x, `/${x}`])]
      .filter(([v]) => v !== courant);
    if (!options.length) { notifier(tr('files.no_other_folder_available'), true); return; }
    const vers = await dialogue({ titre: chemins.length > 1 ? tr('files.move_x_items', chemins.length) : tr('files.move_x', chemins[0].split('/').pop()), champ: { libelle: tr('files.to_folder'), options, valeur: options[0][0] }, ok: tr('files.move') });
    if (vers === null) return;
    selection.clear();
    action(() => api('POST', `/api/sites/${siteId}/move`, { elements: chemins.map((c) => ({ de: c, vers: dans(vers, c.split('/').pop()) })) }));
  }
  async function supprimer(chemins) {
    const liste = h('ul', { class: 'liste-courte' }, chemins.slice(0, 12).map((c) => h('li', {}, c)), chemins.length > 12 && h('li', {}, tr('files.and_x_more', chemins.length - 12)));
    if (!await confirmer(chemins.length > 1 ? tr('files.delete_x_items', chemins.length) : tr('files.delete_x', chemins[0].split('/').pop()), tr('files.folders_are_deleted_with_everything_in_them'), tr('backup.delete'), true, liste)) return;
    selection.clear();
    if (editeur && chemins.some((c) => editeur.chemin === c || editeur.chemin.startsWith(`${c}/`))) { editeur.detruire(); editeur = null; }
    action(() => api('POST', `/api/sites/${siteId}/delete`, { chemins }));
  }

  // ----- Envoi de fichiers -----
  const progression = h('div', { class: 'progression', hidden: true }, h('span', { class: 'texte' }), h('div', { class: 'jauge' }, h('div', { class: 'plein' })));
  function montrerProgression(texte, part) {
    progression.hidden = part === null;
    progression.querySelector('.texte').textContent = texte;
    progression.querySelector('.plein').style.width = `${Math.round((part || 0) * 100)}%`;
  }
  async function envoyer(liste, remplacer = false) {
    if (!liste.length) return;
    const lots = []; let lot = []; let taille = 0;
    for (const f of liste) { if (lot.length >= 300 || (taille + f.file.size > 150 * 1024 ** 2 && lot.length)) { lots.push(lot); lot = []; taille = 0; } lot.push(f); taille += f.file.size; }
    if (lot.length) lots.push(lot);
    const total = liste.reduce((t, f) => t + f.file.size, 0) || 1; let fait = 0;
    const existants = []; let envoyes = 0;
    try {
      for (const l of lots) {
        const fd = new FormData(); fd.append('dossier', courant); fd.append('remplacer', remplacer ? '1' : '0');
        for (const f of l) { fd.append('chemin', f.chemin); fd.append('fichier', f.file, f.file.name); }
        const poids = l.reduce((t, f) => t + f.file.size, 0);
        const r = await envoiAvecProgression(`/api/sites/${siteId}/upload`, fd, (p) => montrerProgression(tr('files.uploading_x', pluriel(liste.length, 'unit.file')), (fait + p * poids) / total));
        fait += poids; envoyes += r.envoyes;
        for (const i of r.ignores) if (i.raison === 'existe') existants.push(l.find((f) => dans(courant, f.chemin) === i.chemin)); else notifier(tr('files.x_a_folder_already_has_this_name', i.chemin), true);
        if (r.publication_auto) notifier(tr('files.automatic_publishing_in_a_few_seconds'));
      }
    } catch (e) { notifier(e.message, true); }
    montrerProgression('', null);
    if (envoyes) notifier(tr('files.x_uploaded', pluriel(envoyes, 'unit.file'), envoyes > 1 ? 's' : ''));
    await recharger();
    const aRemplacer = existants.filter(Boolean);
    if (aRemplacer.length) {
      const liste2 = h('ul', { class: 'liste-courte' }, aRemplacer.slice(0, 12).map((f) => h('li', {}, f.chemin)), aRemplacer.length > 12 && h('li', {}, tr('files.and_x_more', aRemplacer.length - 12)));
      if (await confirmer(aRemplacer.length > 1 ? tr('files.x_files_already_exist', aRemplacer.length) : tr('files.x_already_exists', aRemplacer[0].chemin), tr('files.replace_the_existing_files_with_the_ones'), tr('files.replace'), false, liste2)) await envoyer(aRemplacer, true);
    }
  }
  async function importerZip(fichier) {
    if (!fichier) return;
    const versIci = courant ? tr('files.to_the_x_folder', courant) : tr('files.to_the_site');
    const deIci = courant ? tr('files.of_the_x_folder', courant) : tr('files.of_the_site');
    const mode = await dialogue({ titre: tr('files.import_x', fichier.name), texte: tr('files.the_archive_is_unpacked_in_the_file'),
      choix: [['fusionner', tr('files.add_x', versIci), tr('files.files_with_the_same_name_are_replaced')], ['remplacer', tr('files.replace_all_the_contents_x', deIci), tr('files.anything_that_isnt_in_the_archive_is')]], ok: tr('files.import') });
    if (!mode) return;
    const fd = new FormData(); fd.append('dossier', courant); fd.append('mode', mode); fd.append('archive', fichier);
    try {
      const r = await envoiAvecProgression(`/api/sites/${siteId}/import`, fd, (p) => montrerProgression(tr('files.uploading_x', fichier.name), p));
      montrerProgression(tr('files.unpacking'), 1);
      notifier(tr('files.x_imported', pluriel(r.fichiers, 'unit.file'), r.fichiers > 1 ? 's' : ''));
      if (r.publication_auto) notifier(tr('files.automatic_publishing_in_a_few_seconds'));
    } catch (e) { notifier(e.message, true); }
    montrerProgression('', null); await recharger();
  }
  const choixFichiers = h('input', { type: 'file', multiple: true, hidden: true, onchange: (ev) => { const l = [...ev.target.files].map((file) => ({ file, chemin: file.name })); ev.target.value = ''; envoyer(l); } });
  const choixDossier = h('input', { type: 'file', multiple: true, hidden: true, webkitdirectory: true, onchange: (ev) => { const l = [...ev.target.files].map((file) => ({ file, chemin: file.webkitRelativePath || file.name })); ev.target.value = ''; envoyer(l); } });
  const choixZip = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: (ev) => { const f = ev.target.files[0]; ev.target.value = ''; importerZip(f); } });

  // ----- Éditeur -----
  async function ouvrirEditeur(chemin) {
    if (editeur && editeur.modifie() && !await confirmer(tr('files.close_without_saving'), tr('files.changes_to_x_will_be_lost', editeur.chemin), tr('files.close_without_saving_2'))) return;
    try {
      const f = await api('GET', `/api/sites/${siteId}/file?path=${encodeURIComponent(chemin)}`);
      const moteur = await chargerEditeur();
      if (editeur) editeur.detruire();
      editeur = construireEditeur(chemin, f.contenu, moteur);
      dessiner();
      editeur.focus();
    } catch (e) {
      if (e.status === 415 || e.status === 413) { if (await confirmer(tr('files.cant_open_the_file'), e.message, tr('files.download'), false)) telecharger(siteId, chemin); }
      else notifier(e.message, true);
    }
  }
  // Le panneau de l'éditeur est construit une fois par fichier ouvert et gardé tel quel quand l'explorateur se redessine
  // (curseur, historique d'annulation et recherche restent en place).
  function construireEditeur(chemin, contenu, moteur) {
    const ed = { chemin, original: contenu };
    const etatEd = h('span', { class: 'doux petit' });
    const majEtat = () => { etatEd.textContent = ed.modifie() ? tr('files.not_saved') : ''; };
    async function enregistrer() {
      if (!ecriture) return;
      const texte = ed.valeur();
      try {
        const r = await api('PUT', `/api/sites/${siteId}/file`, { chemin: ed.chemin, contenu: texte });
        ed.original = texte; majEtat(); notifier(tr('files.saved'));
        if (r.publication_auto) notifier(tr('files.automatic_publishing_in_a_few_seconds'));
        await recharger();
      } catch (e) { notifier(e.message, true); }
    }
    const zone = h('div', { class: 'zone-code' });
    let instance;
    if (moteur) {
      instance = moteur.creer(zone, { nonce: document.querySelector('meta[name="csp-nonce"]')?.content, contenu, nom: chemin.split('/').pop(), lectureSeule: !ecriture, surChangement: majEtat, surEnregistrer: enregistrer });
    } else {
      // Repli si l'éditeur de code n'a pas pu être chargé : simple zone de texte.
      const t = h('textarea', { class: 'editeur', spellcheck: 'false', 'aria-label': tr('files.contents_of_x', chemin), autocapitalize: 'off', wrap: 'off', readonly: !ecriture });
      t.value = contenu;
      t.addEventListener('input', majEtat);
      t.addEventListener('keydown', (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); enregistrer(); } });
      zone.append(t);
      instance = { valeur: () => t.value, definir: (v) => { t.value = v; }, focus: () => t.focus(), detruire: () => {} };
    }
    ed.valeur = instance.valeur; ed.focus = instance.focus; ed.detruire = instance.detruire;
    ed.modifie = () => instance.valeur() !== ed.original;
    ed.panneau = h('section', { class: 'panneau editeur-panneau', 'aria-label': tr('files.editor_x', chemin) },
      h('div', { class: 'panneau-tete' }, h('p', {}, h('strong', {}, chemin), ' ', etatEd),
        h('button', { type: 'button', onclick: async () => {
          if (ed.modifie() && !await confirmer(tr('files.close_without_saving'), tr('files.changes_to_x_will_be_lost', chemin), tr('files.close_without_saving_2'))) return;
          ed.detruire(); editeur = null; dessiner(); } }, tr('files.close')),
        ecriture && h('button', { type: 'button', class: 'principal', onclick: enregistrer }, tr('auth.save'))),
      zone,
      h('p', { class: 'pied doux petit' }, ecriture ? tr('files.ctrl_s_s_to_save_ctrl_f') : tr('files.read_only')));
    majEtat();
    return ed;
  }
  const panneauEditeur = () => (editeur ? editeur.panneau : null);

  // ----- Menu d'actions d'un élément -----
  let menuOuvert = null;
  function fermerMenu() { if (menuOuvert) { menuOuvert.remove(); menuOuvert = null; document.removeEventListener('click', clicDehors, true); } }
  function clicDehors(ev) { if (menuOuvert && !menuOuvert.contains(ev.target)) fermerMenu(); }
  function ouvrirMenu(bouton, el) {
    fermerMenu();
    const items = [
      el.type === 'dossier' ? [tr('files.open'), () => ouvrir(el.chemin)] : IMAGES.has(extension(el.nom)) ? [tr('files.preview'), () => apercu(el)] : [tr('files.edit'), () => ouvrirEditeur(el.chemin)],
      ecriture && [tr('files.rename'), () => renommer(el)],
      ecriture && [tr('files.move_to'), () => deplacer([el.chemin])],
      el.type === 'fichier' && [tr('files.download'), () => telecharger(siteId, el.chemin)],
      ecriture && !estGit && el.etat && el.type === 'fichier' && [tr('files.discard_its_changes'), () => action(() => api('POST', `/api/sites/${siteId}/discard`, { chemins: [el.chemin] }), tr('files.change_discarded'))],
      estGit && el.origine === 'modifie' && [tr('files.compare_with_the_repository'), () => comparer(el.chemin)],
      ecriture && estGit && el.origine === 'modifie' && [tr('files.restore_the_repository_version'), () => action(() => api('POST', `/api/sites/${siteId}/git/restore`, { chemins: [el.chemin] }), tr('files.repository_version_restored'))],
      ecriture && estGit && el.origine === 'ajoute' && [tr('files.remove_not_in_the_repository'), () => action(() => api('POST', `/api/sites/${siteId}/git/restore`, { chemins: [el.chemin] }), tr('files.file_removed'))],
      ecriture && [tr('backup.delete'), () => supprimer([el.chemin]), true]
    ].filter(Boolean);
    const menu = h('div', { class: 'menu', role: 'menu', 'aria-label': tr('files.actions_for_x', el.nom), onkeydown: (ev) => {
      const boutons = [...menu.querySelectorAll('button')]; const i = boutons.indexOf(document.activeElement);
      if (ev.key === 'Escape') { fermerMenu(); bouton.focus(); }
      if (ev.key === 'ArrowDown') { ev.preventDefault(); boutons[(i + 1) % boutons.length].focus(); }
      if (ev.key === 'ArrowUp') { ev.preventDefault(); boutons[(i - 1 + boutons.length) % boutons.length].focus(); }
    } }, items.map(([l, fn, danger]) => h('button', { type: 'button', role: 'menuitem', class: danger ? 'danger' : '', onclick: () => { fermerMenu(); fn(); } }, l)));
    document.body.append(menu);
    const r = bouton.getBoundingClientRect();
    menu.style.top = `${Math.min(window.scrollY + r.bottom + 4, window.scrollY + window.innerHeight - menu.offsetHeight - 8)}px`;
    menu.style.left = `${Math.max(8, window.scrollX + r.right - menu.offsetWidth)}px`;
    menuOuvert = menu; menu.querySelector('button').focus();
    setTimeout(() => document.addEventListener('click', clicDehors, true));
  }
  function apercu(el) {
    const dlg = h('dialog', { class: 'dialogue large', 'aria-label': tr('files.preview_of_x', el.nom) },
      h('div', { class: 'panneau-tete' }, h('p', {}, h('strong', {}, el.chemin), ' ', h('span', { class: 'doux petit' }, octets(el.taille))),
        h('button', { type: 'button', onclick: () => telecharger(siteId, el.chemin) }, tr('files.download')),
        h('button', { type: 'button', class: 'principal', onclick: () => { dlg.close(); dlg.remove(); } }, tr('files.close'))),
      h('img', { class: 'apercu', src: urlFichier(siteId, el.chemin, true), alt: el.nom }));
    dlg.addEventListener('cancel', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
  }
  function cliquerElement(el) {
    if (el.type === 'dossier') ouvrir(el.chemin);
    else if (IMAGES.has(extension(el.nom))) apercu(el);
    else if (TEXTES.has(extension(el.nom)) || !extension(el.nom) || el.nom.startsWith('.')) ouvrirEditeur(el.chemin);
    else telecharger(siteId, el.chemin);
  }

  // ----- Dessin -----
  function bandeaux() {
    const res = [];
    if (suivi.siteId === siteId && suivi.numero) {
      if (!suivi.resultat) res.push(h('div', { class: 'bandeau info', role: 'status' }, h('p', {}, h('strong', {}, suivi.remise ? tr('files.putting_version_x_back_online', suivi.version) : tr('files.publishing_version_x', suivi.version)), tr('files.the_current_site_stays_online_until_this'))));
      else if (suivi.resultat === 'reussi') res.push(h('div', { class: 'bandeau succes-fond', role: 'status' },
        h('p', {}, h('strong', {}, suivi.remise ? tr('files.version_x_is_back_online', suivi.version) : tr('files.version_x_published', suivi.version)), tr('files.it_is_online')),
        suivi.precedente && suivi.precedente.version !== suivi.version && ecriture && h('button', { type: 'button', onclick: () => revenir(suivi.precedente) }, tr('files.go_back_to_version_x', suivi.precedente.version)),
        h('button', { type: 'button', class: 'croix', 'aria-label': tr('files.dismiss'), onclick: () => { suivi.numero = null; dessiner(); } }, '×')));
      else res.push(h('div', { class: 'bandeau erreur-fond', role: 'alert' },
        h('p', {}, h('strong', {}, suivi.remise ? tr('files.putting_version_x_back_online_failed', suivi.version) : tr('files.publishing_version_x_failed', suivi.version)), tr('files.x_the_previous_version_stays_online', suivi.message || '')),
        h('a', { href: `#/site/${siteId}/logs` }, tr('site.view_logs')),
        h('button', { type: 'button', class: 'croix', 'aria-label': tr('files.dismiss'), onclick: () => { suivi.numero = null; dessiner(); } }, '×')));
    } else if (etat.en_cours) {
      res.push(h('div', { class: 'bandeau info', role: 'status' }, h('p', {}, h('strong', {}, tr('files.publishing')), tr('files.the_current_site_stays_online_until_the'))));
    }
    const m = etat.modifications; const n = m.ajoutes.length + m.modifies.length + m.supprimes.length;
    if (n) {
      const detail = h('ul', { class: 'detail-modifs', hidden: true }, [
        ...m.ajoutes.map((c) => [c, tr('files.added')]), ...m.modifies.map((c) => [c, tr('files.modified')]), ...m.supprimes.map((c) => [c, tr('files.deleted')])
      ].map(([c, t]) => h('li', {}, h('span', {}, c), h('span', { class: `badge ${t === tr('files.deleted') ? 'b-suppr' : 'b-modif'}` }, t),
        ecriture && !estGit && h('button', { type: 'button', class: 'lien-bouton', onclick: () => action(() => api('POST', `/api/sites/${siteId}/discard`, { chemins: [c] }), tr('files.change_discarded')) }, tr('files.discard')))));
      const parts = [m.ajoutes.length && pluriel(m.ajoutes.length, 'unit.added'), m.modifies.length && pluriel(m.modifies.length, 'unit.modified'), m.supprimes.length && pluriel(m.supprimes.length, 'unit.deleted')].filter(Boolean).join(', ');
      res.push(h('div', { class: 'bandeau brouillon' },
        h('div', { class: 'bandeau-texte' },
          h('p', {}, h('strong', {}, tr('files.x_not_published', pluriel(n, 'unit.change'), n > 1 ? 's' : '')), `${DEUX_POINTS}${parts} · `,
            h('button', { type: 'button', class: 'lien-bouton', 'aria-expanded': 'false', onclick: (ev) => { detail.hidden = !detail.hidden; ev.target.setAttribute('aria-expanded', String(!detail.hidden)); ev.target.textContent = detail.hidden ? tr('files.show_details') : tr('files.hide_details'); } }, tr('files.show_details'))),
          h('p', { class: 'petit' }, etat.publication_auto ? tr('files.automatic_publishing_is_on_the_site_will') : tr('files.the_online_site_doesnt_change_until_you')),
          etat.apercu === null && h('p', { class: 'petit' }, tr('preview.not_available_for_docker_sites')),
          detail),
        ecriture && !estGit && h('button', { type: 'button', onclick: annulerTout }, tr('files.discard_changes_2')),
        ecriture && etat.apercu?.statut !== undefined && !['pret', 'preparation'].includes(etat.apercu.statut) && h('button', { type: 'button', title: tr('preview.see_it_before_publishing'), onclick: lancerApercu }, tr('preview.preview')),
        ecriture && h('button', { type: 'button', class: 'principal', disabled: etat.en_cours || (suivi.siteId === siteId && suivi.numero && !suivi.resultat), onclick: publier }, tr('files.publish'))));
    }
    if (etat.apercu && etat.apercu.statut !== 'aucun') res.push(bandeauApercu(etat.apercu));
    if (estGit) res.push(...bandeauxGit());
    if (s.source === 'compose') res.push(h('div', { class: 'bandeau info' }, h('p', {}, tr('files.docker_site_a_compose_yaml_at_the'),
      h('button', { type: 'button', class: 'lien-bouton', onclick: () => aideCompose() }, tr('files.what_is_allowed')))));
    if (s.source === 'image') res.push(h('div', { class: 'bandeau info' }, h('p', {}, tr('files.docker_site_each_folder_at_the_root'))));
    if (etat.sans_index && !['image', 'compose'].includes(s.source)) res.push(h('div', { class: 'bandeau attention' }, h('p', {}, tr('files.no_file_named'), h('code', {}, 'index.html'), estGit && d.git?.dossier ? tr('files.in_the_published_folder_x_the_sites', s.git.dossier) : tr('files.at_the_root_of_the_site_its'))));
    return res;
  }

  // ----- GitHub : versions, conflits, modifications faites dans Hostrae -----
  function bandeauxGit() {
    const g = d.git; const eg = etat.git; const res = [];
    if (!g || !g.commit) {
      res.push(h('div', { class: 'bandeau info' }, h('p', {}, h('strong', {}, tr('files.the_repository_hasnt_been_fetched_yet')), tr('files.connect_it_and_fetch_it_from_the')),
        h('a', { class: 'bouton', href: `#/site/${siteId}/repository` }, tr('files.connect_the_repository'))));
      return res;
    }
    const actif = d.deploiements.find((x) => x.actif);
    const aJour = actif && actif.git_commit === g.commit;
    res.push(h('div', { class: 'bande-versions' },
      h('span', { class: 'puce-version en-ligne' }, tr('files.online'), actif ? h('strong', {}, tr('files.version_x', actif.version)) : tr('files.nothing'), actif?.git_commit ? h('code', {}, ` · ${actif.git_commit.slice(0, 7)}`) : ''),
      h('span', { class: 'puce-version' }, tr('files.repository_x', g.branche), h('code', {}, g.commit.slice(0, 7)), ` · ${date(g.commit_le)}`),
      h('span', { class: aJour ? 'succes petit' : 'doux petit' }, aJour ? tr('files.the_online_site_is_up_to_date') : tr('files.the_repository_has_changed_since_the_online'))));
    for (const c of eg.conflits) {
      res.push(h('div', { class: 'bandeau erreur-fond', role: 'alert' },
        h('p', {}, h('strong', {}, tr('files.x_has_changed_in_the_repository', c)), tr('files.since_you_edited_it_in_hostrae_your')),
        h('button', { type: 'button', onclick: () => comparer(c) }, tr('files.compare')),
        ecriture && h('button', { type: 'button', onclick: () => action(() => api('POST', `/api/sites/${siteId}/git/restore`, { chemins: [c] }), tr('files.repository_version_taken')) }, tr('files.use_the_repositorys')),
        ecriture && h('button', { type: 'button', class: 'principal', onclick: () => action(() => api('POST', `/api/sites/${siteId}/git/keep`, { chemin: c }), tr('files.your_version_is_kept')) }, tr('files.keep_mine'))));
    }
    const n = eg.modifies.length + eg.ajoutes.length + eg.supprimes.length;
    if (n) {
      const liste = h('ul', { class: 'detail-modifs', hidden: true }, [
        ...eg.modifies.map((c) => [c, tr('files.modified'), tr('files.restore')]), ...eg.ajoutes.map((c) => [c, tr('files.added'), tr('share.remove')]), ...eg.supprimes.map((c) => [c, tr('files.deleted'), tr('files.restore')])
      ].map(([c, t, b]) => h('li', {}, h('span', {}, c), h('span', { class: `badge ${t === tr('files.deleted') ? 'b-suppr' : 'b-modif'}` }, t),
        ecriture && h('button', { type: 'button', class: 'lien-bouton', onclick: () => action(() => api('POST', `/api/sites/${siteId}/git/restore`, { chemins: [c] }), tr('files.repository_version_restored')) }, b.toLowerCase()))));
      res.push(h('div', { class: 'bandeau' },
        h('div', { class: 'bandeau-texte' },
          h('p', {}, h('strong', {}, tr('files.x_different_from_the_repository', pluriel(n, 'unit.file'), n > 1 ? 'ent' : 'e')), tr('files.your_changes_made_in_hostrae_reapplied_on'),
            h('button', { type: 'button', class: 'lien-bouton', 'aria-expanded': 'false', onclick: (ev) => { liste.hidden = !liste.hidden; ev.target.setAttribute('aria-expanded', String(!liste.hidden)); ev.target.textContent = liste.hidden ? tr('files.show_the_list') : tr('files.hide_the_list'); } }, tr('files.show_the_list'))),
          liste),
        ecriture && h('button', { type: 'button', onclick: async () => {
          if (await confirmer(tr('files.restore_everything_from_the_repository'), tr('files.all_changes_made_in_hostrae_are_dropped'), tr('files.restore_everything')))
            action(() => api('POST', `/api/sites/${siteId}/discard`, {}), tr('files.file_explorer_identical_to_the_repository'));
        } }, tr('files.restore_everything_from_the_repository_2'))));
    }
    return res;
  }
  async function comparer(chemin) {
    try {
      const [depot, ici] = await Promise.all([api('GET', `/api/sites/${siteId}/git/repository?path=${encodeURIComponent(chemin)}`), api('GET', `/api/sites/${siteId}/file?path=${encodeURIComponent(chemin)}`)]);
      const dlg = h('dialog', { class: 'dialogue large', 'aria-label': tr('files.compare_x', chemin) },
        h('div', { class: 'panneau-tete' }, h('p', {}, h('strong', {}, chemin)), h('button', { type: 'button', class: 'principal', onclick: () => { dlg.close(); dlg.remove(); } }, tr('files.close'))),
        h('p', { class: 'doux petit legende-diff' }, h('span', { class: 'diff-moins' }, tr('files.repository_commit_x', (d.git?.commit || '').slice(0, 7))), ' ', h('span', { class: 'diff-plus' }, tr('files.your_version_in_hostrae'))),
        vueDifferences(depot.existe ? depot.contenu : '', ici.contenu));
      dlg.addEventListener('cancel', () => dlg.remove());
      document.body.append(dlg); dlg.showModal();
    } catch (e) { notifier(e.message, true); }
  }

  function arbre() {
    const lien = (chemin, nom, profondeur) => h('button', { type: 'button', class: `arbre-lien${chemin === courant ? ' actif' : ''}`, 'aria-current': chemin === courant ? 'true' : false,
      onclick: () => ouvrir(chemin) }, icone('dossier'), h('span', {}, nom));
    const items = [lien('', s.nom, 0)];
    for (const c of etat.dossiers) {
      const b = lien(c, c.split('/').pop(), c.split('/').length);
      b.style.paddingLeft = `${0.5 + c.split('/').length * 1.1}rem`;
      items.push(b);
    }
    const o = etat.occupation;
    const jauge = h('div', { class: 'jauge' }, h('div', { class: 'plein' }));
    jauge.firstChild.style.width = `${o.limite ? Math.min(100, Math.round((o.espace / o.limite) * 100)) : 0}%`;
    return h('aside', { class: 'panneau arbre', 'aria-label': tr('files.folders') },
      h('p', { class: 'titre-petit' }, tr('files.folders')), h('div', { class: 'arbre-liste' }, items),
      h('div', { class: 'occupation' }, h('p', { class: 'petit doux' }, tr('files.space_used_x_x', octets(o.espace), o.limite ? tr('files.of_x', octets(o.limite)) : tr('files.no_limit'))), o.limite && jauge));
  }

  function liste() {
    const fil = [h('button', { type: 'button', class: 'lien-bouton', onclick: () => ouvrir('') }, s.nom)];
    const m = courant ? courant.split('/') : [];
    m.forEach((x, i) => { fil.push(' / '); fil.push(i === m.length - 1 ? h('strong', {}, x) : h('button', { type: 'button', class: 'lien-bouton', onclick: () => ouvrir(m.slice(0, i + 1).join('/')) }, x)); });
    const outils = h('div', { class: 'panneau-tete' }, h('p', { class: 'fil-dossier' }, fil),
      ecriture && h('div', { class: 'actions' },
        h('button', { type: 'button', onclick: nouveauDossier }, tr('files.new_folder')),
        h('button', { type: 'button', onclick: nouveauFichier }, tr('files.new_file')),
        h('button', { type: 'button', onclick: () => choixZip.click() }, tr('files.import_a_zip')),
        h('button', { type: 'button', onclick: () => choixDossier.click() }, tr('files.upload_a_folder')),
        h('button', { type: 'button', class: 'accent', onclick: () => choixFichiers.click() }, tr('files.upload_files'))));
    const sel = [...selection];
    const barreSel = sel.length > 0 && h('div', { class: 'barre-selection' },
      h('span', {}, tr('files.x_selected', pluriel(sel.length, 'unit.item'), sel.length > 1 ? 's' : '')),
      ecriture && h('button', { type: 'button', onclick: () => deplacer(sel) }, tr('files.move_to')),
      sel.length === 1 && etat.elements.find((x) => x.chemin === sel[0])?.type === 'fichier' && h('button', { type: 'button', onclick: () => telecharger(siteId, sel[0]) }, tr('files.download')),
      ecriture && h('button', { type: 'button', class: 'danger', onclick: () => supprimer(sel) }, tr('backup.delete')),
      h('button', { type: 'button', onclick: () => { selection.clear(); dessiner(); } }, tr('files.clear_selection')));
    const toutCoche = etat.elements.length > 0 && etat.elements.every((x) => selection.has(x.chemin));
    const lignes = [];
    if (courant) lignes.push(h('tr', {}, h('td', {}), h('td', { colspan: 4 }, h('button', { type: 'button', class: 'lien-bouton doux', onclick: () => ouvrir(parentDe(courant)) }, tr('files.parent_folder')))));
    for (const el of etat.elements) {
      const conflit = estGit && etat.git?.conflits.includes(el.chemin);
      const etiquette = estGit
        ? (conflit ? [tr('files.conflict'), 'b-suppr'] : el.origine === 'modifie' ? [tr('files.modified_in_hostrae'), 'b-modif'] : el.origine === 'ajoute' ? [tr('files.added_in_hostrae'), 'b-info'] : el.origine === 'depot' ? [tr('files.from_the_repository'), 'b-doux'] : null)
        : el.etat === 'ajoute' ? [tr('files.new'), 'b-modif'] : el.etat === 'modifie' ? [tr('files.modified'), 'b-modif'] : el.etat === 'contient' ? [tr('files.changes'), 'b-doux'] : null;
      lignes.push(h('tr', { class: selection.has(el.chemin) ? 'choisi' : '' },
        h('td', {}, h('input', { type: 'checkbox', 'aria-label': tr('files.select_x', el.nom), checked: selection.has(el.chemin), onchange: (ev) => { if (ev.target.checked) selection.add(el.chemin); else selection.delete(el.chemin); dessiner(); } })),
        h('td', {}, h('button', { type: 'button', class: 'nom-element', onclick: () => cliquerElement(el) }, icone(el.type === 'dossier' ? 'dossier' : IMAGES.has(extension(el.nom)) ? 'image' : 'fichier'), h('span', {}, el.nom)),
          etiquette && h('span', { class: `badge ${etiquette[1]}` }, etiquette[0]),
          estGit && el.etat && el.type === 'fichier' && h('span', { class: 'doux petit' }, tr('files.not_published'))),
        h('td', { class: 'doux' }, el.type === 'dossier' ? pluriel(el.nb, 'unit.item') : octets(el.taille)),
        h('td', { class: 'doux' }, date(el.modifie_le)),
        h('td', {}, h('button', { type: 'button', class: 'plus', 'aria-label': tr('files.actions_for_x', el.nom), 'aria-haspopup': 'menu', onclick: (ev) => ouvrirMenu(ev.currentTarget, el) }, '⋯'))));
    }
    const tableau = etat.elements.length || courant ? h('div', { class: 'defile' }, h('table', { class: 'table-fichiers' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'col-case' }, h('input', { type: 'checkbox', 'aria-label': tr('files.select_all'), checked: toutCoche,
        onchange: (ev) => { for (const x of etat.elements) { if (ev.target.checked) selection.add(x.chemin); else selection.delete(x.chemin); } dessiner(); } })),
        h('th', { scope: 'col' }, tr('files.name')), h('th', { scope: 'col' }, tr('backup.size')), h('th', { scope: 'col' }, tr('files.modified_2')), h('th', { scope: 'col', class: 'col-plus' }, h('span', { class: 'visuellement-cache' }, tr('files.actions'))))),
      h('tbody', {}, lignes))) : null;
    const vide = etat.vide && h('div', { class: 'vide-site' },
      h('p', { class: 'grand' }, tr('files.your_site_is_empty')),
      h('p', { class: 'doux' }, tr('files.drag_your_sites_files_or_folder_here')));
    const depot = ecriture && h('div', { class: 'zone-depot' }, tr('files.drag_files_or_folders_here_from_your'),
      h('button', { type: 'button', class: 'lien-bouton', onclick: () => choixFichiers.click() }, tr('files.or_choose_them')));
    const section = h('section', { class: 'panneau liste', 'aria-label': tr('files.files_in_the_folder') }, outils, progression, barreSel, vide, tableau,
      !etat.vide && etat.elements.length === 0 && h('p', { class: 'doux centre-texte' }, tr('files.this_folder_is_empty')), depot);
    if (ecriture) {
      let profondeur = 0;
      section.addEventListener('dragenter', (ev) => { ev.preventDefault(); profondeur++; section.classList.add('survol'); });
      section.addEventListener('dragover', (ev) => { ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; });
      section.addEventListener('dragleave', () => { if (--profondeur <= 0) { profondeur = 0; section.classList.remove('survol'); } });
      section.addEventListener('drop', async (ev) => {
        ev.preventDefault(); profondeur = 0; section.classList.remove('survol');
        const l = await lireDepot(ev.dataTransfer).catch(() => []);
        if (l.length === 1 && /\.zip$/i.test(l[0].chemin) && await confirmer(tr('files.x_is_an_archive', l[0].chemin), tr('files.do_you_want_to_unpack_its_contents'), tr('files.unpack'), false)) { importerZip(l[0].file); return; }
        envoyer(l);
      });
    }
    return section;
  }

  function dessiner() {
    fermerMenu();
    zone.replaceChildren(...bandeaux(), h('div', { class: `explorateur${editeur ? ' avec-editeur' : ''}` }, arbre(), liste(), panneauEditeur()), choixFichiers, choixDossier, choixZip);
  }

  await charger();
  if (suivi.siteId === siteId && suivi.numero && !suivi.resultat) suivrePublication(siteId, suivi.numero, () => routeur());
  else if (etat.en_cours) {
    const dep = d.deploiements.find((x) => ['en_attente', 'en_cours'].includes(x.statut));
    if (dep) { Object.assign(suivi, { siteId, numero: dep.numero, version: dep.version, remise: dep.origine === 'restauration', precedente: null, resultat: null }); dessiner(); suivrePublication(siteId, dep.numero, () => routeur()); }
  }
  return zone;
}

// Ce qui est tapé dans l'onglet Image est gardé tant que ce n'est pas en ligne : la page se redessine après l'ajout d'un
// dossier lié et pendant une publication.
const brouillonImage = {
  lire: (id) => { try { return JSON.parse(sessionStorage.getItem(`hostrae-image-${id}`)); } catch { return null; } },
  ecrire: (id, v) => { try { if (v) sessionStorage.setItem(`hostrae-image-${id}`, JSON.stringify(v)); else sessionStorage.removeItem(`hostrae-image-${id}`); } catch { /* stockage indisponible */ } }
};

function ongletImage(d) {
  const s = d.site;
  const dernier = d.deploiements.find((x) => x.type === 'image');
  const enCours = s.statut === 'deploiement' && dernier && !dernier.fini_le ? dernier : null;
  // Le port n'est rappelé que s'il avait été indiqué à la main ; il est oublié si l'on passe à une autre application.
  const active = d.deploiements.find((x) => x.id === d.site.deploiement_actif);
  const manuel = s.image && s.port && !(active && active.port_detecte) ? s.port : '';
  let garde = brouillonImage.lire(s.id);
  if (garde && !enCours && garde.image.trim() === s.image && String(garde.port || '') === String(manuel || '')) { brouillonImage.ecrire(s.id, null); garde = null; }
  const depart = garde || { image: (enCours && enCours.image) || s.image || (dernier && dernier.image) || '', port: manuel, options: !!manuel };
  const garder = () => brouillonImage.ecrire(s.id, { image: blocImage.querySelector('input').value, port: blocPort.querySelector('input').value, options: options.open });
  const sansVersion = (x) => x.trim().replace(/@.*$/, '').replace(/:[^/:]*$/, '');
  const blocPort = champ(tr('image.listening_port_in_the_container'), { name: 'port', type: 'number', min: 1, max: 65535, value: depart.port || '', placeholder: tr('image.detected_automatically'), oninput: () => garder() });
  const blocImage = champ(tr('image.image_name'), { name: 'image', required: true, placeholder: 'ghost:5', value: depart.image, spellcheck: 'false', autocapitalize: 'none', oninput: (ev) => {
    if (manuel && sansVersion(ev.target.value) !== sansVersion(s.image)) blocPort.querySelector('input').value = '';
    garder();
  } });
  const options = h('details', { open: !!depart.options, ontoggle: () => { if (options.isConnected) garder(); } }, h('summary', {}, tr('image.advanced_options')), blocPort,
    h('p', { class: 'doux petit' }, tr('image.this_is_the_port_the_application_uses')));
  const page = h('div', { class: 'grille-deux' },
    h('div', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('image.application_to_run')),
      h('p', { class: 'doux' }, tr('image.give_the_name_of_a_public_image')),
      formulaire([blocImage,
        h('p', { class: 'doux petit' }, tr('image.youll_find_it_in_the_applications_documentat'), h('a', { href: 'https://hub.docker.com/search?type=image', target: '_blank', rel: 'noopener noreferrer' }, 'hub.docker.com'),
          tr('image.followed_by_and_the_version_examples'), h('code', {}, 'ghost:5'), tr('image.or'), h('code', {}, 'nginx:1.27'), tr('image.docker_hub'), h('code', {}, tr('image.name_example')), tr('image.github')),
        options], tr('image.publish_this_image'),
        async (f, msg) => {
          if (!d.espace_actif) throw new Error(tr('image.suspended_by_an_administrator_nothing_can_be'));
          await api('POST', `/api/sites/${s.id}/image`, { image: f.get('image'), ...(f.get('port') ? { port: Number(f.get('port')) } : {}) });
          garder(); document.activeElement?.blur?.(); notifier(tr('image.publishing_started')); setTimeout(() => routeur({ partiel: saisieEnCours() }), 800);
        })),
    h('div', { class: 'carte', 'data-vif': 'moment' }, h('h2', { class: 'sans-marge' }, tr('image.right_now')),
      enCours && h('p', {}, tr('image.deploying'), h('code', {}, enCours.image), tr('image.symbol')),
      s.image ? h('p', {}, tr('files.online'), h('code', {}, s.image), s.port ? tr('image.port_x', s.port) : '.') : h('p', { class: 'doux' }, tr('image.no_image_has_been_published_yet')),
      h('p', { class: 'doux' }, tr('image.to_update_change_the_tag_for_example')),
      h('p', { class: 'doux' }, tr('image.with_configuration_folders_publish_in_the_fi'))));
  const envoi = page.querySelector('button[type=submit]'); envoi.dataset.vif = 'publier-image';
  if (s.statut === 'deploiement') { envoi.disabled = true; envoi.textContent = tr('image.deploying_2'); }
  return page;
}

// Onglet « Récupéré depuis GitHub » : dépôt relié, clé de déploiement, versions, publication à chaque push.
function ongletDepot(d, gere) {
  const s = d.site; const g = d.git || {};
  const actif = d.deploiements.find((x) => x.actif);
  const occupe = h('p', { class: 'doux petit', 'aria-live': 'polite' });
  async function recuperer(avecPublication) {
    occupe.className = 'doux petit'; occupe.textContent = tr('git.fetching_the_repository_up_to_a_few');
    try {
      const r = await api('POST', `/api/sites/${s.id}/git/fetch`, { publier: avecPublication });
      notifier(r.nouveau ? tr('git.commit_x_fetched', r.commit.slice(0, 7)) : tr('git.the_repository_hasnt_changed'));
      if (r.conflits.length) notifier(tr('git.x_to_resolve_in_the_files_tab', pluriel(r.conflits.length, 'unit.conflict')), true);
      if (avecPublication && r.version) notifier(tr('files.publishing_version_x', r.version));
      routeur();
    } catch (e) { occupe.className = 'erreur'; occupe.textContent = e.message; }
  }
  const champsDepot = [
    champ(tr('git.repository_address'), { name: 'url', required: true, value: g.url || '', placeholder: tr('git.repository_example'), spellcheck: 'false', autocomplete: 'off' }),
    h('div', { class: 'ligne' },
      champ(tr('git.published_branch'), { name: 'branche', required: true, value: g.branche || 'main', spellcheck: 'false' }),
      champ(tr('git.published_folder_optional'), { name: 'dossier', value: g.dossier || '', placeholder: tr('git.for_example_public_or_dist'), spellcheck: 'false' })),
    h('p', { class: 'doux petit' }, tr('git.the_published_folder_is_the_part_of'))];
  const relie = h('section', { class: 'carte' }, h('div', { class: 'ligne-titre sans-marge-haut' }, h('h2', {}, tr('git.repository_connected')),
      g.commit && !g.erreur && h('span', { class: 'pastille etat-en_ligne' }, tr('git.access_verified'))),
    h('p', {}, tr('git.you_work_on_github_as_usual_hostrae'), h('strong', {}, tr('git.reads')), tr('git.your_code_and_puts_it_online_it')),
    gere ? formulaire(champsDepot, g.url ? tr('auth.save') : tr('git.connect_this_repository'), async (f, msg) => {
      await api('PATCH', `/api/sites/${s.id}/git`, { url: f.get('url'), branche: f.get('branche'), dossier: f.get('dossier') || '' });
      msg.className = 'succes'; msg.textContent = tr('git.saved');
      if (!g.url) { await recuperer(false); return; }
      routeur();
    }) : g.url && h('p', {}, h('code', {}, g.url), tr('git.branch_x_x', g.branche, g.dossier ? tr('git.folder_x', g.dossier) : '')),
    g.erreur && h('p', { class: 'erreur' }, g.erreur),
    g.url && h('div', { class: 'actions' },
      h('button', { type: 'button', disabled: !d.espace_actif, onclick: () => recuperer(false) }, tr('git.fetch_the_latest_commit')),
      h('button', { type: 'button', class: 'principal', disabled: !d.espace_actif, onclick: () => recuperer(true) }, tr('git.fetch_and_publish'))),
    occupe,
    h('div', { class: 'encadre' },
      h('p', { class: 'sans-marge' }, h('strong', {}, tr('git.deploy_key_private_repository'))),
      h('p', { class: 'doux petit' }, tr('git.add_this_key_in_github_your_repository'), h('strong', {}, tr('git.without')), tr('git.ticking_allow_write_access_hostrae_will_be')),
      g.cle ? h('div', { class: 'ligne-code' }, h('code', { class: 'code-ligne' }, g.cle), h('button', { type: 'button', onclick: async (ev) => { await navigator.clipboard.writeText(g.cle); ev.target.textContent = tr('git.copied'); } }, tr('git.copy')))
        : h('p', { class: 'doux petit' }, tr('git.no_key_yet')),
      gere && h('button', { type: 'button', onclick: async () => {
        if (g.cle && !await confirmer(tr('git.replace_the_key'), tr('git.the_old_key_will_stop_working_youll'), tr('git.replace_the_key_2'))) return;
        try { await api('POST', `/api/sites/${s.id}/git/key`); routeur(); } catch (e) { notifier(e.message, true); }
      } }, g.cle ? tr('git.replace_the_key_2') : tr('git.create_a_deploy_key'))));

  const versions = h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('git.versions')),
    h('div', { class: 'version-boite en-ligne' }, h('p', { class: 'titre-petit' }, tr('ui.online')),
      actif ? [h('p', { class: 'sans-marge' }, h('strong', {}, tr('git.version_x', actif.version)), actif.git_commit ? [tr('git.commit'), h('code', {}, actif.git_commit.slice(0, 7))] : ''),
        actif.git_message && h('p', { class: 'doux petit sans-marge' }, tr('git.x_x_on_x', actif.git_message, actif.origine === 'restauration' ? tr('site.restored') : tr('site.published'), date(actif.fini_le || actif.cree_le)))]
        : h('p', { class: 'doux sans-marge' }, tr('git.nothing_is_online_yet'))),
    h('div', { class: 'version-boite' }, h('p', { class: 'titre-petit' }, tr('git.latest_commit_fetched_x', g.branche || 'main')),
      g.commit ? [h('p', { class: 'sans-marge' }, tr('git.commit_2'), h('code', {}, g.commit.slice(0, 7)), ` · ${date(g.commit_le)}`), g.message && h('p', { class: 'doux petit sans-marge' }, citer(g.message)),
        h('p', { class: 'doux petit sans-marge' }, tr('git.fetched_on_x', date(g.recupere_le)))]
        : h('p', { class: 'doux sans-marge' }, tr('git.not_fetched_yet'))),
    g.commit && actif && h('p', { class: actif.git_commit === g.commit ? 'succes petit' : 'petit' }, actif.git_commit === g.commit ? tr('git.the_online_site_matches_the_latest_fetched') : tr('git.the_online_site_doesnt_match_the_latest')));

  const interrupteur = h('button', { type: 'button', role: 'switch', class: 'interrupteur', 'aria-checked': String(!!g.auto), 'aria-label': tr('git.publish_on_every_push'), disabled: !d.espace_actif,
    onclick: async () => {
      const v = interrupteur.getAttribute('aria-checked') !== 'true';
      try { await api('PATCH', `/api/sites/${s.id}/git`, { auto: v }); interrupteur.setAttribute('aria-checked', String(v)); notifier(v ? tr('git.every_push_will_publish_the_site') : tr('git.pushes_no_longer_publish_the_site')); }
      catch (e) { notifier(e.message, true); }
    } }, h('span', {}));
  const push = h('section', { class: 'carte' },
    h('div', { class: 'reglage-ligne' }, h('div', {}, h('h2', { class: 'sans-marge' }, tr('git.publish_on_every_push')),
      h('p', { class: 'doux petit' }, tr('git.on_each_push_to_x_fetches_the', g.branche || 'main'))), interrupteur),
    h('p', { class: 'sans-marge' }, h('strong', {}, tr('git.github_webhook'))),
    g.webhook ? h('div', { class: 'ligne-code' }, h('code', { class: 'code-ligne' }, g.webhook), h('button', { type: 'button', onclick: async (ev) => { await navigator.clipboard.writeText(g.webhook); ev.target.textContent = tr('git.copied'); } }, tr('git.copy')))
      : h('p', { class: 'doux petit' }, tr('git.no_address_yet_create_one_so_that')),
    g.webhook_le && h('p', { class: 'succes petit' }, tr('git.last_call_received_from_github_on_x', date(g.webhook_le))),
    gere && h('button', { type: 'button', onclick: async () => {
      if (g.webhook && !await confirmer(tr('git.generate_a_new_secret'), tr('git.the_old_secret_will_stop_working_youll'), tr('git.new_secret'))) return;
      try {
        const r = await api('POST', `/api/sites/${s.id}/git/webhook`);
        await dialogue({ titre: tr('git.github_webhook'), ok: tr('git.ive_copied_the_secret'), contenu: h('div', { class: 'pile-petite' },
          h('p', {}, tr('git.in_github_your_repository_settings_webhooks')),
          h('ol', { class: 'petit' }, h('li', {}, tr('git.payload_url'), h('code', { class: 'lien' }, r.url)), h('li', {}, tr('git.content_type_application_json')),
            h('li', {}, tr('git.secret'), h('code', { class: 'lien' }, r.secret)), h('li', {}, tr('git.events_just_the_push_event_then_add'))),
          h('p', { class: 'erreur' }, tr('git.the_secret_wont_be_shown_again_copy'))) });
        routeur();
      } catch (e) { notifier(e.message, true); }
    } }, g.webhook ? tr('git.new_secret') : tr('git.create_the_webhook_address')));
  return h('div', { class: 'grille-deux' }, h('div', { class: 'pile' }, relie), h('div', { class: 'pile' }, versions, g.url && push));
}

// Bouton « Copier » d'un journal : tout le texte, pas seulement ce qui est visible.
function boutonCopier(texte) {
  const b = h('button', { type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(texte()); b.textContent = tr('git.copied'); setTimeout(() => { b.textContent = tr('git.copy'); }, 2000); }
    catch { notifier(tr('ui.the_browser_refused_to_copy_select_the'), true); }
  } }, tr('git.copy'));
  return b;
}

// Journal de construction d'une version : installation, construction, démarrage (suivi en direct pendant la publication).
function journalConstruction(d) {
  const s = d.site;
  const avecJournal = d.deploiements.filter((x) => x.a_journal || ['en_attente', 'en_cours'].includes(x.statut)).slice(0, 15);
  const zone = h('section', { class: 'carte' });
  if (!avecJournal.length) {
    zone.append(h('h2', { class: 'sans-marge' }, tr('logs.build_log')),
      h('p', { class: 'doux' }, tr('logs.no_builds_yet_php_and_node_js')));
    return zone;
  }
  const choix = h('select', { id: 'journal-version', 'aria-label': tr('logs.version') }, avecJournal.map((x) => h('option', { value: x.id }, tr('logs.version_x_x_x', x.version, date(x.cree_le), RESULTATS[x.statut]))));
  const pre = h('pre', { class: 'journaux' }, tr('ui.loading'));
  const etat = h('p', { class: 'doux petit' });
  let minuteur;
  async function charger() {
    clearTimeout(minuteur);
    try {
      const j = await api('GET', `/api/sites/${s.id}/deployments/${choix.value}/log`);
      const enBas = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
      pre.textContent = j.journal || (['en_attente', 'en_cours'].includes(j.statut) ? tr('logs.waiting_for_runtime') : tr('logs.empty'));
      if (enBas) pre.scrollTop = pre.scrollHeight;
      etat.textContent = `${j.environnement || ''}${j.environnement ? ' · ' : ''}${RESULTATS[j.statut]}`;
      if (['en_attente', 'en_cours'].includes(j.statut) && location.hash.startsWith(`#/site/${s.id}/logs`)) minuteur = setTimeout(charger, 2000);
    } catch (e) { pre.textContent = e.message; }
  }
  choix.addEventListener('change', charger);
  zone.append(h('div', { class: 'ligne-titre sans-marge-haut' }, h('h2', {}, tr('logs.build_log')), choix, boutonCopier(() => pre.textContent)), etat, pre);
  charger();
  return zone;
}

function ongletJournaux(siteId, s) {
  const zone = h('div', { class: 'carte' });
  async function charger() {
    if (!s.type) { zone.replaceChildren(h('p', { class: 'doux' }, tr('logs.the_site_has_never_been_online_there'))); return; }
    zone.replaceChildren(h('p', { class: 'doux' }, tr('logs.fetching_logs')));
    try {
      const { tache: id } = await api('POST', `/api/sites/${siteId}/logs`);
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const t = await api('GET', `/api/tasks/${id}`);
        if (['terminee', 'echec'].includes(t.statut)) {
          zone.replaceChildren(h('div', { class: 'ligne-titre' }, h('h2', {}, tr('logs.site_logs_last_200_lines')), boutonCopier(() => t.resultat || ''), h('button', { type: 'button', onclick: charger }, tr('logs.refresh'))),
            h('pre', { class: 'journaux' }, t.resultat || tr('logs.empty')));
          return;
        }
      }
      zone.replaceChildren(h('p', { class: 'erreur' }, tr('logs.runtime_didnt_respond_try_again_in_a')), h('button', { type: 'button', onclick: charger }, tr('logs.try_again')));
    } catch (x) { zone.replaceChildren(h('p', { class: 'erreur' }, x.message)); }
  }
  charger();
  return zone;
}

function ongletHistorique(d) {
  const s = d.site;
  if (!d.deploiements.length) return h('div', { class: 'carte' }, h('p', { class: 'doux' }, tr('history.no_publications_yet')));
  const contenu = (x) => x.origine === 'image' ? tr('history.image_x_x', x.image, x.port ? tr('history.port_x', x.port) : '')
    : x.origine === 'restauration' ? tr('history.restored_version')
    : x.origine === 'archive' ? tr('history.zip_archive_uploaded')
    : x.git_commit ? tr('history.commit_x_x', x.git_commit.slice(0, 7), x.git_message ? `${DEUX_POINTS}${x.git_message}` : '') : tr('history.files_from_the_file_explorer');
  return h('div', {}, h('p', { class: 'doux' }, tr('history.each_publication_is_a_version_putting_a')),
    h('div', { class: 'tableau' }, h('table', {},
      h('thead', {}, h('tr', {}, [tr('logs.version'), tr('backup.date'), tr('history.by'), tr('backup.contents'), tr('history.result'), ''].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, d.deploiements.map((x) => h('tr', {},
        h('td', {}, h('strong', {}, x.version || String(x.numero))), h('td', {}, date(x.cree_le)), h('td', {}, x.auteur || ''),
        h('td', {}, contenu(x), x.environnement && h('div', { class: 'doux petit' }, x.environnement), x.notes && h('div', { class: 'doux petit' }, x.notes)),
        h('td', {}, h('span', { class: 'pastille' }, RESULTATS[x.statut]), x.message && x.statut === 'echec' ? ` ${x.message}` : ''),
        h('td', {}, x.actif ? h('span', { class: 'pastille etat-en_ligne' }, tr('ui.online'))
          : d.espace_actif && x.restaurable && !(d.deploiements.find((y) => y.actif)?.version === x.version) ? h('button', { type: 'button', onclick: () => revenirDepuisHistorique(s, x) }, tr('history.put_back_online'))
            : d.espace_actif && s.source === 'image' && x.type === 'image' && x.statut === 'reussi' ? h('button', { type: 'button', onclick: async () => {
              try { await api('POST', `/api/sites/${s.id}/image`, { image: x.image, ...(x.port && !x.port_detecte ? { port: x.port } : {}) }); notifier(tr('files.publishing')); setTimeout(routeur, 1000); } catch (e) { notifier(e.message, true); } } }, tr('history.republish_this_image')) : '')))))));
}
const texteRemise = (s, v) => s.source === 'git'
  ? tr('ui.the_public_site_goes_back_exactly_to', v.version)
  : tr('ui.the_public_site_and_the_file_explorer', v.version);
async function revenirDepuisHistorique(s, version) {
  if (!await confirmer(tr('files.put_version_x_back_online', version.version), texteRemise(s, version), tr('files.restore_version_x', version.version), false)) return;
  try {
    const d = await api('GET', `/api/sites/${s.id}`);
    const precedente = d.deploiements.find((x) => x.actif);
    const r = await api('POST', `/api/sites/${s.id}/versions/${version.id}/restore`);
    Object.assign(suivi, { siteId: s.id, numero: r.numero, version: r.version, remise: true, precedente: precedente && precedente.restaurable ? precedente : null, resultat: null, message: null });
    location.hash = `#/site/${s.id}/files`;
  } catch (e) { notifier(e.message, true); }
}

// Fenêtre « Publier » : nom de version (facultatif, suggestion en exemple) et description des changements.
function dialoguePublier(suggestion, contexte) {
  return new Promise((fin) => {
    const version = h('input', { id: 'pub-version', maxlength: 40, placeholder: suggestion, autocomplete: 'off', spellcheck: 'false' });
    const notes = h('input', { id: 'pub-notes', maxlength: 500, placeholder: tr('history.added_the_contact_page'), autocomplete: 'off' });
    const fermer = (v) => { dlg.close(); dlg.remove(); fin(v); };
    const dlg = h('dialog', { class: 'dialogue', 'aria-labelledby': 'pub-titre' },
      h('form', { method: 'dialog', onsubmit: (ev) => { ev.preventDefault(); fermer({ version: version.value.trim() || undefined, notes: notes.value.trim() || undefined }); } },
        h('h2', { id: 'pub-titre' }, tr('history.publish_the_site')),
        contexte && h('p', { class: 'doux petit' }, contexte),
        h('label', { for: 'pub-version' }, tr('history.version_name_optional'), version),
        h('p', { class: 'doux petit' }, tr('history.if_left_empty_x_for_example_1', suggestion)),
        h('label', { for: 'pub-notes' }, tr('history.what_changed_optional'), notes),
        h('div', { class: 'actions fin' }, h('button', { type: 'button', onclick: () => fermer(null) }, tr('share.cancel')), h('button', { type: 'submit', class: 'principal' }, tr('files.publish')))));
    dlg.addEventListener('cancel', () => { dlg.remove(); fin(null); });
    document.body.append(dlg); dlg.showModal(); version.focus();
  });
}

// Environnement du site : détection automatique, ou type, version et commandes imposés.
function reglageEnvironnement(d) {
  const s = d.site; const r = d.environnement.reglages; const e = d.environnement.effectif; const V = d.environnement.versions;
  const TYPES = [['auto', tr('site.automatic_detection_currently_x', e.libelle)], ['statique', tr('site.static_site_html_css_images')], ['php', 'PHP'], ['node', tr('site.node_js_server')], ['construit', tr('site.site_built_with_node_js_npm_run')]];
  const type = h('select', { name: 'type', id: 'env-type' }, TYPES.map(([v, l]) => h('option', { value: v, selected: v === r.type }, l)));
  const version = h('select', { name: 'version', id: 'env-version' });
  const champs = {
    installer: champ(tr('site.install_command'), { name: 'installer', value: r.installer || '', placeholder: e.installer || 'npm install', spellcheck: 'false' }),
    construire: champ(tr('site.build_command'), { name: 'construire', value: r.construire || '', placeholder: e.construire || tr('site.none'), spellcheck: 'false' }),
    demarrer: champ(tr('site.start_command'), { name: 'demarrer', value: r.demarrer || '', placeholder: e.demarrer || 'npm start', spellcheck: 'false' }),
    port: champ(tr('image.listening_port_in_the_container'), { name: 'port', type: 'number', min: 1, max: 65535, value: r.port || '', placeholder: String(e.port || 3000) }),
    sortie: champ(tr('site.output_folder'), { name: 'sortie', value: r.sortie || '', placeholder: e.sortie || 'dist', spellcheck: 'false' })
  };
  const blocVersion = h('label', { for: 'env-version' }, tr('logs.version'), version);
  function majChamps() {
    const t = type.value === 'auto' ? e.type : type.value;
    const liste = t === 'php' ? V.php : t === 'node' || t === 'construit' ? V.node : [];
    version.replaceChildren(h('option', { value: '' }, tr('site.default_recommended')), ...liste.map((v) => h('option', { value: v, selected: v === r.version }, t === 'php' ? `PHP ${v}` : `Node.js ${v}`)));
    blocVersion.hidden = !liste.length;
    champs.installer.hidden = champs.construire.hidden = !(t === 'node' || t === 'construit');
    champs.demarrer.hidden = champs.port.hidden = t !== 'node';
    champs.sortie.hidden = t !== 'construit';
  }
  type.addEventListener('change', majChamps); majChamps();
  return h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('site.environment')),
    h('p', {}, h('strong', {}, e.libelle), h('span', { class: 'doux' }, ` · ${e.raison}`)),
    h('p', { class: 'doux petit' }, tr('site.commands_run_on_runtime_in_an_isolated')),
    formulaire([h('label', { for: 'env-type' }, tr('site.site_type'), type), blocVersion, champs.installer, champs.construire, champs.demarrer, champs.port, champs.sortie],
      tr('site.save_the_environment'), async (f, msg) => {
        const vide = (x) => (f.get(x) || '').trim() || null;
        await api('PATCH', `/api/sites/${s.id}`, { env: { type: f.get('type'), version: vide('version'), installer: vide('installer'), construire: vide('construire'), demarrer: vide('demarrer'), port: vide('port') ? Number(f.get('port')) : null, sortie: vide('sortie') } });
        msg.className = 'succes'; msg.textContent = tr('site.saved_used_from_the_next_publish');
        setTimeout(routeur, 1200);
      }));
}

// Limite de requêtes par visiteur (livraison 022) : réglée par un administrateur, visible par tous les membres du site.
const texteRequetes = (n) => (n ? tr('protection.x_requests_per_second_peaks_x', n, n * 4) : tr('protection.no_limit'));
function champRequetes(id, valeur, inactif) {
  return h('div', { class: 'champ-unite' }, h('input', { type: 'number', id, name: id, min: 0, max: 10000, step: 1, value: valeur, required: true, disabled: inactif }), h('span', { class: 'unite' }, tr('protection.per_second')));
}
function blocLimiteVisiteurs(d) {
  const { site, generale } = d.requetes; const s = d.site; const admin = ['super_admin', 'admin'].includes(etat.moi.role);
  const effectif = site ?? generale;
  const carte = (...x) => h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('protection.visitor_limit')), h('p', { class: 'doux' }, tr('protection.a_visitor_who_sends_too_many')), ...x);
  if (!admin) return carte(h('p', {}, h('strong', {}, texteRequetes(effectif)), ' ', h('span', { class: 'doux' }, tr('protection.set_by_the_administrator'))));
  const champN = champRequetes('requetes', effectif, site === null);
  const choix = (v, texte) => h('label', { class: 'case' }, h('input', { type: 'radio', name: 'mode', value: v, checked: (v === 'site') === (site !== null),
    onchange: () => { champN.firstChild.disabled = v !== 'site'; if (v !== 'site') champN.firstChild.value = generale; else champN.firstChild.focus(); } }), h('span', {}, texte));
  return carte(formulaire([choix('generale', tr('protection.general_value_x', texteRequetes(generale))), choix('site', tr('protection.specific_to_this_site')),
    h('label', { for: 'requetes' }, tr('protection.requests_per_visitor'), champN), h('p', { class: 'doux petit' }, tr('protection.zero_means_no_limit_applied'))],
  tr('auth.save'), async (f) => {
    await api('PATCH', `/api/sites/${s.id}/visitor-limit`, { requetes: f.get('mode') === 'site' ? Number(f.get('requetes')) : null });
    notifier(tr('protection.saved')); routeur();
  }));
}

function ongletReglages(d, gere) {
  const s = d.site;
  const blocs = [];
  if (s.source !== 'image') {
    const interrupteur = h('button', { type: 'button', role: 'switch', class: 'interrupteur', 'aria-checked': String(s.publication_auto), 'aria-labelledby': 'titre-auto', disabled: !d.espace_actif,
      onclick: async () => {
        const v = interrupteur.getAttribute('aria-checked') !== 'true';
        try { await api('PATCH', `/api/sites/${s.id}`, { publication_auto: v }); interrupteur.setAttribute('aria-checked', String(v)); notifier(v ? tr('site.automatic_publishing_turned_on') : tr('site.automatic_publishing_turned_off')); }
        catch (e) { notifier(e.message, true); }
      } }, h('span', {}));
    blocs.push(h('section', { class: 'carte reglage' }, h('div', { class: 'reglage-ligne' },
      h('div', {}, h('h2', { id: 'titre-auto', class: 'sans-marge' }, tr('site.publish_automatically_after_each_change')),
        h('p', { class: 'doux' }, tr('site.hostrae_publishes_the_site_10_seconds_after'))),
      interrupteur)));
  }
  if (d.environnement && s.source !== 'compose') blocs.push(reglageEnvironnement(d));
  blocs.push(blocLimiteVisiteurs(d));
  if (gere) {
    const sources = [['fichiers', tr('site.my_files'), tr('site.file_explorer_then_publish')], ['git', tr('site.a_github_repository'), tr('site.the_code_is_fetched_from_github_read')], ['image', tr('site.a_ready_made_application_docker_image'), tr('site.already_built_and_published_for_example_on')], ['compose', tr('site.your_own_recipe_dockerfile_or_compose'), tr('site.a_compose_yaml_or_a_dockerfile_alone')]];
    blocs.push(h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('site.site_source')),
      h('p', { class: 'doux' }, tr('site.currently_x_if_you_change_the_source', SOURCES[s.source])),
      formulaire(h('fieldset', { class: 'choix' }, h('legend', { class: 'visuellement-cache' }, tr('site.source')), sources.map(([v, l, t]) => h('label', { class: 'option' },
        h('input', { type: 'radio', name: 'source', value: v, checked: v === s.source }), h('span', {}, h('strong', {}, l), h('span', { class: 'doux' }, t))))),
      tr('site.change_source'), async (f) => {
        if (f.get('source') === s.source) return;
        await api('PATCH', `/api/sites/${s.id}`, { source: f.get('source') }); location.hash = `#/site/${s.id}`; routeur();
      })));
    blocs.push(h('section', { class: 'carte zone-danger' }, h('h2', { class: 'sans-marge' }, tr('site.delete_the_site')),
      h('p', { class: 'doux' }, tr('site.the_site_is_taken_off_the_internet')),
      h('button', { type: 'button', class: 'danger', onclick: async () => {
        if (!await confirmer(tr('files.delete_x', s.nom), tr('site.this_action_is_permanent'), tr('site.delete_x', s.nom))) return;
        try { await api('DELETE', `/api/spaces/${s.espace_id}/sites/${s.id}`); location.hash = d.proprietaire.id === etat.moi.id ? '#/' : `#/space/${s.espace_id}`; } catch (e) { notifier(e.message, true); }
      } }, tr('site.delete_x_2', s.nom))));
  } else if (s.source !== 'fichiers') {
    blocs.push(h('p', { class: 'doux' }, tr('site.this_sites_settings_are_managed_by_the')));
  }
  return h('div', { class: 'pile' }, blocs);
}

// ---------- Docker Compose : aide et exemple (livraison 015) ----------
const EXEMPLE_COMPOSE = tr('ui.the_service_that_receives_visits_and_its');
function aideCompose() {
  return confirmer(tr('compose.docker_compose_on_hostrae'), null, tr('files.got_it'), false, h('div', { class: 'aide-compose' },
    h('p', {}, h('strong', {}, tr('compose.allowed')), tr('compose.image_or_build_command_entrypoint_environmen')),
    h('p', {}, h('strong', {}, tr('compose.build_from_a_dockerfile')), tr('compose.build_or_build_context_dockerfile_args_targe')),
    h('p', {}, h('strong', {}, tr('compose.volumes')), tr('compose.a_named_volume_declared_in_volumes_is')),
    h('p', {}, h('strong', {}, tr('compose.the_exposed_service')), tr('compose.an_x_hostrae_service_port_block_or')),
    h('p', {}, h('strong', {}, tr('compose.not_allowed')), tr('compose.privileged_cap_add_devices_network_mode_pid')),
    h('p', {}, h('strong', {}, tr('compose.resources')), tr('compose.all_services_of_all_sites_share_the')),
    h('pre', { class: 'exemple' }, h('code', {}, EXEMPLE_COMPOSE))));
}

// ---------- Renommer un site (livraison 015) ----------
function blocAdresse(d) {
  const s = d.site;
  const domaine = d.adresse.replace(`https://${s.nom}.`, '');
  const actuel = h('span', {}, h('strong', {}, `${s.nom}.${domaine}`));
  const alias = d.alias && h('div', { class: 'bandeau info' },
    h('p', {}, tr('site.old_address_x_x_redirected_to_this', d.alias.nom, domaine, date(d.alias.expire_le))),
    h('button', { type: 'button', onclick: async () => {
      if (!await confirmer(tr('site.release_the_old_address_now'), tr('site.x_x_will_stop_redirecting_and_can', d.alias.nom, domaine), tr('site.release'), false)) return;
      try { await api('DELETE', `/api/sites/${s.id}/alias`); notifier(tr('site.old_address_released')); routeur(); } catch (e) { notifier(e.message, true); }
    } }, tr('site.release_now')));
  return h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('site.site_address')),
    h('p', {}, tr('site.current_address'), actuel),
    alias,
    d.acces === 'collaborateur' ? h('p', { class: 'doux' }, tr('site.only_the_owner_of_the_space_can')) : formulaire([
      champNom('nom', { titre: tr('site.new_address'), exemple: tr('site.new_name_example'), site: { nom: s.nom, ancien: d.alias?.nom } }),
      h('p', { class: 'doux petit' }, tr('site.the_site_is_restarted_under_its_new'))
    ], tr('files.rename'), async (f) => {
      const n = f.get('nom');
      const aSuivre = d.domaines?.liste.length ? ` ${tr('domains.after_renaming_update_the_record_x', `${n}.${domaine}`)}` : '';
      if (!await confirmer(tr('site.rename_to_x_x', n, domaine), (d.site.deploiement_actif ? tr('site.the_site_will_be_unavailable_for_a') : tr('site.the_site_isnt_online_yet_only_its')) + aSuivre, tr('files.rename'), false)) return;
      const r = await api('POST', `/api/sites/${s.id}/rename`, { nom: n });
      notifier(tr('site.site_renamed_x_x', r.nom, domaine));
      routeur();
    }));
}

// ---------- Noms de domaine (livraison 030) ----------
const ETATS_DOMAINE = { dns: ['deploiement', tr('domains.waiting_for_dns')], certificat: ['deploiement', tr('domains.certificate_being_created')], actif: ['en_ligne', tr('domains.active')], erreur: ['erreur', tr('domains.to_fix')] };
function ligneEnregistrement(e) {
  const valeur = (libelle, texte, copiable) => h('div', { class: 'dns-champ' }, h('span', { class: 'doux petit' }, libelle), h('div', { class: 'ligne-code' }, h('code', { class: 'code-ligne' }, texte),
    copiable && h('button', { type: 'button', 'aria-label': `${tr('git.copy')} ${texte}`, onclick: async (ev) => { const b = ev.currentTarget; try { await navigator.clipboard.writeText(texte); b.textContent = tr('git.copied'); setTimeout(() => { b.textContent = tr('git.copy'); }, 2000); } catch { notifier(texte); } } }, tr('git.copy'))));
  return h('div', { class: 'dns' }, valeur(tr('domains.record_type'), e.type), valeur(tr('domains.record_name'), e.nom, true), valeur(tr('domains.record_target'), e.valeur, true));
}
function blocDomaines(d) {
  const x = d.domaines; const s = d.site; const gere = d.acces !== 'collaborateur';
  if (!x || (!x.actif && !x.liste.length) || (!gere && !x.liste.length)) return null;
  const essayer = async (f, bouton) => { if (bouton) bouton.disabled = true; try { await f(); routeur(); } catch (e) { notifier(e.message, true); if (bouton) bouton.disabled = false; } };
  const principal = x.liste.find((l) => l.principal); const actifs = x.liste.filter((l) => l.statut === 'actif');
  const ligne = (l) => {
    const [classe, texte] = ETATS_DOMAINE[l.statut];
    return h('li', { class: 'domaine' },
      h('div', { class: 'domaine-tete' }, l.statut === 'actif' ? h('a', { href: `https://${l.domaine}`, target: '_blank', rel: 'noopener' }, h('strong', {}, l.domaine)) : h('strong', {}, l.domaine), h('span', { class: `pastille etat-${classe}` }, texte)),
      l.message && h('p', { class: l.statut === 'erreur' ? 'erreur' : 'doux' }, l.message),
      l.statut === 'actif' && !l.message && h('p', { class: 'doux petit' }, tr('domains.works_last_checked_x', date(l.verifie_le || l.actif_le))),
      l.statut === 'certificat' && h('p', { class: 'doux' }, tr('domains.record_found_certificate_takes_minutes')),
      ['dns', 'erreur'].includes(l.statut) && h('div', {}, h('p', {}, tr('domains.create_this_record_where_you_bought_x', l.domaine)), ligneEnregistrement(l.cname),
        h('p', { class: 'doux petit' }, tr('domains.only_the_beginning_x', l.debut)),
        h('p', { class: 'doux petit' }, tr('domains.cloudflare_grey_cloud')),
        l.nu && h('p', { class: 'bandeau info' }, tr('domains.bare_domain_advice_x', `www.${l.domaine}`)),
        h('details', {}, h('summary', {}, tr('domains.cname_not_seen')), h('p', { class: 'doux petit' }, tr('domains.add_this_txt_record')), ligneEnregistrement(l.txt)),
        h('p', { class: 'doux petit' }, tr('domains.checked_automatically'))),
      gere && h('div', { class: 'actions' },
        h('button', { type: 'button', class: l.statut !== 'actif' && 'principal', onclick: (ev) => essayer(async () => { await api('POST', `/api/sites/${s.id}/domains/${l.id}/check`); notifier(tr('domains.x_checked', l.domaine)); }, ev.currentTarget) }, tr('domains.check_now')),
        h('button', { type: 'button', onclick: async () => {
          if (await confirmer(tr('domains.remove_x', l.domaine), `${tr('domains.visitors_will_no_longer_reach')} ${tr('domains.then_delete_the_record')}`, tr('share.remove'))) essayer(() => api('DELETE', `/api/sites/${s.id}/domains/${l.id}`));
        } }, tr('share.remove'))));
  };
  const choixPrincipal = gere && actifs.length > 0 && h('label', { for: 'domaine-principal' }, tr('domains.main_address'),
    h('select', { id: 'domaine-principal', onchange: (ev) => { const v = ev.target.value; essayer(async () => { await api('PUT', `/api/sites/${s.id}/main-domain`, { domaine: v ? Number(v) : null }); notifier(tr('domains.saved_within_a_minute')); }); } },
      h('option', { value: '', selected: !principal }, tr('domains.no_redirect_each_address_answers')), actifs.map((l) => h('option', { value: l.id, selected: l.principal }, tr('domains.x_the_others_redirect', l.domaine)))));
  return h('section', { class: 'carte domaines' }, h('h2', { class: 'sans-marge' }, tr('domains.domain_name')),
    h('p', { class: 'doux' }, tr('domains.use_your_own_domain_x', d.adresse.replace('https://', ''))),
    gere && !x.liste.length && !x.manque && h('ol', { class: 'etapes-domaines' }, h('li', {}, tr('domains.how_1')), h('li', {}, tr('domains.how_2')), h('li', {}, tr('domains.how_3'))),
    x.manque && h('p', { class: 'bandeau info' }, x.manque),
    x.liste.length > 0 && h('ul', { class: 'liste-domaines' }, x.liste.map(ligne)), choixPrincipal,
    gere && !x.manque && x.liste.length < x.max && formulaire(champ(x.liste.length ? tr('domains.another_domain') : tr('domains.your_domain'), { name: 'domaine', required: true, maxlength: 300, placeholder: 'www.example.com', spellcheck: 'false', autocapitalize: 'none', autocomplete: 'off', inputmode: 'url' }),
      tr('domains.add'), async (f) => { await api('POST', `/api/sites/${s.id}/domains`, { domaine: f.get('domaine') }); routeur(); }));
}

// ---------- Suspensions (livraison 014.1) ----------
// Demande le motif (facultatif) puis suspend ; « cible » : 'site' ou 'espace'.
async function suspendre(cible, id, nom) {
  const texte = cible === 'site'
    ? tr('suspension.x_will_be_stopped_its_owner_and', nom)
    : tr('suspension.all_of_x_s_sites_will_be', nom);
  const motif = await dialogue({ titre: cible === 'site' ? tr('suspension.suspend_this_site') : tr('suspension.suspend_this_space'), texte, champ: { libelle: tr('suspension.reason_shown_to_the_person_optional'), valeur: '', facultatif: true }, ok: tr('site.suspend'), danger: true });
  if (motif === null) return false;
  if (cible === 'site') await api('POST', `/api/sites/${id}/suspension`, { motif: motif || undefined });
  else await api('PATCH', `/api/spaces/${id}`, { statut: 'suspendu', motif: motif || undefined });
  notifier(cible === 'site' ? tr('suspension.site_suspended_stopping') : tr('suspension.space_suspended'));
  return true;
}
async function lever(cible, id) {
  if (cible === 'site') await api('DELETE', `/api/sites/${id}/suspension`);
  else await api('PATCH', `/api/spaces/${id}`, { statut: 'actif' });
  notifier(tr('suspension.suspension_lifted'));
  return true;
}
function texteSuspension(x, cible) {
  return [tr('suspension.x_by_x_on_x', cible === 'site' ? tr('suspension.site_suspended') : tr('suspension.space_suspended'), x.par, date(x.le)), x.motif ? tr('suspension.reason_x', x.motif) : ''].join('');
}
// Bandeau d'une suspension (site ou espace) avec, si la personne connectée le peut, le bouton pour la lever.
function bandeauSuspension(x, cible, id, apres) {
  const proprio = cible === 'site' ? tr('suspension.the_site_is_stopped_it_cant_be') : tr('suspension.its_sites_are_stopped_nothing_can_be');
  const qui = x.par_role === 'super_admin' ? tr('suspension.only_the_super_administrator_can_lift_this') : tr('suspension.an_administrator_can_lift_this_suspension');
  return h('div', { class: 'bandeau suspension', role: 'alert' },
    h('p', {}, h('strong', {}, texteSuspension(x, cible)), h('br'), proprio, ' ', x.peut_lever ? '' : qui),
    x.peut_lever && h('button', { type: 'button', class: 'principal', onclick: async () => {
      try { await lever(cible, id); apres(); } catch (e) { notifier(e.message, true); }
    } }, tr('suspension.lift_the_suspension')));
}

// ---------- Variables d'environnement et base de données (livraison 013) ----------
// Dossiers ou volumes changés : ils demandent une publication, proposée sur place.
// Pendant une mise en ligne, le bouton est grisé ; le bandeau disparaît quand elle est finie.
function bandeauAction(d, texte, libelle, chemin, annonce) {
  const occupe = d.site.statut === 'deploiement';
  const bouton = h('button', { type: 'button', class: 'principal', disabled: occupe, onclick: async () => {
    bouton.disabled = true; bouton.textContent = tr('image.deploying_2');
    try { await api('POST', `/api/sites/${d.site.id}/${chemin}`, {}); notifier(annonce); setTimeout(() => routeur({ partiel: saisieEnCours() }), 800); }
    catch (e) { notifier(e.message, true); bouton.disabled = false; bouton.textContent = libelle; }
  } }, occupe ? tr('image.deploying_2') : libelle);
  return h('div', { class: 'bandeau brouillon', role: 'status' }, h('p', {}, texte), bouton);
}
const bandeauPublier = (d, texte) => bandeauAction(d, texte, tr('ui.publish_now'), 'publish', tr('image.publishing_started'));
const bandeauAppliquer = (d, texte) => bandeauAction(d, texte || tr('ui.the_settings_have_changed_since_the_current'),
  tr('ui.apply_now'), 'apply', tr('ui.redeploying_with_the_current_settings'));

const AIDE_TYPES = {
  statique: tr('ui.this_site_is_static_variables_are_only'),
  construit: tr('ui.built_site_variables_are_available_during_th'),
  php: tr('ui.in_php_getenv_name'), node: tr('ui.in_node_js_process_env_name'), image: tr('ui.passed_as_is_to_the_images_container')
};

async function ongletVariables(d) {
  const s = d.site;
  const c = await api('GET', `/api/sites/${s.id}/configuration`);
  const typeEnv = s.source === 'image' ? 'image' : d.environnement?.effectif?.type;
  const zoneForm = h('div');
  const recharger = () => routeur();
  function formulaireVariable(v) {
    const secret = h('input', { type: 'checkbox', name: 'secret', checked: v ? v.secret : false });
    const valeur = h('input', { name: 'valeur', id: 'var-valeur', maxlength: c.max_valeur, spellcheck: 'false', autocomplete: 'off',
      value: v && !v.secret ? v.valeur ?? '' : '', placeholder: v && v.secret ? tr('variables.leave_empty_to_keep_the_current_value') : '' });
    const nom = h('input', { name: 'nom', id: 'var-nom', required: true, maxlength: 64, pattern: '[A-Za-z_][A-Za-z0-9_]*', spellcheck: 'false', autocomplete: 'off',
      value: v ? v.nom : '', placeholder: 'API_KEY', oninput: () => { nom.value = nom.value.replace(/[^A-Za-z0-9_]/g, '_'); } });
    return h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, v ? tr('variables.edit_x', v.nom) : tr('variables.add_a_variable')),
      formulaire([
        h('div', { class: 'ligne' }, h('label', { for: 'var-nom' }, tr('files.name'), nom), h('label', { for: 'var-valeur', class: 'large' }, tr('variables.value'), valeur)),
        h('label', { class: 'case' }, secret, h('span', {}, h('strong', {}, tr('variables.secret')), h('span', { class: 'doux' }, tr('variables.the_value_is_never_shown_again_once'))))
      ], v ? tr('auth.save') : tr('share.add'), async (f) => {
        const corps = { nom: f.get('nom').trim(), secret: f.get('secret') === 'on' };
        if (!(v && v.secret && !f.get('valeur'))) corps.valeur = f.get('valeur');
        if (v) await api('PUT', `/api/sites/${s.id}/variables/${v.id}`, corps); else await api('POST', `/api/sites/${s.id}/variables`, corps);
        notifier(v ? tr('variables.variable_updated') : tr('variables.variable_added')); recharger();
      }),
      v && h('button', { type: 'button', class: 'lien-bouton', onclick: () => zoneForm.replaceChildren(formulaireVariable(null)) }, tr('variables.cancel_editing')));
  }
  zoneForm.append(formulaireVariable(null));

  const lignes = c.variables.map((v) => h('tr', {},
    h('td', {}, h('code', {}, v.nom)),
    h('td', { class: 'valeur-variable' }, v.secret ? h('span', { class: 'doux' }, '•••••••• ', h('span', { class: 'pastille' }, tr('variables.secret_2')))
      : v.valeur === null ? h('span', { class: 'erreur' }, tr('variables.unreadable_enter_it_again')) : h('code', {}, v.valeur || tr('logs.empty'))),
    h('td', {}, h('div', { class: 'actions' },
      h('button', { type: 'button', onclick: () => { zoneForm.replaceChildren(formulaireVariable(v)); zoneForm.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, tr('files.edit')),
      h('button', { type: 'button', class: 'danger', onclick: async () => {
        if (!await confirmer(tr('files.delete_x', v.nom), tr('variables.the_site_will_lose_it_on_its'), tr('backup.delete'))) return;
        try { await api('DELETE', `/api/sites/${s.id}/variables/${v.id}`); recharger(); } catch (e) { notifier(e.message, true); }
      } }, tr('backup.delete'))))));

  const [trouves, importer] = await blocImportVariables(d);

  const bdd = c.base && c.base.statut === 'prete' && h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('variables.provided_by_hostrae')),
    h('p', { class: 'doux' }, tr('variables.the_sites_database_also_provides_these_varia'),
      ...c.base.variables.flatMap((n, i) => [i ? ', ' : '', h('code', {}, n)]), '. ', h('a', { href: `#/site/${s.id}/database` }, tr('variables.view_the_database'))));

  return h('div', { class: 'pile' },
    h('div', { 'data-vif': 'bandeau' }, d.config_a_appliquer && bandeauAppliquer(d)), trouves,
    h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('variables.environment_variables')),
      h('p', { class: 'doux' }, tr('variables.settings_given_to_the_site_without_writing'), AIDE_TYPES[typeEnv] || ''),
      h('p', { class: 'doux petit' }, tr('variables.encrypted_on_hostrae_used_on_each_deployment', c.variables.length, c.max_variables, c.reserves.join(', '))),
      c.variables.length ? h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('files.name'), tr('variables.value'), ''].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, lignes)))
        : h('p', { class: 'doux' }, tr('variables.no_variables_yet'))),
    zoneForm, importer, bdd);
}

async function ongletBdd(d) {
  const s = d.site;
  const c = await api('GET', `/api/sites/${s.id}/configuration`);
  const b = c.base;
  const action = async (fn, succes) => { try { await fn(); if (succes) notifier(succes); } catch (e) { notifier(e.message, true); } routeur(); };
  const pile = [];
  pile.push(h('div', { 'data-vif': 'bandeau' }, d.config_a_appliquer && bandeauAppliquer(d)));
  if (!b) {
    pile.push(h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('database.mariadb_database')),
      h('p', {}, tr('database.a_database_for_this_site_for_example')),
      h('ul', { class: 'liste-simple' },
        h('li', {}, tr('database.a_database_and_a_user_reserved_for')),
        h('li', {}, tr('database.reachable_only_by_the_sites_in_your')),
        h('li', {}, tr('database.connection_details_are_given_to_the_site'))),
      c.gere ? h('button', { type: 'button', class: 'principal', onclick: () => action(() => api('POST', `/api/sites/${s.id}/database`), tr('database.creation_started')) }, tr('database.create_the_database'))
        : h('p', { class: 'doux' }, tr('database.only_the_owner_of_the_space_can'))));
    return h('div', { class: 'pile' }, pile);
  }
  if (b.statut === 'creation') {
    clearTimeout(rafraichissement);
    rafraichissement = setTimeout(() => { if (location.hash.startsWith(`#/site/${s.id}/database`)) routeur({ partiel: saisieEnCours() }); }, 3000);
    pile.push(h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('space.database')),
      h('p', { class: 'chargement' }, b.message || tr('database.creating_the_database_on_runtime_about_a'))));
    return h('div', { class: 'pile' }, pile);
  }
  if (b.statut === 'erreur') {
    pile.push(h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('space.database')), h('p', { class: 'erreur' }, b.message || tr('ui.error')),
      c.gere && h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'principal', onclick: () => action(() => api('POST', `/api/sites/${s.id}/database${b.echec_mot_de_passe ? '/password' : ''}`), tr('database.new_attempt_started')) }, tr('logs.try_again')),
        h('button', { type: 'button', class: 'danger', onclick: async () => {
          if (await confirmer(tr('database.give_up_on_this_database'), tr('database.it_will_be_deleted_from_runtime_if'), tr('backup.delete'))) action(() => api('DELETE', `/api/sites/${s.id}/database`));
        } }, tr('database.give_up')))));
    return h('div', { class: 'pile' }, pile);
  }
  const mdp = h('code', {}, '••••••••••••');
  let mdpClair = null;
  const voir = h('button', { type: 'button', onclick: async () => {
    if (mdpClair) { mdp.textContent = '••••••••••••'; mdpClair = null; voir.textContent = tr('database.show'); return; }
    try { mdpClair = (await api('GET', `/api/sites/${s.id}/database/password`)).mot_de_passe; mdp.textContent = mdpClair; voir.textContent = tr('database.hide'); } catch (e) { notifier(e.message, true); }
  } }, tr('database.show'));
  const copier = h('button', { type: 'button', onclick: async () => {
    try { const m = mdpClair || (await api('GET', `/api/sites/${s.id}/database/password`)).mot_de_passe; await navigator.clipboard.writeText(m); copier.textContent = tr('git.copied'); setTimeout(() => { copier.textContent = tr('git.copy'); }, 2000); } catch (e) { notifier(e.message, true); }
  } }, tr('git.copy'));
  const typeEnv = s.source === 'image' ? 'image' : d.environnement?.effectif?.type;
  const exemples = {
    php: "define('DB_NAME', getenv('DB_NAME'));\ndefine('DB_USER', getenv('DB_USER'));\ndefine('DB_PASSWORD', getenv('DB_PASSWORD'));\ndefine('DB_HOST', getenv('DB_HOST'));",
    node: "import mysql from 'mysql2/promise';\nconst db = await mysql.createConnection(process.env.DATABASE_URL);"
  };
  pile.push(h('section', { class: 'carte' },
    h('div', { class: 'titre-ligne' }, h('h2', { class: 'sans-marge' }, tr('database.mariadb_database')), h('span', { class: 'pastille' }, tr('ui.ready'))),
    h('dl', { class: 'infos' },
      h('dt', {}, tr('database.host')), h('dd', {}, h('code', {}, b.hote)), h('dt', {}, tr('database.port')), h('dd', {}, h('code', {}, String(b.port))),
      h('dt', {}, tr('database.database')), h('dd', {}, h('code', {}, b.nom)), h('dt', {}, tr('ui.user')), h('dd', {}, h('code', {}, b.utilisateur)),
      h('dt', {}, tr('auth.password')), h('dd', { class: 'ligne-code' }, mdp, voir, copier),
      h('dt', {}, tr('database.created_on')), h('dd', {}, date(b.cree_le))),
    h('p', { class: 'doux' }, tr('database.the_site_receives_these_details_through_the'), ...b.variables.flatMap((n, i) => [i ? ', ' : '', h('code', {}, n)]),
      tr('database.reachable_only_by_the_sites_in_your_2')),
    (exemples[typeEnv] || exemples.php) && h('details', {}, h('summary', {}, typeEnv === 'node' ? tr('database.node_js_example') : tr('database.php_example_wordpress_wp_config_php')),
      h('pre', { class: 'exemple' }, h('code', {}, exemples[typeEnv] || exemples.php)))));
  if (c.gere) {
    pile.push(h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('auth.password')),
      h('p', { class: 'doux' }, tr('database.a_new_random_password_replaces_the_current')),
      h('button', { type: 'button', onclick: async () => {
        if (await confirmer(tr('database.change_the_database_password'), tr('database.the_online_site_will_lose_access_to'), tr('database.change'), false)) action(() => api('POST', `/api/sites/${s.id}/database/password`), tr('database.change_started'));
      } }, tr('auth.new_password'))),
    h('section', { class: 'carte zone-danger' }, h('h2', { class: 'sans-marge' }, tr('database.delete_the_database')),
      h('p', { class: 'doux' }, tr('database.all_its_data_is_permanently_erased_remember')),
      h('button', { type: 'button', class: 'danger', onclick: async () => {
        const n = await dialogue({ titre: tr('database.delete_the_database_2'), texte: tr('database.all_the_data_in_x_will_be', b.nom), champ: { libelle: tr('database.database_name'), valeur: '' }, ok: tr('database.delete_permanently'), danger: true });
        if (n === null) return;
        if (n !== b.nom) { notifier(tr('database.the_name_doesnt_match_nothing_was_deleted'), true); return; }
        action(() => api('DELETE', `/api/sites/${s.id}/database`), tr('database.database_deleted'));
      } }, tr('database.delete_the_database_3'))));
  }
  return h('div', { class: 'pile' }, pile);
}

// ---------- Dossiers liés d'un site Docker (livraison 014) ----------
// Emplacements connus : [application, début du nom d'image, type, chemin dans le conteneur, contenu].
const EMPLACEMENTS = [
  ['nginx', 'nginx', 'configuration', '/usr/share/nginx/html', tr('ui.its_pages')], ['nginx', 'nginx', 'configuration', '/etc/nginx/conf.d', tr('ui.its_settings')],
  ['Ghost', 'ghost', 'donnees', '/var/lib/ghost/content', tr('ui.its_posts_and_images')], ['WordPress', 'wordpress', 'donnees', '/var/www/html', tr('ui.its_files_and_extensions')],
  ['Uptime Kuma', 'louislam/uptime-kuma', 'donnees', '/app/data', tr('ui.its_data')], ['Vaultwarden', 'vaultwarden/server', 'donnees', '/data', tr('ui.its_data')],
  ['n8n', 'n8nio/n8n', 'donnees', '/home/node/.n8n', tr('ui.its_data')]
];
async function suivreTransfert(siteId, tache, bouton, libelle) {
  bouton.disabled = true;
  for (let i = 0; i < 1200; i++) {
    const t = await api('GET', `/api/sites/${siteId}/transfers/${tache}`).catch(() => null);
    if (t && t.statut === 'echec') { notifier(t.resultat || tr('ui.failed'), true); break; }
    if (t && t.statut === 'terminee') {
      if (t.pret) { const a = h('a', { href: `/api/sites/${siteId}/transfers/${tache}/file` }); document.body.append(a); a.click(); a.remove(); notifier(tr('folders.export_ready_download_started')); }
      else notifier(tr('folders.data_imported_the_site_has_been_restarted'));
      break;
    }
    bouton.textContent = `${libelle}… ${i ? tr('folders.x_s', i * 2) : ''}`;
    await new Promise((r) => setTimeout(r, 2000));
  }
  bouton.disabled = false; bouton.textContent = libelle;
}

// Exporter et importer le contenu d'un dossier de données ou d'un volume.
function boutonsDonnees(s, x) {
  const exp = h('button', { type: 'button', onclick: async () => {
    try { const { tache } = await api('POST', `/api/sites/${s.id}/kept-folders/${x.id}/export`); suivreTransfert(s.id, tache, exp, tr('folders.export')); } catch (e) { notifier(e.message, true); }
  } }, tr('folders.export'));
  const imp = h('button', { type: 'button', onclick: async () => {
    const r = await dialogueImport(x.chemin.startsWith('volume:') ? x.nom : x.chemin);
    if (!r) return;
    const fd = new FormData(); fd.append('mode', r.mode);
    if (r.archive) fd.append('archive', r.liste[0].file);
    else for (const f of r.liste) { fd.append('chemin', f.chemin); fd.append('fichier', f.file); }
    try {
      imp.disabled = true; imp.textContent = tr('folders.uploading');
      const res = await envoiAvecProgression(`/api/sites/${s.id}/kept-folders/${x.id}/import`, fd, (p) => { imp.textContent = tr('folders.uploading_x_percent', Math.round(p * 100)); });
      suivreTransfert(s.id, res.tache, imp, tr('files.import'));
    } catch (e) { notifier(e.message, true); imp.disabled = false; imp.textContent = tr('files.import'); }
  } }, tr('files.import'));
  return h('span', { class: 'actions' }, exp, imp);
}

// Import dans un dossier de données : fichiers, dossier ou archive, et ce que deviennent les fichiers déjà là.
function dialogueImport(ou) {
  return new Promise((fin) => {
    let liste = []; let archive = false;
    const resume = h('p', { class: 'doux', 'aria-live': 'polite' }, tr('folders.nothing_chosen_yet'));
    const valider = h('button', { type: 'button', class: 'principal', disabled: true, onclick: () => fermer({ liste, archive, mode: dlg.querySelector('input[name=mode-import]:checked').value }) }, tr('files.import'));
    const fermer = (v) => { dlg.close(); dlg.remove(); fin(v); };
    const choisir = (l, dossier) => {
      l = l.filter((f) => !/(^|\/)(\.DS_Store|__MACOSX)(\/|$)/.test(f.chemin)); if (!l.length) return;
      if (dossier) { const racine = l[0].chemin.split('/')[0]; if (l.every((f) => f.chemin.startsWith(`${racine}/`))) l = l.map((f) => ({ ...f, chemin: f.chemin.slice(racine.length + 1) })); }
      liste = l; archive = !dossier && l.length === 1 && /\.(zip|tar\.gz|tgz)$/i.test(l[0].file.name);
      const total = octets(l.reduce((n, f) => n + f.file.size, 0)); const base = ou.startsWith('/') ? `${ou}/` : `${ou}${DEUX_POINTS}`;
      resume.replaceChildren(archive ? tr('folders.the_archive_x_x_will_be_unpacked', l[0].file.name, total) : tr('folders.x_x_for_example', pluriel(l.length, 'unit.file'), total), h('code', {}, archive ? ou : `${base}${l[0].chemin}`), '.');
      valider.disabled = false;
    };
    const entree = (attrs, dossier) => h('input', { type: 'file', multiple: true, hidden: true, ...attrs, onchange: (ev) => { choisir([...ev.target.files].map((file) => ({ file, chemin: (dossier && file.webkitRelativePath) || file.name })), dossier); ev.target.value = ''; } });
    const eFichiers = entree({}, false); const eDossier = entree({ webkitdirectory: true }, true);
    const option = (v, l, t, c) => h('label', { class: 'option' }, h('input', { type: 'radio', name: 'mode-import', value: v, checked: c }), h('span', {}, h('strong', {}, l), h('span', { class: 'doux' }, t)));
    const dlg = h('dialog', { class: 'dialogue', 'aria-labelledby': 'dlg-import' }, h('h2', { id: 'dlg-import' }, tr('folders.import_into'), h('code', {}, ou)),
      h('p', { class: 'doux' }, tr('folders.choose_one_or_more_files_or_a')),
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => eFichiers.click() }, tr('folders.choose_files')), h('button', { type: 'button', onclick: () => eDossier.click() }, tr('folders.choose_a_folder'))), eFichiers, eDossier, resume,
      h('fieldset', { class: 'choix' }, h('legend', {}, tr('folders.what_should_happen_to_the_files_already')),
        option('ajouter', tr('folders.keep_them'), tr('folders.only_files_with_the_same_name_are'), true), option('remplacer', tr('folders.erase_everything_first'), tr('folders.the_folder_will_contain_only_what_you'), false)),
      h('p', { class: 'doux petit' }, tr('folders.the_site_is_stopped_for_a_few')),
      h('div', { class: 'actions fin' }, h('button', { type: 'button', onclick: () => fermer(null) }, tr('share.cancel')), valider));
    dlg.addEventListener('cancel', () => { dlg.remove(); fin(null); });
    document.body.append(dlg); dlg.showModal();
  });
}

// Dossier de configuration vide : partir des fichiers que l'image contient à cet endroit.
function boutonOriginaux(s, x) {
  const LIBELLE = tr('folders.copy_the_images_files');
  const b = h('button', { type: 'button', onclick: async () => {
    const image = ((brouillonImage.lire(s.id) || {}).image || s.image || '').trim();
    if (!image) return notifier(tr('folders.first_enter_the_docker_image_higher_on'), true);
    b.disabled = true; b.textContent = tr('folders.copying');
    try {
      const { tache } = await api('POST', `/api/sites/${s.id}/kept-folders/${x.id}/originals`, { image });
      for (let i = 0; i < 400; i++) {
        await new Promise((ok) => setTimeout(ok, 1500));
        const t = await api('GET', `/api/sites/${s.id}/originals/${tache}`);
        if (t.statut === 'echec') throw new Error(t.resultat || tr('folders.copy_failed'));
        if (t.statut === 'terminee') { notifier(tr('folders.x_into_x_edit_them_in_the', t.resultat, x.nom)); if (location.hash.startsWith(`#/site/${s.id}/`)) routeur(); return; }
      }
      throw new Error(tr('folders.the_copy_is_taking_too_long'));
    } catch (e) { notifier(e.message, true); }
    b.disabled = false; b.textContent = LIBELLE;
  } }, LIBELLE);
  return b;
}

async function blocDossiersLies(d) {
  const s = d.site;
  const r = await api('GET', `/api/sites/${s.id}/kept-folders`);
  const lignes = r.dossiers.map((x) => {
    const boutons = x.type === 'donnees' ? boutonsDonnees(s, x) : null;
    return h('tr', {},
      h('td', {}, h('code', {}, x.chemin)),
      h('td', {}, x.type === 'configuration' ? h('span', {}, tr('folders.x_folder_in_the_files_tab', x.nom), h('br'), h('span', { class: 'doux petit' }, tr('folders.filled_by_you_read_by_the_application')), x.vide && h('p', { class: 'erreur petit' }, tr('folders.empty_folder_add_your_files_or_start'))) : h('span', {}, tr('folders.x_folder', x.nom), h('br'), h('span', { class: 'doux petit' }, tr('folders.filled_by_the_application')))),
      h('td', {}, h('div', { class: 'actions' },
        x.type === 'configuration' && x.vide && r.gere && boutonOriginaux(s, x),
        x.type === 'configuration' ? h('a', { class: 'bouton', href: `#/site/${s.id}/files` }, tr('folders.edit_the_files')) : boutons,
        r.gere && h('button', { type: 'button', class: 'danger', onclick: async () => {
          const texte = x.type === 'donnees' ? tr('folders.its_data_will_be_permanently_erased_from')
            : tr('folders.the_folder_will_no_longer_be_provided');
          if (!await confirmer(tr('share.remove_x', x.chemin), texte, tr('share.remove'))) return;
          try { await api('DELETE', `/api/sites/${s.id}/kept-folders/${x.id}`); routeur(); } catch (e) { notifier(e.message, true); }
        } }, tr('share.remove')))));
  });
  const chemin = h('input', { name: 'chemin', id: 'dl-chemin', required: true, maxlength: 255, placeholder: '/data', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'none', oninput: () => { connu.value = ''; dessiner(); } });
  // Nom gardé par Hostrae : proposé d'après le chemin (comme le fait Core), modifiable.
  const nom = h('input', { name: 'nom', id: 'dl-nom', maxlength: 40, pattern: '[a-z0-9]([a-z0-9\\-]{0,38}[a-z0-9])?', title: tr('folders.lowercase_letters_digits_and_hyphens'), spellcheck: 'false', autocomplete: 'off', autocapitalize: 'none', oninput: () => dessiner() });
  // L'image tapée ou en ligne met ses emplacements en premier.
  const image = ((brouillonImage.lire(s.id) || {}).image || s.image || '').trim().replace(/^docker\.io\/(library\/)?/, '');
  const aElle = (e) => new RegExp(`^${e[1]}(:|@|$)`).test(image);
  const tries = [...EMPLACEMENTS.filter(aElle), ...EMPLACEMENTS.filter((e) => !aElle(e))];
  const connu = h('select', { id: 'dl-connu', onchange: () => {
    const e = tries[Number(connu.value)];
    if (connu.value === '' || !e) { chemin.value = ''; chemin.focus(); } else { chemin.value = e[3]; radios[e[2]].checked = true; }
    dessiner();
  } }, h('option', { value: '' }, tr('folders.other_ill_type_the_path')), tries.map((e, n) => h('option', { value: n }, `${e[0]}${DEUX_POINTS}${e[4]}`)));
  const radio = (v) => h('input', { type: 'radio', name: 'type', value: v, required: true, onchange: () => dessiner() });
  const radios = { configuration: radio('configuration'), donnees: radio('donnees') };
  const schemaNom = h('strong', {}); const schemaChemin = h('code', {}); const recap = h('p', { class: 'recap-dossier', 'aria-live': 'polite' });
  const dessiner = () => {
    const c = chemin.value.trim().replace(/\/+$/, '');
    const propose = c.split('/').filter(Boolean).slice(-2).join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'data';
    const n = nom.value.trim() || propose; const type = Object.keys(radios).find((k) => radios[k].checked);
    nom.placeholder = c ? propose : tr('folders.suggested_from_the_path');
    schemaNom.textContent = tr('folders.x_folder_2', n); schemaChemin.textContent = c || '/data';
    recap.hidden = !(c && type);
    if (c && type) {
      recap.replaceChildren(h('strong', {}, tr('folders.in_short')), tr('folders.hostrae_creates_and_keeps_a_folder_named', n), h('code', {}, c),
        type === 'configuration' ? tr('folders.you_fill_it_in_the_files_tab') : tr('folders.the_application_fills_it_it_is_backed'));
    }
  };
  dessiner();
  const choix = (v, titre, texte, exemples) => h('label', { class: 'option' }, radios[v],
    h('span', {}, h('strong', {}, titre), h('span', { class: 'doux' }, texte), h('span', { class: 'doux petit' }, exemples)));
  const ajout = r.gere && r.dossiers.length < r.max && formulaire([
    h('h3', { class: 'separe-haut' }, tr('folders.add_a_folder')),
    h('div', { class: 'etape' }, h('label', { for: 'dl-connu' }, tr('folders.1_where_does_the_application_look_for')), connu,
      h('div', { class: 'champ-prefixe' }, h('label', { for: 'dl-chemin', class: 'prefixe' }, tr('folders.in_the_container')), chemin),
      h('p', { class: 'doux petit' }, tr('folders.the_path_starts_with_the_root_of')),
      h('details', {}, h('summary', {}, tr('folders.how_do_i_find_this_path')), h('p', { class: 'doux petit' }, tr('folders.look_for_volumes_in_the_applications_documen'), h('code', {}, './donnees:/var/lib/ghost/content'), tr('folders.its_the_part_on_the_right_after')))),
    h('fieldset', { class: 'choix etape' }, h('legend', {}, tr('folders.2_who_fills_this_folder')),
      choix('configuration', tr('folders.me_configuration'), tr('folders.you_put_the_files_in_the_files'), tr('folders.for_example_a_sites_pages_nginx_settings')),
      choix('donnees', tr('folders.the_application_data'), tr('folders.it_stores_what_it_produces_or_receives'), tr('folders.for_example_photos_uploaded_by_visitors_a'))),
    h('div', { class: 'etape' }, h('label', { for: 'dl-nom' }, tr('folders.3_what_should_it_be_called_on')), nom,
      h('p', { class: 'doux petit' }, tr('folders.just_a_label_to_help_you_find'))),
    recap
  ], tr('folders.add_this_folder'), async (f) => {
    const x = await api('POST', `/api/sites/${s.id}/kept-folders`, { chemin: f.get('chemin'), type: f.get('type'), ...(f.get('nom').trim() ? { nom: f.get('nom').trim() } : {}) });
    notifier(x.type === 'configuration' ? tr('folders.x_folder_created_in_the_files_tab', x.nom) : tr('folders.folder_added_it_will_be_used_from'));
    routeur();
  });
  const question = (q, ...rep) => h('details', {}, h('summary', {}, q), ...rep.map((x) => h('p', { class: 'doux' }, x)));
  return h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('folders.kept_folders')),
    h('p', {}, tr('folders.tell_hostrae_where_the_application_looks_for')),
    h('div', { class: 'schema-lien', role: 'img', 'aria-label': tr('folders.a_folder_kept_by_hostrae_is_attached') },
      h('div', { class: 'schema-boite' }, h('span', { class: 'doux petit' }, tr('folders.kept_by_hostrae')), schemaNom), h('span', { class: 'schema-fleche', 'aria-hidden': 'true' }, '⟷'),
      h('div', { class: 'schema-boite jetable' }, h('span', { class: 'doux petit' }, tr('folders.in_the_container_2')), schemaChemin)),
    h('p', { class: 'doux' }, tr('folders.the_container_is_like_a_computer_without')),
    h('div', { 'data-vif': 'bandeau' }, d.dossiers_a_publier.length ? bandeauPublier(d, tr('folders.x_x_x_online_yet_put_your', d.dossiers_a_publier.length > 1 ? tr('folders.the_folders') : tr('folders.the_folder'), d.dossiers_a_publier.map((x) => `${citer(x)}`).join(', '), d.dossiers_a_publier.length > 1 ? tr('folders.are_not') : tr('folders.is_not')))
      : d.config_a_appliquer && bandeauAppliquer(d, tr('folders.your_changes_arent_online_yet_folders_variab'))),
    r.dossiers.length ? h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('folders.in_the_container_2'), tr('folders.kept_by_hostrae'), ''].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, lignes)))
      : h('p', {}, tr('folders.no_folders_yet')),
    ajout || (r.gere ? h('p', { class: 'doux' }, tr('folders.x_folders_at_most', r.max)) : null),
    h('div', { class: 'questions' }, h('h3', { class: 'separe-haut' }, tr('folders.frequently_asked_questions')),
      question(tr('folders.can_i_use_a_folder_that_already'), tr('folders.no_to_keep_each_site_isolated_from'),
        tr('folders.to_reuse_existing_files_copy_them_in')),
      question(tr('folders.are_there_permissions_to_set_chmod_chown'), tr('folders.no_hostrae_takes_care_of_it_configuration'),
        tr('folders.one_exception_an_imported_tar_gz_archive')),
      question(tr('folders.what_happens_to_what_the_image_already'), tr('folders.data_on_the_first_publish_the_empty'),
        tr('folders.configuration_the_images_files_are_hidden_no')),
      question(tr('folders.when_are_my_changes_taken_into_account'), tr('folders.adding_or_removing_a_folder_or_editing')),
      question(tr('folders.how_can_i_see_or_get_my'), tr('folders.export_downloads_the_contents_as_an_archive')),
      question(tr('folders.what_if_i_remove_a_folder'), tr('folders.data_the_contents_are_permanently_erased_exp'))));
}

// ---------- Volumes d'un site Compose (livraison 018.1) ----------
// Le compose.yaml reste la seule référence : le formulaire y écrit les lignes, après les avoir montrées.
async function ongletVolumes(d) {
  const s = d.site;
  const [v, r] = await Promise.all([api('GET', `/api/sites/${s.id}/volumes`), api('GET', `/api/sites/${s.id}/kept-folders`)]);
  const gardes = new Map(r.dossiers.filter((x) => x.chemin.startsWith('volume:')).map((x) => [x.nom, x]));
  const usage = (u) => h('li', {}, h('strong', {}, u.service), u.lecture ? tr('volumes.reads') : tr('volumes.reads_and_writes'), h('code', {}, u.chemin));
  const effacer = (x) => r.gere && h('button', { type: 'button', class: 'danger', onclick: async () => {
    if (!await confirmer(tr('volumes.erase_the_data_in_x', x.nom), tr('volumes.it_is_permanently_erased_from_hostrae_on'), tr('volumes.erase'))) return;
    try { await api('DELETE', `/api/sites/${s.id}/kept-folders/${x.id}`); routeur(); } catch (e) { notifier(e.message, true); }
  } }, tr('volumes.erase_the_data'));
  const lignes = v.volumes.map((x) => h('tr', {}, h('td', {}, h('code', {}, x.nom), !gardes.has(x.nom) && h('p', { class: 'doux petit' }, tr('volumes.created_on_the_next_publish'))),
    h('td', {}, x.usages.length ? h('ul', { class: 'liste-simple' }, x.usages.map(usage)) : h('span', { class: 'doux' }, tr('volumes.no_service'))),
    h('td', {}, h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dialogueVolume(s, v, x) }, tr('files.edit')), gardes.has(x.nom) && boutonsDonnees(s, gardes.get(x.nom)),
      h('button', { type: 'button', class: 'danger', onclick: () => dialogueVolume(s, v, x, true) }, tr('share.remove'))))));
  const orphelins = [...gardes.values()].filter((x) => !v.volumes.some((y) => y.nom === x.nom));
  for (const x of orphelins) lignes.push(h('tr', {}, h('td', {}, h('code', {}, x.nom)), h('td', { class: 'doux' }, v.erreur ? tr('volumes.data_kept') : tr('volumes.no_longer_in_the_file_data_kept')), h('td', {}, h('div', { class: 'actions' }, boutonsDonnees(s, x), effacer(x)))));
  return h('section', { class: 'carte' },
    h('div', { class: 'titre-ligne' }, h('h2', { class: 'sans-marge' }, tr('ui.volumes')), !v.erreur && d.espace_actif && h('button', { type: 'button', class: 'principal', onclick: () => dialogueVolume(s, v, null) }, tr('volumes.add_a_volume'))),
    h('p', { class: 'doux' }, tr('volumes.a_container_is_disposable_each_time_you')),
    h('div', { 'data-vif': 'bandeau' }, v.a_publier && bandeauPublier(d, tr('volumes.the_volumes_have_changed_and_arent_online'))),
    v.erreur && h('p', { class: 'erreur' }, `${v.erreur} `, h('a', { href: `#/site/${s.id}/files` }, tr('volumes.open_the_files'))),
    v.fichier && h('p', { class: 'doux petit' }, v.fichier === 'Dockerfile' ? tr('volumes.adding_a_volume_creates_a_compose_yaml')
      : tr('volumes.volumes_are_described_in_x_the_form', v.fichier)),
    lignes.length ? h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('volumes.volume'), tr('volumes.used_by'), ''].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, lignes)))
      : !v.erreur && h('p', {}, tr('volumes.no_volumes_yet')));
}

// Ajout ou modification d'un volume : services cochés, puis aperçu des lignes, puis écriture.
function dialogueVolume(s, v, x, retirer = false) {
  const seul = v.services.length === 1;
  const etats = v.services.map((sv) => {
    const us = x ? x.usages.filter((u) => u.service === sv.nom) : [];
    const u = us[0];
    const coche = h('input', { type: 'checkbox', checked: !!u || (!x && seul), disabled: seul && !x });
    const chemin = h('input', { type: 'text', value: u ? u.chemin : '', placeholder: '/data', maxlength: 255, spellcheck: 'false', autocapitalize: 'none', 'aria-label': tr('volumes.path_in_x', sv.nom) });
    const acces = h('select', { 'aria-label': tr('volumes.access_for_x', sv.nom) }, h('option', { value: 'rw' }, tr('volumes.read_and_write')), h('option', { value: 'ro', selected: !!u && u.lecture }, tr('files.read_only')));
    const champs = h('div', { class: 'volume-champs' }, h('label', {}, tr('volumes.path_in_the_container'), chemin), h('label', {}, tr('volumes.access'), acces));
    return { sv, coche, chemin, acces, champs, autres: us.slice(1) };
  });
  const maj = (e) => { e.champs.hidden = !e.coche.checked; };
  for (const e of etats) {
    maj(e);
    e.coche.addEventListener('change', () => {
      const deja = etats.filter((y) => y !== e && y.coche.checked);
      if (e.coche.checked) { // premier coché : écrit ; suivants : même chemin, en lecture seule
        if (!e.chemin.value && deja.length) e.chemin.value = deja[0].chemin.value;
        e.acces.value = deja.some((y) => y.acces.value === 'rw') ? 'ro' : 'rw';
      }
      maj(e);
    });
  }
  const nom = h('input', { type: 'text', value: x ? x.nom : '', maxlength: 40, placeholder: tr('folders.suggested_from_the_path'), spellcheck: 'false', autocapitalize: 'none', disabled: !!x });
  const propose = () => {
    const c = etats.find((e) => e.coche.checked && e.chemin.value);
    let n = (c ? c.chemin.value : '').split('/').filter(Boolean).pop() || 'donnees';
    n = n.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'donnees';
    let r = n; for (let i = 2; v.volumes.some((y) => y.nom === r); i++) r = `${n}-${i}`;
    return r;
  };
  const dlg = h('dialog', { class: 'dialogue volume', 'aria-label': retirer ? tr('volumes.remove_a_volume') : x ? tr('volumes.edit_a_volume') : tr('volumes.add_a_volume') });
  const fermer = () => { dlg.close(); dlg.remove(); };
  const msg = h('p', { class: 'erreur', role: 'alert' });
  const annuler = () => h('button', { type: 'button', onclick: fermer }, tr('share.cancel'));
  async function apercu(corps) {
    const m = await api('POST', `/api/sites/${s.id}/volumes/preview`, corps);
    const erreur = h('p', { class: 'erreur', role: 'alert' });
    const ecrire = h('button', { type: 'button', class: 'principal', disabled: m.avant === m.apres, onclick: async () => {
      ecrire.disabled = true;
      try {
        const r = await api('PUT', `/api/sites/${s.id}/volumes`, { ...corps, empreinte: m.empreinte }); fermer();
        notifier(r.publication_auto ? tr('volumes.x_updated_publishing_in_a_few_seconds', m.fichier) : tr('volumes.x_updated_publish_to_apply_it', m.fichier)); routeur();
      } catch (e) { erreur.textContent = e.message; ecrire.disabled = false; }
    } }, m.avant ? tr('volumes.write_to_the_file') : tr('volumes.create_the_file'));
    dlg.replaceChildren(h('h2', {}, m.avant ? tr('volumes.these_lines_will_change_in_x', m.fichier) : tr('volumes.the_file_x_will_be_created', m.fichier)),
      h('p', { class: 'doux' }, retirer ? tr('volumes.the_volume_is_no_longer_used_by') : tr('volumes.nothing_changes_online_before_the_next_publi')),
      ...m.avertissements.map((t) => h('p', { class: 'bandeau suspension' }, t)), vueDifferences(m.avant, m.apres), erreur,
      h('div', { class: 'actions fin' }, retirer ? annuler() : h('button', { type: 'button', onclick: saisie }, tr('volumes.back')), ecrire));
  }
  function saisie() {
    msg.textContent = '';
    dlg.replaceChildren(h('form', { onsubmit: async (ev) => {
      ev.preventDefault(); msg.textContent = '';
      const usages = etats.filter((e) => e.coche.checked).flatMap((e) => [{ service: e.sv.nom, chemin: e.chemin.value.trim(), lecture: e.acces.value === 'ro' }, ...e.autres]);
      try {
        if (!usages.length) throw new Error(x ? tr('volumes.select_at_least_one_service_or_use') : tr('volumes.select_at_least_one_service'));
        const vide = usages.find((u) => !u.chemin); if (vide) throw new Error(tr('volumes.enter_the_path_in_x', vide.service));
        await apercu({ nom: x ? x.nom : nom.value.trim() || propose(), nouveau: !x, usages });
      } catch (e) { msg.textContent = e.message; }
    } }, h('h2', {}, x ? tr('volumes.edit_the_volume_x', x.nom) : tr('volumes.add_a_volume')),
    h('fieldset', { class: 'choix' }, h('legend', {}, seul ? tr('volumes.service') : tr('volumes.which_services_use_this_volume')),
      etats.map((e) => h('div', { class: 'volume-service' }, h('label', { class: 'case' }, e.coche, h('span', {}, h('strong', {}, e.sv.nom), h('span', { class: 'doux petit' }, ` ${e.sv.image || tr('volumes.built_from_x', e.sv.dockerfile)}`))), e.champs))),
    h('p', { class: 'doux petit' }, tr('volumes.the_path_starts_with_the_root_of')),
    !x && h('label', {}, tr('volumes.volume_name_optional'), nom), msg,
    h('div', { class: 'actions fin' }, annuler(), h('button', { type: 'submit', class: 'principal' }, tr('volumes.view_the_lines')))));
  }
  dlg.addEventListener('cancel', () => dlg.remove());
  if (retirer) apercu({ nom: x.nom, nouveau: false, usages: [] }).then(() => { document.body.append(dlg); dlg.showModal(); }).catch((e) => notifier(e.message, true));
  else { saisie(); document.body.append(dlg); dlg.showModal(); }
}

// ---------- Import de variables avec aperçu (livraison 014) ----------
// Source : { texte } (collé ou lu depuis un fichier de l'ordinateur) ou { fichier } (.env trouvé dans les fichiers du site).
async function apercuImport(s, source, apres) {
  const a = await api('POST', `/api/sites/${s.id}/variables/analyze`, source);
  const choix = new Map();
  const zone = h('div');
  const STATUTS_IMPORT = { nouvelle: tr('variables.new'), identique: tr('variables.identical'), differente: tr('variables.different'), ignoree: tr('variables.ignored') };
  for (const l of a.lignes) {
    if (l.statut === 'nouvelle') choix.set(l.nom, { importer: true, secret: l.secret_suggere });
    if (l.statut === 'differente') choix.set(l.nom, { importer: false, secret: l.secret });
  }
  const resume = h('p', { class: 'resume-import', 'aria-live': 'polite' });
  const valider = h('button', { type: 'button', class: 'principal' }, tr('files.import'));
  function majResume() {
    const lignes = a.lignes.filter((l) => choix.has(l.nom));
    const ajout = lignes.filter((l) => l.statut === 'nouvelle' && choix.get(l.nom).importer).length;
    const rempl = lignes.filter((l) => l.statut === 'differente' && choix.get(l.nom).importer).length;
    const gardees = a.lignes.filter((l) => l.statut === 'identique').length + lignes.filter((l) => !choix.get(l.nom).importer).length;
    const ignorees = a.lignes.filter((l) => l.statut === 'ignoree').length;
    resume.textContent = tr('variables.x_added_x_replaced_x_kept_as', ajout, ajout > 1 ? 's' : '', rempl, rempl > 1 ? 's' : '', gardees, gardees > 1 ? 's' : '', gardees > 1 ? 's' : '', gardees > 1 ? 's' : '', ignorees, ignorees > 1 ? 's' : '');
    valider.disabled = !(ajout + rempl);
  }
  const valeur = (v) => (v === '' ? h('span', { class: 'doux' }, tr('logs.empty')) : h('code', {}, v));
  function ligne(l) {
    const c = choix.get(l.nom);
    let action = h('span', { class: 'doux' }, '—'); let secret = '';
    if (l.statut === 'nouvelle') {
      action = h('label', { class: 'case' }, h('input', { type: 'checkbox', checked: c.importer, onchange: (e) => { c.importer = e.target.checked; majResume(); } }), h('span', {}, tr('share.add')));
      secret = h('label', { class: 'case' }, h('input', { type: 'checkbox', checked: c.secret, onchange: (e) => { c.secret = e.target.checked; } }), h('span', {}, tr('variables.secret')));
    } else if (l.statut === 'differente') {
      const nomRadio = `imp-${l.nom}`;
      action = h('div', { class: 'choix-ligne' },
        h('label', { class: 'case' }, h('input', { type: 'radio', name: nomRadio, checked: !c.importer, onchange: () => { c.importer = false; majResume(); } }), h('span', {}, tr('variables.keep_the_current_one'))),
        h('label', { class: 'case' }, h('input', { type: 'radio', name: nomRadio, checked: c.importer, onchange: () => { c.importer = true; majResume(); } }), h('span', {}, tr('files.replace'))));
      secret = l.secret ? h('span', { class: 'pastille' }, tr('variables.secret_2')) : '';
    } else if (l.statut === 'identique' && l.secret) secret = h('span', { class: 'pastille' }, tr('variables.secret_2'));
    const detail = l.statut === 'differente'
      ? h('div', { class: 'deux-valeurs' }, h('span', {}, h('span', { class: 'doux petit' }, tr('variables.current')), l.secret ? h('span', { class: 'doux' }, tr('variables.secret_not_shown')) : valeur(l.actuelle)),
        h('span', {}, h('span', { class: 'doux petit' }, tr('variables.in_the_file')), valeur(l.valeur)))
      : l.statut === 'ignoree' ? h('span', { class: 'doux' }, l.raison) : l.statut === 'identique' ? h('span', { class: 'doux' }, tr('variables.already_saved_with_the_same_value')) : valeur(l.valeur);
    return h('tr', { class: `import-${l.statut}` },
      h('td', {}, h('code', {}, l.nom), h('br'), h('span', { class: 'doux petit' }, tr('variables.line_x_x', l.ligne, l.doublon ? tr('variables.appears_several_times_the_last_one_counts') : ''))),
      h('td', {}, h('span', { class: `pastille statut-import-${l.statut}` }, STATUTS_IMPORT[l.statut])), h('td', { class: 'valeur-variable' }, detail), h('td', {}, action), h('td', {}, secret));
  }
  const tout = (importer) => { for (const [n, c] of choix) if (a.lignes.find((l) => l.nom === n && l.statut === 'differente')) c.importer = importer; dessiner(); };
  function dessiner() {
    zone.replaceChildren(
      a.resume.differentes ? h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => tout(false) }, tr('variables.keep_all')), h('button', { type: 'button', onclick: () => tout(true) }, tr('variables.replace_all'))) : '',
      h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('variables.variable'), tr('share.status'), tr('variables.value'), tr('variables.action'), ''].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, a.lignes.map(ligne)))));
    majResume();
  }
  dessiner();
  return new Promise((fin) => {
    const dlg = h('dialog', { class: 'dialogue import', 'aria-labelledby': 'imp-titre' },
      h('h2', { id: 'imp-titre' }, source.fichier ? tr('files.import_x', source.fichier) : tr('variables.import_variables')),
      h('p', { class: 'doux' }, tr('variables.nothing_is_replaced_unless_you_choose_to')),
      zone, resume,
      h('div', { class: 'actions fin' }, h('button', { type: 'button', onclick: () => { dlg.close(); dlg.remove(); fin(null); } }, tr('share.cancel')), valider));
    valider.onclick = async () => {
      const liste = [...choix].filter(([, c]) => c.importer).map(([nom, c]) => ({ nom, secret: !!c.secret }));
      valider.disabled = true;
      try {
        const r = await api('POST', `/api/sites/${s.id}/variables/import`, { ...source, choix: liste });
        dlg.close(); dlg.remove(); fin(r);
      } catch (e) { notifier(e.message, true); valider.disabled = false; }
    };
    dlg.addEventListener('cancel', () => { dlg.remove(); fin(null); });
    document.body.append(dlg); dlg.showModal();
  }).then(async (r) => { if (r) await apres(r); });
}

async function blocImportVariables(d) {
  const s = d.site;
  const { fichiers } = await api('GET', `/api/sites/${s.id}/variables/env-files`);
  const fini = async (r, fichier) => {
    notifier(tr('variables.x_variable_x_added_x_replaced', r.ajoutees, r.ajoutees > 1 ? 's' : '', r.ajoutees > 1 ? 's' : '', r.remplacees, r.remplacees > 1 ? 's' : ''));
    if (fichier && s.source === 'fichiers' && await confirmer(tr('variables.delete_x_from_the_sites_files', fichier), tr('variables.its_variables_are_now_in_the_tab'), tr('variables.delete_the_file'), false)) {
      try { await api('POST', `/api/sites/${s.id}/delete`, { chemins: [fichier] }); notifier(tr('variables.x_deleted_from_the_files_to_be', fichier)); } catch (e) { notifier(e.message, true); }
    }
    routeur();
  };
  const trouves = fichiers.length ? h('div', { class: 'bandeau info' },
    h('p', {}, fichiers.length > 1 ? tr('variables.env_files_were_found_in_your_files') : tr('variables.a_env_file_was_found_in_your'),
      ...fichiers.flatMap((f, i) => [i ? ', ' : '', h('code', {}, f.fichier)]), tr('variables.import_its_variables_here'),
      s.source === 'git' ? h('span', { class: 'doux petit' }, tr('variables.it_comes_from_the_repository_remove_it')) : ''),
    ...fichiers.map((f) => h('button', { type: 'button', class: 'principal', onclick: () => apercuImport(s, { fichier: f.fichier }, (r) => fini(r, f.fichier)).catch((e) => notifier(e.message, true)) }, tr('variables.import_x', f.fichier)))) : null;
  const texte = h('textarea', { rows: 6, spellcheck: 'false', placeholder: tr('variables.api_url_https_example_org_api_key'), class: 'code' });
  const choisir = h('input', { type: 'file', accept: '.env,text/plain', hidden: true, onchange: async () => {
    const f = choisir.files[0]; choisir.value = '';
    if (!f) return;
    if (f.size > 200000) { notifier(tr('variables.file_too_large'), true); return; }
    texte.value = await f.text();
    notifier(tr('variables.x_loaded_check_it_then_click_analyze', f.name));
  } });
  const manuel = h('details', { class: 'carte' }, h('summary', {}, tr('variables.import_a_env_file')),
    h('p', { class: 'doux' }, tr('variables.choose_a_file_on_your_computer_or')),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => choisir.click() }, tr('variables.choose_a_env_file')), choisir),
    texte,
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'principal', onclick: () => {
      if (!texte.value.trim()) { notifier(tr('variables.nothing_to_analyze'), true); return; }
      apercuImport(s, { texte: texte.value }, (r) => fini(r, null)).catch((e) => notifier(e.message, true));
    } }, tr('variables.analyze'))));
  return [trouves, manuel];
}

// Résultat d'une invitation créée ou renvoyée : ce qu'est devenu l'e-mail, et toujours le lien à copier (montré une seule fois).
function carteInvitation(r) {
  const copier = h('button', { type: 'button', onclick: async () => { await navigator.clipboard.writeText(r.lien); copier.textContent = tr('git.copied'); } }, tr('invitations.copy_the_link'));
  const parti = r.envoi === 'envoye';
  return h('div', { class: 'carte' },
    h('p', { class: parti || r.envoi === 'non_regle' ? 'succes' : 'erreur', role: 'status' }, parti ? tr('invitations.sent_to_x', r.email) : r.envoi === 'echec' ? tr('invitations.email_not_sent_to_x', r.email)
      : r.envoi === 'limite' ? tr('invitations.too_many_emails_today') : tr('invitations.link_ready_for_x', r.email)),
    r.erreur_envoi && h('p', { class: 'doux petit' }, r.erreur_envoi),
    h('p', {}, parti ? tr('invitations.if_it_doesnt_arrive_send_this_link') : tr('invitations.send_this_link_to_the_person_it')),
    h('p', { class: 'lien' }, r.lien), h('div', { class: 'actions' }, copier),
    h('p', { class: 'doux petit' }, tr('invitations.valid_until_x', date(r.expire_le))));
}
async function pageInvitations() {
  const resultat = h('div', { class: 'resultat-invitation' });
  const form = formulaire(h('div', { class: 'ligne' },
    champ(tr('invitations.persons_email'), { name: 'email', type: 'email', required: true }),
    h('label', {}, tr('invitations.role'), h('select', { name: 'role' }, ['utilisateur', 'collaborateur', 'admin'].map((r) => h('option', { value: r }, ROLES[r]))))
  ), tr('invitations.create_the_invitation'), async (d) => {
    const r = await api('POST', '/api/invitations', { email: d.get('email'), role: d.get('role') });
    resultat.replaceChildren(carteInvitation(r));
    f2.reset(); charger();
  });
  const f2 = form;
  const liste = h('div');
  async function charger() {
    const { invitations, mail } = await api('GET', '/api/invitations');
    if (!invitations.length) { liste.replaceChildren(h('p', { class: 'doux' }, tr('invitations.no_invitations'))); return; }
    liste.replaceChildren(h('div', { class: 'tableau' }, h('table', { class: 'table-invitations' },
      h('thead', {}, h('tr', {}, [tr('auth.email'), tr('invitations.role'), tr('invitations.created_by'), tr('invitations.expires'), tr('share.status'), ''].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, invitations.map((i) => {
        const expiree = !i.utilisee_le && new Date(i.expire_le) < new Date();
        return h('tr', {}, h('td', {}, i.email), h('td', {}, ROLES[i.role]), h('td', {}, i.cree_par || ''), h('td', { 'data-titre': tr('invitations.expires') }, date(i.expire_le)),
          h('td', {}, h('span', { class: 'pastille' }, i.utilisee_le ? tr('invitations.used') : expiree ? tr('invitations.expired') : tr('ui.waiting')),
            !i.utilisee_le && (i.envoye_le || i.erreur_envoi) && h('p', { class: 'doux petit' }, i.envoye_le ? tr('invitations.emailed_on_x', date(i.envoye_le)) : tr('invitations.email_not_sent'))),
          h('td', {}, !i.utilisee_le && h('div', { class: 'actions' },
            h('button', { type: 'button', onclick: async (ev) => {
              ev.currentTarget.disabled = true;
              try { const r = await api('POST', `/api/invitations/${i.id}/resend`); resultat.replaceChildren(carteInvitation(r)); resultat.scrollIntoView({ block: 'nearest' }); } catch (e) { notifier(e.message, true); }
              charger();
            } }, mail ? tr('invitations.resend') : tr('invitations.new_link')),
            h('button', { type: 'button', class: 'danger', onclick: async () => { await api('DELETE', `/api/invitations/${i.id}`).catch((e) => notifier(e.message, true)); charger(); } }, tr('share.cancel')))));
      })))));
  }
  await charger();
  return [h('h1', {}, tr('invitations.invitations')), h('p', { class: 'doux' }, tr('invitations.hostrae_is_invitation_only_create_a_link')), h('div', { class: 'carte' }, form), resultat, h('h2', {}, tr('invitations.recent_invitations')), liste];
}

// ---------- Administration ----------
// Partie séparée du reste : sa propre entrée dans la barre de menu et son sous-menu.
const PAGES_ADMIN = {
  '/admin': { titre: tr('ui.overview'), page: pageApercu },
  '/admin/monitoring': { titre: tr('ui.monitoring'), page: pageSupervision },
  '/admin/users': { titre: tr('ui.users'), page: pageUtilisateurs },
  '/admin/invitations': { titre: tr('invitations.invitations'), page: pageInvitations },
  '/admin/reserved-names': { titre: tr('ui.reserved_names'), page: pageNomsReserves },
  '/admin/settings': { titre: tr('ui.settings'), page: pageReglages },
  '/admin/audit-log': { titre: tr('ui.audit_log'), page: pageJournal }
};
// Anciennes adresses (avant la livraison 012), redirigées vers la partie Administration.
// Adresses d'avant la 021.2 (en français) : e-mails et favoris continuent de fonctionner.
const ANCIENS_MOTS = { compte: 'account', espace: 'space', journal: 'audit-log', reglages: 'settings', utilisateurs: 'users', noms: 'reserved-names', supervision: 'monitoring', fichiers: 'files', journaux: 'logs', historique: 'history', activite: 'activity', bdd: 'database', sauvegardes: 'backups', depot: 'repository', espaces: 'users' };
const ANCIENNES = { '/users': '/admin/users', '/invitations': '/admin/invitations', '/audit-log': '/admin/audit-log' };
const adresseActuelle = (chemin) => { const c = chemin.split('/').map((x) => ANCIENS_MOTS[x] ?? x).join('/'); return ANCIENNES[c] ?? c; };

const pourcent = (a, b) => (b > 0 ? Math.min(100, Math.round((100 * a) / b)) : 0);
function jaugeUsage(valeur, limite) {
  const p = pourcent(valeur, limite);
  const j = h('div', { class: `jauge${p >= 90 ? ' alerte' : p >= 75 ? ' attention' : ''}`, role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': p }, h('div', { class: 'plein' }));
  j.firstChild.style.width = `${p}%`;
  return j;
}
const nombre = (n, max = 1) => Number(n).toLocaleString(LANGUE.locale, { maximumFractionDigits: max });

function tuile(titre, valeur, detail, lien) {
  const contenu = [h('p', { class: 'tuile-titre' }, titre), h('p', { class: 'tuile-valeur' }, valeur), detail && h('p', { class: 'doux petit' }, detail)];
  return lien ? h('a', { class: 'tuile', href: lien }, contenu) : h('div', { class: 'tuile' }, contenu);
}

// Tous les sites (vue d'ensemble et supervision) : recherche, filtre par état, et 20 lignes au départ. La recherche et les filtres portent
// sur la liste entière, déjà reçue : seules les lignes montrées sont dessinées. Le choix est gardé quand la page est redessinée.
const LIGNES_SITES = 20; const vuesSites = {};
const enTrouble = (s) => s.statut === 'erreur' || muetLongtemps(s);
const FILTRES_SITES = [
  ['all', tr('admin.all'), () => true],
  ['online', tr('ui.online'), (s) => !s.suspendu && !enTrouble(s) && ['en_ligne', 'deploiement'].includes(s.statut)],
  ['down', tr('admin.down'), (s) => !s.suspendu && enTrouble(s)],
  ['stopped', tr('admin.stopped_or_suspended'), (s) => s.suspendu || s.statut === 'arrete'],
  ['reserved', tr('admin.never_published'), (s) => !s.suspendu && s.statut === 'reserve']
];
const sansAccent = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function listeDeSites(cle, sites, entetes, ligne, classe = '') {
  if (!sites.length) return h('p', { class: 'doux' }, tr('space.no_sites'));
  const v = vuesSites[cle] ??= { q: '', filtre: 'all', tout: false }; const outils = sites.length > 10;
  if (!outils) Object.assign(v, { q: '', filtre: 'all' });
  const corps = h('tbody'); const compte = h('p', { class: 'doux petit', 'aria-live': 'polite' }); const puces = h('div', { class: 'puces', role: 'group', 'aria-label': tr('admin.filter') });
  const autres = h('button', { type: 'button', onclick: () => { const n = corps.children.length; v.tout = true; remplir(); corps.children[n]?.querySelector('a')?.focus(); } });
  const pied = h('div', { class: 'actions suite-sites' }, autres);
  const recherche = h('input', { type: 'search', value: v.q, 'aria-label': tr('admin.find_a_site'), placeholder: tr('admin.site_or_owner'), oninput: () => { v.q = recherche.value; v.tout = false; remplir(); } });
  function remplir() {
    const q = sansAccent(v.q.trim()); const trouves = sites.filter((s) => !q || sansAccent(`${s.nom} ${s.proprietaire}`).includes(q));
    puces.replaceChildren(...FILTRES_SITES.filter(([c, , f]) => c === 'all' || c === v.filtre || sites.some(f)).map(([c, l, f]) => h('button', { type: 'button', class: `puce${v.filtre === c ? ' active' : ''}`, 'aria-pressed': String(v.filtre === c),
      onclick: () => { v.filtre = c; v.tout = false; remplir(); } }, l, h('span', { class: 'nombre' }, String(trouves.filter(f).length)))));
    const liste = trouves.filter(FILTRES_SITES.find(([c]) => c === v.filtre)[2]); const montres = v.tout ? liste : liste.slice(0, LIGNES_SITES);
    corps.replaceChildren(...(montres.length ? montres.map(ligne) : [h('tr', {}, h('td', { colspan: entetes.length, class: 'doux' }, tr('admin.no_matching_sites')))]));
    compte.textContent = montres.length < liste.length ? tr('admin.x_sites_shown_out_of_x', montres.length, liste.length) : pluriel(liste.length, 'unit.site');
    autres.textContent = tr('admin.show_the_others_x', liste.length - montres.length); pied.hidden = montres.length === liste.length;
  }
  remplir();
  return h('div', {}, outils && puces, outils && h('div', { class: 'barre-filtres' }, recherche), outils && compte,
    h('div', { class: `tableau${classe ? '' : ' nu'}` }, h('table', { class: `en-liste ${classe}` }, h('thead', {}, h('tr', {}, entetes.map((t) => h('th', { scope: 'col' }, t)))), corps)), pied);
}
async function pageApercu() {
  const [a, aAppliquer] = await Promise.all([api('GET', '/api/admin/overview'), etat.moi.role === 'super_admin' ? api('GET', '/api/admin/installation').then((x) => x.a_appliquer) : []]);
  const jaugeServeur = (titre, valeur, total, texte, teinte) => h('div', { class: 'jauge-serveur' }, h('p', {}, h('strong', {}, titre), h('span', { class: 'grand' }, `${pourcent(valeur, total)}${POUR_CENT}`)), crans(valeur / (total || 1), 20, teinte), h('p', { class: 'doux' }, texte));
  const r = a.runtime;
  const ligne = (x) => h('tr', {}, h('th', { scope: 'row' }, h('a', { class: 'site-ligne', href: `#/site/${x.id}` }, h('span', { class: `pion teinte-${x.couleur}`, 'aria-hidden': 'true' }), x.nom)), h('td', { 'data-titre': tr('admin.owner') }, h('a', { href: `#/admin/users/${x.proprietaire_id}` }, x.proprietaire)),
    h('td', {}, voyant(x)), h('td', { 'data-titre': tr('card.visits_7_days') }, nombre(x.visites, 0)), h('td', { 'data-titre': tr('admin.memory') }, x.memoire === null ? '—' : octets(x.memoire)));
  const blocs = [h('h1', {}, tr('ui.administration')), a.alertes.length > 0 && listeAlertes(a.alertes), bandeauAppliquerTout(aAppliquer),
    r && h('div', { class: 'jauges-serveur' }, jaugeServeur(tr('admin.memory'), r.memoire, r.memoire_totale, tr('admin.x_used_out_of_x', octets(r.memoire), octets(r.memoire_totale)), 'orange'), jaugeServeur(tr('admin.processor'), r.cpu, 100, tr('admin.average_over_five_minutes'), 'bleu'), jaugeServeur(tr('admin.disk'), r.disque, r.disque_total, tr('admin.x_used_out_of_x', octets(r.disque), octets(r.disque_total)), 'vert')),
    h('section', { class: 'carte' }, h('div', { class: 'titre-ligne' }, h('h2', {}, `${pluriel(a.liste_sites.length, 'unit.site')}, ${pluriel(a.utilisateurs.total, 'unit.user')}`)),
      listeDeSites('overview', a.liste_sites, [tr('ui.site'), tr('admin.owner'), tr('share.status'), tr('card.visits_7_days'), tr('admin.memory')], ligne))];
  blocs.push(h('h2', {}, tr('admin.spaces_close_to_their_limits')), a.a_surveiller.length
    ? h('ul', { class: 'liste-simple' }, a.a_surveiller.map((x) => h('li', {}, h('a', { href: `#/admin/users/${x.proprietaire_id}` }, x.proprietaire), DEUX_POINTS, x.raisons.join(', '))))
    : h('p', { class: 'doux' }, tr('admin.no_space_is_above_80_percent_of')));
  if (a.a_surveiller.length) blocs.push(h('p', {}, h('a', { href: '#/admin/users?filter=limits' }, tr('admin.see_these_accounts_in_users'))));
  blocs.push(h('h2', {}, tr('admin.recent_activity')), h('div', { class: 'tableau' }, h('table', {}, h('tbody', {},
    a.journal.map((j) => h('tr', {}, h('td', { class: 'doux' }, date(j.le)), h('td', {}, j.acteur || '—'), h('td', {}, libelleAction(j.action)), h('td', {}, j.cible || '')))))),
    h('p', {}, h('a', { href: '#/admin/audit-log' }, tr('admin.view_the_full_log'))));
  return blocs;
}

// ---------- Supervision (livraison 019) ----------
const debit = (o) => (o < 1024 ? tr('ui.x_b', nombre(o, 0)) : octets(o));
const duree = (a, b) => { const m = Math.max(1, Math.round((new Date(b) - new Date(a)) / 60000)); return m < 60 ? tr('ui.x_min', m) : m < 1440 ? tr('ui.x_h_x', Math.floor(m / 60), String(m % 60).padStart(2, '0')) : pluriel(Math.floor(m / 1440), 'unit.day'); };
function listeAlertes(alertes) {
  return h('div', { class: 'bandeau suspension alertes', role: 'alert' }, h('ul', { class: 'liste-simple' }, alertes.map((a) => h('li', {}, h('strong', {}, a.titre), a.detail ? `${DEUX_POINTS}${a.detail}` : '', ' ',
    h('span', { class: 'doux petit' }, a.proprietaire && `${a.proprietaire} · `, tr('monitoring.for_x', duree(a.debut, Date.now()))), a.site_id && ' · ', a.site_id && h('a', { href: `#/site/${a.site_id}/${a.type === 'sauvegarde' ? 'backups' : 'logs'}` }, tr('monitoring.view'))))));
}

// Courbe d'une seule mesure : axe à partir de 0, limite en pointillé, lecture au survol ou au clavier, tableau des valeurs.
function courbe({ titre, points, pas, valeur, format, limite, plancher = 0, periode }) {
  const ns = 'http://www.w3.org/2000/svg'; const L = Math.max(280, Math.min(1080, innerWidth - 80)); const H = L < 600 ? 160 : 190; const g = { x: 66, y: 18, l: L - 72, h: H - 46 }; // à l'échelle de l'écran : textes toujours lisibles
  const n = (tag, attrs, texte) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); if (texte !== undefined) e.textContent = texte; return e; };
  const fin = Math.floor(Date.now() / 1000 / pas) * pas; const debut = fin - (periode === '7d' ? 7 * 86400 : 86400);
  const vus = points.filter((p) => p.t >= debut).map((p) => ({ t: p.t, v: valeur(p) }));
  const derniere = vus[vus.length - 1];
  const tete = h('div', { class: 'courbe-tete' }, h('h3', {}, titre), h('p', { class: 'courbe-valeur', 'aria-live': 'off' }, derniere ? format(derniere.v) : '—'), h('p', { class: 'doux petit' }, derniere ? tr('monitoring.latest_measurement') : ''));
  if (!vus.length) return h('section', { class: 'carte courbe' }, tete, h('p', { class: 'doux' }, tr('monitoring.no_measurements_yet_they_arrive_within_minut')));
  const haut = Math.max(plancher, ...vus.map((p) => p.v)); const avecLimite = limite && limite <= haut * 4; const max = (avecLimite ? Math.max(haut, limite) : haut) * 1.08 || 1;
  const x = (t) => g.x + (g.l * (t - debut)) / (fin - debut); const y = (v) => g.y + g.h * (1 - v / max);
  const svg = n('svg', { viewBox: `0 0 ${L} ${H}`, class: 'courbe-svg', role: 'img', tabindex: 0, 'aria-label': tr('monitoring.x_from_x_to_x', titre, format(Math.min(...vus.map((p) => p.v))), format(haut)) });
  for (const f of [0, 0.5, 1]) { const v = (max / 1.08) * f; svg.append(n('line', { x1: g.x, x2: g.x + g.l, y1: y(v), y2: y(v), class: 'grille' }), n('text', { x: g.x - 8, y: y(v) + 4, 'text-anchor': 'end' }, format(v))); }
  for (let i = 0; i <= (periode === '7d' ? 7 : 4); i++) {
    const t = debut + ((fin - debut) * i) / (periode === '7d' ? 7 : 4); const j = new Date(t * 1000);
    svg.append(n('text', { x: x(t), y: H - 6, 'text-anchor': i === 0 ? 'start' : t === fin ? 'end' : 'middle' }, periode === '7d' ? j.toLocaleDateString(LANGUE.locale, { weekday: 'short', day: 'numeric' }) : j.toLocaleTimeString(LANGUE.locale, { hour: '2-digit', minute: '2-digit' })));
  }
  // Un trou dans les mesures coupe la courbe au lieu de la prolonger.
  const morceaux = []; for (const p of vus) { const m = morceaux[morceaux.length - 1]; if (m && p.t - m[m.length - 1].t <= pas * 2.5) m.push(p); else morceaux.push([p]); }
  for (const m of morceaux) {
    const trace = m.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join('');
    if (m.length === 1) svg.append(n('circle', { cx: x(m[0].t), cy: y(m[0].v), r: 2.5, class: 'point' }));
    else svg.append(n('path', { d: `${trace}L${x(m[m.length - 1].t).toFixed(1)} ${y(0)}L${x(m[0].t).toFixed(1)} ${y(0)}Z`, class: 'aire' }), n('path', { d: trace, class: 'trait' }));
  }
  if (avecLimite) svg.append(n('line', { x1: g.x, x2: g.x + g.l, y1: y(limite), y2: y(limite), class: 'limite-trait' }), n('text', { x: g.x + g.l, y: y(limite) - 5, 'text-anchor': 'end', class: 'limite-texte' }, tr('monitoring.space_limit_x', format(limite))));
  const repere = n('line', { y1: g.y, y2: g.y + g.h, class: 'repere' }); const pt = n('circle', { r: 4, class: 'point survol' }); repere.style.display = 'none'; pt.style.display = 'none'; svg.append(repere, pt);
  let ici = vus.length - 1;
  const montrer = (i) => {
    ici = Math.max(0, Math.min(vus.length - 1, i)); const p = vus[ici];
    repere.setAttribute('x1', x(p.t)); repere.setAttribute('x2', x(p.t)); pt.setAttribute('cx', x(p.t)); pt.setAttribute('cy', y(p.v)); repere.style.display = ''; pt.style.display = '';
    tete.children[1].textContent = format(p.v); tete.children[2].textContent = new Date(p.t * 1000).toLocaleString(LANGUE.locale, { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const cacher = () => { repere.style.display = 'none'; pt.style.display = 'none'; ici = vus.length - 1; tete.children[1].textContent = format(derniere.v); tete.children[2].textContent = tr('monitoring.latest_measurement'); };
  svg.addEventListener('pointermove', (ev) => { const b = svg.getBoundingClientRect(); const t = debut + (((ev.clientX - b.left) * (L / b.width) - g.x) / g.l) * (fin - debut); let i = 0; vus.forEach((p, k) => { if (Math.abs(p.t - t) < Math.abs(vus[i].t - t)) i = k; }); montrer(i); });
  svg.addEventListener('pointerleave', cacher); svg.addEventListener('blur', cacher);
  svg.addEventListener('keydown', (ev) => { if (ev.key === 'ArrowLeft') { ev.preventDefault(); montrer(ici - 1); } if (ev.key === 'ArrowRight') { ev.preventDefault(); montrer(ici + 1); } });
  const tableau = h('details', { class: 'courbe-tableau', ontoggle: () => {
    if (!tableau.open || tableau.children.length > 1) return;
    tableau.append(h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, tr('monitoring.time')), h('th', { scope: 'col' }, titre))), h('tbody', {}, [...vus].reverse().map((p) => h('tr', {}, h('td', {}, new Date(p.t * 1000).toLocaleString(LANGUE.locale)), h('td', {}, format(p.v))))))));
  } }, h('summary', {}, tr('monitoring.values_x', titre.toLowerCase())));
  return h('section', { class: 'carte courbe' }, tete, svg, tableau);
}
let periodeCourbes = '24h';
const choixPeriode = () => h('div', { class: 'choix-periode', role: 'group', 'aria-label': tr('ui.period') }, [['24h', tr('ui.24_hours')], ['7d', tr('ui.7_days')]].map(([v, l]) =>
  h('button', { type: 'button', 'aria-pressed': String(periodeCourbes === v), class: periodeCourbes === v ? 'actif' : '', onclick: () => { periodeCourbes = v; routeur(); } }, l)));
const enProcesseur = (v) => `${nombre(v, v < 10 ? 1 : 0)}${POUR_CENT}`;

async function ongletActivite(d) {
  const a = await api('GET', `/api/sites/${d.site.id}/activity?period=${periodeCourbes}`);
  const commun = { points: a.points, pas: a.pas, periode: periodeCourbes };
  const enCours = a.alertes.filter((x) => !x.fin); const passees = a.alertes.filter((x) => x.fin);
  return h('div', { class: 'pile' }, enCours.length > 0 && listeAlertes(enCours),
    h('div', { class: 'titre-ligne' }, h('h2', { class: 'sans-marge' }, tr('ui.activity')), choixPeriode()),
    courbe({ ...commun, titre: tr('monitoring.memory'), valeur: (p) => p.memoire, format: octets, limite: a.limites.memoire_mo * 1048576 }),
    courbe({ ...commun, titre: tr('monitoring.cpu'), valeur: (p) => p.cpu, format: enProcesseur, limite: a.limites.processeur * 100, plancher: 1 }),
    courbe({ ...commun, titre: tr('monitoring.traffic'), valeur: (p) => p.trafic, format: debit }),
    h('p', { class: 'doux petit' }, tr('monitoring.100_percent_cpu_one_full_core_traffic', periodeCourbes === '7d' ? tr('monitoring.hour') : tr('monitoring.5_minute_period'))),
    passees.length > 0 && h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('monitoring.recent_problems')), h('ul', { class: 'liste-simple' }, passees.map((x) => h('li', {}, tr('monitoring.x_on_x_for_x', x.titre, date(x.debut), duree(x.debut, x.fin)))))));
}

// Mini-courbe d'une ligne de tableau : 24 heures, une demi-heure par point. « plancher » : en dessous, l'échelle ne grossit plus,
// sinon un site presque inactif paraîtrait agité.
function miniCourbe(titre, points, format, plancher, barres) {
  const ns = 'http://www.w3.org/2000/svg'; const L = 96; const H = 26; const pas = L / points.length; const vus = points.filter((v) => v !== null);
  const haut = Math.max(plancher, ...vus); const y = (v) => H - 1 - (v / haut) * (H - 3);
  const n = (tag, attrs) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  const texte = tr('monitoring.x_over_24_h_highest_x', titre, format(Math.max(0, ...vus)));
  const svg = n('svg', { viewBox: `0 0 ${L} ${H}`, width: L, height: H, class: `mini-courbe${barres ? ' en-barres' : ''}`, role: 'img', 'aria-label': texte });
  const bulle = n('title', {}); bulle.textContent = texte; svg.append(bulle, n('line', { x1: 0, x2: L, y1: H - 0.5, y2: H - 0.5, class: 'mini-base' }));
  if (barres) { points.forEach((v, i) => { if (v) svg.append(n('rect', { x: i * pas + 0.25, width: pas - 0.5, y: Math.min(y(v), H - 2.5), height: Math.max(1.5, H - 1 - y(v)) })); }); return svg; }
  let trace = ''; points.forEach((v, i) => { if (v !== null) trace += `${i && points[i - 1] !== null && trace ? 'L' : 'M'}${(i * pas + pas / 2).toFixed(1)} ${y(v).toFixed(1)}${points[i + 1] == null && points[i - 1] == null ? 'h.1' : ''}`; });
  svg.append(n('path', { d: trace })); return svg;
}
async function pageSupervision() {
  const a = await api('GET', `/api/admin/monitoring?period=${periodeCourbes}`);
  const part = (u, t) => tr('monitoring.x_of_x', octets(u), octets(t)); const r = a.runtime; const recent = r && Date.now() - new Date(r.le).getTime() < 900000;
  const jauge = (titre, u, t, texte) => h('div', { class: 'tuile' }, h('p', { class: 'tuile-titre' }, titre), h('p', { class: 'tuile-valeur' }, `${nombre((100 * u) / t, 0)}${POUR_CENT}`), jaugeUsage(u, t), h('p', { class: 'doux petit' }, texte ?? part(u, t)));
  const commun = { points: a.points, pas: a.pas, periode: periodeCourbes };
  return [h('h1', {}, tr('ui.monitoring')),
    a.mail.erreur && h('div', { class: 'bandeau suspension', role: 'alert' }, h('p', {}, h('strong', {}, tr('monitoring.alerts_are_not_being_sent_by_email')), a.mail.erreur, '. ', etat.moi.role === 'super_admin' && h('a', { href: '#/admin/settings' }, tr('monitoring.view_settings')))),
    a.protection === false && h('div', { class: 'bandeau info' }, h('p', {}, h('strong', {}, tr('protection.not_active')), ' ', tr('protection.traefik_must_be_set_up_once'))),
    ...['hostrae', 'sites'].map((x) => a.adresses[x] && h('div', { class: 'bandeau suspension', role: 'alert' }, h('p', {}, h('strong', {}, x === 'sites' ? tr('protection.sites_dont_see_real_visitors') : tr('protection.hostrae_doesnt_see_real_visitors')), ' ',
      a.adresses[x].type === 'cloudflare' ? tr('protection.address_received_x_belongs_to_cloudflare', a.adresses[x].adresse) : tr('protection.address_received_x_is_your_proxy', a.adresses[x].adresse)))),
    a.en_cours.length ? listeAlertes(a.en_cours) : h('p', { class: 'tout-va-bien' }, h('span', { 'aria-hidden': 'true' }, '✓ '), tr('monitoring.no_current_problems')),
    h('div', { class: 'tuiles' },
      h('div', { class: 'tuile' }, h('p', { class: 'tuile-titre' }, tr('monitoring.runtime_agent')), h('p', { class: 'tuile-valeur' }, a.agent.present ? tr('monitoring.connected') : tr('monitoring.missing')), h('p', { class: 'doux petit' }, tr('monitoring.last_contact_x', date(a.agent.contact)))),
      recent && jauge(tr('monitoring.runtime_memory'), r.memoire, r.memoire_totale), recent && jauge(tr('monitoring.runtime_cpu'), r.cpu, 100, tr('monitoring.all_cores_combined')), r && jauge(tr('monitoring.runtime_disk'), r.disque, r.disque_total), jauge(tr('monitoring.core_disk'), a.core.disque, a.core.disque_total)),
    h('div', { class: 'titre-ligne separe-section' }, h('h2', { class: 'sans-marge' }, 'Runtime'), choixPeriode()),
    h('div', { class: 'pile' }, courbe({ ...commun, titre: tr('monitoring.memory'), valeur: (p) => p.memoire, format: octets }), courbe({ ...commun, titre: tr('monitoring.cpu'), valeur: (p) => p.cpu, format: enProcesseur, plancher: 1 })),
    h('h2', {}, tr('monitoring.all_sites')), h('p', { class: 'doux' }, tr('monitoring.a_dash_means_not_running')), listeDeSites('monitoring', a.sites, [tr('ui.site'), tr('admin.owner'), tr('share.status'), tr('monitoring.memory'), tr('monitoring.cpu'), tr('monitoring.traffic_over_24_h')],
      (x) => h('tr', {}, h('th', { scope: 'row' }, h('a', { href: `#/site/${x.id}/activity` }, x.nom)), h('td', {}, h('a', { href: `#/admin/users/${x.proprietaire_id}` }, x.proprietaire)), h('td', {}, voyant(x)), [[tr('monitoring.memory'), x.memoire, octets], [tr('monitoring.cpu'), x.cpu, enProcesseur, 'cpu', 10], [tr('monitoring.traffic'), x.trafic, debit, 'trafic', 102400]].map(([t, v, f, serie, plancher]) => h('td', { class: 'nowrap', 'data-titre': t },
        h('span', { class: 'mesure' }, h('span', { class: serie ? 'mesure-valeur' : '' }, v === null ? '—' : f(v)), serie && x.serie && miniCourbe(t, x.serie[serie], f, plancher, serie === 'trafic'))))), 'avec-mesures'),
    a.refus.length > 0 && h('h2', {}, tr('protection.refused_requests_24_h')), a.refus.length > 0 && h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('ui.site'), tr('admin.owner'), tr('protection.refused'), tr('protection.main_address'), tr('protection.last_one')].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, a.refus.map((x) => h('tr', {}, h('td', {}, h('a', { href: `#/site/${x.id}/settings` }, x.nom)), h('td', {}, x.proprietaire), h('td', { class: 'nowrap' }, nombre(x.nombre, 0)), h('td', {}, x.adresse || '—'), h('td', { class: 'nowrap' }, date(x.dernier))))))),
    a.passees.length > 0 && h('h2', {}, tr('monitoring.resolved_problems')), a.passees.length > 0 && h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('monitoring.problem'), tr('admin.owner'), tr('monitoring.start'), tr('monitoring.duration')].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, a.passees.map((x) => h('tr', {}, h('td', {}, x.titre), h('td', {}, x.proprietaire || '—'), h('td', { class: 'nowrap' }, date(x.debut)), h('td', { class: 'nowrap' }, duree(x.debut, x.fin))))))),
    h('details', { class: 'carte declencheurs' }, h('summary', {}, tr('monitoring.what_triggers_an_alert')), h('p', {}, tr('monitoring.how_alerts_reach_you')),
      h('ul', {}, [tr('monitoring.trigger_site_stopped'), tr('monitoring.trigger_site_silent'), tr('monitoring.trigger_backup'), tr('monitoring.trigger_space_full'), tr('monitoring.trigger_too_many_requests'), tr('monitoring.trigger_agent'), tr('monitoring.trigger_machine_disk'), tr('monitoring.trigger_memory')].map((t) => h('li', {}, t))),
      h('p', { class: 'doux' }, tr('monitoring.no_alert_when_stopped_on_purpose')))];
}

// Envoi d'e-mails : compte SMTP du super administrateur. Le mot de passe n'est jamais relu.
function blocMail(m) {
  const mdp = h('input', { type: 'password', name: 'mot_de_passe', autocomplete: 'new-password', maxlength: 300, placeholder: m.mot_de_passe_defini ? tr('mail.saved_leave_empty_to_keep_it') : '' });
  const test = h('button', { type: 'button', disabled: !m.actif, onclick: async () => {
    test.disabled = true; test.textContent = tr('folders.uploading');
    try { const r = await api('POST', '/api/admin/mail/test'); notifier(tr('mail.test_message_sent_to_x', r.a)); } catch (e) { notifier(e.message, true); }
    routeur();
  } }, tr('mail.send_a_test'));
  return h('section', { class: 'carte' }, h('div', { class: 'titre-ligne' }, h('h2', { class: 'sans-marge' }, tr('mail.email_sending')), h('span', { class: 'pastille' }, m.actif ? tr('mail.on') : tr('mail.off'))),
    h('p', { class: 'doux' }, tr('mail.to_send_alerts_hostrae_uses_an_existing')),
    m.erreur && h('p', { class: 'erreur' }, tr('mail.last_attempt_x', m.erreur)),
    formulaire([h('div', { class: 'ligne' }, champ(tr('mail.outgoing_server'), { name: 'hote', value: m.hote, placeholder: tr('mail.server_example'), spellcheck: 'false', autocapitalize: 'none' }),
      h('label', {}, tr('database.port'), h('select', { name: 'port' }, [[587, '587 (STARTTLS)'], [465, '465 (TLS)'], [2525, '2525 (STARTTLS)']].map(([v, l]) => h('option', { value: v, selected: v === m.port }, l))))),
      h('div', { class: 'ligne' }, champ(tr('mail.username'), { name: 'utilisateur', value: m.utilisateur, spellcheck: 'false', autocapitalize: 'none', autocomplete: 'off' }), h('label', {}, tr('auth.password'), mdp)),
      champ(tr('mail.sender_address'), { name: 'expediteur', type: 'email', value: m.expediteur, placeholder: tr('mail.hostrae_example_com') }),
      h('label', { class: 'case' }, h('input', { type: 'checkbox', name: 'actif', checked: m.actif || !m.hote }), h('span', {}, tr('mail.send_alerts_by_email')))], tr('auth.save'), async (f) => {
      if (!f.get('mot_de_passe') && f.get('utilisateur').trim() && (!m.mot_de_passe_defini || f.get('hote').trim() !== m.hote || f.get('utilisateur').trim() !== m.utilisateur)) { mdp.focus(); throw new Error(tr('mail.enter_the_password_it_is_asked_for')); }
      await api('PUT', '/api/admin/mail', { actif: f.get('actif') === 'on', hote: f.get('hote').trim(), port: Number(f.get('port')), utilisateur: f.get('utilisateur').trim(), expediteur: f.get('expediteur').trim(), ...(f.get('mot_de_passe') ? { mot_de_passe: f.get('mot_de_passe') } : {}) });
      notifier(tr('mail.settings_saved_send_a_test_message')); routeur();
    }), h('div', { class: 'actions separe-carte' }, test));
}

// Utilisateurs et leur espace réunis (un compte = un espace) : filtres rapides, recherche, tri par colonne.
async function pageUtilisateurs() {
  const { utilisateurs } = await api('GET', '/api/admin/users');
  const proche = (u) => u.espace && ((u.espace.sites_max && u.espace.usage.sites >= u.espace.sites_max) || (u.espace.disque_go && u.espace.usage.disque_octets >= 0.8 * u.espace.usage.disque_limite_octets));
  const FILTRES = [
    ['all', tr('admin.all'), () => true],
    ['admins', tr('admin.administrators'), (u) => ['super_admin', 'admin'].includes(u.role)],
    ['users', tr('ui.users'), (u) => u.role === 'utilisateur'],
    ['collaborators', tr('share.collaborators'), (u) => u.role === 'collaborateur'],
    ['suspended', tr('admin.suspended_or_disabled'), (u) => !u.actif || (u.espace && u.espace.statut !== 'actif')],
    ['limits', tr('admin.close_to_limits'), proche]
  ];
  const TRIS = {
    nom: (u) => u.nom.toLowerCase(), role: (u) => ['super_admin', 'admin', 'utilisateur', 'collaborateur'].indexOf(u.role),
    etat: (u) => (u.actif ? 0 : 1) + (u.espace && u.espace.statut !== 'actif' ? 2 : 0),
    sites: (u) => (!u.espace ? -1 : u.espace.sites_max ? u.espace.usage.sites / u.espace.sites_max : 0),
    disque: (u) => (!u.espace ? -1 : u.espace.disque_go ? u.espace.usage.disque_octets / u.espace.usage.disque_limite_octets : 0),
    connexion: (u) => (u.derniere_connexion ? new Date(u.derniere_connexion).getTime() : 0)
  };
  const COLONNES = [['nom', tr('files.name')], ['role', tr('invitations.role')], ['etat', tr('share.status')], ['sites', tr('share.sites')], ['disque', tr('admin.disk')], ['connexion', tr('admin.last_sign_in')], [null, '']];
  const demande = new URLSearchParams(location.hash.split('?')[1] || '').get('filter');
  const v = { filtre: FILTRES.some(([c]) => c === demande) ? demande : 'all', tri: 'nom', sens: 1, q: '' };
  const puces = h('div', { class: 'puces', role: 'group', 'aria-label': tr('admin.filter') });
  const tete = h('tr'); const corps = h('tbody'); const compte = h('p', { class: 'doux petit', 'aria-live': 'polite' });
  const recherche = h('input', { type: 'search', placeholder: tr('admin.search_for_a_name_or_email'), 'aria-label': tr('admin.search_for_a_user'), oninput: () => { v.q = recherche.value.trim().toLowerCase(); remplir(); } });
  function etatCompte(u) {
    if (!u.actif) return h('span', { class: 'pastille eteinte' }, tr('mail.off'));
    if (u.espace && u.espace.statut !== 'actif') return h('span', { class: 'pastille eteinte' }, tr('suspension.space_suspended'));
    return h('span', { class: 'pastille' }, tr('ui.active'));
  }
  function remplir() {
    puces.replaceChildren(...FILTRES.map(([c, l, f]) => h('button', { type: 'button', class: `puce${v.filtre === c ? ' active' : ''}`, 'aria-pressed': String(v.filtre === c),
      onclick: () => { v.filtre = c; remplir(); } }, l, h('span', { class: 'nombre' }, String(utilisateurs.filter(f).length)))));
    tete.replaceChildren(...COLONNES.map(([c, t]) => h('th', { scope: 'col', 'aria-sort': c && c === v.tri ? (v.sens > 0 ? 'ascending' : 'descending') : false },
      c ? h('button', { type: 'button', class: 'tri', onclick: () => { v.sens = v.tri === c ? -v.sens : 1; v.tri = c; remplir(); } }, t, c === v.tri ? (v.sens > 0 ? ' ▲' : ' ▼') : '') : t)));
    const garde = FILTRES.find(([c]) => c === v.filtre)[2];
    const liste = utilisateurs.filter((u) => garde(u) && (!v.q || `${u.nom} ${u.email}`.toLowerCase().includes(v.q)))
      .sort((a, b) => { const x = TRIS[v.tri](a); const y = TRIS[v.tri](b); return (x < y ? -1 : x > y ? 1 : 0) * v.sens; });
    compte.textContent = tr('admin.x_account_x_shown', liste.length, liste.length > 1 ? 's' : '', liste.length > 1 ? 's' : '');
    corps.replaceChildren(...(liste.length ? liste.map((u) => {
      const e = u.espace;
      return h('tr', {},
        h('td', {}, h('a', { href: `#/admin/users/${u.id}` }, u.nom), u.id === etat.moi.id && h('span', { class: 'doux' }, tr('admin.you')), h('br'), h('span', { class: 'doux petit' }, u.email)),
        h('td', {}, ROLES[u.role]), h('td', {}, etatCompte(u)),
        h('td', { class: 'cellule-usage' }, e ? [h('span', {}, `${e.usage.sites} / ${e.sites_max || '∞'}`), e.sites_max ? jaugeUsage(e.usage.sites, e.sites_max) : null] : h('span', { class: 'doux' }, '—')),
        h('td', { class: 'cellule-usage' }, e ? [e.usage.disque_niveau === 'plein' && h('span', { class: 'pastille suspendue' }, tr('admin.full')), h('span', {}, `${octets(e.usage.disque_octets)} / ${e.disque_go ? tr('ui.x_gb', e.disque_go) : '∞'}`), e.disque_go ? jaugeUsage(e.usage.disque_octets, e.usage.disque_limite_octets) : null] : h('span', { class: 'doux' }, '—')),
        h('td', { class: 'doux' }, u.derniere_connexion ? date(u.derniere_connexion) : tr('admin.never')),
        h('td', {}, h('a', { class: 'bouton', href: `#/admin/users/${u.id}` }, tr('share.manage'))));
    }) : [h('tr', {}, h('td', { colspan: COLONNES.length, class: 'doux' }, tr('admin.no_matching_accounts')))]));
  }
  remplir();
  return [h('div', { class: 'titre-ligne' }, h('h1', {}, tr('ui.users')), h('a', { class: 'bouton principal', href: '#/admin/invitations' }, tr('admin.invite_someone'))),
    h('p', { class: 'doux' }, tr('admin.each_user_and_administrator_has_a_space')),
    puces, h('div', { class: 'barre-filtres' }, recherche), compte,
    h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, tete), corps))];
}

// Les 4 limites d'un espace, chacune dans son champ avec son unité.
const LIMITES = [
  { cle: 'memoire_mo', libelle: tr('monitoring.memory'), unite: tr('ui.mb'), min: 64, max: 2048, pas: 64, aide: tr('ui.shared_by_all_the_sites_in_the'), zero: tr('ui.all_of_the_servers_memory_minus_a') },
  { cle: 'processeur', libelle: tr('monitoring.cpu'), unite: tr('ui.core'), min: 0.1, max: 2, pas: 0.1, aide: tr('ui.shared_by_all_sites_0_5_half'), zero: tr('ui.all_of_the_servers_cores') },
  { cle: 'disque_go', libelle: tr('admin.disk'), unite: tr('ui.gb'), min: 1, max: 20, pas: 1, aide: tr('ui.files_volumes_databases_and_built_images_of'), zero: tr('ui.no_limit_until_only_1_gb_is') },
  { cle: 'sites_max', libelle: tr('share.sites'), unite: 'sites', min: 1, max: 20, pas: 1, aide: tr('ui.maximum_number_of_sites'), zero: tr('ui.unlimited_number_of_sites') }
];
function formulaireLimites(valeurs, usageDe, enregistrer, libelleBouton) {
  const chef = etat.moi.role === 'super_admin'; // lui seul peut mettre 0
  const zeroPermis = (l) => chef || Number(valeurs[l.cle]) === 0;
  const lignes = LIMITES.map((l) => {
    const input = h('input', { type: 'number', name: l.cle, id: `lim-${l.cle}`, min: zeroPermis(l) ? 0 : l.min, max: l.max, step: l.pas === 64 ? 1 : l.pas, value: valeurs[l.cle], required: true, inputmode: 'decimal', 'aria-describedby': `aide-${l.cle}` });
    const u = usageDe && usageDe(l.cle);
    return h('div', { class: 'limite' },
      h('label', { for: `lim-${l.cle}` }, l.libelle),
      h('div', { class: 'champ-unite' }, input, h('span', { class: 'unite' }, l.unite)),
      h('p', { class: 'doux petit', id: `aide-${l.cle}` }, tr('admin.x_between_x_and_x', l.aide, nombre(l.min), nombre(l.max)), zeroPermis(l) && h('span', { class: 'zero' }, `0 = ${l.zero}.`)),
      u && h('div', { class: 'usage' }, u.limite ? jaugeUsage(u.valeur, u.limite) : null, h('p', { class: 'petit' }, u.texte)));
  });
  return formulaire(h('div', { class: 'grille-limites' }, lignes), libelleBouton, async (d, msg) => {
    const corps = {};
    for (const l of LIMITES) {
      const v = Number(String(d.get(l.cle)).replace(',', '.'));
      if (!Number.isFinite(v) || (v < l.min && !(v === 0 && zeroPermis(l))) || v > l.max) throw new Error(tr('admin.x_between_x_and_x_x_x', l.libelle, nombre(l.min), nombre(l.max), l.unite, zeroPermis(l) ? tr('admin.or_0') : ''));
      if (v !== Number(valeurs[l.cle])) corps[l.cle] = v;
    }
    if (!Object.keys(corps).length) { msg.className = 'doux'; msg.textContent = tr('admin.no_changes'); return; }
    await enregistrer(corps);
    Object.assign(valeurs, corps);
    msg.className = 'succes'; msg.textContent = tr('admin.limits_saved');
  });
}

async function pageUtilisateurAdmin(id) {
  const f = await api('GET', `/api/admin/users/${id}`);
  const u = f.utilisateur; const e = f.espace;
  const soi = u.id === etat.moi.id; const protege = u.role === 'super_admin' && !soi;
  const recharger = () => routeur();
  const essayer = async (fn) => { try { await fn(); } catch (x) { notifier(x.message, true); } };

  const zoneLien = h('div');
  const compte = h('section', { class: 'carte' }, h('h2', {}, tr('admin.account')),
    h('dl', { class: 'infos' },
      h('dt', {}, tr('auth.email')), h('dd', {}, u.email),
      h('dt', {}, tr('invitations.role')), h('dd', {}, u.role === 'super_admin' || soi ? ROLES[u.role]
        : h('select', { 'aria-label': tr('invitations.role'), onchange: (ev) => essayer(async () => { await api('PATCH', `/api/users/${u.id}`, { role: ev.target.value }); notifier(tr('admin.role_changed')); recharger(); }) },
          ['admin', 'utilisateur', 'collaborateur'].map((r) => h('option', { value: r, selected: r === u.role }, ROLES[r])))),
      h('dt', {}, tr('share.status')), h('dd', {}, h('span', { class: `pastille${u.actif ? '' : ' eteinte'}` }, u.actif ? tr('ui.active') : tr('admin.disabled'))),
      h('dt', {}, tr('admin.account_created_on')), h('dd', {}, date(u.cree_le)),
      h('dt', {}, tr('admin.last_sign_in')), h('dd', {}, u.derniere_connexion ? date(u.derniere_connexion) : tr('admin.never')),
      h('dt', {}, tr('admin.open_sessions')), h('dd', {}, String(f.sessions_actives))),
    !protege && h('div', { class: 'actions' },
      !soi && h('button', { type: 'button', onclick: () => essayer(async () => {
        if (u.actif && !(await confirmer(tr('admin.disable_this_account'), tr('admin.x_will_no_longer_be_able_to', u.nom), tr('admin.disable')))) return;
        await api('PATCH', `/api/users/${u.id}`, { actif: !u.actif }); recharger(); }) }, u.actif ? tr('admin.disable_the_account') : tr('admin.enable_the_account')),
      !soi && f.sessions_actives > 0 && h('button', { type: 'button', onclick: () => essayer(async () => { await api('POST', `/api/users/${u.id}/sign-out`); notifier(tr('admin.sessions_closed')); recharger(); }) }, tr('admin.close_their_sessions')),
      h('button', { type: 'button', onclick: () => essayer(async () => {
        const r = await api('POST', `/api/admin/users/${u.id}/password-reset`);
        const copier = h('button', { type: 'button', onclick: async () => { await navigator.clipboard.writeText(r.lien); copier.textContent = tr('git.copied'); } }, tr('invitations.copy_the_link'));
        zoneLien.replaceChildren(h('div', { class: 'encadre' }, h('p', {}, tr('admin.password_reset_link_valid_until_x_and', date(r.expire_le), u.nom)),
          h('p', { class: 'lien' }, r.lien), copier));
      }) }, tr('admin.new_password_link')),
      !soi && h('button', { type: 'button', class: 'danger', onclick: () => essayer(async () => {
        const nb = f.sites.length;
        if (!(await confirmer(tr('admin.permanently_delete_this_account'), tr('admin.the_account_of_x_x_will_be', u.nom, u.email, e ? tr('admin.along_with_their_space_and_x', nb ? tr('admin.their_x_site_x', nb, nb > 1 ? 's' : '') : tr('admin.their_sites')) : ''), tr('admin.delete_the_account')))) return;
        await api('DELETE', `/api/users/${u.id}`); location.hash = '#/admin/users'; }) }, tr('admin.delete_the_account'))),
    protege && h('p', { class: 'doux' }, tr('admin.only_the_super_administrator_can_change_thei')),
    zoneLien);

  let espace;
  if (e) {
    const us = e.usage;
    const usageDe = (cle) => cle === 'disque_go' ? { valeur: us.disque_octets, limite: us.disque_limite_octets, texte: e.disque_go ? tr('admin.x_used_of_x_gb_x_percent', octets(us.disque_octets), e.disque_go, pourcentReel(us.disque_octets, us.disque_limite_octets)) : tr('space.x_used_no_limit', octets(us.disque_octets)) }
      : cle === 'sites_max' ? { valeur: us.sites, limite: e.sites_max, texte: `${pluriel(us.sites, 'unit.site')}${e.sites_max ? tr('files.of_x', e.sites_max) : tr('admin.no_limit')}` } : null;
    espace = h('section', { class: 'carte' },
      h('div', { class: 'titre-ligne' }, h('h2', {}, tr('ui.space')), h('span', { class: `pastille${e.statut === 'actif' ? '' : ' eteinte'}` }, STATUTS[e.statut] || e.statut)),
      h('p', {}, h('a', { href: `#/space/${e.id}` }, tr('admin.open_the_space'))),
      h('h3', {}, tr('admin.limits')),
      formulaireLimites({ memoire_mo: e.memoire_mo, processeur: e.processeur, disque_go: e.disque_go, sites_max: e.sites_max }, usageDe,
        (corps) => api('PATCH', `/api/spaces/${e.id}`, corps), tr('admin.save_the_limits')),
      detailDisque({ octets: us.disque_octets, limite_octets: us.disque_limite_octets, sites: us.disque_sites }),
      e.suspension.active ? h('div', { class: 'separe' }, bandeauSuspension(e.suspension, 'espace', e.id, recharger))
        : e.suspension.peut_suspendre ? h('div', { class: 'actions separe' }, h('button', { type: 'button', class: 'danger', onclick: () => essayer(async () => {
          if (await suspendre('espace', e.id, tr('admin.x_s_space', u.nom))) recharger(); }) }, tr('admin.suspend_the_space')))
        : h('p', { class: 'doux separe' }, tr('admin.only_the_super_administrator_can_suspend_the')));
  } else {
    espace = h('section', { class: 'carte' }, h('h2', {}, tr('ui.space')), h('p', { class: 'doux' }, u.role === 'collaborateur'
      ? tr('admin.a_collaborator_doesnt_have_their_own_space') : tr('admin.no_space_yet_it_will_be_created')));
  }

  const sites = e && h('section', {}, h('h2', {}, tr('share.sites')), f.sites.length
    ? h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('ui.site'), tr('share.status'), tr('site.source'), tr('admin.online_version'), tr('site.environment'), tr('admin.suspension')].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, f.sites.map((s) => h('tr', { class: s.suspension.active ? 'ligne-suspendue' : '' },
        h('td', {}, h('a', { href: `#/site/${s.id}` }, s.nom), h('br'), h('span', { class: 'doux petit' }, `${s.nom}.${f.domaine}`)),
        h('td', {}, h('span', { class: 'pastille' }, STATUTS_SITE[s.statut] || s.statut)),
        h('td', {}, { fichiers: tr('site.my_files'), git: 'GitHub', image: tr('admin.docker_image') }[s.source] || s.source || '—'),
        h('td', {}, s.version || '—'), h('td', {}, s.environnement || '—'),
        h('td', {}, s.suspension.active
          ? [h('span', { class: 'pastille suspendue', title: texteSuspension(s.suspension, 'site') }, tr('ui.suspended')), ' ',
            s.suspension.peut_lever ? h('button', { type: 'button', onclick: () => essayer(async () => { await lever('site', s.id); recharger(); }) }, tr('admin.lift')) : h('span', { class: 'doux petit' }, s.suspension.par_role === 'super_admin' ? tr('admin.by_the_super_administrator') : '')]
          : s.suspension.peut_suspendre ? h('button', { type: 'button', class: 'danger', onclick: () => essayer(async () => { if (await suspendre('site', s.id, `${s.nom}.${f.domaine}`)) recharger(); }) }, tr('site.suspend')) : '—'))))))
    : h('p', { class: 'doux' }, tr('space.no_sites')));
  const collab = h('section', {}, h('h2', {}, tr('admin.collaborations')), f.collaborations.length
    ? h('ul', { class: 'liste-simple' }, f.collaborations.map((c) => h('li', {}, h('a', { href: `#/site/${c.id}` }, `${c.nom}.${f.domaine}`), ' · ', h('a', { href: `#/admin/users/${c.proprietaire_id}` }, c.proprietaire))))
    : h('p', { class: 'doux' }, tr('admin.doesnt_collaborate_on_any_other_space')));

  document.title = tr('admin.x_administration_hostrae', u.nom);
  return [h('p', { class: 'fil' }, h('a', { href: '#/admin/users' }, tr('ui.users')), ' › ', u.nom),
    h('div', { class: 'titre-ligne' }, h('h1', {}, u.nom), h('span', { class: 'pastille' }, ROLES[u.role])),
    h('div', { class: 'deux-colonnes' }, compte, espace), sites, collab];
}

// Réglages de l'installation (livraison 026), super administrateur : chaque carte s'enregistre à part.
function blocInstallation(i) {
  const envoyer = (corps, texte) => async () => { await api('PATCH', '/api/admin/installation', corps()); notifier(texte ?? tr('admin.settings_saved')); routeur({ partiel: false }); };
  const zones = [...new Set([i.fuseau, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])].sort();
  const choix = (id, libelle, options, valeur) => h('label', { for: id }, libelle, h('select', { id }, options.map(([v, l]) => h('option', { value: v, selected: v === valeur }, l))));
  const entier = (id, libelle, unite, valeur, min, max, aide) => h('div', { class: 'limite' }, h('label', { for: id }, libelle),
    h('div', { class: 'champ-unite' }, h('input', { type: 'number', id, min, max, step: 1, value: valeur, required: true }), h('span', { class: 'unite' }, unite)), h('p', { class: 'doux petit' }, aide));
  const v = (id) => document.getElementById(id).value.trim();
  const cf = h('input', { type: 'checkbox', checked: i.cloudflare.actif, onchange: () => { champsCf.hidden = !cf.checked; for (const x of champsCf.querySelectorAll('input')) x.disabled = !cf.checked; } });
  const champsCf = h('div', { class: 'ligne', hidden: !i.cloudflare.actif },
    champ(tr('settings.zone_id'), { id: 'cf-zone', value: i.cloudflare.zone, required: true, disabled: !i.cloudflare.actif, maxlength: 64, spellcheck: 'false', autocapitalize: 'none', autocomplete: 'off' }),
    champ(tr('settings.token'), { id: 'cf-jeton', type: 'password', disabled: !i.cloudflare.actif, required: !i.cloudflare.jeton_defini, maxlength: 200, autocomplete: 'new-password', placeholder: i.cloudflare.jeton_defini ? tr('mail.saved_leave_empty_to_keep_it') : '' }));
  const dockerfile = h('input', { type: 'checkbox', checked: i.agent?.dockerfile });
  return [
    h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('settings.installation')),
      h('dl', { class: 'infos' }, h('dt', {}, tr('settings.sites_domain')), h('dd', {}, i.domaine), h('dt', {}, tr('settings.hostrae_address')), h('dd', {}, i.adresse)),
      h('p', { class: 'doux petit' }, tr('settings.changed_in_env_see_the_documentation')),
      formulaire([h('div', { class: 'ligne' }, choix('inst-fuseau', tr('settings.time_zone'), zones.map((z) => [z, z.replace(/_/g, ' ')]), i.fuseau),
        choix('inst-langue', tr('settings.default_language'), LANGUE.langues.map((l) => [l.code, l.nom]), i.langue)),
      h('div', { class: 'grille-limites' }, entier('inst-envoi', tr('settings.largest_upload'), tr('ui.mb'), i.envoi_max_mo, 10, 2000, tr('settings.per_file_or_archive_cloudflare_stops_at_100')),
        entier('inst-versions', tr('settings.versions_kept'), tr('settings.versions_unit'), i.versions, 1, 50, tr('settings.per_site_besides_the_online_one')))],
      tr('auth.save'), envoyer(() => ({ fuseau: v('inst-fuseau'), langue: v('inst-langue'), envoi_max_mo: Number(v('inst-envoi')), versions: Number(v('inst-versions')) })))),
    h('section', { class: 'carte' }, h('div', { class: 'titre-ligne' }, h('h2', { class: 'sans-marge' }, 'Cloudflare'), h('span', { class: 'pastille' }, i.cloudflare.actif ? tr('settings.on') : tr('settings.off'))),
      h('p', { class: 'doux' }, tr('settings.optional_refuses_a_site_name_already_used')),
      formulaire([h('label', { class: 'case' }, cf, h('span', {}, tr('settings.check_names_with_cloudflare'))), champsCf, h('p', { class: 'doux petit' }, tr('settings.where_to_find_zone_and_token'), ' ', h('a', { href: 'https://dash.cloudflare.com/profile/api-tokens', target: '_blank', rel: 'noopener' }, tr('settings.open_cloudflare_tokens'))), h('p', { class: 'doux petit' }, tr('settings.token_with_read_access_checked_before_saving'))], tr('auth.save'),
        envoyer(() => ({ cloudflare: cf.checked ? { actif: true, zone: v('cf-zone'), ...(v('cf-jeton') ? { jeton: v('cf-jeton') } : {}) } : { actif: false } })))),
    carteDomaines(i, envoyer),
    h('section', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('settings.running_the_sites')),
      i.agent ? formulaire([h('label', { class: 'case' }, dockerfile, h('span', {}, tr('settings.allow_building_from_a_dockerfile'))), h('p', { class: 'doux petit' }, tr('settings.the_build_runs_inside_gvisor')),
        champ(tr('settings.dns_servers'), { id: 'inst-dns', value: i.agent.dns.join(', '), required: true, maxlength: 60, spellcheck: 'false' }), h('p', { class: 'doux petit' }, tr('settings.given_to_the_sites_applies_from_the_next'))],
      tr('auth.save'), envoyer(() => ({ dockerfile: dockerfile.checked, dns: v('inst-dns').split(/[\s,;]+/).filter(Boolean) }), tr('settings.saved_the_agent_picks_it_up')))
        : h('p', { class: 'doux' }, tr('settings.waiting_for_the_agent')))];
}
// Noms de domaine des utilisateurs (livraison 030) : une seule mise en service, ensuite chacun se débrouille depuis son site.
function carteDomaines(i, envoyer) {
  const x = i.domaines; const cible = h('input', { id: 'dom-cible', value: x.cible, required: true, minlength: 3, maxlength: 40, spellcheck: 'false', autocapitalize: 'none', autocomplete: 'off' });
  const mode = h('select', { id: 'dom-mode', onchange: () => maj() }, [['', tr('settings.off')], ['cloudflare', tr('domains.mode_cloudflare')], ['direct', tr('domains.mode_direct')]].map(([v, l]) => h('option', { value: v, selected: v === x.mode }, l)));
  const blocCf = h('div', { class: 'pile' }, h('p', { class: 'doux' }, tr('domains.cloudflare_steps_intro')),
    h('ol', { class: 'etapes-domaines' }, h('li', {}, tr('domains.step_saas')), h('li', {}, tr('domains.step_record_x_x', i.domaine, new URL(i.adresse).hostname)), h('li', {}, tr('domains.step_token')), h('li', {}, tr('domains.step_proxy'))),
    h('label', { for: 'dom-cible' }, tr('domains.record_name'), h('div', { class: 'champ-unite' }, cible, h('span', { class: 'unite' }, `.${i.domaine}`))), h('p', { class: 'doux petit' }, tr('domains.cap_x', x.max)));
  const blocDirect = h('p', { class: 'doux' }, tr('domains.direct_explained'));
  function maj() { blocCf.hidden = mode.value !== 'cloudflare'; cible.disabled = blocCf.hidden; blocDirect.hidden = mode.value !== 'direct'; } maj();
  return h('section', { class: 'carte' }, h('div', { class: 'titre-ligne' }, h('h2', { class: 'sans-marge' }, tr('domains.users_domain_names')), h('span', { class: 'pastille' }, x.mode ? tr('settings.on') : tr('settings.off'))),
    h('p', { class: 'doux' }, tr('domains.let_users_connect_their_domains')), x.manque && h('p', { class: 'bandeau info' }, x.manque),
    x.mode && h('p', {}, tr('domains.x_connected', pluriel(i.domaines_nombre, 'unit.domain'))),
    h('ul', { class: 'etapes-domaines' }, h('li', {}, tr('domains.choose_cloudflare')), h('li', {}, tr('domains.choose_direct'))),
    h('p', {}, h('a', { href: 'https://github.com/traerin/hostrae/blob/main/docs/custom-domains.md', target: '_blank', rel: 'noopener' }, tr('domains.full_guide'))),
    formulaire([h('label', { for: 'dom-mode' }, tr('domains.https_certificates'), mode), blocCf, blocDirect], tr('auth.save'), envoyer(() => ({ domaines: { mode: mode.value, ...(mode.value === 'cloudflare' ? { cible: cible.value.trim().toLowerCase() } : {}) } }))));
}
// Sites encore lancés avec d'anciens réglages (domaine, limites, variables…) : tout remettre en ligne d'un coup.
function bandeauAppliquerTout(liste) {
  if (!liste.length) return null;
  const bouton = h('button', { type: 'button', class: 'principal', onclick: async () => {
    if (!await confirmer(tr('settings.apply_to_x', pluriel(liste.length, 'unit.site')), tr('settings.each_site_is_restarted_in_turn'), tr('settings.apply_to_all'), false)) return;
    bouton.disabled = true;
    try {
      const r = await api('POST', '/api/admin/apply-all');
      if (r.lances) notifier(tr('settings.x_being_put_back_online', pluriel(r.lances, 'unit.site')));
      for (const x of r.refuses) notifier(`${x.nom}${DEUX_POINTS}${x.raison}`, true);
    } catch (e) { notifier(e.message, true); }
    routeur();
  } }, tr('settings.apply_to_all'));
  return h('div', { class: 'bandeau brouillon' }, h('div', {}, h('strong', {}, tr('settings.x_run_with_old_settings', pluriel(liste.length, 'unit.site'))), h('p', { class: 'petit sans-marge' }, liste.slice(0, 12).map((x) => x.nom).join(', ') + (liste.length > 12 ? '…' : ''))), bouton);
}

async function pageReglages() {
  const installation = etat.moi.role === 'super_admin' ? await api('GET', '/api/admin/installation') : null;
  const { defauts, requetes } = await api('GET', '/api/admin/settings');
  const b = await api('GET', '/api/admin/backups');
  const nombreUnite = (id, libelle, unite, valeur, min, max, aide) => h('div', { class: 'limite' }, h('label', { for: id }, libelle),
    h('div', { class: 'champ-unite' }, h('input', { type: 'number', id, name: id, min, max, step: 1, value: valeur, required: true }), h('span', { class: 'unite' }, unite)), h('p', { class: 'doux petit' }, aide));
  const sauvegardes = h('section', { class: 'carte' }, h('h2', {}, tr('backup.backups')),
    h('p', { class: 'doux' }, tr('admin.x_backup_x_x_on_core_x', b.nombre, b.nombre > 1 ? 's' : '', octets(b.octets), octets(b.libre_octets), b.derniere_nuit ? new Date(`${b.derniere_nuit}T12:00`).toLocaleDateString(LANGUE.locale) : tr('admin.not_yet'))),
    b.echecs.length > 0 && h('div', { class: 'bandeau suspension', role: 'alert' }, h('p', {}, h('strong', {}, tr('admin.last_backup_failed')),
      ...b.echecs.flatMap((x, i) => [i ? ' ; ' : '', h('a', { href: `#/site/${x.id}/backups` }, x.nom), ` (${x.proprietaire}${DEUX_POINTS}${x.message || tr('ui.error')})`]))),
    formulaire(h('div', { class: 'grille-limites' },
      nombreUnite('sauv-heure', tr('admin.start_hour'), 'h', b.heure, 0, 23, tr('admin.time_zone_x_a_site_with_volumes', b.fuseau)),
      nombreUnite('sauv-max', tr('admin.maximum_size'), tr('ui.gb'), b.max_go, 1, 500, tr('admin.beyond_this_the_oldest_are_erased_the'))),
    tr('auth.save'), async (f, msg) => {
      await api('PATCH', '/api/admin/backups', { heure: Number(f.get('sauv-heure')), max_go: Number(f.get('sauv-max')) });
      msg.className = 'succes'; msg.textContent = tr('admin.settings_saved');
    }));
  return [h('h1', {}, tr('ui.settings')), installation && bandeauAppliquerTout(installation.a_appliquer),
    h('section', { class: 'carte' }, h('h2', {}, tr('admin.limits_for_new_spaces')),
      h('p', { class: 'doux' }, tr('admin.applied_to_every_space_created_from_now')),
      formulaireLimites({ ...defauts }, null, (corps) => api('PATCH', '/api/admin/settings', corps), tr('auth.save'))),
    h('section', { class: 'carte separe-carte' }, h('h2', {}, tr('protection.visitor_limit')), h('p', { class: 'doux' }, tr('protection.a_visitor_who_sends_too_many')),
      formulaire([h('label', { for: 'requetes-generales' }, tr('protection.requests_per_visitor'), champRequetes('requetes-generales', requetes)), h('p', { class: 'doux petit' }, tr('protection.applies_to_all_sites_except'))],
        tr('auth.save'), async (f) => { await api('PATCH', '/api/admin/visitor-limit', { requetes: Number(f.get('requetes-generales')) }); notifier(tr('protection.saved')); })),
    h('div', { class: 'separe-carte' }, sauvegardes), etat.moi.role === 'super_admin' && h('div', { class: 'separe-carte' }, blocMail(await api('GET', '/api/admin/mail'))),
    ...(installation ? blocInstallation(installation).map((x) => h('div', { class: 'separe-carte' }, x)) : [])].filter(Boolean);
}

async function pageNomsReserves() {
  const { noms } = await api('GET', '/api/reserved-names');
  const essayer = async (fn) => { try { await fn(); } catch (x) { notifier(x.message, true); } routeur(); };
  return [h('h1', {}, tr('ui.reserved_names')), h('p', { class: 'doux' }, tr('admin.nobody_can_create_a_site_with_these')),
    h('div', { class: 'carte' }, formulaire(h('div', { class: 'ligne' }, champ(tr('admin.name_to_reserve'), { name: 'nom', required: true, maxlength: 40 }), champ(tr('admin.reason_optional'), { name: 'motif', maxlength: 255 })),
      tr('admin.reserve'), async (d) => { await api('POST', '/api/reserved-names', { nom: d.get('nom'), motif: d.get('motif') || undefined }); routeur(); })),
    noms.length ? h('div', { class: 'tableau' }, h('table', {}, h('thead', {}, h('tr', {}, [tr('files.name'), tr('admin.reason'), ''].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, noms.map((n) => h('tr', {}, h('td', {}, h('strong', {}, n.nom)), h('td', { class: 'doux' }, n.motif || ''),
        h('td', {}, h('button', { type: 'button', onclick: () => essayer(async () => {
          if (await confirmer(tr('admin.remove_this_reserved_name'), tr('admin.x_can_be_chosen_for_a_site', n.nom), tr('share.remove'))) await api('DELETE', `/api/reserved-names/${encodeURIComponent(n.nom)}`);
        }) }, tr('share.remove'))))))))
      : h('p', { class: 'doux' }, tr('admin.no_reserved_names'))];
}

const ACTIONS = {
  site_limite: tr('protection.visitor_limit'), site_arrete: tr('site.site_stopped'), site_demarre: tr('site.site_started'), site_suspendu: tr('suspension.site_suspended'), site_reactive: tr('suspension.suspension_lifted'), site_renomme: tr('ui.site_renamed'), site_alias_libere: tr('site.old_address_released'),
  site_bdd: tr('space.database'), site_dossiers: tr('folders.kept_folders'), site_variables: tr('ui.variables'),
  connexion: tr('auth.sign_in'), connexion_refusee: tr('ui.sign_in_refused'), super_admin_cree: tr('ui.super_administrator_created'),
  invitation_creee: tr('ui.invitation_created'), invitation_renvoyee: tr('ui.invitation_resent'), invitation_annulee: tr('ui.invitation_cancelled'), invitation_acceptee: tr('ui.account_created'),
  utilisateur_modifie: tr('ui.account_updated'), utilisateur_supprime: tr('ui.account_deleted'), sessions_fermees: tr('admin.sessions_closed'),
  mot_de_passe_change: tr('ui.password_changed'), reinitialisation_creee: tr('admin.new_password_link'), mot_de_passe_reinitialise: tr('ui.password_reset'),
  espace_modifie: tr('ui.space_updated'), reglages_modifies: tr('ui.settings_updated'), domaine_change: tr('settings.domain_changed'), nom_reserve_ajoute: tr('ui.name_reserved'), nom_reserve_retire: tr('ui.name_released'),
  collaborateur_invite: tr('ui.collaborator_invited'), membre_ajoute: tr('share.collaborator_added'), membre_retire: tr('ui.collaborator_removed'), membre_modifie: tr('ui.collaborators_sites_changed'), site_volumes: tr('ui.volume_changed'),
  site_sauvegarde: tr('ui.site_backup'), site_sauvegarde_supprimee: tr('ui.backup_deleted'), site_restauration: tr('ui.site_restore'),
  site_reserve: tr('ui.site_created'), site_supprime: tr('ui.site_deleted'), site_deploiement: tr('ui.deployment'), site_source: tr('site.site_source'), site_environnement: tr('ui.site_environment'),
  domaine_ajoute: tr('domains.domain_added'), domaine_retire: tr('domains.domain_removed'), domaine_principal: tr('domains.main_address'),
  site_apercu: tr('preview.preview'), site_depot: tr('ui.github_repository'), site_cle_deploiement: tr('ui.deploy_key'), site_webhook: tr('git.github_webhook'), fichiers_import: tr('ui.file_import')
};
const libelleAction = (a) => ACTIONS[a] || a.replace(/_/g, ' ');

async function pageJournal() {
  const filtres = { acteur: '', action: '', q: '' };
  const corps = h('tbody'); const plus = h('button', { type: 'button', hidden: true }, tr('admin.show_older_entries'));
  const selActeur = h('select', { 'aria-label': tr('share.person'), onchange: () => { filtres.acteur = selActeur.value; charger(); } }, h('option', { value: '' }, tr('admin.everyone')));
  const selAction = h('select', { 'aria-label': tr('variables.action'), onchange: () => { filtres.action = selAction.value; charger(); } }, h('option', { value: '' }, tr('admin.all_actions')));
  let minuteur;
  const recherche = h('input', { type: 'search', placeholder: tr('admin.search_target_details_ip_address'), 'aria-label': tr('admin.search_the_log'),
    oninput: () => { clearTimeout(minuteur); minuteur = setTimeout(() => { filtres.q = recherche.value.trim(); charger(); }, 300); } });
  let premier = true;
  async function charger(avant) {
    const p = new URLSearchParams(Object.entries({ actor: filtres.acteur, action: filtres.action, q: filtres.q, before: avant || '' }).filter(([, v]) => v));
    const r = await api('GET', `/api/audit-log${p.size ? `?${p}` : ''}`);
    if (premier) {
      premier = false;
      selActeur.append(...r.acteurs.map((a) => h('option', { value: a.id }, `${a.nom} (${a.email})`)));
      selAction.append(...r.actions.map((a) => h('option', { value: a }, libelleAction(a))));
    }
    const lignes = r.journal.map((j) => h('tr', {}, h('td', { class: 'nowrap' }, date(j.le)), h('td', {}, libelleAction(j.action)),
      h('td', {}, j.acteur_nom || j.acteur || '—'), h('td', {}, j.cible || ''), h('td', { class: 'doux' }, j.details || ''), h('td', { class: 'doux' }, j.ip || '')));
    if (avant) corps.append(...lignes); else corps.replaceChildren(...(lignes.length ? lignes : [h('tr', {}, h('td', { colspan: 6, class: 'doux' }, tr('admin.no_matching_actions')))]));
    plus.hidden = !r.suite; plus.onclick = () => charger(r.suite);
  }
  await charger();
  return [h('h1', {}, tr('ui.audit_log')), h('p', { class: 'doux' }, tr('admin.sensitive_actions_sign_ins_accounts_spaces_s')),
    h('div', { class: 'barre-filtres' }, selActeur, selAction, recherche, boutonCopier(() => [...corps.rows].map((l) => [...l.cells].map((c) => c.textContent).join('\t')).join('\n'))),
    h('div', { class: 'tableau' }, h('table', {},
      h('thead', {}, h('tr', {}, [tr('backup.date'), tr('variables.action'), tr('history.by'), tr('admin.target'), tr('admin.details_2'), tr('share.address')].map((t) => h('th', { scope: 'col' }, t)))), corps)),
    h('p', {}, plus)];
}

async function pageCompte() {
  const alertes = await api('GET', '/api/me/alerts');
  const choix = h('input', { type: 'checkbox', checked: alertes.email, onchange: async () => {
    try { await api('PATCH', '/api/me/alerts', { email: choix.checked }); notifier(choix.checked ? tr('account.email_alerts_turned_on') : tr('account.email_alerts_turned_off')); } catch (e) { choix.checked = !choix.checked; notifier(e.message, true); }
  } });
  const themes = h('div', { class: 'choix-theme' }, [['clair', 'soleil', tr('account.light')], ['sombre', 'lune', tr('account.dark')]].map(([t, i, l]) => h('button', { type: 'button', 'data-theme-choix': t, 'aria-pressed': String(themeActuel() === t), onclick: () => { changerTheme(t); themes.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoix === t))); } }, ico(i), l)));
  return [h('div', { class: 'compte-tete' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, (etat.moi.nom || '?').trim().charAt(0).toUpperCase()), h('div', {}, h('h1', {}, etat.moi.nom), h('p', { class: 'doux' }, `${ROLES[etat.moi.role]}, ${etat.moi.email}`))),
    h('div', { class: 'compte-grille' },
    h('div', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('account.display')), themes, h('h2', {}, tr('account.language')), listeLangues(), h('p', { class: 'doux petit' }, tr('account.language_hint'))),
    h('div', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('account.change_password')),
      formulaire([
        champ(tr('account.current_password'), { name: 'ancien', type: 'password', autocomplete: 'current-password', required: true }),
        champ(tr('account.new_password_at_least_12_characters'), { name: 'nouveau', type: 'password', autocomplete: 'new-password', required: true, minlength: 12 }),
        champ(tr('account.confirm_the_new_password'), { name: 'nouveau2', type: 'password', autocomplete: 'new-password', required: true, minlength: 12 })
      ], tr('account.change_the_password'), async (d, msg) => {
        if (d.get('nouveau') !== d.get('nouveau2')) throw new Error(tr('auth.the_two_passwords_dont_match'));
        await api('POST', '/api/me/password', { ancien: d.get('ancien'), nouveau: d.get('nouveau') });
        msg.className = 'succes'; msg.textContent = tr('account.password_changed_your_other_devices_have_bee');
      })),
    h('div', { class: 'carte' }, h('h2', { class: 'sans-marge' }, tr('account.alerts')), h('label', { class: 'case' }, choix, h('span', {}, tr('account.email_me_when_a_problem_affects_my'))),
      h('p', { class: 'doux petit' }, tr('account.site_no_longer_responding_failed_backup_disk', alertes.envoi_actif ? '' : tr('account.email_sending_isnt_enabled_on_hostrae_yet'))),
      h('div', { class: 'actions separe' }, h('button', { type: 'button', onclick: seDeconnecter }, tr('ui.sign_out'))))), lienSource()];
}

// ---------- Démarrage ----------
async function demarrer() {
  if (location.pathname === '/invitation') return pageInvitation();
  if (['/reset-password', '/reinitialiser'].includes(location.pathname)) return pageReinitialisation();
  try { etat.moi = (await api('GET', '/api/me')).utilisateur; } catch { return pageConnexion(); }
  if (langueAChanger(etat.moi)) return;
  routeur();
}
window.addEventListener('hashchange', () => { if (etat.moi) routeur(); });
demarrer();
