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

## Réconciliation de la base hébergée (procédure, lecture seule)

Ne pas se fier aux numéros de migration : comparer le schéma réel.
1. **Sauvegarde d'abord** (sauvegarde manuelle depuis le tableau Supabase, ou PITR) ; ne rien modifier avant.
2. Dans l'éditeur SQL de Supabase (production), exécuter `backend/supabase/scripts/schema-fingerprint.sql` ; copier la cellule `fingerprint` dans `production.json`. La requête ne lit aucune donnée.
3. Empreinte du dépôt : `cd frontend && FINGERPRINT_OUT=depot.json npx vitest run src/tests/db/schema-fingerprint.spec.ts`.
4. `node scripts/compare-fingerprint.mjs depot.json production.json` : objets absents de la base (migration non appliquée), absents du dépôt (changement manuel), différents (fonction, politique, droit modifiés). Le texte de certains index ou contraintes peut varier selon la version de PostgreSQL : chaque écart est une piste à examiner.
5. Comparer aussi `supabase_migrations.schema_migrations` (historique enregistré) à `backend/supabase/migrations/`.
6. Rapport de réconciliation → appliquer **seulement** les migrations manquantes (`production-migrations.yml`, aperçu d'abord). Aucun `supabase migration repair` avant d'avoir compris chaque écart : une réparation incorrecte fait croire à une base synchronisée.

Vérifié ici : l'empreinte du dépôt compte 2183 objets, deux exécutions donnent le même résultat, et une base modifiée (objet retiré, objet changé, fonction en trop) est bien détectée. **Non exécuté sur la production** (pas d'accès).

## Audit des fonctions SECURITY DEFINER (17/12/2026)

Sur le schéma reconstruit : **108 fonctions** (le « 136 » d'un comptage précédent incluait des redéfinitions successives dans les migrations).

| Contrôle | Résultat |
|---|---|
| `search_path` fixé | 108 / 108. Environ la moitié sont `public` seul, sans `pg_temp` en dernier : durcissement facultatif, non fait |
| SQL dynamique (`EXECUTE`) | aucun |
| Schéma `private` | aucune fonction ouverte à anon, authenticated ou PUBLIC |
| Ouvertes à anon | 10, toutes des aides de politiques RLS ou la disponibilité publique |
| Ouvertes à PUBLIC (droit par défaut) | 6 : 3 déclencheurs (non appelables directement) et 3 aides de RLS |
| Ouvertes aux connectés sans contrôle d'identité | 2 : `vehicle_availability` (public par conception) et `expire_completed_bookings` |

`expire_completed_bookings` est volontairement accessible à tout utilisateur connecté : les routes d'agence l'appellent avec la session de l'utilisateur. Elle applique une règle de date idempotente (la même que la tâche planifiée) ; risque faible, accepté. L'audit est devenu un test permanent : `frontend/src/tests/db/security-definer-audit.spec.ts` échoue si une nouvelle fonction n'a pas de `search_path`, si elle est ouverte à anon ou PUBLIC sans décision, ou si elle est ouverte aux connectés sans contrôle d'identité.

Limite : les contrôles d'identité sont détectés par motif dans le texte de la fonction (heuristique) ; ils ne prouvent pas que la logique d'autorisation est correcte. Les tests RLS et RBAC existants restent la preuve.
