# CI/CD et séparation staging / production

## Vue d'ensemble

| Workflow | Déclencheur | Rôle | Touche la production ? |
|---|---|---|---|
| `ci.yml` › `quality` | chaque push (main, master, develop) et chaque pull request | audit des dépendances, règles de migrations, lint, TypeScript, tests unitaires, **tests de base sur PostgreSQL neuf (PGlite : toutes les migrations rejouées)**, suites legacy, couverture, build | Non (aucun secret) |
| `ci.yml` › `staging` | push sur `main` ou lancement manuel, après `quality` | aperçu puis application des migrations sur le projet Supabase **de staging**, E2E Playwright contre l'URL de staging | Non (refuse la production) |
| `production-migrations.yml` | **manuel uniquement** | aperçu (par défaut) ou application des migrations en production | Seulement avec confirmation + approbation |
| `booking-follow-up`, `contracts-*`, `subscription-lifecycle`, `tracking-maintenance` | planifiés | appels aux routes `/api/cron/*` de l'application déployée (`CLICKDRIVE_APP_URL`) | Selon l'URL configurée |

## Règles de migration (`frontend/scripts/check-migrations.mjs`, `npm run check:migrations -w frontend`)
- Nom `AAAAMMJJHHMMSS_description.sql`, version unique.
- Par rapport à `origin/<branche cible>` : une migration déjà présente n'est **ni modifiée ni supprimée** ; une nouvelle migration est **plus récente** que la dernière et porte 14 chiffres.
- Une nouvelle migration documente son **retour arrière** en commentaire.
- `DROP TABLE/SCHEMA/COLUMN`, `TRUNCATE`, `DELETE` sans `WHERE` : exigent `-- destructive-ok: <raison>`.
- Le test `src/tests/db/*` rejoue toutes les migrations sur une base vierge : une migration qui ne s'applique pas sur une base neuve fait échouer la CI.

## Séparation des environnements
- **Deux projets Supabase distincts** (staging, production) et **deux déploiements Vercel** ; les variables d'environnement Vercel sont définies par environnement (Production / Preview), jamais partagées. La clé `service_role` de production ne doit exister que dans l'environnement Production de Vercel.
- Secrets GitHub **de l'environnement `staging`** : `STAGING_BASE_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_STAGING_PROJECT_REF`, `SUPABASE_STAGING_DB_PASSWORD`, `E2E_*` (comptes de test dédiés).
- Secrets **de l'environnement `production`** : `SUPABASE_PRODUCTION_PROJECT_REF`, `SUPABASE_PRODUCTION_DB_PASSWORD`, `SUPABASE_ACCESS_TOKEN`. Secret du dépôt : `SUPABASE_PRODUCTION_PROJECT_REF` (aussi lu par le job staging, uniquement pour **refuser** une cible identique).
- Le job `staging` s'arrête (erreur) si le projet de staging est celui de production ou si l'URL de staging se termine par `clickdrive.ma`.
- Les secrets `CLICKDRIVE_APP_URL` / `CRON_SECRET` des tâches planifiées pointent vers l'application de **production** : ne pas y mettre l'URL de staging sans créer des secrets distincts.

## Appliquer une migration en production (jamais automatique)
1. Fusionner la pull request (la CI a passé, y compris l'application sur staging et les E2E).
2. Actions › « Migrations de production (manuel) » › Run workflow, branche `main`, `apply` **désactivé** : lire l'aperçu des migrations en attente.
3. Relancer avec `apply` activé et `confirm` = `APPLY-PRODUCTION` ; un relecteur de l'environnement `production` doit approuver.
4. Retour arrière : le SQL indiqué en commentaire de la migration, appliqué à la main dans l'éditeur SQL (jamais de `migration repair` sans comparer d'abord la liste du tableau de bord).

## Réglages GitHub à faire (non réalisables depuis le dépôt)
- Branche `main` protégée : pull request obligatoire, contrôle `Lint, types, tests, migrations, build` requis, pas de push direct.
- Environnement `production` : relecteurs obligatoires, restreint à la branche `main`. Environnement `staging` : sans relecteur.
- Vercel : désactiver le déploiement automatique des migrations (il n'y en a pas : elles ne passent que par ces workflows).

## Non vérifié
Les workflows n'ont pas été exécutés sur GitHub (pas d'accès aux secrets ni aux exécuteurs) : leur syntaxe YAML est valide et chaque commande de `quality` a été rejouée en local. L'application sur staging, les E2E authentifiés et le workflow de production restent à exécuter une première fois une fois les secrets créés.
