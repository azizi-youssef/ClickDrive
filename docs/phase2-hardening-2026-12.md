# Phase 2 — Production hardening (rapport d'avancement, 08/12/2026)

Branche `hardening/phase2`, rien de commité, aucune migration appliquée à distance, production non touchée.

## Lot réalisé et vérifié

| Sujet | Résultat | Preuve (commande exécutée) |
|---|---|---|
| DOMPurify (haute) | Dépendance optionnelle de jspdf, non exposée ; lockfile 3.4.17 → 3.5.1 | `npm audit --omit=dev` propre |
| Matrice RBAC | 100 tests : 4 rôles d'agence × 15 permissions (valeurs recopiées de ACCESS_CONTROL.md), isolation inter-agences par identifiant direct, SUPER_ADMIN, ADMIN historique, CUSTOMER, anonyme, membre révoqué, agence suspendue, permission inconnue, écriture directe refusée | `npx vitest run src/tests/db/rbac-matrix.spec.ts` → 100/100 |
| Suites complètes | 1791 tests unitaires, 481 tests base de données | `npx vitest run` (hors DB) et `npx vitest run src/tests/db` |
| E2E publics (build prod, port 3003, Edge) | 145 réussis, 3 ignorés, 6 échecs axe | `npx playwright test e2e/public --project=desktop --project=mobile` |
| Build / types / lint | `next build` OK, `tsc --noEmit` et ESLint sans erreur | idem |

Nouveaux fichiers de test : `frontend/src/tests/db/rbac-matrix.spec.ts`, `frontend/e2e/public/routes-and-static-pages.e2e.ts` (57 cas : pages statiques × 6 langues, redirections, 404, en-têtes, robots/sitemap).

## Constats

1. **404 d'un `notFound()` dans une page dynamique** (`/cars/<inconnu>`, `/agencies/<inconnu>`, adresses à un segment) : statut 404 et `noindex` corrects, mais le HTML serveur est la coquille d'erreur Next (`<html id="__next_error__">`, sans `lang`, corps vide) ; le navigateur complète le rendu (vérifié : `lang="en"`, titre et contenu corrects). Limite de Next 16 avec deux layouts racine ; un `not-found.tsx` de route n'y change rien (essayé, retiré). Les 404 d'adresses inconnues à plusieurs segments passent par `global-not-found` et sont complètes. À suivre côté Next ; impact SEO faible (404 + noindex).
2. **Axe `label-content-name-mismatch`** sur les cartes de marques (`BrandMarquee.tsx`, `aria-label` ≠ texte visible) : antérieur à ce travail, 6 échecs (/search, /motos, fiche véhicule × desktop/mobile). Non corrigé : les tests de `BrandMarquee.spec.tsx` figent le libellé actuel.
3. **Écritures de flotte** : le rôle `authenticated` n'a aucun droit d'écriture direct sur `vehicles` ni `bookings` ; tout passe par le BFF (clé service après contrôle de permission). C'est plus strict que la RLS seule, et c'est désormais testé.
4. Possible oracle d'existence d'agence (404 avant 401 sur `/api/agencies/<id>/contracts`) : sévérité faible, non corrigé.

## Limites (non vérifié)

- Les E2E authentifiés (agence, admin, client, login/logout) et les flux d'écriture ne peuvent pas tourner ici : `.env.local` cible le projet Supabase hébergé. Ils exigent un projet de **staging** avec comptes `E2E_*` ; non réalisés.
- Les routes API ne sont pas testées au niveau handler pour l'isolation (seule la couche base l'est).

## Reste à faire (non commencé)

(Upload/Storage et pagination/SQL : traités, voir les lots 3 et 4 ci-dessous ; cache catalogue : lot 5 ; observabilité : lot 6.) CI/CD et staging : lot 7. Plus rien de non commencé dans la Phase 2.

## Lot 3 — Upload / Storage (08/12/2026)

**Défaut constaté.** Vercel refuse tout corps de requête de fonction supérieur à 4,5 Mo avant l'exécution du code (413 non JSON). L'interface annonçait pourtant 10 Mo par photo de véhicule et 5 Mo pour logo, bannière et avatar, sans aucune compression : une photo de téléphone échouait en production alors que le code serveur, lui, était correct.

**Corrections (aucune migration, contrats API inchangés, limites resserrées à 4 Mo côté serveur).**
- `src/lib/utils/image-compress.ts` : redimensionnement (1920 px, 1024 px logo, 512 px avatar) et recompression WebP côté navigateur, avec repli sur le fichier d'origine si le navigateur ne sait pas ; `planUploadBatches` répartit les photos en envois successifs de 4 Mo maximum.
- `VehicleFormModal`, `AgencyLogoUploader`, `AccountProfileSettings` : compression avant envoi, lots successifs, message clair si une photo reste trop lourde. Fichier d'origine accepté jusqu'à 25 Mo.
- Routes `vehicles/upload`, `branding`, `account/profile` : plafond serveur 4 Mo (au lieu de 10 / 5 / 5 Mo, inatteignables sur Vercel). La validation reste faite sur les octets réels (signature JPEG/PNG/WebP), jamais sur le type annoncé.

**Vérifié.** Chromium réel : JPEG de 8,69 Mo → WebP de 0,25 Mo (1920×1440). Tests : `image-compress.spec.ts` (9), `vehicles/upload/route.spec.ts` (12 : permission, 413 annoncé, fichiers de 4,5 / 6 / 12 Mo refusés, 3,9 Mo accepté, faux JPEG, PDF, SVG, plus de 10 photos, véhicule d'une autre agence), `storage-buckets.spec.ts` (9 : seuls avatars, logos et véhicules sont publics et limités aux images ; contrats privés PDF/DOCX ; aucune écriture possible par anon/authenticated ; objets des contrats invisibles pour un anonyme). Suites : 1812 tests unitaires, `tsc` et ESLint propres.

**Non réalisé, et pourquoi.**
- Envoi direct navigateur → Supabase Storage par URL signée : non implémenté. La compression règle le cas réel (photos), et ce flux ne peut pas être vérifié sans projet de staging ; à reprendre avec lui si des fichiers non compressibles deviennent nécessaires.
- La limite de taille du bucket `vehicles` (10 Mo) vit dans la base hébergée, que la migration ne modifie volontairement pas ; elle n'est jamais atteinte puisque le serveur plafonne à 4 Mo.
- Les anciennes images déjà stockées ne sont pas recompressées.
- Aucun document personnel de client n'est téléversé aujourd'hui (pas de CIN ni permis en pièce jointe) : rien à rendre privé de ce côté ; le bucket des contrats reste privé avec URL signées.

## Lot 4 — Pagination et SQL (08/12/2026)

**Mesures** (`EXPLAIN (ANALYZE, BUFFERS)`, base PGlite issue des vraies migrations, 15 150 réservations, 30 agences). PGlite est du Postgres en WASM : seule la **forme des plans** est fiable, pas les durées.

| Requête | Plan observé |
|---|---|
| Liste d'une agence, sans limite | Bitmap scan + tri : 345 pages lues |
| Liste d'une agence, `LIMIT 25` | `idx_bookings_agency_created` à rebours, 27 pages lues, pas de tri |
| Liste globale `LIMIT 25` | `idx_bookings_created` à rebours, 4 pages lues |
| Réservations d'un client, `LIMIT 25` | `idx_bookings_customer_id` |
| Agrégat clients (ancienne logique en SQL) | Seq scan + HashAggregate, inévitable pour un regroupement global |

Conclusion : les index nécessaires existent déjà ; le problème était l'absence de limite, pas l'absence d'index. **Aucun index ajouté.** Transactions, contrainte d'exclusion `no_overlapping_confirmed_bookings` et écritures : non touchées.

**Corrections.**
- `GET /api/bookings` : pages de 500 maximum (`page`, `pageSize`), tri stable `created_at DESC, id DESC`, `pagination.hasMore` sans COUNT supplémentaire. Le champ `bookings` est inchangé. `fetchAdminBookings` enchaîne les pages (40 maximum), donc les écrans admin qui filtrent et totalisent côté navigateur continuent de voir toutes les réservations, mais chaque réponse reste de taille bornée.
- `GET /api/admin/customers` : n'agrège plus en mémoire toutes les réservations de la plateforme. Nouvelle fonction SQL `admin_customer_directory` (agrégation, recherche, pays, indicateurs, pagination, 5 dernières réservations par client), réservée à `service_role`, appelée après le contrôle `customers.read`. La réponse garde `customers` et `kpis` et ajoute `pagination`. L'écran admin pagine côté serveur. Mesuré en PGlite à 15 150 réservations : ≈ 330 ms par page (≈ 600 ms avec un premier jet corrélé, réécrit en classement une passe).
- `getServerAuth` : profil et appartenances lus en parallèle, 3 allers-retours séquentiels au lieu de 4 ; règles d'accès identiques. Pas de cache par requête : la fonction n'est appelée qu'une fois par route, et un cache risquerait de servir une session périmée.

**Migration** `backend/supabase/migrations/20261211000100_admin_customer_directory.sql` : additive (une fonction), non appliquée à distance. Retour arrière : `DROP FUNCTION IF EXISTS public.admin_customer_directory(TEXT, TEXT, INTEGER, INTEGER);` (l'ancienne route fonctionne sans elle).

**Tests.** `admin-customer-directory.spec.ts` (8 : regroupement e-mail/téléphone/CIN/identifiant, tri, KPIs indépendants de la page et de la recherche, recherche, pays, pagination sans doublon, injection SQL, accès service_role seul), `admin/customers/route.spec.ts` (6), `bookings.pagination.spec.ts` (5), `admin-dashboard.api.spec.ts` (4). Suites : 1827 tests unitaires, 498 tests base de données, `tsc` propre, ESLint sans avertissement sur les fichiers touchés hors `any` dans les specs.

**Constats sans correction.**
- `select('*')` : il en reste 10, tous bornés (une ligne ou petite table : agence, véhicule, formules d'abonnement, événements d'une réservation) ; l'audit admin est déjà paginé. La table `agencies` ne contient aucune colonne sensible (vérifié : le rôle `authenticated` y lit déjà toutes les colonnes, qui sont des coordonnées publiques), donc `agency:agencies(*)` ne fuit rien. Non réécrits pour ne pas casser les types consommateurs.
- Le chiffre « 20 `select('*')` » de l'audit initial n'est plus exact (10 aujourd'hui).
- Limite connue : l'annuaire clients relit la table `bookings` à chaque page (agrégation globale). À 15 000 réservations c'est acceptable ; au-delà de quelques centaines de milliers, prévoir une table de synthèse.
- Non vérifié : l'écran admin des clients et la lecture paginée des réservations n'ont pas été exercés dans un navigateur connecté (pas de staging) ; couverts par tests de route, de service et de base seulement.

## Lot 5 — Cache catalogue (08/12/2026)

**État constaté (déjà en place, vérifié).** Les cinq pages `/`, `/search`, `/motos`, `/cars/[slug]`, `/agencies/[slug]` sont `force-dynamic` (la langue vient d'un en-tête du proxy) : le HTML n'est pas mis en cache (`Cache-Control: private, no-store` mesuré sur `/`), seules les **données** le sont, via `unstable_cache` étiqueté `public-catalog` : catalogue 20 s, fiche d'agence 60 s, délai de réponse 10 min. Les mutations d'agence et de véhicule appellent `invalidatePublicCatalog()` (`revalidateTag(tag, { expire: 0 })`) : vidage immédiat. `updateTag` n'est pas utilisé : il est réservé aux Server Actions, et toutes les écritures passent ici par des routes API.

**Le conflit `revalidate = 3600` / `s-maxage=20` expliqué.** Le pied de page de `RootDocument` lit le catalogue (`getFooterCategories` → `getPublicCatalog`, 20 s, étiqueté). Next retient le délai le plus court : les pages légales ISR sont donc régénérées au plus toutes les 20 s (une lecture de cache, pas de base) et aussitôt après une invalidation. Mesuré sur le build de production : `/cgv` et `/nl/faq` → `s-maxage=20, stale-while-revalidate=31535980`. Ce n'est pas un défaut, mais la valeur 3600 est un plafond sans effet : les quatre pages le disent maintenant en commentaire. Aucun changement de comportement.

**Trous corrigés.** Publier un avis modifie la note et le nombre d'avis de l'agence (déclencheur SQL) sans vider le cache : les deux chemins (`/api/reviews`, `/api/reviews/invitation`) invalident désormais. Les fonctions d'abonnement ne touchent ni `agencies` ni `vehicles` (vérifié) : rien à invalider. Commentaires obsolètes corrigés (« 60 s » pour le catalogue, « aucune donnée périmée » alors que le cache HTTP des API n'est pas purgeable).

**Limites assumées et documentées.** Le cache HTTP des API publiques (`/api/vehicles` et `/api/agencies` 15 s, `/api/reviews` 30 s, pastille de disponibilité 30 s + 60 s de revalidation) n'est pas vidé par `revalidateTag` : un client d'API peut voir une valeur vieille de 15 à 90 s. Aucune donnée personnelle n'y figure. Les écritures hors application (SQL, tableau Supabase, tâches planifiées qui expirent des réservations) ne sont rattrapées que par le délai de 20 s.

**Disponibilité et données personnelles.** La création d'une demande relit la disponibilité en base (`getAvailabilityStatus` → fonction SQL `vehicle_availability`) juste avant l'insertion, refuse si elle est inconnue ou indisponible, et la contrainte `no_overlapping_confirmed_bookings` arbitre en dernier ressort (déjà testée en base). Aucun module de réservation n'importe le catalogue en cache.

**Garde-fous ajoutés** (`src/lib/cache/cache-policy.spec.ts`, 29 tests ; vérifié en retirant volontairement une invalidation : le test échoue) : toute écriture sur `vehicles`, `agencies`, `vehicle_images` ou `reviews` doit invalider (exceptions documentées) ; seules quatre routes publiques peuvent envoyer `public, s-maxage` (la liste a révélé `/api/vehicles/[ref]`, ajoutée) ; aucune route de compte, d'admin, d'agence privée, de réservation ou de cron ne peut être mise en cache partagé ; les GET publics ne lisent pas la session ; `unstable_cache` reste limité à trois modules sans donnée personnelle.

**Suites** : 1854 tests unitaires, `tsc` et ESLint propres, build de production OK, en-têtes mesurés sur le build.

**Non fait.** Les pages catalogue ne sont pas en ISR/CDN : chaque visite exécute une fonction serverless. Les migrer demande le même travail que `/cgv` (langue portée par l'adresse, `[lang]` sous `site-static`), page par page, et reste le plus gros gain de charge possible ; à décider séparément. La propagation réelle de l'invalidation (modifier un véhicule puis relire la page) n'a pas été exercée de bout en bout faute de compte agence sur un environnement de test.

## Lot 6 — Observabilité (08/12/2026)

**Principe** : aucun nouveau service obligatoire. Tout fonctionne avec les journaux Vercel ; Sentry et Speed Insights sont activés seulement si leur variable est définie.

| Besoin | Réalisation | Fichiers |
|---|---|---|
| Journaux structurés | une ligne JSON par évènement (`level`, `time`, `event`, `requestId`, `route`, `method`…), niveau réglable (`LOG_LEVEL`) | `src/lib/observability/logger.ts`, `context.ts` |
| Masquage PII / secrets | par nom de champ (mot de passe, jeton, e-mail, téléphone, CIN, permis, noms, adresses…) et par contenu (e-mail, Bearer, JWT, clé API, téléphone marocain, `?token=`), profondeur et taille bornées | `redact.ts` |
| Identifiant de corrélation | posé par `proxy.ts` (repris s'il est bien formé, sinon créé), transmis aux routes, renvoyé dans `x-request-id` y compris sur redirections et 404 | `request-id.ts`, `proxy.ts` |
| Latence API | `withObservability(route, handler)` : durée, statut, avertissement au-delà de `SLOW_API_MS`, exception signalée puis relancée. Route = modèle (`/api/bookings`), jamais l'adresse réelle | `api.ts` ; appliqué à bookings, vehicles, availability, agencies, reviews, health |
| Cron | `withCronMonitoring(job, handler)` : `cron.start` puis `cron.run` (`ok` / `denied` 401 / `failed`) avec durée ; six tâches | `api.ts`, `app/api/cron/*` |
| Erreurs serveur | `serverError()` et `instrumentation.ts` (`onRequestError`) → journal + Sentry si `SENTRY_DSN` | `reporter.ts`, `instrumentation.ts`, `server-error.ts` |
| Sentry | envoi HTTP « envelope » sans SDK ni dépendance ; ni utilisateur, ni en-têtes, ni cookies, ni corps ; délai 3 s, débit plafonné à 20/min, pannes avalées | `reporter.ts` |
| Core Web Vitals | `@vercel/speed-insights` (seule dépendance ajoutée), actif si `NEXT_PUBLIC_SPEED_INSIGHTS=1` | `components/analytics/SpeedInsightsGate.tsx` |
| Santé | `/api/health` mesure la lecture en base (`databaseMs`), `no-store` | `app/api/health/route.ts` |

**Justification des services externes** : Sentry (optionnel) pour être alerté d'une erreur sans surveiller les logs ; Speed Insights (optionnel) car les données réelles de performance n'existent pas ailleurs. Aucun des deux n'est requis ; sans variable, rien n'est envoyé.

**Retour arrière** : retirer la variable désactive le service ; l'enveloppe `withObservability` se retire en rétablissant `export async function GET` sur la route. Aucune migration.

**Vérifié** : 96 tests dédiés (masquage, journal, identifiant, reporter, enveloppes), suite complète 2448 tests, `tsc` et ESLint propres, build de production. Sur serveur de production local : `x-request-id` repris ou recréé sur `/api/health`, `/cgv`, cron et API ; identifiant invalide remplacé ; journaux JSON avec `durationMs` ; aucune adresse e-mail de la requête dans les journaux.

**Limites**
- Les ~250 `console.*` existants (hors `serverError`) ne sont pas migrés : ils restent en texte libre, sans identifiant. Le nouveau logger est à adopter route par route.
- Seules 6 routes API critiques et les 6 crons sont enveloppées ; les autres ne portent pas `x-request-id` dans leurs journaux (le proxy le pose quand même sur leur réponse).
- L'envoi Sentry n'a pas été testé contre un vrai projet (aucun DSN) : seulement avec un `fetch` simulé. Pas de monitoring de crons côté Sentry ; l'échec d'une tâche reste visible par `cron.run` et par l'échec du workflow GitHub (`contracts-metrics`).
- Le navigateur n'envoie pas d'erreurs à Sentry (aucun SDK client, pour ne pas alourdir les pages) ; Speed Insights ne mesure pas les erreurs.
- Speed Insights n'a pas été vérifié sur Vercel (activation côté projet requise).

## Lot 7 — CI/CD et staging (08/12/2026)

Procédure complète : [`docs/ci-cd-staging.md`](ci-cd-staging.md).

**Existait déjà** : `ci.yml` (lint, types, unitaires, base neuve PGlite, legacy, couverture, build) et un job `staging`.

**Ajouté / corrigé**
- `ci.yml` : audit `npm audit --omit=dev --audit-level=high` ; contrôle des règles de migration (`frontend/scripts/check-migrations.mjs`, historique complet récupéré) ; job `staging` durci : aperçu (`--dry-run`) avant application, CLI Supabase **épinglée** (2.122.1, au lieu de `@latest`), arrêt si le projet ou l'URL de staging est celui de la production, déclenché seulement par un push sur `main` ou à la demande (avant : toute exécution sur la ref main), une seule exécution à la fois.
- `production-migrations.yml` (nouveau) : **manuel uniquement**, depuis `main`, aperçu par défaut, application seulement avec `apply` + saisie `APPLY-PRODUCTION` + approbation de l'environnement `production`. Aucune migration n'est jamais appliquée automatiquement en production.
- `check-migrations.mjs` + `src/tests/check-migrations.spec.ts` (9 tests) : nom/version, migrations existantes immuables, ordre, retour arrière documenté, suppressions signalées.

**Vérifié en local** : `npm audit` (0 vulnérabilité), contrôle des migrations sur les 57 fichiers (contre `main` et `origin/main`), lint, `tsc`, tests unitaires (suite complète), tests de base, suites legacy (exit 0), build ; YAML des deux workflows valide ; CLI 2.122.1 démarre.

**Non vérifié** : aucun workflow n'a tourné sur GitHub ; application sur un vrai staging et E2E authentifiés en attente des secrets et d'un projet Supabase de staging ; protection de branche et relecteurs d'environnement à régler dans GitHub.
