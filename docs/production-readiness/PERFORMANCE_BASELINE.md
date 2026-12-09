# Base de performance — 9 décembre 2026

**Aucun chiffre de ce document ne décrit la production ni un staging.** Ils ont été mesurés sur la machine de développement, contre un build de production local (`next start`, port 3003) dont la base est le projet Supabase configuré dans `.env.local`. Ils servent de repère de non-régression, pas de promesse de capacité.

## 1. TTFB local (p50 / p95)

Commande : `node frontend/scripts/measure-ttfb.mjs --base http://localhost:3003 --n 30 --warmup 3` (GET anonymes, 3 requêtes de chauffe puis 30 mesures par page ; 2026-12-09).

| Page | HTTP | TTFB p50 | TTFB p95 | TTFB max | Total p50 |
|---|---|---|---|---|---|
| `/` | 200 | 55 ms | 84 ms | 117 ms | 66 ms |
| `/search` | 200 | 59 ms | 83 ms | 90 ms | 74 ms |
| `/motos` | 200 | 27 ms | 59 ms | 60 ms | 36 ms |
| `/agencies` | 200 | 20 ms | 32 ms | 33 ms | 25 ms |
| `/cgv` (ISR) | 200 | 13 ms | 17 ms | 17 ms | 15 ms |
| `/api/vehicles` | 200 | 12 ms | 16 ms | 18 ms | 14 ms |
| `/api/health` (lit la base) | 200 | 145 ms | 158 ms | 284 ms | 146 ms |

**Lecture honnête.**
- Mesures **à chaud** : le cache de données du catalogue (20 s) et celui de `/api/vehicles` sont remplis par les requêtes de chauffe et par les 30 requêtes suivantes ; ces chiffres décrivent surtout le rendu serveur local, pas la latence vers la base. Seule `/api/health` (lecture directe en base) montre le coût d'un aller-retour : ≈ 145 ms depuis cette machine vers le projet hébergé.
- Aucune charge concurrente (un client séquentiel) : **aucune conclusion de capacité**.
- Le TTFB de Vercel (réseau, région de la fonction, démarrage à froid) est **inconnu** : NOT TESTED.

## 2. Requêtes PostgreSQL (EXPLAIN ANALYZE)

| Requête | Résultat | Preuve | Limite |
|---|---|---|---|
| `admin_customer_directory` (annuaire admin paginé) | ≈ 330 ms sur un jeu de test local après réécriture (≈ 600 ms avant : sous-requête corrélée remplacée par une fenêtre `row_number()`) | tests `admin-customer-directory.spec.ts` (PGlite) | jeu de test seulement ; PGlite n'est pas PostgreSQL hébergé ; volume réel inconnu |
| Index de clés étrangères (migration `20261210000300`) | présents, 16 index ciblés | `rls-initplan-and-indexes.spec.ts` | utilité réelle non prouvée sans `EXPLAIN (ANALYZE, BUFFERS)` sur volume |
| `bookings` (liste client/agence) | **NOT TESTED** | — | exige un staging avec volume représentatif |
| `pg_stat_statements` (requêtes les plus lentes) | **NOT TESTED** | — | exige l'hébergé |

**Action** : sur staging, charger un volume réaliste (au moins 10 000 réservations anonymisées), puis `EXPLAIN (ANALYZE, BUFFERS)` des listes `bookings`, de `admin_customer_directory`, de `getServerAuth` (3-4 requêtes) et du catalogue public.

## 3. Pages catalogue

`/`, `/search`, `/motos`, `/cars/[slug]`, `/agencies/[slug]` sont **dynamiques** (la langue vient d'un en-tête du proxy) : chaque visite exécute une fonction, `Cache-Control: private, no-store`. Le cache est celui des données (étiquette `public-catalog`, 20 s, invalidé aux écritures). Les pages légales sont en ISR (régénération au plus toutes les 20 s, car le pied de page lit le catalogue). Le passage du catalogue en ISR est un chantier séparé : **NOT TESTED / non fait**.

## 4. Requêtes Supabase par page

Non mesuré par page. Connu : `getServerAuth` fait 3-4 requêtes (profil et appartenances en parallèle, puis agences actives). Le proxy n'appelle plus l'authentification pour un visiteur anonyme sur une page publique. **Action** : compter les requêtes Supabase par parcours (tableau de bord Supabase › Logs ou `LOG_LEVEL=debug`) sur staging.

## 5. Sentry et Speed Insights

| Contrôle | Résultat | Preuve |
|---|---|---|
| Journaux JSON, durée, `x-request-id` | **PASS** (local) | sonde en production locale ; 96 tests |
| Envoi Sentry (enveloppe HTTP) | **NOT TESTED** réel — **PASS** simulé | `reporter.spec.ts` avec `fetch` simulé ; aucun DSN |
| Vercel Speed Insights | **NOT TESTED** | composant actif avec `NEXT_PUBLIC_SPEED_INSIGHTS=1` ; script servi par Vercel seulement ; activation du projet à faire |
| Six tâches planifiées (durée, statut) | **NOT TESTED** | protocole dans `E2E_VALIDATION_REPORT.md` §3 |
| Identifiant `x-request-id` : repris, recréé si invalide, présent sur redirections et 404 | **PASS** (local) | préflight et E2E |

## 6. Seuils proposés pour le Go/No-Go (à valider sur staging, pas encore mesurés)

| Indicateur | Seuil proposé |
|---|---|
| TTFB p95 pages publiques (région de l'utilisateur) | ≤ 800 ms |
| `/api/health` p95 | ≤ 500 ms |
| API publiques (`/api/vehicles`) p95 | ≤ 600 ms |
| Taux de 5xx sur 24 h de staging | < 0,5 % |
| Requêtes SQL > 500 ms dans `pg_stat_statements` | aucune sur les parcours critiques |

Ces valeurs sont des **propositions** : elles n'ont pas été dérivées d'une mesure de production.
