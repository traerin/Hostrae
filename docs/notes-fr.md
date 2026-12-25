# Notes de conception

Notes de travail en français, dans l'ordre des versions : pourquoi chaque partie est faite ainsi. « Core » est la machine de l'interface, « Runtime »
celle des sites. Une note ancienne peut être corrigée par une plus récente.

## Structure

- `src/` : code de l'API (`index.ts` démarrage, `config.ts`, `db.ts`, `migrate.ts`).
- `migrations/` : fichiers `NNN_nom.sql`, appliqués dans l'ordre au démarrage, une seule fois chacun
  (suivi dans la table `schema_migrations`). Une migration ne se modifie jamais après livraison :
  on en ajoute une nouvelle.
- `VERSION` : version affichée par `/health`.
- `compose.yaml` : services `db` (MariaDB) et `api` (adresse `CORE_LISTEN`).

## Agent de Runtime (phase 4)

- `agent/` : l'agent (`agent.mjs`, sans dépendance), son `Dockerfile`, son `compose.yaml` et `hostrae-agent-maj`.
  Core sert ce dossier en paquet sur `/api/agent/package` : sur Runtime, `hostrae-agent-maj` installe la version
  correspondant au Core en place.
- L'agent demande ses tâches à Core (`/api/agent/…`, jeton `AGENT_TOKEN` identique dans `/opt/hostrae/app/.env` sur
  Core et `/opt/hostrae/agent.env` sur Runtime). Le reverse proxy public répond 404 sur `/api/agent/*` pour
  l'adresse de Hostrae : ces adresses ne sont joignables que depuis le réseau privé.
- Chaque espace a son réseau Docker `hostrae-esp-<id>`, sur lequel Traefik est branché ; chaque site est un conteneur
  `hostrae-site-<nom>` (gVisor, limites de l'espace, `no-new-privileges`, 256 processus au plus). Un site statique est
  servi par `caddy:2-alpine` en lecture seule depuis `/opt/hostrae/sites/<nom>/<déploiement>`.
- Une mise en ligne remplace l'ancien conteneur seulement si le nouveau tient 4 secondes sans redémarrer ; sinon
  l'ancienne version reste en ligne.
- Archives des sites statiques : `/opt/hostrae/data/archives` sur Core (50 Mo au plus par archive).

## Explorateur de fichiers (phase 5)

- Chaque site a une **source** (`sites.source`) : `fichiers` (explorateur), `image` (Docker), `git` (à venir).
- Source « Mes fichiers » : le **brouillon** du site est sur Core, dans `/opt/hostrae/data/fichiers/<id du site>/`
  (`/app/fichiers` dans le conteneur, propriétaire uid 1000). Les modifications n'affectent pas le site en ligne.
- **Publier** crée une version numérotée : archive `<déploiement>.zip` du brouillon et son manifeste
  `<déploiement>.json` (empreintes SHA-256) dans `/opt/hostrae/data/archives`, puis la tâche `deployer` habituelle.
  Les 10 dernières versions réussies sont gardées (`VERSIONS_CONSERVEES`), en plus de celle en ligne.
- Les « modifications non publiées » sont la différence entre le brouillon et le manifeste de la dernière
  publication qui n'a pas échoué. Annuler remet le brouillon (ou un fichier) dans l'état de cette version.
- Revenir à une version : ses fichiers remplacent le brouillon et sont publiés comme une nouvelle version.
- Publication automatique (réglage du site) : 10 secondes après la dernière modification.
- Sécurité : chemins relatifs vérifiés morceau par morceau (`src/fichiers.ts`), aucun lien symbolique créé ni suivi,
  archives importées examinées avant extraction (chemins, liens, taille), quota = disque de l'espace. Les fichiers
  téléchargés depuis l'interface sont servis en pièce jointe (`application/octet-stream`, CSP `sandbox`) ; seules
  les images matricielles sont affichées en aperçu.
- Envoi de fichiers : 200 Mo au plus par fichier ou archive (`ENVOI_MAX_MO`).

## Versions, éditeur et GitHub (livraison 010)

- **Versions** : `deploiements.version` est le nom affiché (choisi à la publication, sinon le suivant : 1.2.0 → 1.2.1) ;
  `numero` reste un compteur interne. Une **remise en ligne** recopie les archives d'une version et garde son nom.
- **Éditeur** : CodeMirror 6, assemblé depuis `web-src/editeur.js` en `web/editeur.js` (+ `.gz`, `.br`) pendant la
  construction de l'image (`npm run build:editeur`). La page reçoit un nonce par chargement, qui n'autorise que les
  styles de l'éditeur (`style-src 'self' 'nonce-…'`) ; les scripts restent limités à `'self'`.
- **Source GitHub** : Core clone le dépôt (superficiel, sans liens symboliques ni hooks, protocoles https/ssh seuls).
  - Instantané du dépôt : `/opt/hostrae/data/fichiers/.depots/<site>/` ; le brouillon = dépôt + modifications Hostrae,
    réappliquées à chaque récupération ; un fichier modifié des deux côtés devient un conflit (`sites.git_conflits`).
  - Dépôt privé GitHub : clé de déploiement ed25519 propre au site (`.cles/<site>`, 600), connexion SSH sur
    `ssh.github.com:443`, clé d'hôte de GitHub épinglée (`.cles/known_hosts`).
  - Webhook : `https://app.example.com/api/webhook/git/<jeton>`, signature HMAC SHA-256 (secret du site, affiché une
    fois). Le reverse proxy le laisse passer (seul `/api/agent/*` est bloqué).
  - « Dossier publié » : seul ce sous-dossier est mis en ligne ; le brouillon complet est gardé en `<déploiement>.source.zip`.

## PHP et Node.js (livraison 011)

- Environnement d'un site « Mes fichiers » ou GitHub (`sites.env_*`) : `auto` (détecté), `statique`, `php`,
  `node` (serveur) ou `construit` (npm run build, puis le dossier de sortie servi en statique). Détection
  (`src/environnement.ts`) : package.json (script build ou start), index.php ou composer.json, sinon statique.
- Construction sur **Runtime**, jamais sur Core : conteneur jetable `hostrae-construction-<site>-<version>`, gVisor,
  utilisateur 1000, 1 Go de mémoire au moins, 15 minutes au plus (`CONSTRUCTION_MAX_MIN`), réseau de l'espace
  (accès Internet pour npm, pas au réseau local). Sortie envoyée au fil de l'eau dans `deploiements.journal`.
- PHP : image `hostrae/php:<version>` construite une fois par l'agent (php:<version>-apache + mod_rewrite,
  .htaccess, pdo_mysql, mysqli), fichiers montés en lecture seule. Node.js : `node:<version>-alpine`, utilisateur
  1000, variables PORT, HOST, NODE_ENV=production, système de fichiers en lecture seule hors dossier de l'application.
- Versions proposées : PHP 8.2, 8.3, 8.4 ; Node.js 20, 22, 24. Une remise en ligne garde l'environnement de sa version.

## Administration (livraison 012)

- Barre de menu : « Mon espace » pour tout le monde ; « Administration » à part pour les administrateurs, avec son
  sous-menu (bandeau sombre) ; à droite, le compte (« Mon compte »), le thème et la déconnexion. Un administrateur
  voit sur « Mon espace » uniquement son espace et ceux où il collabore (`GET /api/spaces?mine=1`).
- Pages (`#/admin/...`) : vue d'ensemble (comptes, espaces, sites par état, disque, invitations, sites en erreur,
  espaces à plus de 80 % du disque ou au maximum de sites, activité récente) ; utilisateurs (recherche) et fiche
  d'un utilisateur (`#/admin/utilisateurs/<id>`) ; espaces avec usage réel, triables ; invitations ; noms réservés ;
  réglages (limites des nouveaux espaces, clés `espace.*` de `reglages`) ; journal filtrable, 100 lignes à la fois.
  Les anciennes adresses `#/espaces`, `#/utilisateurs`, `#/invitations`, `#/journal` sont redirigées.
- Fiche utilisateur : rôle, état, création, dernière connexion (`utilisateurs.derniere_connexion`), sessions
  ouvertes ; désactiver, fermer les sessions, supprimer ; limites de l'espace en 4 champs distincts avec unité
  (mémoire 64–2048 Mo, processeur 0,1–2 cœur, disque 1–20 Go, sites 1–20), jauges d'usage du disque et des sites ;
  suspendre ou réactiver l'espace ; ses sites et ses collaborations.
- Lien de nouveau mot de passe (`reinitialisations`) : créé par un administrateur, valable 48 h, une seule
  utilisation, un seul lien valable à la fois par compte, à transmettre à la personne ; seul le super administrateur
  peut en créer un pour lui-même. Page `/reinitialiser#<jeton>` (le jeton quitte la barre d'adresse) ;
  `POST /api/password-reset` limité à 10 essais / 15 min, ferme toutes les sessions du compte.
- API : `GET /api/admin/overview`, `GET /api/admin/spaces`, `GET /api/admin/users/:id`,
  `POST /api/admin/users/:id/password-reset`, `GET|PATCH /api/admin/settings`,
  `GET /api/audit-log?acteur=&action=&q=&avant=`. Migration `010_administration.sql`.

## Utilisateurs réunis avec les espaces (livraison 012.2)

Un compte = un espace : la page « Espaces » de l'administration disparaît, la page « Utilisateurs » montre pour
chaque compte son rôle, son état, ses sites et son disque (avec jauges), sa dernière connexion ; filtres rapides
(administrateurs, utilisateurs, collaborateurs, suspendus ou désactivés, proches des limites), recherche et tri.
`GET /api/admin/users`. Les adresses `#/espaces` et `#/admin/espaces` mènent à cette page.

## Variables d'environnement et base de données (livraison 013)

- Onglets « Variables » et « Base de données » de chaque site. Variables : 50 par site, nom `[A-Za-z_][A-Za-z0-9_]*`,
  valeur sur une ligne (4096 caractères) ; « secrète » = jamais renvoyée à l'interface ; import d'un fichier .env collé
  (tout ou rien). Noms réservés : PORT, HOST, HOME, PATH, HOSTNAME, HOSTRAE_*, et les variables de la base.
- Chiffrement : AES-256-GCM (`src/secrets.ts`), clé dans `FICHIERS_DIR/.cles/secrets.cle` (0600), créée au premier
  démarrage. **À sauvegarder avec la base** : sans elle, les valeurs sont illisibles (à ressaisir).
- Les secrets ne passent jamais par la table `taches` : l'agent les demande pendant la tâche
  (`GET /api/agent/tasks/:id/secrets`, tâche « prise » seulement), les écrit dans un fichier temporaire 0600 passé à
  `docker run --env-file`, puis l'efface. Les sites construits les ont aussi pendant la construction.
- Prise en compte à chaque mise en ligne ; « Appliquer maintenant » relance la version en ligne sous le même nom
  (`POST /api/sites/:id/apply`). `sites.config_modifiee_le` signale une configuration à appliquer.
- Base MariaDB : un conteneur `hostrae-bdd` partagé sur Runtime (image `BDD_IMAGE`, défaut `mariadb:11.4`,
  `BDD_RUNTIME` défaut celui des sites, `BDD_MEMOIRE_MO` défaut 1024), volume `hostrae-bdd-donnees`, mot de passe root
  aléatoire dans `/opt/hostrae/sites/.bdd/root` (Runtime seulement). Il rejoint le réseau d'un espace sous le nom
  `bdd` quand un de ses sites a une base ; il n'est pas publié sur Runtime ni sur Internet. Par site : base et
  utilisateur `s_<nom>` (tirets → `_`), droits sur sa base seulement, 30 connexions au plus, mot de passe aléatoire
  de 32 caractères chiffré sur Core. Variables fournies : DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD, DATABASE_URL.
- Tâches de l'agent : `bdd_creer`, `bdd_mdp`, `bdd_supprimer` ; la suppression d'un site supprime sa base.
- API : `GET /api/sites/:id/configuration`, `POST|PUT|DELETE /api/sites/:id/variables[/:v]`,
  `POST /api/sites/:id/variables/import`, `POST|DELETE /api/sites/:id/database`, `GET|POST /api/sites/:id/database/password`.
  Migration `011_variables_bdd.sql`.

## Dossiers liés, .env protégés, import de variables (livraison 014)

- **Dossiers liés d'un site Docker** (onglet Image, `site_dossiers`, 10 par site) : un chemin absolu du conteneur
  (pas un dossier système entier comme /etc ; jamais sous /proc, /sys, /dev, /run ; pas de recouvrement).
  - *Configuration* : un sous-dossier du même nom dans l'onglet Fichiers ; « Publier » (ou une nouvelle image) crée
    une version avec l'archive de ces fichiers ; l'agent les monte en lecture seule. Historique et retour arrière
    comme les autres sites (`remettreEnLigne` gère maintenant les versions Docker).
  - *Données* : volume Docker `hostrae-d-<site>-<nom>` (étiquettes hostrae.site / hostrae.espace), gardé entre les
    mises en ligne, effacé quand le dossier est retiré ou le site supprimé. Export en .tar.gz (tâche
    `donnees_export`, envoyé par l'agent sur `PUT /api/agent/tasks/:id/file`) ; import d'un .tar.gz ou d'un .zip
    (converti sur Core) qui **remplace** le contenu, site arrêté pendant l'opération (`donnees_import`). Conteneurs
    d'outils jetables sans réseau (image `OUTILS_IMAGE`, défaut `hostrae-agent:local`). Fichiers de transfert
    effacés après une heure. Pas encore de quota sur la taille des volumes (phase 7).
- **Jamais servis** : `.env`, `.env.*` et `.git` sont retirés de la copie servie d'un site statique et du dossier de
  sortie d'un site construit (pas des fichiers de l'explorateur) ; pour PHP, l'image devient `hostrae/php:<v>-2`
  avec `RedirectMatch 404 "/\.(env|git)(\.|/|$)"` (reconstruite automatiquement à la première publication PHP).
- **Import de variables** : fichier choisi sur l'ordinateur (lu dans le navigateur), texte collé, ou `.env`,
  `.env.production`, `.env.local` trouvés à la racine des fichiers du site. `POST /api/sites/:id/variables/analyze`
  classe chaque ligne : nouvelle, identique, différente (valeur actuelle montrée sauf si secrète), ignorée (nom
  réservé ou invalide, ligne mal formée, doublon : la dernière compte). `POST .../variables/import` n'écrit que les
  variables choisies ; par défaut une variable existante garde sa valeur ; une variable secrète remplacée reste
  secrète ; les variables absentes du fichier ne sont jamais supprimées.
- Migration `012_dossiers_lies.sql`.

## Suspensions et dernière activité (livraison 014.1)

- Un administrateur peut suspendre **un site seul** (`POST|DELETE /api/sites/:id/suspension`, motif facultatif) :
  il est arrêté ; ni son propriétaire ni ses collaborateurs ne peuvent le relancer, le publier ni le modifier
  (`chargerSite` le voit comme suspendu, comme un espace suspendu). Réactiver un espace ne relance pas ses sites
  suspendus à part.
- Sites et espaces gardent qui a suspendu (`suspendu_par`, `suspendu_role`, `suspension_motif`). Règles
  (`src/suspensions.ts`) : un administrateur ne suspend rien du super administrateur ; le super administrateur peut
  tout lever, y compris une suspension qu'il s'est faite par erreur ; un administrateur lève une suspension qu'il a
  posée lui-même, ou celle d'un autre administrateur si elle ne vise pas ses propres sites ; jamais une suspension du
  super administrateur. Un administrateur suspendu garde l'accès à la partie Administration.
- `utilisateurs.derniere_connexion` = dernière activité : mise à jour à chaque requête d'une session (au plus toutes
  les 5 minutes, `sessions.vu_le`), plus seulement à la saisie du mot de passe.
- Migration `013_suspensions.sql` (les espaces déjà suspendus sont comptés comme suspendus par le super administrateur).

## Docker Compose et renommage (livraison 015)

- **Source « Docker Compose »** : un `compose.yaml` (ou `compose.yml`, `docker-compose.y(a)ml`) à la racine des
  fichiers du site, dans l'explorateur ; Publier crée une version comme pour les autres sites (historique, retour
  arrière). `src/compose.ts` le lit et le contrôle :
  - refusé (avec la raison) : build (livraison 016), privileged, cap_add, devices, network_mode, pid, ipc,
    security_opt, sysctls, runtime, volumes_from, secrets, configs, dossiers de Runtime, chemins hors du site,
    cibles /proc /sys /dev et le socket Docker, options de volume, plus de 10 services ;
  - ignoré (avertissement à la publication) : ports, restart, container_name, networks, deploy et limites, logging… ;
  - permis : image, command, entrypoint, environment, env_file (fichier du site), depends_on (conditions),
    healthcheck, volumes (nommés, ou fichiers du site liés en lecture seule), tmpfs, user, working_dir, read_only,
    init, labels (sauf traefik.*, hostrae.*, com.docker.*), stop_grace_period, stop_signal, shm_size, group_add.
  - Service exposé : `x-hostrae: { service, port }`, sinon le seul service avec `ports` (port du conteneur).
- **Exécution par l'agent** (`docker compose`, plugin ajouté à l'image de l'agent) sur la description réécrite
  (`deploiements.compose_json`) : projet `hostrae-<site>`, réseau propre au site `hostrae-c-<site>` (Traefik et, si
  besoin, la base `bdd` y sont branchés), gVisor, limites de l'espace par service, aucun port publié,
  `no-new-privileges`, volumes nommés = volumes de données Hostrae `hostrae-d-<site>-<nom>` (onglet Volumes :
  export, import ; jamais effacés sans demande), variables du site ajoutées à chaque service (l'onglet l'emporte),
  `${VAR}` remplacé par les seules variables du site (jamais celles de l'agent ; environnement minimal pour Compose).
  Arrêter, démarrer et journaux portent sur tous les services. Changer de source retire les services (volumes gardés).
- **Renommer** (onglet Réglages, propriétaire ou administrateur, `POST /api/sites/:id/rename`) : nom vérifié comme
  à la création ; Runtime renomme dossiers et volumes (copie), puis la version en ligne est relancée sous la nouvelle
  adresse. L'ancienne adresse redirige 30 jours (`site_alias`, petit conteneur `hostrae-alias-<nom>` portant la
  redirection Traefik) ; une seule par site : renommer à nouveau libère la précédente ; « Libérer maintenant »
  (`DELETE /api/sites/:id/alias`). La base de données garde son nom d'origine.
- Migration `014_compose_renommer.sql`.

## Construction depuis un Dockerfile (livraison 016)

- Dans un `compose.yaml` : `build: .` ou `build: { context, dockerfile, args, target }` (contexte et Dockerfile pris
  dans les fichiers du site ; refusé : dépôt Git distant, ssh, secrets, réseau, caches, contextes supplémentaires ;
  3 services construits au plus). Sans compose.yaml, un `Dockerfile` seul à la racine devient le service `app`, exposé
  sur le port de sa première ligne `EXPOSE`.
- Sur Runtime, l'agent construit avec **BuildKit dans un conteneur gVisor jetable** (`buildctl-daemonless.sh`,
  `--runtime runsc --cap-add ALL` : droits limités au bac à sable, `BUILDKITD_FLAGS=--oci-worker-no-process-sandbox`,
  1536 Mo, 1,5 processeur, 15 min) ; jamais avec le `docker build` de Runtime, qui exécuterait les `RUN` hors de
  gVisor. L'image (`hostrae-construit/<site>/<service>:<déploiement>`, 3 Go au plus) est chargée avec `docker load` ;
  seule celle de la version en ligne est gardée. Un échec de construction laisse la version en ligne en place.
  Le déroulé de la construction est dans le journal de la version.
- Réglages de l'agent (`/opt/hostrae/agent.env`) : `DOCKERFILE=oui` (obligatoire, voir ci-dessous),
  `BUILDKIT_IMAGE` (défaut `moby/buildkit:v0.33.0`), `CONSTRUCTION_RUNTIME` (défaut celui des sites),
  `CONSTRUCTION_MEMOIRE_MO`, `IMAGE_MAX_MO`.
- Compatibilité gVisor (016.1, testée sur Runtime le 22/12/2026) : gVisor refuse à runc le trousseau de clés de
  session (keyctl) et `pivot_root`. L'agent monte donc `/opt/hostrae/sites/.outils/buildkit-runc` (lecture seule) à la
  place du `buildkit-runc` de l'image : il ajoute `--no-new-keyring --no-pivot` à `runc run/create`. La barrière de
  sécurité reste gVisor (un `chroot` dont on sortirait mène seulement au conteneur BuildKit jetable, dans gVisor).
- **Activer la construction depuis un Dockerfile** : tant que `DOCKERFILE=oui` n'est pas posé, une publication qui
  demande une construction échoue avec un message clair. Avant de l'activer, vérifier sur Runtime que BuildKit
  fonctionne dans gVisor (commande donnée avec la livraison) ; si ce n'est pas le cas, ne pas l'activer : il n'y a
  volontairement aucune solution de repli hors de gVisor.

## Disque réel de l'espace (livraison 017)

- Le disque d'un espace additionne, pour tous ses sites : les fichiers de l'explorateur (Core, en direct) et ce que
  l'agent mesure sur Runtime (`site_usage`) : volumes de données, base MariaDB, images construites depuis un
  Dockerfile, fichiers écrits dans les conteneurs. Non comptés : images publiques (partagées entre les sites), archives des
  10 dernières versions sur Core, copie publiée sur Runtime.
- Mesure par l'API Docker (`/system/df`) et SQL pour les bases, toutes les 5 minutes (`USAGE_MS`) et après les tâches
  qui changent la place ; envoyée par `POST /api/agent/usage`. Si la base est injoignable, sa dernière taille est gardée.
- `src/disque.ts` : alerte à 80 % ; à 100 %, envois et publications refusés (413), y compris GitHub et la publication
  automatique. Les sites restent en ligne. Restent permis : supprimer, raccourcir un fichier, importer des données plus
  petites, revenir à une version précédente, appliquer la configuration.
- Correctif 015 : volumes Compose passés en syntaxe longue (`d:/data` était lu comme un chemin Windows).
- Migration `015_usage_disque.sql`.

## Mémoire et processeur partagés par espace (livraison 017.1)

- Tous les conteneurs d'un espace tournent dans `hostrae-esp<N>.slice` (systemd, cgroup v2) sur Runtime, qui porte
  `MemoryMax`, `MemorySwapMax=0` et `CPUQuota`. Validé avec gVisor sur Runtime le 22/12/2026. Chaque conteneur garde en
  plus son propre plafond, égal aux limites de l'espace. Hors du groupe : la base partagée `hostrae-bdd`, les
  constructions (limites propres) et les redirections d'anciennes adresses.
- L'agent pose les limites avec `systemctl set-property`, depuis un conteneur jetable (`nsenter`, image
  `hostrae-agent:local`), puis relit la valeur. Elles survivent à un redémarrage (`/etc/systemd/system.control/`).
- Pendant une mise en ligne, la mémoire du groupe est doublée : l'ancien et le nouveau conteneur coexistent un instant.
- Changer les limites dans l'administration agit tout de suite sur le groupe (tâche `limites`) ; les sites sont signalés
  « à appliquer » pour leur plafond propre. Le groupe est retiré avec le dernier site de l'espace.
- Si l'espace dépasse sa mémoire, le système arrête un de ses conteneurs (pas forcément le plus gourmand), que Docker
  relance. Les autres espaces ne sont pas touchés.
- Une mise en ligne échoue si la limite ne peut pas être posée. `LIMITE_COMMUNE=non` dans `agent.env` revient aux seules
  limites par conteneur.
- Migration `016_limites_communes.sql` : signale les sites en ligne « à appliquer » (un conteneur n'entre dans le
  groupe qu'à son lancement).

## Sauvegardes par site (livraison 018)

- Chaque nuit (`sauvegardes.heure`, 4 h, heure de Paris, rattrapage pendant 3 h) et à la demande : fichiers, copie du dépôt
  GitHub, version en ligne, réglages, variables (toujours chiffrées), base MariaDB et volumes de données. Un site sans données
  sur Runtime et inchangé n'est pas sauvegardé de nouveau.
- Stockées sur Core dans `FICHIERS_DIR/.sauvegardes/<id>/`, donc emportées par la sauvegarde de cette machine. Sans
  `.cles/secrets.cle`, les variables d'une sauvegarde sont illisibles. Non comptées dans le disque de l'espace.
- Volumes : l'agent met les conteneurs du site en pause (`docker pause`), copie les volumes tels quels sur Runtime, relance le
  site, puis compresse et envoie. Pause de 60 s au plus (`PAUSE_MAX_MS`) : au-delà le site repart et la sauvegarde est
  « incomplète ». Un site resté en pause (agent interrompu) repart au démarrage de l'agent. Base : `mariadb-dump
  --single-transaction`, sans pause.
- Conservation : 7 nuits, 1 par semaine sur 4 semaines, 5 manuelles, 2 « avant restauration » ; plafond global
  `sauvegardes.max_go` (5 Go), les plus anciennes d'abord, jamais la dernière d'un site. 1 Go reste toujours libre sur Core.
- Restauration (propriétaire, administrateurs) : sauvegarde de l'état actuel d'abord, puis remplacement des fichiers, de la
  configuration, des volumes (dépliés à côté avant l'échange : une archive abîmée ne détruit rien) et de la base (importée avec
  le compte du site), enfin relance de la version d'alors.
- Migration `017_sauvegardes.sql`.

## Aussi dans la livraison 018

- Limites d'un espace à 0 = pas de limite, réservé au super administrateur (`src/limites.ts`). Mémoire et processeur : toute la
  machine, moins une réserve mémoire (1 Go ou 15 %). Disque : jusqu'à 1 Go libre sur le serveur. Ce dernier garde-fou vaut
  pour tous : envois refusés sur Core, mises en ligne et imports refusés sur Runtime.
- Un espace n'a plus de nom : il est désigné par son propriétaire. La colonne `espaces.libelle` reste, vide, pour permettre un
  retour à la 017.1.
- Image Docker : le port d'écoute est lu dans l'image (`EXPOSE`) s'il n'est pas indiqué.
- Dossiers liés : droits réglés par l'agent. Un dossier de données absent de l'image est donné au compte de l'image (`USER`)
  tant qu'il est vide ; une archive .zip importée prend le propriétaire du dossier (une .tar.gz garde ses droits). Page réécrite.

## Collaborateurs par site et volumes Compose (livraison 018.1)

- Un collaborateur est ajouté à des sites précis (`site_membres`), choisis à l'ajout ou à l'invitation (`invitation_sites`) et
  modifiables ensuite. Il ne voit ni l'espace, ni les autres sites, ni les autres collaborateurs : tout le reste répond
  « introuvable ». Un utilisateur peut avoir ses sites et collaborer ailleurs avec le même compte.
- Migration `018_collaborateurs_par_site.sql` : les collaborateurs gardent l'accès aux sites existants, pas aux futurs. La table
  `membres` n'est plus lue ; elle reste pour un retour à la 018.
- Page d'accueil « Mes sites » : les siens, puis « Partagés avec moi » (`GET /api/shared`), réunis par propriétaire.
- Volumes d'un site Compose : le formulaire écrit dans le `compose.yaml` du brouillon après un aperçu (`src/volumes.ts`), ligne à
  ligne pour laisser le reste intact. Résultat contrôlé comme à la publication avant d'être écrit ; fichier en erreur jamais
  modifié ; raccourcis YAML (`&`, `*`) refusés avec un message. Retirer un volume garde ses données. Dockerfile seul : un
  `compose.yaml` est créé.
- Image Docker : un dossier de configuration vide est refusé à la publication avec un message (auparavant « Erreur interne »).
- Agent : un volume Compose encore vide est donné au compte du premier service qui peut y écrire.

## Onglet Image (livraison 018.2)

- L'image et le port tapés sont gardés (navigateur, `sessionStorage`) tant qu'ils ne sont pas en ligne ; la page ne se redessine
  plus pendant une saisie. Le nom d'un dossier lié sur Hostrae peut être choisi. Interface seule : rien à faire sur Runtime.
- 018.3 : « Dossiers liés » s'appelle « Dossiers conservés » dans l'interface (page réécrite, emplacements connus par application, résumé avant validation). L'API garde `dossiers-lies`.
- 018.3, agent : Docker ne crée seul qu'une trentaine de réseaux (un par espace et par site Compose). L'agent choisit des plages
  /24 dans 172.24.0.0/13, et retire au démarrage les réseaux sans conteneur. Les réseaux existants ne changent pas.

## Changements signalés sur place, sites muets (livraison 018.4)

- Dossiers conservés et volumes Compose : un bandeau propose « Appliquer maintenant » ou « Publier maintenant » là où l'on
  vient de modifier. Un dossier de configuration ajouté depuis la mise en ligne demande une publication : « Appliquer » le refuse,
  et l'agent ne branche jamais un dossier absent de la version (il cacherait celui de l'image, d'où une erreur 502).
- `sites.muet_depuis` (migration 019) : toutes les 30 s, l'agent ouvre une connexion sur le port de chaque site depuis Traefik.
  « Démarrage… » pendant 2 minutes, puis « Ne répond pas » avec les causes fréquentes ; visible aussi dans l'administration.

## Mise à jour des pages sans clignotement (livraison 018.5)

- Interface seule. L'état d'un site est relu en arrière-plan ; la page n'est redessinée que s'il a changé, sur place (position et
  menus dépliés gardés). Si une saisie est en cours, seuls l'en-tête et les bandeaux (`data-vif`) sont remplacés.
- « Appliquer maintenant », « Publier maintenant » et « Publier cette image » sont grisés pendant une mise en ligne.

## Import dans un dossier de données (livraison 018.6)

- Correction : `fichiers` et `archives` sont deux montages dans le conteneur de Core, un `rename` de l'un à l'autre échoue
  (EXDEV) et l'import répondait « Erreur interne ». L'archive est copiée. Les tests tournent maintenant sur deux montages.
- L'import accepte des fichiers (`chemin` avant chaque fichier), un dossier ou une archive ; `mode` : `ajouter` ou `remplacer`.
  Sur Runtime, le contenu est déplié à côté avant l'échange : une archive abîmée ne détruit rien.

## Supervision et alertes (livraison 019)

- L'agent envoie toutes les minutes (`POST /api/agent/activity`, hors de la boucle des tâches) la mémoire, le processeur
  (100 = un cœur) et le trafic réseau de chaque site, et l'état de Runtime. Core garde une ligne par tranche de 5 minutes pendant
  8 jours (`mesures_sites`, `mesures_runtime`). Onglet « Activité » d'un site, page « Supervision » de l'administration.
- Le trafic compte les octets reçus et envoyés par les conteneurs du site, base de données comprise. Ce n'est pas un nombre de visites.
- Alertes (`alertes`, examinées chaque minute) : agent absent depuis 3 min, site arrêté depuis 2 min ou muet depuis 5 min, sauvegarde en
  échec, espace, Core ou Runtime à plus de 90 % de disque, mémoire de Runtime au-dessus de 95 % pendant 15 min.
  Agent absent ou publication en cours : les alertes des sites sont gelées (pas de fausse alerte en série).
- E-mails : Administration > Réglages (super administrateur). Mot de passe SMTP chiffré, jamais relu, oublié si le serveur ou
  l'identifiant change ; TLS obligatoire. Les super administrateurs reçoivent tout, chaque propriétaire ce qui touche ses sites ; un
  message au début, un autre une fois réglé. Chacun peut les couper dans « Mon compte ». Échec d'envoi : nouvel essai 10 min après.
  Si Core lui-même est éteint, aucune alerte ne part.
- Dossier de configuration vide : « Copier les fichiers de l'image » (tâche `originaux`). L'image n'est pas lancée ; 50 Mo et
  5000 fichiers au plus, liens et fichiers spéciaux écartés dans un conteneur gVisor sans réseau.
- `@fastify/static` passe en version 11 (failles publiées jusqu'à la 10.1.1 : contournement de routes par chemins encodés).
- À installer sur Core **et** sur Runtime (`hostrae-agent-maj`).

## Tests d'évasion (livraison 020)

Failles trouvées en attaquant Hostrae, corrigées et rejouées par les tests :
- **Dossier de sortie remplacé par un lien** (site « construit ») : le code lancé pendant la construction pouvait faire monter par Docker
  n'importe quel dossier de Runtime. Le chemin réel (`sansLien`) doit être celui attendu ; vaut aussi pour les dossiers et fichiers liés.
- **Image d'un autre site** : `hostrae-construit/...` ou un début d'identifiant lançait une image locale. Noms de Hostrae réservés ; une
  image déjà présente ne sert que sous son nom public complet (`presenteSousCeNom`).
- **Archive d'image construite** : refusée si elle porte un autre nom que celui du site (`controlerArchiveImage`).
- **Actions depuis un site hébergé** : `nom.example.com` et l'adresse de Hostrae sont « du même site » pour un navigateur, SameSite ne suffit
  pas. Toute écriture dont `Origin` ou `Sec-Fetch-Site` ne vient pas de l'interface est refusée.
- **Cookie de session** renommé `__Host-hostrae_session` : un site hébergé ne peut plus en poser un. Tout le monde se reconnecte une fois.
- Construction trop longue : son conteneur est maintenant arrêté (il continuait).
- E-mails : le mot de passe est redemandé clairement quand le serveur ou l'identifiant change.

`tests/epreuve-isolation.js` : site Node.js à publier pour vérifier l'isolation réseau sur le vrai serveur (résultat dans ses journaux).
À installer sur Core **et** sur Runtime.

## Noms, base et pare-feu de Runtime (livraison 020.1)

Constaté sur Runtime par le site d'épreuve et `diagnostic-020.sh` ; invisible dans des tests sans gVisor.
- **Noms** : sous gVisor, le service de noms de Docker (127.0.0.11) est injoignable. L'agent monte son `/etc/resolv.conf`
  (`DNS_SITES`, par défaut 1.1.1.1 et 9.9.9.9) et écrit les noms des voisins (`bdd`, services d'un Compose) avec des adresses fixes.
- **Réseaux** : `hostrae-e-<espace>` et `hostrae-r-<site>` remplacent `hostrae-esp-` et `hostrae-c-`, qui n'acceptent pas d'adresse fixe.
  Un site change de réseau à sa prochaine mise en ligne ; les anciens réseaux vides sont retirés au démarrage de l'agent.
- **Base** : un conteneur gVisor ne voit pas un réseau ajouté pendant qu'il tourne. Le relais `hostrae-relais-bdd` (runc, sans droits, code de
  Hostrae) est branché aux espaces à la place de la base et ne transmet que le port 3306.
- **Pare-feu** : `bash /opt/hostrae/agent/hostrae-parefeu enable` (`etat`, `retirer`). Table nftables `hostrae` à part, posée avant Docker
  au démarrage : un site ne peut plus s'adresser à Runtime (SSH) ni envoyer d'e-mails en direct (port 25).
- À installer sur Core **et** sur Runtime, puis republier (ou « Appliquer maintenant ») chaque site.

## Suivi et journaux (livraison 020.2)

Interface seule (Core) : « Arrêter » et « Démarrer » suivent l'opération jusqu'à sa fin ; bouton « Copier » sur les journaux du site, de
construction et de l'administration.

## Langues (livraison 021)

- `lang/fr.json` et `lang/en.json` : `"zone.nom_court": "texte {0}"`, mêmes clés partout, `_meta` (nom affiché, locale des dates et
  nombres). Clé absente : anglais, puis français. Ajouter une langue = ajouter un fichier `<code>.json`.
- `npm run langues` vérifie : clés manquantes, en trop ou inutilisées, valeurs `{0}` incohérentes.
- Choix par personne (`utilisateurs.langue`, « Mon compte ») ; page de connexion : navigateur ou boutons en bas ; un nouveau compte garde
  la langue de sa page d'invitation. `DEFAULT_LANGUAGE` (`.env`) : langue sans autre indication, `fr` par défaut.
- Navigateur : `tr('clé', valeurs…)`, textes chargés par `/lang-<code>.js`. Quantités : `pluriel(n, 'unit.file')` avec « un|plusieurs ».
- Core et agent : `tr()` produit un texte **neutre** (clé + valeurs entre caractères de contrôle), enregistré tel quel (journal, alertes,
  états, journaux de construction) et traduit à la lecture (`preSerialization`) ou à l'envoi de l'e-mail. Ne jamais comparer un texte :
  comparer sa clé. Les journaux techniques des conteneurs restent tels quels.
- À installer sur Core **et** sur Runtime, Core d'abord.

## Adresses en anglais (livraison 021.2)

- Pages (`#/account`, `#/space/3`, `#/site/12/files`, `#/admin/users`, `/reset-password`…), API (`/api/sites/12/publish`) et paramètres
  (`?folder=`, `?period=7d`). Les anciennes adresses des pages (e-mails, favoris) redirigent. L'adresse du webhook GitHub ne change pas.
- Textes enregistrés en français avant la 021 : convertis une fois au démarrage (`src/anciens-textes.ts`), donc traduits à la lecture.
- Core accepte encore les anciennes adresses de l'agent (`adresseAgent`, index.ts) : installer Core d'abord, puis Runtime.

## Limite de requêtes par visiteur (livraison 022)

- Valeur générale (`reglages.protection.requetes`, 50 par seconde) et valeur propre à un site (`sites.limite_requetes`, NULL = générale,
  0 = aucune), réglées par un administrateur. Pointe autorisée : quatre fois la valeur. Au-delà : erreur 429 pour ce visiteur seulement.
- Core donne les limites en réponse à l'état envoyé par l'agent (toutes les 30 s) ; l'agent écrit `/opt/hostrae/traefik/limites.yml`,
  que Traefik relit tout seul : une route prioritaire par site en marche, vers le service déjà déclaré par le conteneur. Rien à republier.
- Préparation unique de Traefik sur Runtime : `bash /opt/hostrae/agent/hostrae-limites enable` (`retirer`, `etat`). Écrit
  `compose.override.yaml` à côté du fichier de Traefik, jamais modifié ; quelques secondes de coupure ; retour automatique en cas d'échec.
  Changer ensuite les options de Traefik : `retirer`, modifier son compose, puis `activer`.
- Adresse du visiteur : la dernière de `X-Forwarded-For`. Traefik doit donc faire confiance au reverse proxy (`forwardedHeaders.trustedIPs`),
  et seulement à lui. Les adresses IPv6 sont comptées une par une.
- Refus : journal de Traefik réduit aux erreurs 429 (10 Mo au plus), compté par l'agent, par minute dans `refus_sites` (8 jours).
  Alerte `limite:<site>` : 100 refus par minute pendant 3 des 10 dernières minutes.
- L'agent rebranche Traefik sur les réseaux des sites s'il a été recréé (mise à jour de son image, par exemple).
- Ce n'est pas une protection contre une attaque distribuée qui sature la connexion Internet.

## Configuration (livraison 023)

- Rien de propre à une installation dans le code : `.env` sur Core (`.env.example`) et `agent.env` sur Runtime (`agent/agent.env.example`).
  Obligatoires : `SITES_DOMAIN`, `HOSTRAE_URL`, `TRUSTED_PROXIES` (Core), `CORE_URL` (agent). Absent ou invalide : Core refuse de démarrer
  et dit quel réglage corriger. Les anciens noms français des réglages facultatifs restent acceptés.
- Cloudflare facultatif : sans `CLOUDFLARE_DNS_TOKEN` ni `CLOUDFLARE_ZONE_ID`, un nom est comparé aux sites, aux anciennes adresses, aux noms
  réservés et à l'adresse de Hostrae. Avec : aussi à la zone DNS.
- `TIMEZONE` : fuseau de l'heure des sauvegardes de la nuit (Europe/Paris par défaut).
- Supervision : avertissement si l'adresse reçue pour un visiteur est celle de Cloudflare ou du reverse proxy.


## Style, cartes, visites, mot de passe oublié (livraison 024)

- Style : `web/app.css`, police Schibsted Grotesk servie par Core (`web/polices`, licence OFL). Clair et sombre, ordinateur et téléphone
  (menu en bas de l'écran). Les couleurs sont des variables en tête du fichier.
- Cartes de « Mes sites » : le contenu (visites, image, ressources, activité récente, rien) est propre à chaque personne (table `cartes`) ;
  la couleur et l'image sont communes au site. Une publication, une suspension ou une panne passe toujours avant le contenu choisi.
  L'image est réduite par le navigateur et rangée dans `FILES_DIR/.cartes`.
- Visites : Traefik écrit les requêtes dans `/opt/hostrae/traefik-journal`, l'agent les lit puis efface le fichier toutes les 30 secondes. Une visite =
  une page ouverte par un navigateur (robots connus écartés), comptée de nouveau après 30 minutes sans page. Seul le total de chaque jour est gardé :
  aucune adresse, aucun cookie. À activer une fois sur Runtime : `bash /opt/hostrae/agent/hostrae-limites enable` (remplace la préparation de la 022).
  Le total est une estimation : deux personnes avec la même adresse et le même navigateur comptent pour une.
- Mot de passe oublié : lien par e-mail, valable une heure, une seule fois ; même réponse que l'adresse existe ou non ; trois par heure et par compte.

## Installation sur une seule machine (livraison 025)

- `install.sh` (installe, reprend, met à jour, revient en arrière) et [install.md](install.md). Services en plus de `compose.yaml` : `compose.single.yaml`,
  activé par `COMPOSE_FILE` dans `.env`. L'installation séparée (Core et Runtime) ne s'en sert pas.
- Réseau `hostrae0` à adresses fixes (`SINGLE_NET`, 10.214.0.0/24) : Core .2, Traefik .3 ; ils ne croient que .1 (la machine, donc Caddy) sur
  l'adresse du visiteur. Caddy est sur le réseau de la machine : adresses réelles en IPv4 et IPv6. Aucun port publié à part 80 et 443.
- Traefik lit Docker à travers un filtre en lecture seule (`hostrae-docker-api`). `hostrae-parefeu enable single-machine` : un site ne joint ni la
  machine (sauf 80 et 443), ni Core, ni le réseau local.
- Mise à jour : base enregistrée dans `/opt/hostrae/backups` (cinq dernières) ; si Core ne démarre pas, ancienne version et ancienne base remises.
- Journaux des sites et de la base partagée : 30 Mo au plus par conteneur (agent). S'applique à la prochaine mise en ligne de chaque site.
- Adresse d'un site (création, renommage) : encadré libre / pris / vérification, vérifié pendant la frappe aussi au renommage.
- Ligne de commande en anglais : `create-super-admin`, `reset-password`, `has-super-admin` (anciens noms acceptés).

## Réglages de l'installation (livraison 026)

- Administration > Réglages, super administrateur seulement (`src/installation.ts`, `GET|PATCH /api/admin/installation`) : fuseau horaire, langue
  par défaut, envoi le plus gros, versions gardées, Cloudflare (essayé avant d'être enregistré, jeton chiffré et jamais renvoyé), construction
  depuis un Dockerfile, DNS des sites. Rangés dans `reglages` (`installation.*`), ils l'emportent sur `.env` et `agent.env`, qui valent tant que
  rien n'est enregistré. L'agent les reçoit en réponse à son état, dans la minute.
- Restent dans `.env` : domaine, adresse, reverse proxy, base, jeton de l'agent.
- Domaine changé dans `.env` : constaté au démarrage, tous les sites publiés sont signalés « à appliquer ». « Appliquer à tous »
  (`POST /api/admin/apply-all`) remet en ligne les sites en marche dont un réglage a changé. Étapes complètes : [domain.md](domain.md).

## Aperçu avant publication (livraison 028)

- Bouton « Aperçu » à côté de « Publier » (`src/apercu.ts`, `src/routes/apercu.ts`, table `apercus`) : les fichiers non publiés tournent dans un
  conteneur à part, à l'adresse `preview-…` du domaine, une heure au plus. Publier le site, l'arrêter ou le supprimer ferme l'aperçu. Un seul par
  espace. Pas pour les images Docker ni Compose.
- Mêmes protections qu'un site (gVisor, réseau de l'espace, 512 Mo), mais **hors** de la mémoire partagée de l'espace : un aperçu ne gêne pas les sites en ligne.
- Le nom de l'aperçu se devine par les registres de certificats : c'est la clé du lien qui protège. Traefik demande à Core à **chaque** requête
  (`forwardAuth` vers `/api/preview/check`) ; la clé passe du lien à un cookie, puis disparaît de l'adresse. `noindex` partout.
- Traefik doit donc joindre Core. Par défaut l'adresse de l'agent (`CORE_URL`), sinon `PREVIEW_CHECK_URL` dans `agent.env`.
- Base de données : copie temporaire (500 Mo au plus) avec son propre compte, écrite par ce compte et jamais en root, effacée à la fin.
- Les variables sont celles du site, avec `HOSTRAE_PREVIEW=1` en plus : un code peut s'en servir pour ne pas envoyer de vrais e-mails.
- 028.1 (`src/porte.ts`) : les sites sortent avec l'adresse de Runtime, que le pare-feu laisse joindre Core pour l'agent. Trouvé par l'épreuve d'isolation :
  un site atteignait la page de connexion sans passer par le reverse proxy. Core apprend l'adresse qui se sert du jeton de l'agent et n'y sert plus que
  `/api/agent/*` (jeton exigé), `/api/preview/check` et `/health`. L'épreuve vérifie maintenant ces réponses (port en dernier dans `cibles.json`).

## Invitations par e-mail (livraison 029)

- `src/invitations.ts` : l'invitation part par e-mail si l'envoi est réglé ; le lien reste montré une fois à qui invite. « Renvoyer » (en attente ou
  expirée) crée un nouveau lien de 7 jours et annule l'ancien, car seule l'empreinte est en base. Deux minutes au moins entre deux envois.
- Freins, en mémoire : 5 messages par adresse et par jour, 20 par utilisateur (administrateurs exceptés). Un nom de compte qui contient une adresse
  web n'est pas repris dans le message : l'e-mail du compte le remplace. Le détail d'un échec n'est montré qu'à l'administration.
- `src/gabarit.ts` : tous les e-mails partent en HTML et en texte simple, sans image distante (rien à débloquer, aucune ouverture suivie).
- 029.1 : miniature des liens dans les messageries (balises `og:`, `web/partage.png`), avec un texte propre aux invitations et aux mots de passe oubliés.
- 029.2 : la supervision liste tous les sites (avant, seulement ceux mesurés depuis un quart d'heure) et nomme les propriétaires ; sur téléphone, le menu de l'administration est en bas.
- 029.3 : mini-courbes de charge et de trafic (24 h) sur chaque ligne de la supervision ; échelle propre à chaque site, avec un plancher (10 % et 100 Ko par demi-heure).
- 029.4 : recherche, filtres par état et 20 lignes au départ pour les listes de sites de l'administration (`listeDeSites`), au-delà de 10 sites ; plus de limite à 500.

## Noms de domaine des utilisateurs (livraison 030)

- `src/domaines.ts`, table `domaines`. Le propriétaire ajoute `www.align.com` dans les réglages de son site et crée un CNAME vers `align.<domaine>`.
  Ce CNAME nomme le site : c'est la preuve. À défaut (domaine nu, CNAME caché), un TXT `_hostrae.<domaine>`. Rien n'est demandé à Cloudflare avant.
- Deux sites peuvent attendre le même domaine ; seul celui que le DNS nomme l'obtient. Changer le CNAME et vérifier suffit à changer de site.
- Mode `cloudflare` : « custom hostname » avec `custom_origin_server` = `domains.<domaine>`. Cloudflare se présente au proxy avec ce nom (couvert par le
  certificat `*.<domaine>`) et garde le domaine du visiteur dans `Host`. Mode `direct` : certificat à la demande par le Caddy fourni.
- Lecture du DNS par HTTPS (`DNS_CHECK_URL`). Suivi : chaque minute la première heure, puis 10 minutes, puis chaque heure, abandon à 14 jours. Actif : une fois par jour.
- Supprimer un site ne laisse rien chez Cloudflare : la ligne reste sans site, et le suivi la retire.
- Agent : une seule route par site pour toutes ses adresses (limite et visites comptées ensemble), écrite dans `limites.yml`. Renvoi temporaire (302/307) vers
  l'adresse principale, jamais permanent : un navigateur le garderait en mémoire après un changement d'avis.
- 100 domaines par installation (`CUSTOM_DOMAINS_MAX`), pour ne jamais être facturé ; 5 par site.
- 030.1 : étapes annoncées avant l'ajout, nuage gris pour les domaines gérés chez Cloudflare, enregistrement à supprimer après un retrait ; « Vérifier maintenant »
  aussi sur un domaine actif, avec la date du dernier contrôle. Un nom effacé à la main chez Cloudflare est recréé.
- 030.2 : aide au choix du mode, où trouver l'identifiant de zone et le jeton, lien vers le guide, étapes propres à `install.sh` ou à son propre reverse proxy.

## Redémarrage de Runtime (030.3)

- Défaut présent depuis la 024 : l'agent demandait à Traefik de rouvrir son journal par `docker kill --signal USR1`. Docker note alors le conteneur comme arrêté
  volontairement, et `unless-stopped` ne le relance plus au démarrage de la machine : tous les sites étaient coupés. Le signal passe maintenant par
  `docker exec`, et l'agent relance Traefik à son propre démarrage s'il le trouve arrêté.
- `install.sh` avertit si le processeur ne montre pas x86-64-v2 (VM Proxmox sans type de processeur) : `sharp` ne démarre pas.
