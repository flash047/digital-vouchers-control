# Digital Vouchers Control

Application de contrôle des bons (paiements numérotés ASTEN RPOS : bons d’achat, et au besoin chèques cadeaux…) pour les **magasins PROSUMA qui n’ont pas ASTEN comme système d’encaissement**. Dans ces magasins, la caisse ne peut pas interroger ASTEN : l’hôtesse vérifie donc chaque bon dans l’application avant de l’accepter.

Construite sur le socle technique décrit dans [docs/SOCLE-ASTEN.md](docs/SOCLE-ASTEN.md) (client RPOS, simulateur, module d’anomalies, sécurité, tests), dont elle reprend les briques éprouvées.

## Rôles

| Rôle | Menu | Ce qu’il peut faire |
|---|---|---|
| **Hôtesse** | Vérifier un bon · Mon compte | Scanner ou saisir un bon, lire le verdict et, s’il est utilisable dans son magasin, le **brûler** au moment de l’accepter. Rattachée à un seul magasin. |
| **RAF** (responsable administratif et financier) | Vérifier un bon · Tableau de bord financier · Mon compte | Rattaché à **un** magasin. Vérifie les bons (sans les brûler : le brûlage se fait au comptoir) et suit le **chiffre d’affaires réglé en bons brûlés** dans son magasin, avec récapitulatif **PDF**. |
| **Superviseur** | + Tableau de bord · Anomalies · Historique des vérifications | Tout ce que fait l’hôtesse, plus le **module des anomalies** pour anticiper et réagir : examen, classement motivé, désactivation d’un bon suspect, reclôture d’un bon rouvert. Fiche complète de chaque bon. Rattaché à un magasin (il ne voit que celui-ci) ou à aucun (tout le parc). |
| **Administrateur** | + Magasins · Comptes · Journal d’activité | Tous les droits. |

## Vérification d’un bon

1. L’hôtesse scanne le code-barres (douchette USB, qui saisit la référence et valide ; ou caméra de la tablette sur les navigateurs compatibles) ou tape la référence.
2. L’application lit le bon **en direct** chez ASTEN (`GET api_loy/np/?reference=…`) et affiche un verdict en couleur :

| Verdict | Couleur | Peut être accepté ? |
|---|---|---|
| Utilisable | vert | oui |
| Utilisable, mais déjà jugé utilisable dans un autre magasin | **orange** | seulement après accord du superviseur |
| Déjà utilisé (date et magasin) · Désactivé · Expiré · Non valable dans ce magasin · Inconnu · Référence en double | rouge | non |
| Pas encore utilisable | orange | non |
| ASTEN injoignable (dernier état connu affiché, non confirmé) | orange | non, sauf accord du superviseur |

Les contrôles suivent l’ordre de la caisse RPOS : clôture, date de disponibilité, date de fin, magasins autorisés (comparés **en texte** au code ASTEN du magasin).

3. Chaque vérification est enregistrée (table en ajout seul) : c’est la preuve du contrôle. Le bon entre alors en **surveillance** pendant 30 jours.

## Brûler un bon

**Type de caisse du magasin** (Magasins → Modifier, ou colonne `Type de caisse` de l’import) : **Autre** (par défaut) = les bons se brûlent dans l’application ; **ASTEN** = l’hôtesse vérifie le bon mais le brûlage se fait en l’encaissant sur la caisse ASTEN (pas de bouton « Brûler », refus côté serveur). Pour une hôtesse, la référence du bon est affichée **masquée** façon carte bancaire (`9402 •••• •••• •••• 0203`) ; les autres rôles la voient en entier.

Quand le bon est **utilisable dans son magasin**, l’hôtesse appuie sur **Brûler le bon**, saisit le **numéro du ticket de caisse (obligatoire)** puis confirme, au moment de l’accepter. Sans numéro de ticket valide (1 à 40 caractères : chiffres, lettres, espace, `-`, `/`, `.`), rien n’est brûlé. L’application :

1. relit le bon chez ASTEN et refait tous les contrôles pour le magasin de l’hôtesse ;
2. le clôture sur le serveur fidélité **rLoy** (`PATCH api_loy/np/<id>/` avec `closure_date` = maintenant et `closure_shop` = code ASTEN du magasin), exactement comme une caisse ASTEN ; rLoy **rediffuse** la clôture aux autres magasins, où le bon sera refusé ;
3. relit le bon pour **confirmer** la clôture, puis affiche « Bon brûlé : vous pouvez l’accepter ».

| Cas | Ce qui se passe |
|---|---|
| Bon **non autorisé dans le magasin** | Bandeau rouge « ne l’acceptez pas et ne le brûlez pas » à la vérification, sans bouton de brûlage ; alerte grave au superviseur. Une tentative de brûlage est refusée (le bon reste ouvert chez ASTEN) et alertée elle aussi. |
| Bon déjà brûlé, ou brûlé au même moment sur un autre poste | Refusé : un seul brûlage par bon (index unique en base). |
| ASTEN refuse ou ne répond pas | Bon **non** brûlé : l’hôtesse ne l’accepte pas sans l’accord du superviseur. |
| Clôture envoyée mais non confirmée | « Ne remettez pas la marchandise » ; alerte grave au superviseur, qui relit le bon depuis sa fiche. |

Chaque brûlage est conservé avec son numéro de ticket (table `Redemption` : jamais supprimée, figée une fois terminée ; ticket obligatoire en base pour tout nouveau brûlage) et visible sur la fiche du bon, au tableau de bord, dans le tableau financier et le PDF du RAF, et dans le journal d’activité. Seuls les comptes rattachés à un magasin peuvent brûler. `REDEEM_ENABLED=false` ramène l’application à la lecture seule.



## Tableau de bord financier (RAF)

Le RAF d’un magasin suit le chiffre d’affaires réglé en bons d’achat **brûlés dans son magasin** (il ne voit aucun autre magasin ; l’administrateur voit chaque magasin ou tout le parc) :

- période au choix : aujourd’hui, 7 derniers jours, mois en cours, mois précédent, ou dates libres (jusqu’à 366 jours) ;
- chiffres clés : CA en bons brûlés, nombre de bons, montant moyen, **comparaison avec la période précédente** de même durée ;
- CA par jour (graphique), répartition par hôtesse, détail de chaque bon brûlé avec son **numéro de ticket** (rapprochement avec la caisse) ;
- **brûlages à confirmer** (clôture non confirmée par ASTEN) affichés à part, hors CA ;
- **récapitulatif PDF** (A4, téléchargé depuis le tableau de bord) : en-tête du magasin et de la période, chiffres clés, CA par jour, par hôtesse, points d’attention, détail des bons, pagination. Chaque édition est journalisée.

Seuls les brûlages **confirmés par relecture chez ASTEN** et exprimés en FCFA entrent dans le CA, à la date de clôture chez ASTEN ; les bons en pourcentage ou en points sont signalés à part.

## Tableau de bord des superviseurs : bons dans ASTEN

La carte **Bons dans ASTEN** donne le nombre total de bons (types `ASTEN_NP_TYPES`, tous magasins) et leur répartition : **utilisables**, **utilisés**, **expirés non utilisés**, **pas encore utilisables**, **désactivés**, avec le nombre de bons brûlés dans l’application.

Les chiffres sont comptés **en direct chez ASTEN**, sans copie de sa base : cinq requêtes par type, lues dans le champ `count` de la pagination (`page_size=1`), avec les filtres `closed`, `closure_shop=LOY`, `expiration_date_1` (« avant ») et `available_date_0` (« après »). Le résultat est gardé 2 minutes (`ASTEN_CENSUS_SECONDS`) ; le bouton **Actualiser** relit tout de suite. Si ASTEN ne répond pas, le dernier comptage réussi reste affiché avec un avertissement. Constaté sur la recette (04/12/2026) : `count` présent ; les filtres de date s’écrivent en plage `_0` / `_1` (`__lt`, `__gt` sont ignorés) ; aucun filtre sur `available_date` n’est pris en compte : les bons pas encore utilisables sont alors comptés parmi les utilisables, et la carte l’indique.

## Import en masse des magasins et des comptes (administrateur)

Menu **Import** : pour équiper tout le parc (50 magasins, quelques centaines de comptes) sans saisie une à une.

1. **Magasins** : fichier avec les colonnes `Nom` (obligatoire), `Code ASTEN`, `Ville`. Un magasin déjà présent (même code ASTEN, sinon même nom) est mis à jour.
2. **Comptes** : colonnes `E-mail`, `Nom complet`, `Rôle` (Hôtesse, RAF, Superviseur, Administrateur) et `Magasin` (code ASTEN ou nom ; obligatoire pour une hôtesse et un RAF). Un compte dont l’e-mail existe déjà n’est pas modifié.

Chaque étape propose un **modèle à télécharger**. Excel : enregistrer au format « CSV (séparateur : point-virgule) » ou « CSV UTF-8 » (les deux encodages sont reconnus, la virgule aussi). L’**aperçu** contrôle chaque ligne (doublons dans le fichier, code invalide, magasin inconnu ou désactivé, rôle sans magasin…) sans rien enregistrer ; l’import n’est possible que sans erreur et se fait en **tout ou rien** (transaction). Les comptes créés reçoivent un mot de passe temporaire, à changer à la première connexion : ils ne sont donnés **qu’une fois**, dans un fichier CSV à télécharger tout de suite (identifiant, magasin, mot de passe) et ne sont pas journalisés. 2 000 lignes au plus par fichier. Les imports figurent au journal d’activité (`store.import`, `user.import`).

## Module des anomalies (superviseurs)

**Un bon utilisable ne déclenche jamais d’alerte**, même vérifié dans plusieurs magasins ou plusieurs fois : la vérification ne fait que lire ASTEN, c’est le brûlage (clôture chez ASTEN) qui utilise le bon. Ce qui est remonté : les **tentatives de brûlage refusées**, les bons non utilisables présentés et les anomalies constatées chez ASTEN.

| Anomalie | Gravité | Détectée | Conduite proposée |
|---|---|---|---|
| Tentative de réutilisation (bon déjà utilisé présenté) | grave | à la vérification | vérifier le refus, identifier le porteur |
| Bon désactivé présenté (perdu, volé) | grave | à la vérification | refuser, prévenir la sécurité |
| **Bon présenté dans un magasin où il n’est pas autorisé** | grave | à la vérification | s’assurer qu’il a été refusé |
| **Tentative de brûler un bon non utilisable ici** | grave | au brûlage | le bon n’est pas clôturé ; vérifier pourquoi |
| **Bon brûlé non confirmé par ASTEN** | grave | au brûlage | relire le bon ; le faire clôturer ou le désactiver |
| Bon utilisé rouvert chez ASTEN | grave | surveillance | **reclôturer** avec l’utilisation d’origine (bouton) |
| Utilisation modifiée chez ASTEN (cas rLoy du socle) | grave | surveillance | signaler à ASTEN |
| Série de références inconnues (5 en 1 h par compte) · Référence en double chez ASTEN · Date de fin modifiée · Utilisé après sa date de fin | à surveiller | vérification / surveillance | voir l’écran |

- Une seule alerte ouverte par bon et par constat (index unique partiel) ; les constats suivants incrémentent un compteur. Une alerte classée ne réapparaît pas, sauf si le fait se reproduit (nouvelle tentative, bon de nouveau réutilisable).
- Les alertes graves partent aussi par e-mail et/ou webhook (file d’envoi avec relances), avec un bandeau rouge dans l’application.
- **Désactiver le bon** clôture le NP chez ASTEN avec le magasin `LOY` : il est refusé partout (motif obligatoire, journalisé). Réglable : `SUPERVISOR_CAN_DEACTIVATE=false` retire cette possibilité.
- La santé de la liaison ASTEN est surveillée : au-delà de 10 min sans synchronisation réussie, bandeau et alerte.

## Architecture

Docker Compose, aucun Node ni PostgreSQL à installer (Docker Desktop + WSL 2 sous Windows).

| Service | Rôle |
|---|---|
| `web` | React + Vite servi par nginx non root (CSP stricte, relais `/api`) — port `127.0.0.1:8100` |
| `api` | NestJS : sessions, rôles, vérifications, anomalies, journal d’activité, Swagger (`/api/docs`) |
| `worker` | Surveillance des bons vérifiés (synchronisation incrémentale `updated_at_0` + contrôle tournant), alertes, santé de la liaison. **N’écrit jamais chez ASTEN** (seuls le brûlage et les actions des superviseurs écrivent, depuis l’API). |
| `asten` | Simulateur de l’API RPOS (tests et démonstration), avec un jeu de bons de démonstration |
| `db` / `migrate` | PostgreSQL 16, migrations Prisma |
| `test` / `backup` (profils) | Test de bout en bout · sauvegarde `pg_dump` |

Protections en base : tables `Verification`, `VoucherEvent` (historique des états ASTEN) et `AuditLog` en **ajout seul** (triggers refusant UPDATE, DELETE, TRUNCATE) ; première utilisation constatée d’un bon **immuable** ; une hôtesse a toujours un magasin (contrainte CHECK).

## Démarrer

```powershell
Copy-Item .env.example .env   # puis remplacer les valeurs « … » (mots de passe forts)
docker compose up -d --build --wait
```

Ouvrir http://localhost:8100 et se connecter avec `ADMIN_EMAIL` / `ADMIN_PASSWORD`. Ensuite : créer les **magasins** (avec leur code ASTEN), puis les **comptes** (mot de passe temporaire affiché une fois, changement imposé à la première connexion).

### Production (serveur Linux)

`compose.prod.yaml`, ajouté à `compose.yaml`, apporte :
- un proxy HTTPS (Caddy) ;
- des sauvegardes quotidiennes vérifiées, avec rotation et alerte en cas d'échec ;
- un cookie réservé à HTTPS et Swagger coupé ;
- l'arrêt du simulateur.

Le worker envoie aussi un signal de vie (`HEARTBEAT_URL`) à un service de surveillance externe. Scripts : `scripts/deploy.sh` (sauvegarde, mise à jour, retour arrière), `backup.sh`, `restore.sh`, `test-restauration.sh`. Tout est décrit dans [docs/EXPLOITATION.md](docs/EXPLOITATION.md).

### Bons de démonstration (simulateur, `ASTEN_SIM_SEED=true`)

Le simulateur reproduit la recette ASTEN (relevé du 04/12/2026) : mêmes champs et formats (dates sans fractions nulles, `iso_deleted_at` vide, `extras` vides, choix `{ display_name, value }`), mêmes filtres appliqués (`np_type`, `closed`, `is_deleted`, `closure_shop`, `issuing_shop`, `reference` et `__in` / `__icontains` / `__startswith`, plages `_0` / `_1` sur `created_at`, `updated_at`, `closure_date`, `issuing_date`, `expiration_date`) et mêmes filtres **ignorés sans erreur** (`__lt` / `__gt` sur les dates, `available_date`, `available_shops`, `amount_type`, `original_amount`…). Sans `is_deleted`, les bons supprimés sont renvoyés.

| Référence | Cas |
|---|---|
| `94020000000000000001` à `…0006` | utilisables (10 000 à 50 000 FCFA) |
| `94020000000000000011` | déjà utilisé (magasin 050) |
| `94020000000000000012` | expiré |
| `94020000000000000013` | désactivé |
| `94020000000000000014` | pas encore utilisable |
| `94020000000000000015` | réservé au magasin 050 |
| `94020000000000000016` | référence en double chez ASTEN |
| `94020000000000000017` | avoir (autre moyen de paiement) |
| `94020000000000000018` | réservé au magasin 245 |
| `94020000000000000019` | réservé aux magasins 035, 295, 120, 245 et MA-GM-HYH-065 (comme les bons de la recette) |
| `94020000000000000020` | supprimé chez ASTEN (ignoré par l’application) |

Compte RAF de démonstration : `raf.cocody@dvc.local` (Magasin démo Cocody).

Simuler un passage en caisse ASTEN : `.\scripts\simuler-passage-caisse.ps1 -Reference 94020000000000000002` — ajouter `-Annuler` pour rouvrir le bon.

### Passer sur la recette ASTEN

Dans `.env` : `ASTEN_URL` et `ASTEN_TOKEN` fournis par ASTEN (le simulateur reste utilisé par les tests), puis `docker compose up -d`. Vérifier `ASTEN_NP_PATH`, `ASTEN_NP_TYPES` et les codes magasin avec ASTEN.

## Tests

| Niveau | Contenu | Quand |
|---|---|---|
| Unitaires (Vitest : 60 backend, 3 frontend) | verdicts (ordre caisse, magasins en texte, doublons, autres types), règles d’anomalies, import CSV, client RPOS (pagination, redirection d’hôte refusée, erreurs), moteur du simulateur, sécurité, alertes | à chaque construction d’image (une image qui échoue aux tests n’existe pas) |
| Bout en bout (`node --test`, 19 scénarios) | rôles et CSRF, verdicts, **RAF** (vérifie sans brûler, CA de son seul magasin, PDF), **brûlage** (clôture au nom du magasin, refus ailleurs, double brûlage simultané, bon non autorisé alerté), réutilisation, **bon utilisable sans alerte** (plusieurs magasins, vérifié puis utilisé en caisse ASTEN), réouverture + reclôture, classement, désactivation, doublon, périmètre des superviseurs, export, **import CSV** (aperçu, tout ou rien, mots de passe non journalisés), journal, magasin désactivé | CI + avant livraison |

Lancer le test de bout en bout dans un projet isolé (données détruites à la fin) :

```powershell
$env:ASTEN_SYNC_INTERVAL_SECONDS = 3; $env:APP_PORT = 8101
docker compose -p dvc-e2e up -d --build --wait
docker compose -p dvc-e2e --profile test run --rm --build test
docker compose -p dvc-e2e --profile test down -v
```

## Sécurité

Reprise du socle : mots de passe scrypt, sessions côté serveur (cookie `HttpOnly`, `SameSite=Strict`, empreinte SHA-256), verrouillage après échecs, limitation de débit, CSRF par en-tête, garde globale (tout est privé sauf `@Public()`), validation stricte, journal d’activité en ajout seul avec secrets masqués, conteneurs non root, interface exposée sur `127.0.0.1`. Les hôtesses d’un magasin désactivé sont déconnectées.

Production : voir [docs/EXPLOITATION.md](docs/EXPLOITATION.md). HTTPS, cookie sécurisé et Swagger coupé sont imposés par `compose.prod.yaml`. Les sauvegardes sont automatiques ; leur copie hors du serveur (`BACKUP_DIR` sur un NAS) et le test de restauration mensuel restent à la charge de l’exploitation.

## À valider avant la mise en service

1. **Brûlage chez ASTEN (à confirmer avec ASTEN avant la mise en service)** :
   - autorisation pour cette application de clôturer les NP sur rLoy (`PATCH api_loy/np/<id>/`) au nom des magasins sans ASTEN, et que ces codes magasin soient acceptés comme `closure_shop` ;
   - **rediffusion** des clôtures de rLoy vers les serveurs magasin (l’incident décrit dans le socle venait de là) : sans elle, une caisse ASTEN pourrait encore accepter un bon brûlé ;
   - comportement de rLoy face à un NP **déjà clôturé** : le simulateur refuse la seconde clôture, comme une caisse ; si rLoy l’accepte et écrase la date, l’application relit le bon juste avant et juste après la clôture, et l’historique des états garde la trace des deux utilisations, mais une clôture faite en caisse à la même seconde ne peut pas être empêchée.
2. Avec ASTEN : codes magasin (« ID Cyrus ») des magasins sans ASTEN et leur présence dans `available_shops` ; autorisation d’écrire la clôture `LOY` (désactivation par les superviseurs) ; quotas de lecture.
3. Types de paiements numérotés acceptés en magasin (`ASTEN_NP_TYPES`) et seuils des règles (`RULE_*`).
