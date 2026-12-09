# Audit après amélioration — Phase 2 « Production hardening »

Date : 9 décembre 2026 · Branche `hardening/phase2` · Fait suite à `audit-apres-amelioration-2026-12.md` (8 déc., état après la Phase 1) et à `phase2-hardening-2026-12.md` (rapport de lots).
**Rien n'est commité, aucune migration n'est appliquée à distance, la production n'a pas été touchée, aucun workflow GitHub n'a tourné.**

Légende : **[V]** vérifié (commande exécutée, résultat lu) · **[N]** non vérifié / hors d'accès.

## 1. Verdict

La plateforme est **testable en préproduction** côté code et base de données : la sécurité, l'isolation entre agences, les uploads, la pagination, le cache, l'observabilité et la CI sont en place et couverts par des tests automatiques. Elle n'est **pas encore prouvée de bout en bout** : aucun parcours authentifié (client, agence, admin) n'a été exécuté, faute de projet Supabase de staging. Ce prérequis, et non du code, bloque la déclaration « prêt pour la production ».

## 2. Résultats mesurés (cette session)

| Contrôle | Résultat |
|---|---|
| Tests unitaires et composants | 190 fichiers, **1959 tests** passés [V] |
| Tests de base de données (PGlite, 57 migrations rejouées sur base vierge) | 26 fichiers, **498 tests** passés [V] |
| Total Vitest | 216 fichiers, **2457 tests**, 0 échec [V] |
| Suites legacy `node:test` | 0 échec, code de sortie 0 [V] |
| `tsc --noEmit` / ESLint | 0 erreur [V] |
| `npm audit --omit=dev --audit-level=high` | 0 vulnérabilité [V] (était : 1 haute, `dompurify`) |
| Contrôle des migrations (`check-migrations.mjs`) | 57 fichiers conformes, contre `main` et `origin/main` [V] |
| Build de production (`next build`) | passe [V] (dernier build après l'observabilité ; le lot CI n'a ajouté ni code applicatif ni page) |
| E2E publics Playwright (build prod, Edge, bureau + mobile) | **145 réussis, 3 ignorés, 6 échecs** [V] |
| E2E authentifiés (client, agence, admin), écritures | **non exécutés** [N] |
| Workflows GitHub, migrations sur un vrai staging | **non exécutés** [N] |

**E2E : détail honnête.** Une première exécution avec les workers par défaut a donné 4 échecs de plus (`page.goto` > 60 s sur `/login` et en arabe) ; le serveur répondait en moins de 2 s et ces tests passent seuls (6/6) ; une relance à 2 workers redonne exactement 145/3/6. Conclusion : **instabilité sous charge parallèle de la machine, pas de régression** — mais les E2E sont sensibles au nombre de workers sur cette machine. Les 6 échecs restants sont **antérieurs à la Phase 2** : `aria-label` ≠ texte visible dans `BrandMarquee` (règle axe `label-content-name-mismatch`), sur `/search`, `/motos` et la fiche véhicule, bureau et mobile. Non corrigés : `BrandMarquee.spec.tsx` fige le libellé actuel.

## 3. Ce qui a changé, par priorité

| # | Priorité | Avant | Après | Preuve |
|---|---|---|---|---|
| 1 | Sécurité et dépendances | `dompurify` haute ; matrice des droits non rejouée | Lockfile 3.5.1 ; **100 tests RBAC** (4 rôles d'agence × 15 permissions, isolation inter-agences, super-admin, admin historique, client, anonyme, membre révoqué, agence suspendue, écriture directe refusée) | `rbac-matrix.spec.ts` [V] |
| 2 | E2E | aucun test navigateur | **154 exécutions publiques (bureau + mobile)** (pages statiques × 6 langues, redirections, 404, en-têtes, robots, sitemap, API sans session, crons, webhooks, axe) + parcours staging prêts | `e2e/public/*` [V], `e2e/staging/journeys.e2e.ts` [N] |
| 3 | Upload / Storage | envois jusqu'à 10 Mo (> limite Vercel 4,5 Mo), pas de compression | compression WebP côté navigateur, lots ≤ 4 Mo, limite serveur 4 Mo, fichiers trop gros refusés proprement ; buckets testés | `image-compress.spec`, `vehicles/upload/route.spec`, `storage-buckets.spec` (plusieurs dizaines de tests) [V] |
| 4 | PostgreSQL / pagination | `getBookings` tronqué en silence à 1000 lignes ; `/api/admin/customers` agrégeait tout en mémoire ; `getServerAuth` séquentiel | pages bornées (500) avec `hasMore` ; **fonction SQL** `admin_customer_directory` paginée (≈ 330 ms sur le jeu de test) ; requêtes d'auth en parallèle | migration `20261211000100` + 19 tests [V] |
| 5 | Cache catalogue | invalidation oubliée à la publication d'un avis | invalidation ajoutée ; **29 tests de garde** (écritures sans invalidation, `s-maxage` inattendu, cache partagé sur routes privées) | `cache-policy.spec.ts`, en-têtes mesurés sur le build [V] |
| 6 | Observabilité | aucune | journaux JSON, masquage des données personnelles/secrets, `x-request-id`, latence API, suivi des 6 crons, Sentry et Speed Insights **facultatifs** | 96 tests + sonde en production locale [V] ; envoi Sentry réel [N] |
| 7 | CI/CD et staging | pas de contrôle de migrations, CLI non épinglée, application staging sans garde-fou | audit des dépendances, règles de migrations, CLI épinglée, refus de cibler la production, workflow de production **manuel et confirmé** | 9 tests + YAML valide [V] ; exécution GitHub [N] |

## 4. Détail des points techniques

**Isolation et droits.** L'isolation entre agences et la matrice des permissions sont prouvées **au niveau base de données** (RLS, fonctions `has_agency_permission` / `has_platform_permission`). Le rôle `authenticated` n'a aucun droit d'écriture direct sur `vehicles` ni `bookings` : tout passe par le BFF (clé service après contrôle), ce qui est plus strict que la RLS seule et désormais testé. **Non prouvé** : l'isolation au niveau des routes API par des tests de handler (seule la couche base l'est).

**Uploads.** Le contrôle par contenu existait déjà. Ajouts : compression côté navigateur (côté long 1920 px, qualité WebP dégressive, repli sur l'original), répartition en lots sous 4 Mo, arrêt au premier échec, plafonds serveur alignés sur la limite Vercel. L'envoi direct vers Storage par URL signée **n'est pas fait** (justification : la compression suffit pour les tailles visées et évite de déplacer des écritures hors du BFF).

**Pagination.** `/api/bookings` accepte `page` / `pageSize` (500 max) ; le client admin boucle jusqu'à 40 pages. Les listes illimitées restantes n'ont pas toutes été recensées : seules les deux routes citées par l'audit initial sont traitées.

**Cache.** Les pages catalogue restent `force-dynamic` (la langue vient d'un en-tête du proxy) : **pas de cache HTML**, mais cache de données étiqueté (`public-catalog`, 20 s) invalidé aux écritures. Le délai effectif des pages légales est de **20 s** (pas 3600) parce que le pied de page lit ce cache : expliqué et mesuré, pas un défaut. Les caches HTTP des API publiques (15–90 s) ne sont pas purgés par l'invalidation.

**Observabilité.** `withObservability` enveloppe bookings, vehicles, availability, agencies, reviews, health ; `withCronMonitoring` les 6 crons (`cron.start`, puis `cron.run` = `ok` / `denied` / `failed` + durée). Le proxy pose `x-request-id` sur toutes les réponses (redirections et 404 compris) et rejette tout identifiant mal formé (anti-injection de journaux). Sentry passe par l'API HTTP « envelope » sans SDK : ni utilisateur, ni en-têtes, ni cookies, ni corps ; 3 s de délai, 20 envois/min. Vérifié sur serveur de production local : aucune adresse e-mail passée dans l'URL n'apparaît dans les journaux.

**CI/CD.** `quality` : audit, règles de migrations, lint, types, unitaires, base neuve, legacy, couverture, build. `staging` : aperçu `--dry-run` puis application ; s'arrête si le projet ou l'URL est celui de la production. `production-migrations.yml` : manuel, depuis `main`, aperçu par défaut, application seulement avec `apply` + saisie `APPLY-PRODUCTION` + approbation de l'environnement. **Aucune migration n'est jamais appliquée automatiquement en production.**

## 5. Fichiers modifiés (Phase 2)

- **Sécurité / base** : `src/tests/db/rbac-matrix.spec.ts`, `src/tests/db/storage-buckets.spec.ts`, `src/tests/db/admin-customer-directory.spec.ts`, migration `20261211000100_admin_customer_directory.sql`, lockfile.
- **Uploads** : `lib/utils/image-compress.ts` (+ spec), `VehicleFormModal.tsx`, `AgencyLogoUploader.tsx`, `AccountProfileSettings.tsx`, `account-profile.fr.ts`, routes `vehicles/upload`, `branding`, `account/profile` (+ specs).
- **Pagination** : `bookings.service.ts`, `api/bookings/route.ts`, `admin-dashboard.api.ts`, `api/admin/customers/route.ts`, `AdminCustomersClient.tsx`, `lib/auth/server.ts` (+ specs).
- **Cache** : `lib/cache/public-catalog.ts`, `api/reviews/route.ts`, `api/reviews/invitation/route.ts`, 4 pages légales (commentaires), `cache-policy.spec.ts`.
- **Observabilité** : `lib/observability/{redact,logger,context,request-id,reporter,api}.ts` (+ 4 specs), `instrumentation.ts`, `proxy.ts`, `lib/api/server-error.ts`, `components/analytics/SpeedInsightsGate.tsx`, `root-document.tsx`, 6 routes cron, 6 routes API, `api/health/route.ts`, `package.json` (`@vercel/speed-insights`), `.env.example`.
- **CI/CD** : `.github/workflows/ci.yml`, `.github/workflows/production-migrations.yml`, `frontend/scripts/check-migrations.mjs`, `src/tests/check-migrations.spec.ts`, `docs/ci-cd-staging.md`.
- **E2E** : `playwright.config.ts` (canal navigateur), `e2e/public/*`.
- **Docs** : `phase2-hardening-2026-12.md`, ce document.

L'état Git est mélangé avec la Phase 1 (≈ 160 entrées : renommages `app/(app)/…` indexés, modifications, fichiers non suivis) ; **il faut le découper en commits avant toute fusion** (voir §9).

## 6. Migrations

Une seule migration ajoutée dans la Phase 2 : `20261211000100_admin_customer_directory.sql` (fonction SQL pure, réservée à `service_role`, aucune donnée ni table modifiée). **Retour arrière** : `DROP FUNCTION IF EXISTS public.admin_customer_directory(TEXT, TEXT, INTEGER, INTEGER);` — l'ancienne route fonctionnait sans elle. Les migrations `20261210000100/200/300` de la Phase 1 restent à appliquer en staging puis en production dans l'ordre.

## 7. Problèmes ouverts (classés)

| # | Sujet | Gravité | Détail |
|---|---|---|---|
| 1 | **Parcours authentifiés jamais exécutés** | Élevée | Connexion/déconnexion, espaces client, agence, admin, réservation de bout en bout, contrats, abonnements : nécessitent un projet Supabase de staging + comptes `E2E_*`. Tant que ce n'est pas fait, « testable » ≠ « validé » |
| 2 | Restructuration des routes (deux layouts racine, `globalNotFound` expérimental) | Moyenne | Testée en public ; les zones privées doivent être rejouées en staging |
| 3 | 404 des pages dynamiques : coquille d'erreur Next sans `lang` dans le HTML serveur | Faible | Statut 404 et `noindex` corrects, rendu complété par le navigateur ; limite de Next 16 |
| 4 | 6 échecs axe `BrandMarquee` | Faible–moyenne | Accessibilité (libellé ≠ texte visible), antérieur à la Phase 2 |
| 5 | ≈ 250 `console.*` non migrés vers le logger | Moyenne | Texte libre, sans identifiant, sans masquage automatique |
| 6 | Seules 6 routes API et 6 crons sont enveloppés | Faible–moyenne | Les autres répondent avec `x-request-id` mais ne le portent pas dans leurs journaux |
| 7 | Pages catalogue sans cache HTML | Moyenne (charge) | Chaque visite exécute une fonction ; ISR = chantier séparé, le plus gros gain restant |
| 8 | Caches HTTP des API publiques non purgés | Faible | 15–90 s de valeur périmée, sans donnée personnelle |
| 9 | Possible oracle d'existence d'agence (404 avant 401 sur `/api/agencies/<id>/contracts`) | Faible | Non corrigé |
| 10 | Tâches planifiées sur GitHub Actions | Moyenne | Ponctualité non garantie ; échecs visibles par `cron.run` et l'échec du workflow |
| 11 | Pas d'erreurs navigateur dans Sentry | Faible | Choix délibéré (pas de SDK client) |
| 12 | E2E sensibles à la charge parallèle | Faible | À fixer à 2 workers en CI et en local |

## 8. À vérifier avec un accès Supabase / Vercel / GitHub

1. Créer un projet Supabase de **staging** distinct, avec comptes `E2E_*` ; appliquer les migrations ; lancer `npm run test:e2e` complet.
2. Comparer `pg_policies` et `pg_indexes` avant/après sur l'hébergé ; état réel de l'historique des migrations (20261206 → 20261211).
3. Créer les secrets des environnements `staging` et `production`, protéger `main`, ajouter des relecteurs à l'environnement `production`.
4. Activer Speed Insights dans le projet Vercel ; tester un vrai `SENTRY_DSN` en preview.
5. Mesurer TTFB p50/p95, `EXPLAIN (ANALYZE, BUFFERS)` sur `bookings`, limite de corps de requête Vercel avec une photo > 4,5 Mo.
6. Exécuter une première fois chaque workflow (staging, production en aperçu) pour valider les commandes réelles de la CLI.

> Aucun chiffre de latence, de capacité ou de coût de ce document n'a été mesuré en production. Le chiffre « ≈ 330 ms » vient d'un jeu de test local.

## 9. Mise en préproduction puis production

1. **Ne rien commiter sur `main`.** Régulariser l'entrée d'index `RD` (page `/cgv`), puis découper en commits : routes/ISR ; migrations ; proxy/limiteur ; uploads ; pagination/SQL ; cache ; observabilité ; CI/CD ; tests et docs. Ouvrir une pull request ; la CI doit passer.
2. Projet Supabase de staging + déploiement Vercel Preview aux variables propres ; jamais de clé `service_role` de production hors de l'environnement Production.
3. Après fusion : le job `staging` applique les migrations et lance les E2E (si les secrets existent).
4. Contrôle manuel : `/cgv` en 6 langues, une 404, connexion des 3 rôles, une réservation, un envoi de photos > 4,5 Mo, `/api/health`, en-tête `x-request-id`.
5. **Production** : sauvegarde Supabase ; workflow « Migrations de production » en aperçu, puis avec confirmation ; déploiement Vercel ; surveillance 24 h (`api.request` lents, `cron.run` en échec, 5xx).
6. **Retour arrière** : promouvoir le déploiement Vercel précédent (instantané) ; les migrations sont additives et compatibles avec l'ancien code — pas d'urgence ; retours arrière SQL écrits en tête de chaque migration ; ne jamais supprimer un bucket non vide.

## 10. Bilan par domaine

| Domaine | Fin de Phase 1 | Fin de Phase 2 | Reste |
|---|---|---|---|
| Sécurité / RBAC | dépendance haute ; matrice non rejouée | 0 vulnérabilité ; 100 tests RBAC + isolation | tests de handlers API ; oracle d'existence |
| PostgreSQL | index et RLS corrigés | + pagination bornée + fonction SQL d'annuaire | `EXPLAIN` réel ; historique de migrations hébergé |
| Uploads | limite Vercel non testée | compression + lots + limites alignées | envoi direct signé (non nécessaire à ce stade) |
| Cache | invalidation incomplète | avis invalidés ; 29 tests de garde | ISR des pages catalogue |
| Observabilité | aucune | journaux, corrélation, crons, Sentry/Speed Insights optionnels | migrer les `console.*` ; étendre l'enveloppe |
| Tests | 1791 + 381 | **1959 + 498** ; 145 E2E publics | E2E authentifiés |
| CI/CD | tests de base seulement | audit, migrations, staging gardé, production manuelle | première exécution réelle |
