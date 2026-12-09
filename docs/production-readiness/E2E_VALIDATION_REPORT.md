# Rapport de validation E2E — état au 9 décembre 2026

**Décision pour ce rapport : aucun parcours authentifié n'a été exécuté sur un environnement de staging. Ils restent BLOCKED.**
Les colonnes séparent strictement : **Local** (tests automatiques sur la machine de développement, base PGlite ou client Supabase simulé) et **Staging** (réellement exécuté sur un projet Supabase + déploiement de staging). Un PASS local n'est jamais un PASS staging.

## 1. Ce qui a réellement été exécuté

| Suite | Environnement | Résultat | Preuve |
|---|---|---|---|
| Vitest complet (unitaires, composants, base PGlite avec les 57 migrations) | local | **PASS** — 220 fichiers, 3 690 tests, 0 échec | `npx vitest run` |
| E2E publics Playwright (build de production, Edge, bureau + mobile, 2 workers) | local, port 3003, base hébergée `.env.local` | **PASS** — 151 réussis, 3 ignorés, **0 échec** | `npx playwright test e2e/public` |
| E2E authentifiés (`e2e/staging/journeys.e2e.ts`, 8 parcours écrits) | — | **BLOCKED** (aucun staging, aucun compte `E2E_*`) | jamais lancés |
| Workflows GitHub | — | **NOT TESTED** | jamais exécutés |

Les 3 tests ignorés : voir §4. Les 6 échecs axe de la Phase 2 sont corrigés (rapport `SECURITY_VALIDATION.md`).

## 2. Parcours demandés (Lot 3)

| # | Parcours | Local (preuve) | Staging | Action nécessaire |
|---|---|---|---|---|
| 1 | Inscription, connexion, déconnexion | **PASS** logique : `login-guard`, `access.spec`, portails ; `e2e/staging` n°1 écrit | **BLOCKED** | exécuter n°1 avec `E2E_SIGNUP_EMAIL_DOMAIN` |
| 2 | Gestion du profil client | **PASS** : `AccountProfileSettings`, `api/account/profile/route.spec` | **BLOCKED** | à écrire (aucun parcours E2E) |
| 3 | Demande de réservation | **PASS** : `bookings` services/routes, `booking_idempotency`, contrainte anti-chevauchement (tests base) ; n°5 écrit | **BLOCKED** | exécuter n°5 avec `E2E_ALLOW_WRITES=1`, puis relire la ligne dans `bookings` |
| 4 | Confirmation et refus par l'agence | **PASS** : machine d'états (tests base et services) | **BLOCKED** | parcours à écrire (n°9 couvre seulement l'accès) |
| 5 | Vérification des disponibilités | **PASS** : `vehicle_availability` (base), `/api/vehicles/availability` (400/cache, E2E public) | **BLOCKED** | comparer API et calendrier avec une réservation confirmée |
| 6 | Isolation entre agences | **PASS** (local) : RBAC base (100 tests) + **handlers** (1 218 vérifications, `api-isolation.spec.ts`, mutation détectée) | **BLOCKED** | E2E avec comptes A et B (`E2E_AGENCY_B_*` à ajouter) |
| 7 | Permissions de chaque rôle | **PASS** (local) : matrice 4 rôles × 15 permissions (base) | **BLOCKED** | rejouer sur la base staging (mêmes fonctions SQL) |
| 8 | Gestion des véhicules | **PASS** : routes et services ; n°8 écrit | **BLOCKED** | exécuter n°8 |
| 9 | Gestion des photos | **PASS** : upload (12 tests route, compression, 9 tests buckets) | **BLOCKED** | envoi réel d'une photo > 4,5 Mo vers Storage staging ; lecture publique |
| 10 | Contrats de location | **PASS** : routes contrats, queue, signature (specs) ; accès refusé aux non-membres (handlers) | **BLOCKED** | générer un contrat réel (modèle DOCX, Storage privé, lien temporaire) |
| 11 | Notifications | **NOT TESTED** | **BLOCKED** | sans WhatsApp/e-mail réels en staging : vérifier la file et les journaux seulement |
| 12 | Administration et gestion des clients | **PASS** : `admin_customer_directory` (8 tests base), route (6), isolation admin (handlers) ; n°10 écrit | **BLOCKED** | interface connectée jamais ouverte : tester pagination et recherche |
| 13 | Gestion des avis | **PASS** : routes avis + invalidation du cache (29 tests de garde) | **BLOCKED** | publier un avis, vérifier la note de l'agence et la fraîcheur du catalogue |
| 14 | Tâches planifiées (6) | **PASS** partiel : refus sans secret (E2E public), enveloppe de suivi (tests) | **BLOCKED** | voir §3 |

## 3. Tâches planifiées — protocole de test sur staging

À lancer à la main avec le `CRON_SECRET` **du staging** (jamais celui de la production) :

```powershell
curl.exe -s -H "Authorization: Bearer $env:STAGING_CRON_SECRET" https://staging.<domaine>/api/cron/<tâche>
```

| Tâche | Effet attendu | Contrôle dans Supabase / journaux |
|---|---|---|
| `booking-follow-up` | relances et demandes d'avis | lignes de relance ; **aucun envoi réel** (pas d'identifiants WhatsApp/e-mail) |
| `contracts-worker` | traite la file de génération | `contract_generation_queue` : statuts |
| `contracts-metrics` | rapport `healthy` | corps JSON ; échec du workflow si `healthy:false` |
| `contracts-reconcile` | simulation seulement (`CONTRACTS_RECONCILE_ENABLED` non défini) | rapport sans suppression |
| `subscriptions` | simulation seulement (`SUBSCRIPTION_LIFECYCLE_ENABLED` non défini) | aucune bascule d'abonnement |
| `tracking` | alertes hors ligne, purge | tables de suivi |

Pour chacune : journal `cron.start` puis `cron.run` (`ok` / `failed`, `durationMs`) et en-tête `x-request-id`. **État : BLOCKED.**

## 4. Tests ignorés et limites connues

- 3 tests E2E ignorés : les ignorés viennent de conditions codées dans les tests (`test.skip` : panneau de filtres réservé au mobile ; véhicule non réservable aux dates par défaut ; aucun véhicule publié). Les 3 cas précis n'ont pas été listés individuellement lors de cette exécution : à relever (`--reporter=list`) à la prochaine.
- Instabilité sous charge parallèle : avec les workers par défaut, 4 tests ont dépassé 60 s (`/login`, arabe) ; ils passent seuls et à 2 workers. **Fixer `--workers=2` en CI.**
- 404 d'une page dynamique : statut 404 et `noindex` corrects, HTML serveur = coquille d'erreur Next sans `lang` (limite de Next 16, déjà documentée).

## 5. Comment exécuter les parcours authentifiés une fois le staging prêt

1. Suivre `STAGING_SETUP.md` (projet, migrations autorisées, comptes, variables).
2. `node frontend/scripts/staging-preflight.mjs` → 0 FAIL.
3. `E2E_BASE_URL=<staging> E2E_ALLOW_WRITES=1 E2E_BROWSER_CHANNEL=chromium npx playwright test e2e --workers=2`.
4. Pour chaque écriture, **vérifier l'effet réel** dans Supabase (ligne créée, statut, Storage) et noter l'identifiant de requête (`x-request-id`) pour retrouver le journal.
5. Compléter ce rapport : remplacer BLOCKED par PASS ou FAIL avec la preuve (capture, ligne SQL, identifiant de requête).
