# Fiabilité et disponibilité du backend Supabase (17/12/2026)

Complète `audit-infrastructure-2026-12.md` et `phase2-hardening-2026-12.md`. Rien n'est appliqué à distance : une migration additive est à déployer.

## Ce qui existait déjà (non refait)
Contrainte d'exclusion anti-double-réservation, disponibilité fail-closed, RLS optimisée, index, pagination, limiteur de débit en cascade avec disjoncteur Upstash, journaux structurés masqués, `x-request-id`, Sentry optionnel, CI et migrations manuelles en production.

## Lacunes traitées

| Lacune | Solution | Fichiers |
|---|---|---|
| Aucun délai d'attente sur les appels Supabase : une base lente gardait chaque fonction jusqu'à `maxDuration` | `fetch` résilient commun aux trois clients serveur : délai 8 s (lecture), 15 s (écriture), 30 s (Storage) ; reprises (2) **uniquement GET/HEAD** sur erreur réseau, délai dépassé, 502/503/504 ; jamais pour un POST/RPC | `lib/supabase/resilient-fetch.ts`, `server.ts` |
| Panne Supabase = file de requêtes qui s'empilent | Disjoncteur par instance : 5 échecs consécutifs → échec immédiat 10 s, puis une sonde | idem |
| Tâche planifiée muette (GitHub peut sauter une exécution) invisible | Table `private.job_heartbeats` + RPC `record_job_heartbeat` / `list_job_heartbeats` (service_role seul), écrites par `withCronMonitoring` | migration `20261217000100`, `lib/observability/heartbeat.ts` |
| Sonde de santé sans délai et trop superficielle | `/api/health` borné à 3 s ; nouveau `/api/health/detailed` (Bearer `CRON_SECRET`) : base, Auth, Storage, disjoncteur, fraîcheur de chaque tâche | `app/api/health/**` |
| Personne n'est alerté | Workflow `health-watch.yml` (toutes les 30 min) : échoue, donc GitHub notifie, si `healthy:false` | `.github/workflows/health-watch.yml` |

Une tâche est « stale » au-delà de 3× sa cadence, « failing » après 3 échecs consécutifs (`JOB_EXPECTATIONS` dans `heartbeat.ts` : à tenir synchrone avec les `cron:` des workflows).

## Mise en service
1. Appliquer la migration `20261217000100_job_heartbeats.sql` (workflow `production-migrations.yml`, aperçu d'abord). Sans elle, tout fonctionne ; seule la supervision des tâches est désactivée (le rapport l'indique).
2. Secrets GitHub `CLICKDRIVE_APP_URL` et `CRON_SECRET` (déjà utilisés par les autres tâches).
3. Après quelques exécutions de chaque tâche, lancer « Surveillance de santé » à la main : `jobs` doit être `ok` partout.
4. Réglages optionnels : `SUPABASE_FETCH_TIMEOUT_MS` (lecture).

Retour arrière : retirer `global: { fetch: supabaseFetch }` de `server.ts` (3 lignes) ; migration : voir son en-tête.

## Côté Supabase (tableau de bord, hors dépôt : à vérifier par vous)
- **Sauvegardes** : plan Pro = sauvegardes quotidiennes ; activer **PITR** pour les réservations (point de restauration à la seconde). Faire une restauration d'essai vers un projet de staging et chronométrer (objectif de reprise à écrire).
- **Région** alignée avec les fonctions Vercel (`regions` dans `vercel.json`, encore absent).
- **Alertes** : activer les alertes d'usage (CPU, disque, connexions) et le rapport de performance ; surveiller le quota Auth.
- **Compte de secours** : deux propriétaires sur l'organisation Supabase et Vercel.
- **Supavisor / pool** : inutile tant qu'aucune connexion Postgres directe n'est utilisée (tout passe par PostgREST).

## Limites
- Le disjoncteur est local à chaque instance serverless (volontaire) : il protège la fonction, pas l'ensemble.
- Aucun test avec un vrai Supabase défaillant ; comportement vérifié par tests unitaires avec `fetch` simulé.
- Les écritures ne sont jamais reprises automatiquement (risque de doublon) : la reprise reste côté idempotence métier (références de réservation).
- Reste ouvert : adoption du logger dans les ~250 `console.*`, région Vercel, E2E authentifiés sur staging.
