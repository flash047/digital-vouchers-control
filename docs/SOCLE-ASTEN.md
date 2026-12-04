# Socle technique — intégration ASTEN RPOS, simulateur, anomalies, sécurité et tests

Document de référence pour démarrer une nouvelle application raccordée à l’API **RPOS d’ASTEN Retail** (paiements numérotés : bons d’achat, avoirs, chèques cadeaux…). Il rassemble ce qui a été appris, construit et éprouvé sur un premier projet de bons d’achat (décembre 2026), sans rien de propre à l’entité d’origine : **les identités, URL, magasins, préfixes et secrets sont à redéfinir pour la nouvelle entité**.

Sommaire :
1. [Architecture de référence](#1-architecture-de-référence)
2. [L’API ASTEN RPOS : ce qu’il faut savoir](#2-lapi-asten-rpos--ce-quil-faut-savoir)
3. [Transmission fiable (worker)](#3-transmission-fiable-worker)
4. [Synchronisation des statuts](#4-synchronisation-des-statuts)
5. [Module de détection d’anomalies](#5-module-de-détection-danomalies)
6. [Alertes hors de l’application et surveillance](#6-alertes-hors-de-lapplication-et-surveillance)
7. [Le simulateur ASTEN](#7-le-simulateur-asten)
8. [Sécurité](#8-sécurité)
9. [Tests](#9-tests)
10. [Grands volumes : leçons de l’essai de charge](#10-grands-volumes--leçons-de-lessai-de-charge)
11. [Questions à poser à ASTEN dès le départ](#11-questions-à-poser-à-asten-dès-le-départ)
12. [Liste de contrôle de démarrage](#12-liste-de-contrôle-de-démarrage)

---

## 1. Architecture de référence

Pile éprouvée, entièrement sous Docker Compose (aucun Node ni PostgreSQL à installer sur le poste ; fonctionne sous Windows avec Docker Desktop + WSL 2) :

| Service | Rôle |
|---|---|
| `web` | React + Vite + React Router + TanStack Query, servi par **nginx non root** ; nginx relaie `/api` et pose les en-têtes de sécurité (CSP…). |
| `api` | **NestJS** : sessions, rôles, validation stricte, journal d’activité, Swagger. |
| `worker` | Processus séparé : transmission à ASTEN, synchronisation des statuts, détection d’anomalies, envoi des alertes, tâches lourdes (documents). |
| `asten` | **Simulateur de l’API RPOS** (même image que l’API, autre commande). |
| `db` / `migrate` | **PostgreSQL 16** ; **Prisma** applique les migrations (`prisma migrate deploy`) avant le démarrage de l’API. |
| `test` (profil) | Test de bout en bout exécuté contre la pile complète. |
| `backup` (profil) | `pg_dump` ponctuel. |

Principes :
- **L’API ne parle jamais à ASTEN pendant une saisie métier** : elle enregistre l’intention en base ; le worker transmet, relance et rapproche. Une panne d’ASTEN ne bloque pas les utilisateurs.
- **Un seul fichier de config** : variables d’environnement (`.env`, modèle `.env.example`), valeurs par défaut dans `compose.yaml` ; blocs YAML partagés (`x-backend-env`, `x-documents-env`) fusionnés avec `<<: [*a, *b]`.
- **Une image backend** pour `api`, `worker`, `asten`, `migrate`, `test` : la construction exécute **lint + tests unitaires + compilation** ; une image qui échoue aux tests n’existe pas.
- Fuseau `TZ: UTC` partout ; l’affichage convertit (`Africa/Abidjan` = UTC, sans heure d’été).

---

## 2. L’API ASTEN RPOS : ce qu’il faut savoir

Documentation de référence : **RPOS API 3.0.16-28** (PDF fourni par ASTEN). Paragraphes utiles : § 2.1–2.7 (conventions), § 2.4 (authentification), § 3.154 (paiements numérotés `np`), § 3.29 (`code_identifier`, reconnaissance des codes en caisse), § 3.35–3.39 (coupons), § 4.9 (serveur fidélité).

### 2.1 Conventions HTTP

| Sujet | Comportement constaté |
|---|---|
| Authentification | `Authorization: Token <jeton>` (recommandé) ou HTTP Basic. 401/403 = jeton à corriger. |
| URI | **Toujours terminées par `/`** ; sinon redirection **308** (suivre la redirection, ou mieux : toujours mettre le `/`). |
| Format | JSON UTF-8 ; `Content-Type: application/json` obligatoire sur les écritures (sinon 415). |
| Chemin des NP | **`api_loy/np/`** (serveur fidélité rLoy, confirmé par ASTEN) ; `api/np/` existe sur les serveurs magasin. Le rendre réglable (`ASTEN_NP_PATH`). |
| Pagination (recette) | `{ next_page, previous_page, current_page, final_page, page_size, count, results }` où **`next_page` est un numéro de page** (pas une URL). Accepter aussi `{ count, next, previous, results }` et une liste simple. `page_size` jusqu’à 500–1000. |
| Erreurs | `{ "champ": ["message"] }` ou `{ "detail": "…" }` (style Django REST Framework). Les mettre en forme pour l’utilisateur. |
| Champs « choix » | La recette renvoie `{ "display_name": "bon achat", "value": 4 }` au lieu de `4` : toujours lire via une fonction `choiceValue()` qui accepte les deux. |
| Dates | Format `2026-08-13T10:00:00.123456` **sans fuseau** = UTC. Parser : ajouter `Z` si aucun fuseau n’est présent. |
| Suppression | Logique : `deleted_at` (nombre, 0 = actif) ; filtrer `is_deleted=false`. |
| Projection | `fields=` / `exclude=` (§ 2.5) ; `export_fields/` (§ 2.7) liste les champs. |
| Certificat | Le certificat HTTPS de la recette a déjà expiré une fois : vérifier sa date avant les essais. |

Sécurité du client : **ne jamais suivre un lien de pagination vers un autre hôte** (le jeton y serait envoyé) ; réécrire le lien sur l’hôte configuré.

### 2.2 Paiement numéroté (NP) — la ressource centrale

Un bon d’achat, un avoir, un chèque cadeau… est un **NP** : un moyen de paiement accepté en caisse, identifié par sa `reference`.

| Champ | Usage |
|---|---|
| `reference` | Code imprimé / code-barres. **Non unique côté RPOS** (aucune contrainte) : c’est à l’application de garantir l’unicité. |
| `np_type` | `0` acompte, `1` avoir, `2` chèque cadeau, `3` chèque fidélité, **`4` bon achat**, `5` coupon à usage unique, `6` bon déconsigne, `50` ticket restaurant, `51` chèque lire, `52` chèque CE. |
| `original_amount` | Montant (envoyer un **nombre**, ex. `15000`, comme dans l’exemple validé par ASTEN). |
| `amount_type` | `0` montant en argent, `1` pourcentage, `2` points. |
| `issuing_date` / `available_date` | Émission / date à partir de laquelle il est utilisable. |
| `expiration_date` | Date de fin : **la caisse refuse d’elle-même un NP expiré** (aucun appel à faire à l’expiration). |
| `issuing_shop` | Magasin émetteur (facultatif). |
| `available_shops` | Magasins autorisés ; `null` = tous. ⚠️ **Toujours des chaînes** (`["1023","1024"]`) : la caisse compare le texte ; avec des entiers le NP est créé mais **toujours refusé en caisse**. Le code magasin = « ID Cyrus » / référence RPOS du magasin. |
| `closure_date` / `closure_shop` | **Portent l’état du NP** (voir ci-dessous). |
| `extras` | JSON libre : y mettre la traçabilité (source, n° de commande, position, client…). |
| `updated_at` | Change à **chaque** clôture et réouverture (vérifié sur la recette) : base de la synchronisation incrémentale. |

**État d’un NP** (confirmé par ASTEN, il n’existe pas d’action dédiée) :

| `closure_date` | `closure_shop` | État |
|---|---|---|
| `null` | — | **actif** (utilisable en caisse) |
| renseignée | code d’un magasin | **utilisé** en caisse (en une fois : l’application le considère entièrement consommé — à confirmer pour chaque type) |
| renseignée | `LOY` (réglable) | **désactivé** hors caisse (perte, vol, erreur) |

Opérations :

| Besoin | Appel |
|---|---|
| Rapprochement par référence | `GET api_loy/np/?np_type=4&reference=<ref>&is_deleted=false` |
| Création | `POST api_loy/np/` |
| NP modifiés depuis T (synchro incrémentale) | `GET api_loy/np/?np_type=4&updated_at_0=<T sans fuseau>&page_size=500` |
| Lot par références | `GET api_loy/np/?np_type=4&reference__in=r1,r2,…&page_size=500` |
| Utilisés sur une période | `GET api_loy/np/?np_type=4&closure_date_0=…T00:00:00&closure_date_1=…T23:59:59` |
| Filtres NP spécifiques | `closed=true|false`, `closed_only`, `unclosed_only` |
| Désactiver | `PATCH api_loy/np/<id>/` `{"closure_date":"<maintenant>","closure_shop":"LOY"}` |
| Réactiver | `PATCH api_loy/np/<id>/` `{"closure_date":null,"closure_shop":null}` |
| Modifier la date de fin | `PATCH api_loy/np/<id>/` `{"expiration_date":"…"}` |

Lookups de filtre génériques (§ 2.3.4) : `champ`, `champ__in`, `champ__gte/lte/gt/lt`, `champ__icontains`, intervalles `champ_0` / `champ_1`.

Exemple de création validé :

```json
{
  "reference": "94021234567890123456",
  "np_type": 4,
  "original_amount": 15000,
  "amount_type": 0,
  "issuing_date": "2026-12-03T10:00:00.000Z",
  "available_date": "2026-12-03T10:00:00.000Z",
  "expiration_date": "2027-12-03T10:00:00.000Z",
  "issuing_shop": null,
  "available_shops": ["1023", "1024"],
  "extras": { "source": "mon-application", "order": "CMD-000042", "position": 1, "customer": "…" }
}
```

### 2.3 Références des bons

Format aligné sur les NP « bon achat » de la recette : **20 chiffres**, préfixe numérique (`9402` sur le projet d’origine) + chiffres **tirés au hasard avec un générateur cryptographique** (`crypto.randomInt`), non séquentiels, sans clé de contrôle. Préfixe et longueur réglables (`VOUCHER_REF_PREFIX`, `VOUCHER_REF_LENGTH`, au moins 8 chiffres aléatoires). Unicité vérifiée en base avant insertion (par tranches de 10 000 : PostgreSQL limite une requête à 32 767 paramètres). **Faire valider le préfixe par ASTEN** pour la nouvelle entité (règle `code_identifier`, § 3.29) : il conditionne la reconnaissance du code en caisse.

### 2.4 Architecture serveurs ASTEN et incident connu

- Un **serveur fidélité central (rLoy)** et **un serveur par magasin**. Les clôtures faites en magasin remontent à rLoy, qui doit les **rediffuser** aux autres serveurs magasin.
- **Incident (décembre 2026)** : le paramètre de rediffusion n’était pas activé sur rLoy. Un magasin X ne savait pas qu’un bon avait été utilisé ailleurs et l’acceptait à nouveau ; la nouvelle clôture **écrasait** alors la date de clôture d’origine dans rLoy. Conséquence : réutilisation possible d’un bon, invisible si l’on ne compare pas la date de clôture. → C’est l’origine du module d’anomalies (section 5). Demander à ASTEN de confirmer que la rediffusion est active pour le nouveau parc.

---

## 3. Transmission fiable (worker)

**RPOS ne garantit aucune idempotence** et une réponse peut se perdre après création. Règle d’or : **ne jamais renvoyer à l’aveugle**.

1. **Réservation** d’un lot de bons à transmettre, sûre avec plusieurs workers :

   ```sql
   UPDATE "Voucher" SET "nextAttempt" = (now() AT TIME ZONE 'UTC') + interval '120 seconds'
   WHERE "reference" IN (
     SELECT "reference" FROM "Voucher"
     WHERE "transmission" IN ('PENDING','RETRY') AND "nextAttempt" <= (now() AT TIME ZONE 'UTC')
     ORDER BY "nextAttempt" LIMIT $batch
     FOR UPDATE SKIP LOCKED)
   RETURNING *;
   ```
2. **Rapprochement** : `GET …?reference=<ref>` avant tout envoi.
   - 1 NP au même montant → rattaché, **aucun nouvel envoi** ;
   - 0 → `POST` ;
   - plusieurs NP, ou montant différent → **Échec définitif** (rapprochement manuel).
3. **Classement des erreurs** : relance automatique pour réseau, délai dépassé, 5xx, 408, 425, 429, **401/403** (jeton à corriger : reprend seul une fois corrigé) ; échec immédiat pour les autres 4xx.
4. **Relances** : délai exponentiel avec gigue (2 s, 4 s, 8 s… plafonné à 15 min), **fenêtre de 72 h**, puis Échec ; une relance manuelle rouvre une fenêtre de 72 h.
5. **Mise à jour conditionnelle** (filtre sur `attempts` et statut) : une réponse tardive ou concurrente n’écrase rien. Chaque tentative est historisée (`TransmissionAttempt` : n°, succès, HTTP, durée, erreur).
6. **Parallélisme** : `WORKER_CONCURRENCY` bons à la fois (8 par défaut) — à convenir avec ASTEN.
7. Validation métier idempotente côté API : `UPDATE … WHERE status = 'DRAFT'` (PostgreSQL réévalue le filtre après une validation concurrente) ; numérotation continue protégée par `pg_advisory_xact_lock`.

Ce qui fait foi : la **date de fin imprimée** sur le document est envoyée telle quelle à ASTEN et **n’est jamais remplacée** par celle renvoyée par ASTEN.

---

## 4. Synchronisation des statuts

- **Incrémentale** (toutes les 60 s) : `updated_at_0 = dernier passage − 5 min` (chevauchement contre les écarts d’horloge). Curseur stocké en base (table clé/valeur `SyncState`), survit aux redémarrages. Le délai ne dépend pas du nombre de bons.
- **Contrôle tournant** (filet de sécurité) : par lots de 100 toutes les 10 s, chaque bon transmis (non expiré depuis plus de 7 jours) est revérifié au moins toutes les 24 h par `reference__in` ; les bons jamais vérifiés passent en premier.
- **Chemin rapide** : si l’empreinte de l’état ASTEN est inchangée et qu’aucune anomalie n’est détectée, seule la date de vérification est mise à jour, **en une requête groupée** (`updateMany`). Un NP tout juste créé est enregistré comme « vérifié » dès la transmission.
- Désactivation / réactivation depuis l’application : motif obligatoire, journalisé, `PATCH` de la clôture avec `LOY`.

---

## 5. Module de détection d’anomalies

### 5.1 Règles

1. **Un bon utilisé est immuable.** Son utilisation (date + magasin) ne change plus jamais ; la synchronisation ne la modifie pas, et un **trigger PostgreSQL** refuse toute modification ou effacement.
2. **La date de fin du bon fait foi.**
3. Toute divergence observée chez ASTEN ouvre une **alerte**, sans jamais « corriger » silencieusement la donnée locale.

| Type (`AnomalyKind`) | Constat chez ASTEN | Risque | Action proposée |
|---|---|---|---|
| `USED_NP_REOPENED` | NP d’un bon utilisé de nouveau ouvert (`closure_date` nulle) | bon réutilisable en caisse | **Reclôturer chez ASTEN** avec la date et le magasin d’origine |
| `USED_NP_CHANGED` | clôturé à une **autre date** (tolérance 1 s), dans un autre magasin, ou désactivé | **réutilisation** (cas rLoy) | Classer après enquête, signaler à ASTEN et au magasin |
| `USED_NP_MISSING` | NP supprimé / introuvable (confirmé par recherche directe) | perte de traçabilité | Classer |
| `EXPIRY_CHANGED` | `expiration_date` prolongée, avancée ou supprimée | accepté après la date imprimée / refusé avant | **Rétablir la date chez ASTEN** |
| `USED_AFTER_EXPIRY` | clôture postérieure à la date de fin | contrôle d’expiration contourné | Classer, vérifier avec le magasin |

### 5.2 Détection : fonctions pures (testées unitairement)

```ts
// Empreinte d'un état observé : "used|2026-12-03T09:15:00.000Z|1023", "active||", "missing||"
observationFingerprint(usage: UsageSummary | null): string

// Bon utilisé : compare l'utilisation connue à l'état ASTEN → null ou { kind, fingerprint, detail, observed }
usageAnomaly(known: { usedAt; usedShop }, usage: UsageSummary | null): UsageAnomaly | null

// Date de fin : renvoie 0, 1 ou 2 anomalies (EXPIRY_CHANGED, USED_AFTER_EXPIRY)
expiryAnomalies(expiresAt, observedExpiration /* undefined = NP absent */, usedAt, usedShop): ExpiryAnomaly[]
```

`npUsage(np)` traduit `closure_date` / `closure_shop` en `{ state: 'active' | 'used' | 'deactivated', at, shop }`.

### 5.3 Stockage

- Table `VoucherAnomaly` : `kind`, `status` (`OPEN` / `RESOLVED`), `fingerprint`, `detail`, `expected` (JSON), `observed` (JSON), `firstSeenAt`, `lastSeenAt`, `occurrences`, `resolvedAt`, `resolvedBy`, `resolution`.
- **Déduplication** : une seule alerte ouverte par bon et par état observé :

  ```sql
  CREATE UNIQUE INDEX "VoucherAnomaly_open_key" ON "VoucherAnomaly"("voucherRef","fingerprint") WHERE "status"='OPEN';

  INSERT INTO "VoucherAnomaly" (...) VALUES (...)
  ON CONFLICT ("voucherRef","fingerprint") WHERE "status" = 'OPEN'
  DO UPDATE SET "lastSeenAt" = EXCLUDED."lastSeenAt", "occurrences" = "VoucherAnomaly"."occurrences" + 1
  RETURNING "id", (xmax = 0) AS "created";   -- created = nouvelle alerte → journal + notification
  ```
- Une divergence **classée** (même empreinte) n’est pas rouverte, **sauf** un NP rouvert : tant que le bon reste réutilisable, l’alerte réapparaît.
- **Immuabilité** :

  ```sql
  CREATE FUNCTION voucher_usage_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF OLD."usedAt" IS NOT NULL AND (NEW."usedAt" IS DISTINCT FROM OLD."usedAt" OR NEW."usedShop" IS DISTINCT FROM OLD."usedShop") THEN
      RAISE EXCEPTION 'Bon % : l''utilisation en caisse est immuable', OLD."reference" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER "Voucher_usage_immutable" BEFORE UPDATE OF "usedAt","usedShop" ON "Voucher"
    FOR EACH ROW EXECUTE FUNCTION voucher_usage_immutable();
  ```
- **Historique ASTEN en ajout seul** (`VoucherUsageEvent` : état, date et magasin de clôture, source `synchronisation`/`controle`) : une ligne à chaque **nouvel** état observé. Triggers refusant `UPDATE`, `DELETE`, `TRUNCATE`. rLoy écrasant la clôture lors d’une réutilisation, cet historique est la **preuve** de toutes les utilisations constatées.

### 5.4 API et interface

- `GET /anomalies` (filtres état, type, recherche ; pagination), `GET /anomalies/summary` (compteurs + santé de la synchro), `GET /anomalies/notifications` (derniers envois), `POST /anomalies/:id/resolve` (motif 3–500 caractères), `POST /anomalies/:id/reclose`, `POST /anomalies/:id/restore-expiry`. Réservé aux responsables ; chaque action journalisée.
- Interface : menu **Anomalies** avec compteur, bandeau rouge sur le tableau de bord et sur la fiche du bon, colonnes « Attendu » / « Constaté chez ASTEN », historique ASTEN sur la fiche.

---

## 6. Alertes hors de l’application et surveillance

- **File d’envoi (outbox)** : table `Notification`, une ligne par canal (`email`, `webhook`) ; sans canal configuré, ligne `SKIPPED` (l’alerte reste visible dans l’application). Le worker envoie toutes les 15 s, relance 1 → 2 → 4… min (plafond 1 h), abandonne après 48 h. Une panne SMTP ne fait perdre aucune alerte.
- **E-mail** : nodemailer (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `ALERT_EMAILS` séparés par des virgules).
- **Webhook** : `POST` JSON `{ text, subject, body }` (Slack, Mattermost, Google Chat, ancien connecteur Teams). ⚠️ Les *Workflows* Teams attendent une **Adaptive Card** : adapter le format si besoin.
- Messages en français, montants formatés, heure locale, lien vers la fiche (`APP_URL`).
- **Santé de la synchronisation** : enregistrée en base (`SyncState` clé `asten.sync.health` : démarrage du worker, dernière réussite, dernière erreur, alerte envoyée). Sans réussite depuis `ASTEN_SYNC_ALERT_MINUTES` (10), bandeau rouge + alerte, puis alerte de rétablissement. Un worker arrêté est détecté (calcul à la lecture, à partir de la dernière réussite ou du démarrage).
- Contrôle de santé Docker du worker : fichier battement de cœur écrit à chaque tour de boucle.

---

## 7. Le simulateur ASTEN

Serveur Node (`simulator.ts`, ~300 lignes) + moteur générique de ressources (`rpos/resources.ts`, sans dépendance, testé unitairement), stockage dans la même base PostgreSQL (table `AstenObject` : `id`, `resource`, `reference`, `data` JSON, dates ; index `(resource, reference)`).

Fidélité à la documentation :
- ressources `np` (sous `api_loy/` et `api/`), `coupon`, `coupon_operation`, `coupon_template`, `coupon_tag`, `coupon_batch_generation` : champs, types, obligatoires, lecture seule, valeurs par défaut ;
- authentification Token ou Basic (comparaison à temps constant), jeton **distinct** du vrai (`ASTEN_SIM_TOKEN`) ;
- `/` final obligatoire (308), 415 sans `Content-Type`, erreurs `{ champ: [messages] }` / `{ detail }` ;
- filtres et lookups, `is_deleted`, `closed` / `closed_only` / `unclosed_only`, `fields` / `exclude`, `export_fields/`, suppression logique ;
- pagination au format de la recette (`next_page` numérique), choix rendus `{ display_name, value }` ;
- **clôture comme en caisse** (`PATCH closure_date/closure_shop`) refusée si déjà clôturé, pas encore disponible, expiré, supprimé, ou magasin non autorisé (**comparaison en texte**, comme la caisse) ; `closure_date: null` rouvre ;
- **pré-filtrage en base** de `reference`, `reference__in`, `updated_at_0` (indispensable au-delà de quelques milliers de NP).

Modes de panne (variables d’environnement du service `asten`) :

| Variable | Effet | Sert à tester |
|---|---|---|
| `ASTEN_CUT_AFTER_RECEIPT=true` | crée le NP puis **coupe la connexion sans répondre**, une fois par référence (table `AstenFault`) | rapprochement sans doublon après réponse perdue |
| `ASTEN_FAILURE_RATE=0.2` | 20 % de réponses 503 | relances |
| `ASTEN_LATENCY_MS=100` | lenteur | délais, essais de charge |

Script utile : `simuler-passage-caisse.ps1 -Reference <ref> [-Annuler]` (clôture / réouverture d’un NP via le simulateur). **Ne jamais l’utiliser contre le vrai ASTEN.** Passer sur la recette = changer `ASTEN_URL` et `ASTEN_TOKEN` dans `.env` puis `docker compose up -d` ; le simulateur reste utilisé par les tests.

---

## 8. Sécurité

Authentification et sessions :
- Mots de passe **scrypt** (N=32768, r=8, p=1, sel aléatoire) ; politique : 12 caractères minimum, lettre + chiffre ; **hachage factice** comparé quand le compte n’existe pas (pas de fuite par le temps de réponse).
- Sessions **côté serveur** : jeton aléatoire dans un cookie `HttpOnly`, `SameSite=Strict`, `Path=/api`, `Secure` en HTTPS (`COOKIE_SECURE`) ; seule l’**empreinte SHA-256** est stockée. Expiration par inactivité (`SESSION_IDLE_MINUTES`) et durée maximale (`SESSION_TTL_HOURS`). Révocation au changement de mot de passe (autres sessions), à la désactivation, au changement de rôle.
- Verrouillage après `LOGIN_MAX_FAILURES` échecs pendant `LOGIN_LOCK_MINUTES` ; limitation de débit (10/min sur connexion et mot de passe, 600/min global, `@nestjs/throttler`).
- Premier administrateur créé depuis `ADMIN_EMAIL` / `ADMIN_PASSWORD` **uniquement si la base est vide** ; comptes suivants : mot de passe temporaire affiché une fois, **changement imposé** à la première connexion (garde globale).

Autorisations :
- Garde globale : tout est privé sauf `@Public()` ; `@Roles(...)` (ADMIN a toujours accès) ; droits miroirs côté interface (`useCan('...')`) — l’interface n’est qu’un confort, l’API décide.
- Documents de valeur (bons, archives) réservés aux responsables, chaque téléchargement journalisé.

Requêtes :
- **CSRF** : en-tête `X-Requested-With: XMLHttpRequest` exigé sur toute méthode non sûre (un formulaire d’un autre site ne peut pas l’ajouter sans pré-vol CORS, refusé).
- Validation stricte (`ValidationPipe` : `whitelist`, `forbidNonWhitelisted`, `transform`) ; corps JSON limité à 100 Ko ; identifiants validés (`ParseUUIDPipe`, regex).
- Filtre d’exceptions global : erreurs homogènes `{ statusCode, error, message, requestId }`, sans fuite de trace.

Journal d’activité :
- Intercepteur global : **toutes les écritures** (réussies ou refusées), connexions, déconnexions, verrouillages, accès refusés, consultations sensibles ; IP, navigateur, durée, données envoyées avec **secrets masqués** (`/pass(word)?|token|secret|cookie/i`).
- Table **en ajout seul** : triggers refusant `UPDATE`, `DELETE`, `TRUNCATE`. Filtres, export CSV compatible Excel.

Infrastructure :
- Helmet sur l’API, `x-powered-by` désactivé, `trust proxy` ; nginx : CSP stricte (`default-src 'self'`, `frame-ancestors 'none'`…), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`.
- Conteneurs **non root** ; interface exposée sur `127.0.0.1` uniquement ; HTTPS par proxy en production.
- Journaux JSON pino, identifiant `X-Request-Id`, cookies et `Authorization` masqués.
- Secrets uniquement dans `.env` (jamais commité), variables obligatoires vérifiées par Compose (`${VAR:?message}`).
- Avant production : HTTPS + `COOKIE_SECURE=true`, `SWAGGER_ENABLED=false`, secrets forts dans un coffre, sauvegardes externalisées et restauration testée, collecte des journaux.

---

## 9. Tests

| Niveau | Contenu | Quand |
|---|---|---|
| **Unitaires** (Vitest, backend ~75, frontend) | règles de relance et backoff, construction du payload NP, parsing des dates RPOS, client RPOS (pagination, erreurs, redirection d’hôte), moteur de ressources du simulateur, **anomalies** (réouverture, autre clôture, tolérance 1 s, NP absent, date de fin prolongée / avancée / supprimée, utilisation tardive), surveillance (seuil, démarrage), alertes (contenu, montants, heure), documents PDF/ZIP, sécurité (hachage, politique), rapports | à **chaque construction d’image** + CI |
| **Lint** (ESLint, TypeScript strict) | dont `no-irregular-whitespace` (attention aux espaces insécables littérales) | idem |
| **Bout en bout** (`node --test`, profil Compose `test`) | parcours complet contre la vraie pile : CSRF, rôles, mot de passe imposé, double validation concurrente (un seul BL), **perte de réponse ASTEN** (`ASTEN_CUT_AFTER_RECEIPT=true` : un seul NP par référence), conformité RPOS (jeton, 308, filtres, `fields`, erreurs), magasins en texte vs entiers, passage en caisse synchronisé, **incidents simulés** (NP rouvert → alerte, reclôture ; réutilisation → alerte, classement ; date de fin prolongée → alerte, rétablissement), trigger d’immuabilité, historique en ajout seul, alertes en file, santé de la synchro, journal | CI + avant livraison |
| **Charge** (script dédié) | commande de 50 000 bons : temps de validation, pages, débit de transmission, préparation et intégrité de l’archive | avant mise en production |

Pratiques :
- Le test de bout en bout tourne dans un **projet Compose isolé** (`-p <nom>-e2e`, autre `APP_PORT`) puis `down -v` : il ne touche jamais aux données locales.
- Les incidents ASTEN se simulent en `PATCH` direct sur le simulateur (réouverture, nouvelle clôture, changement de date de fin).
- CI GitHub Actions : lint + tests + build backend et frontend, puis `docker compose up -d --build --wait` et le test de bout en bout ; journaux des conteneurs affichés en cas d’échec.

---

## 10. Grands volumes : leçons de l’essai de charge

Mesures (commande de **50 000 bons**, simulateur avec 100 ms de latence par appel) :

| Étape | Résultat |
|---|---|
| Validation (génération des références + insertion) | **3 s** (insertion par tranches de 2 000, contrôle d’unicité par tranches de 10 000, transaction jusqu’à 300 s) |
| Page commande, liste, tableau de bord | 15–60 ms (compteurs par `groupBy`, jamais la liste complète des bons) |
| Transmission | ~30 bons/s au départ ; plafonnée ensuite par le simulateur mono-processus. Débit théorique ≈ `WORKER_CONCURRENCY / (2 × latence ASTEN)` |
| Archive « un PDF par bon » | **18 min, 8 Go**, 50 052 fichiers, ZIP64 valide (`unzip -t`) |

Pièges rencontrés et corrections :
1. **Une seule boucle séquentielle dans le worker** : la synchronisation (qui retraite les NP créés dans la fenêtre de chevauchement) bloquait la transmission → débit tombé de 25 à 2,5 bons/s. ⇒ **boucles indépendantes** (transmission / synchronisation + alertes / tâches lourdes).
2. **Une écriture par bon inchangé** à chaque synchronisation. ⇒ chemin rapide + `updateMany` groupé ; NP créé marqué « vérifié » à la transmission.
3. **Génération de PDF (calcul) sur la boucle d’événements** : elle affamait les appels réseau. ⇒ **`worker_threads`** pour les tâches lourdes.
4. **Archive en mémoire** (JSZip) : impossible à 8 Go. ⇒ écriture **en flux** (`archiver`, compression niveau 1, un fichier à la fois en attendant l’événement `entry`), fichier temporaire puis renommage atomique, volume Docker partagé API/worker, avancement et **bail** (reprise par un autre worker si arrêt), téléchargement servi depuis le disque (`StreamableFile` + `Content-Length`).
5. **Limites cachées** : contraintes `CHECK` en base (plafond de quantité) à relever en même temps que la validation applicative ; `@types/archiver` 8 ne correspond pas à `archiver` 7 (prendre les types v6).
6. **Le simulateur** relisait toute sa table à chaque requête : pré-filtrage SQL obligatoire, sinon c’est l’outil de test qu’on mesure.
7. Taille : un PDF individuel embarque la maquette (~160 Ko) ; l’impression en série la partage (~5 Ko par bon). Proposer « un PDF par bon » seulement si c’est vraiment nécessaire.

---

## 11. Questions à poser à ASTEN dès le départ

1. URL de recette et de production, prérequis réseau (VPN, liste d’adresses, certificats), support.
2. Mode d’authentification, compte de test, canal sûr de remise et de renouvellement du jeton.
3. Chemin des NP (`api_loy/np/` ou `api/np/`), `np_type` à utiliser, **préfixe de référence autorisé** et règle `code_identifier`.
4. Liste des magasins (codes RPOS, en texte), `issuing_shop`, magasin de désactivation (`LOY` ?).
5. **Rediffusion des clôtures par rLoy aux serveurs magasin** : active ? (incident de réutilisation).
6. `updated_at` change-t-il quand une clôture faite en magasin remonte à rLoy ? (sinon seul le contrôle tournant la verra).
7. Un NP est-il toujours consommé en une fois ? Que se passe-t-il pour un montant partiel ?
8. Quotas, débit acceptable (parallélisme), fenêtres de maintenance.
9. Comportement en cas de répétition identique, de montant différent, et moyen de retrouver une émission après réponse perdue (confirmer le rapprochement par `reference`).
10. Format définitif de pagination et d’erreurs sur leur version.

---

## 12. Liste de contrôle de démarrage

- [ ] Reprendre la pile (Compose, images, `.env.example`) et **renommer** projet, volumes, identité documentaire (nom, logo, mentions légales), libellés.
- [ ] Définir rôles et droits de la nouvelle entité.
- [ ] Reprendre `rpos/client.ts`, `rpos/resources.ts`, `simulator.ts`, `transmission.ts` (+ leurs tests) tels quels.
- [ ] Reprendre le worker : réservation `SKIP LOCKED`, rapprochement, relances, boucles séparées, synchronisation incrémentale + tournante, chemin rapide.
- [ ] Reprendre le module d’anomalies : fonctions pures, tables, index partiel, triggers d’immuabilité et d’ajout seul, outbox d’alertes, santé de la synchro, écrans.
- [ ] Reprendre sécurité (sessions, CSRF, garde, journal en ajout seul, en-têtes nginx) et la CI.
- [ ] Adapter préfixe de référence, magasins, `np_type`, validité, plafonds (`MAX_VOUCHERS_PER_ORDER` + contraintes `CHECK`).
- [ ] Écrire le test de bout en bout du nouveau parcours en gardant les scénarios ASTEN (coupure, réouverture, réutilisation, date de fin).
- [ ] Faire valider par ASTEN les points de la section 11, puis un scénario conjoint de réponse perdue sur la recette.

Variables d’environnement principales :

```ini
# Base et comptes
POSTGRES_PASSWORD=…            ADMIN_EMAIL=…            ADMIN_PASSWORD=…
COOKIE_SECURE=false            SESSION_TTL_HOURS=10     SESSION_IDLE_MINUTES=60
LOGIN_MAX_FAILURES=5           LOGIN_LOCK_MINUTES=15    SWAGGER_ENABLED=true
# ASTEN
ASTEN_URL=http://asten:3001    ASTEN_TOKEN=…            ASTEN_SIM_TOKEN=…
ASTEN_NP_PATH=api_loy/np       ASTEN_NP_TYPE=4          ASTEN_TIMEOUT_MS=5000
ASTEN_SHOPS=                   ASTEN_ISSUING_SHOP=      ASTEN_DEACTIVATION_SHOP=LOY
ASTEN_SYNC_INTERVAL_SECONDS=60 ASTEN_SYNC_OVERLAP_MINUTES=5  ASTEN_FULL_SYNC_HOURS=24
WORKER_RETRY_HOURS=72          ASTEN_RETRY_MAX_DELAY_SECONDS=900  WORKER_CONCURRENCY=8
# Références et validité
VOUCHER_REF_PREFIX=…           VOUCHER_REF_LENGTH=20    VOUCHER_VALIDITY_DAYS=365
# Alertes
ASTEN_SYNC_ALERT_MINUTES=10    APP_URL=…                ALERT_EMAILS=…
SMTP_HOST=…  SMTP_PORT=587  SMTP_SECURE=false  SMTP_USER=…  SMTP_PASSWORD=…  SMTP_FROM=…
ALERT_WEBHOOK_URL=
# Simulateur (tests)
ASTEN_CUT_AFTER_RECEIPT=false  ASTEN_FAILURE_RATE=0     ASTEN_LATENCY_MS=0
```
