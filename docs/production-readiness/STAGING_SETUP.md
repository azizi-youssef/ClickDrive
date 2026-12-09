# Mise en place du staging ClickDrive

Statut au 9 décembre 2026 : **BLOCKED — aucun environnement de staging n'existe encore.** Ce document est la spécification à exécuter ; rien de ce qui suit n'a été réalisé sur GitHub, Vercel ou Supabase. Les contrôles automatisables sont prêts (`frontend/scripts/staging-preflight.mjs`, `docs/ci-cd-staging.md`).

Légende : **PASS / FAIL / BLOCKED / NOT TESTED** (voir `GO_NO_GO_CHECKLIST.md`).

## 1. Principe : rien ne se partage avec la production

| Élément | Staging | Production | Partage ? |
|---|---|---|---|
| Projet Supabase | projet dédié (`clickdrive-staging`) | projet existant | **Jamais** (mots de passe, clés, URL distincts) |
| Déploiement Vercel | environnement **Preview** (branche `staging`, domaine `staging.<domaine>`) | environnement Production | Même projet Vercel possible, variables **séparées par environnement** |
| Clé `service_role` | du projet staging, uniquement dans Vercel › Preview | de la production, uniquement dans Vercel › Production | **Jamais** hors du serveur, jamais dans `NEXT_PUBLIC_*` |
| Messages sortants (WhatsApp, e-mail) | désactivés ou en bac à sable | réels | **Jamais** de vrais clients contactés depuis le staging |
| Indexation | interdite (`robots.txt` et `noindex`, voir §7) | autorisée | — |
| Secrets GitHub | environnement GitHub `staging` | environnement `production` | Un secret par environnement |

Compromis connu : sur Vercel, les variables « Preview » s'appliquent à **toutes** les branches de prévisualisation (chaque pull request). Elles pointent donc toutes vers la base de staging : c'est voulu, et c'est ce qui garantit qu'aucune prévisualisation ne touche la production.

## 2. Projet Supabase de staging — étapes

1. Créer le projet (région identique à la production, pour des mesures comparables). Noter sa **référence** (`SUPABASE_STAGING_PROJECT_REF`). Ne **pas** copier les données de production ; données de test uniquement (§5).
2. Appliquer les migrations dans l'ordre des noms (57 fichiers, du plus ancien `20261005_booking_system_v2.sql` à `20261211000100_admin_customer_directory.sql`) : par le workflow `ci.yml › staging` (aperçu `--dry-run` puis `db push`), ou à défaut par l'éditeur SQL. Autorisation explicite requise avant la première application (règle 8 de la Phase 3).
3. Après application, contrôler (valeurs attendues à consigner dans `E2E_VALIDATION_REPORT.md`) :
   ```sql
   -- Toutes les tables publiques ont la RLS activée
   select count(*) filter (where not rowsecurity) as sans_rls from pg_tables where schemaname = 'public';   -- attendu : 0 (sauf tables techniques justifiées)
   select count(*) from pg_policies where schemaname = 'public';
   -- Pas d'auth.uid() nu dans les politiques (migration 20261210000200)
   select policyname from pg_policies where schemaname = 'public' and qual ~ 'auth\.uid\(\)' and qual !~ 'select auth\.uid\(\)';   -- attendu : aucune ligne
   -- Index des clés étrangères (migration 20261210000300)
   select count(*) from pg_indexes where schemaname = 'public' and indexname like 'idx_%';
   -- Fonction d'annuaire admin : réservée au rôle service
   select grantee from information_schema.routine_privileges where routine_name = 'admin_customer_directory';   -- attendu : service_role (et le propriétaire)
   ```
4. Auth : confirmation d'e-mail **activée** (comme en production) ; URL du site = URL de staging ; URL de redirection autorisées = staging uniquement.
5. Aucun fournisseur d'e-mail réel : utiliser le service d'e-mail de test de Supabase ou une boîte dédiée (`E2E_SIGNUP_EMAIL_DOMAIN`).

## 3. Buckets Storage (créés par les migrations — à vérifier, pas à créer à la main)

| Bucket | Public | Créé par | Contenu |
|---|---|---|---|
| `klickdrive-profile-avatars` | oui | `20261012000300_account_profile_avatar_storage.sql` | avatars de profil |
| `klickdrive-agency-logos` | oui | `20261013000200_agency_logo_storage.sql` | logos et bannières d'agence |
| `vehicles` | oui (10 Mo, JPEG/PNG/WebP) | `20261210000100_vehicles_storage_bucket.sql` | photos de véhicules |
| `clickdrive-contracts` | **non (privé)** | `20261202000200_contracts_storage.sql` | modèles et contrats générés ; accès par lien temporaire seulement |

Contrôle : `select id, public, file_size_limit, allowed_mime_types from storage.buckets order by id;` — le bucket des contrats doit être `public = false`. Écritures : uniquement par la clé service côté serveur (aucune politique d'écriture pour `authenticated`).

## 4. Variables d'environnement Vercel › Preview (staging)

Source de vérité : `frontend/.env.example` et `docs/configuration-production.md`. Colonne « Secret » : à saisir comme variable sensible.

| Variable | Valeur en staging | Secret |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | URL du projet **staging** | non |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | clé anon du projet **staging** | non (publique par conception) |
| `SUPABASE_SERVICE_ROLE_KEY` | clé service du projet **staging** | **oui** |
| `NEXT_PUBLIC_SITE_URL` | URL de staging — **obligatoire** : sans elle, les adresses canoniques retombent sur le domaine de production (constaté : `canonical` = valeur de cette variable) | non |
| `NEXT_PUBLIC_APP_URL` | URL de staging | non |
| `CRON_SECRET` | valeur **propre au staging** (jamais celle de production) | **oui** |
| `BOOKING_LINK_SECRET` | valeur propre au staging | **oui** |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | base Upstash de test, ou absentes (repli sur le limiteur SQL) | **oui** |
| `WHATSAPP_*`, `META_*`, `RESEND_API_KEY` | **absentes** (aucun envoi réel) — ou identifiants de test | oui |
| `SUBSCRIPTION_LIFECYCLE_ENABLED`, `CONTRACTS_RECONCILE_ENABLED` | non définies (simulation seulement) | non |
| `SENTRY_DSN` | projet Sentry « staging » (facultatif) | oui |
| `NEXT_PUBLIC_SPEED_INSIGHTS` | `1` pour mesurer (facultatif) | non |
| `LOG_LEVEL`, `SLOW_API_MS` | `debug` / `1000` utiles en préproduction | non |
| `VERCEL_ENV` | posée par Vercel (`preview`) : déclenche `noindex` et `robots.txt` fermé | — |

`npx vercel env ls` (ou le tableau de bord) doit montrer, pour chaque variable de la production, une valeur **différente** en Preview.

## 5. Comptes et données de test (E2E)

À créer dans le projet **staging** (tableau de bord Auth › Add user, e-mail confirmé), puis rôles et appartenances par SQL consigné dans le rapport :

| Compte | Rôle plateforme | Appartenance | Variables E2E |
|---|---|---|---|
| Client | `CUSTOMER` | aucune | `E2E_CUSTOMER_EMAIL/_PASSWORD` |
| Gérant agence A | `AGENCY_OWNER` | agence A, `agency_admin`, ACTIVE | `E2E_AGENCY_EMAIL/_PASSWORD` |
| Super administrateur | `SUPER_ADMIN` | — | `E2E_SUPER_ADMIN_EMAIL/_PASSWORD` |
| Gérant agence B *(à ajouter à `e2e/support/env.ts`)* | `AGENCY_OWNER` | agence B | `E2E_AGENCY_B_*` — **non encore pris en charge**, requis pour les E2E d'isolation |
| Membre révoqué / agence suspendue *(idem)* | — | statut non ACTIVE | requis pour les E2E de comptes révoqués |

Données : 2 agences (A, B) actives, au moins 1 véhicule publié chacune (voiture et moto), 1 modèle de contrat actif pour A. Mots de passe : générés, stockés **uniquement** dans les secrets GitHub (environnement `staging`), jamais dans le dépôt ni dans un rapport.

## 6. Secrets GitHub Actions

| Environnement | Secret | Usage |
|---|---|---|
| `staging` | `STAGING_BASE_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_STAGING_PROJECT_REF`, `SUPABASE_STAGING_DB_PASSWORD` | migrations et E2E |
| `staging` | `E2E_CUSTOMER_*`, `E2E_AGENCY_*`, `E2E_SUPER_ADMIN_*`, `E2E_SIGNUP_EMAIL_DOMAIN` | parcours authentifiés |
| `production` (relecteurs obligatoires, branche `main`) | `SUPABASE_PRODUCTION_PROJECT_REF`, `SUPABASE_PRODUCTION_DB_PASSWORD`, `SUPABASE_ACCESS_TOKEN` | `production-migrations.yml` seulement |
| dépôt | `SUPABASE_PRODUCTION_PROJECT_REF` | lu par le job staging pour **refuser** une cible identique |
| dépôt | `CLICKDRIVE_APP_URL`, `CRON_SECRET` | tâches planifiées — **visent la production** ; ne jamais y mettre le staging |

Les tâches planifiées (`booking-follow-up`, `contracts-*`, `subscription-lifecycle`, `tracking-maintenance`) n'ont pas d'environnement GitHub : elles ne tournent donc **pas** sur le staging. Les crons du staging se testent à la main (voir `E2E_VALIDATION_REPORT.md`, section Tâches planifiées).

## 7. Garde-fous déjà dans le code (vérifiés localement)

| Garde-fou | Preuve |
|---|---|
| Staging jamais indexé : `VERCEL_ENV` défini et ≠ `production` → `robots.txt` = `Disallow: /` sans plan de site, balise `noindex` sur les pages | `src/config/indexable-deployment.spec.ts` (7 tests) + préflight sur un build `VERCEL_ENV=preview` : robots et noindex PASS |
| Les E2E n'écrivent jamais sur la production (`targetsProduction`) | `frontend/e2e/support/env.ts` |
| Le job staging s'arrête si projet ou URL = production | `.github/workflows/ci.yml` |
| Migrations de production : manuelles, confirmées, approuvées | `.github/workflows/production-migrations.yml` |

## 8. Protection de la branche `main` (réglage GitHub à faire)

Pull request obligatoire ; contrôle requis `Lint, types, tests, migrations, build` ; branche à jour avant fusion ; historique linéaire ou fusion par squash ; pas de poussée directe ni de force-push ; pas de contournement par les administrateurs ; environnement `production` : relecteurs obligatoires. **État : NOT TESTED** (réglage non vérifiable depuis le dépôt).

## 9. Vérification de l'ensemble

```powershell
$env:STAGING_BASE_URL = 'https://staging.<domaine>'
$env:SUPABASE_PRODUCTION_PROJECT_REF = '<réf prod>'
$env:SUPABASE_STAGING_PROJECT_REF = '<réf staging>'
node frontend/scripts/staging-preflight.mjs
```

Attendu : 0 FAIL ; les WARN (variables non fournies) doivent être résolus avant de conclure. Dernier résultat connu : **sur un build local** `VERCEL_ENV=preview`, 14 PASS, 3 WARN (variables de projet non fournies), 0 FAIL — ce n'est **pas** un résultat de staging.
