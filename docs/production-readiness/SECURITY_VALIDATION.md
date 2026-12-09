# Validation sécurité et accessibilité — 9 décembre 2026

Chaque contrôle : **Résultat** · **Preuve** · **Environnement** · **Risque** · **Action**. « Local » = machine de développement ; aucun contrôle de ce document n'a été exécuté sur un staging ou la production.

| # | Contrôle | Résultat | Preuve | Environnement | Risque restant | Action nécessaire |
|---|---|---|---|---|---|---|
| S1 | Six échecs axe (WCAG 2.2 AA) | **PASS** | E2E `accessibility.e2e.ts` : `/`, `/search`, `/motos`, `/agencies`, `/login`, fiche véhicule × bureau et mobile = 0 violation ; suite publique 151 réussis / 0 échec | local, build de production, Edge | contrôle automatique : couvre une partie des critères | revue manuelle (clavier, lecteur d'écran, zoom 200 %) |
| S2 | Isolation des données au niveau des handlers | **PASS** (client Supabase simulé) | `src/tests/api-isolation.spec.ts` : 35 routes `/api/agencies/[id]/**` × 5 profils (anonyme, client, membre d'une autre agence, membre révoqué, agence suspendue) et 17 routes `/api/admin/**` × 4 profils (anonyme, client, gérant d'agence, ancien ADMIN), chacune pour 5 méthodes HTTP, + 3 contrôles = 1 218 vérifications ; mutation (barrière sur l'agence de la session au lieu de l'URL) → **47 échecs détectés** | local | le simulacre reproduit les règles de la base, il ne les prouve pas ; elles le sont par les tests base (S3) | rejouer avec de vrais comptes A/B sur staging (`E2E_AGENCY_B_*`) |
| S3 | RBAC et RLS sur base réelle | **PASS** (PGlite) / **BLOCKED** (Supabase) | `rbac-matrix.spec.ts` : 100 tests (4 rôles × 15 permissions, isolation inter-agences, super-admin, admin historique, client, anonyme, révoqué, suspendu, écriture directe refusée) ; 498 tests base | local PGlite, 57 migrations sur base vierge | comportement de l'hébergé (extensions, rôles, `auth.uid()`) non vérifié | requêtes de contrôle de `STAGING_SETUP.md` §2 sur le vrai projet |
| S4 | Droits d'accès aux contrats | **PASS** (local) | 15 routes contrats/modèles : anonyme 401, client 403, membre d'une autre agence 403, révoqué 403, agence suspendue 403, **aucun accès aux données avant refus** (`api-isolation`) ; specs de routes (`contracts.routes`, `signature-routes`, …) ; bucket `clickdrive-contracts` privé (test base) | local | lien temporaire (URL signée) et fichier réel non testés | générer un contrat sur staging, tester une URL expirée et l'accès d'une autre agence |
| S5 | Comptes révoqués et agences suspendues | **PASS** (local) | handlers : appartenance non ACTIVE → 403 ; agence non ACTIVE → 403 (`api-isolation`) ; base : `rbac-matrix` | local | délai de propagation d'une révocation (session déjà ouverte) non mesuré | tester sur staging : révoquer pendant une session ouverte |
| S6 | Journaux et masquage des données personnelles | **PASS** (local) | 96 tests d'observabilité + `server-error.spec` (4) : e-mail, téléphone, CIN, jeton, JWT, clé API masqués ; sonde en production locale : l'e-mail passé dans l'URL n'apparaît dans aucun journal | local | journaux réels de Vercel et envoi Sentry non vus ; ~250 `console.*` hors logger non masqués automatiquement | relire les journaux d'une journée de staging ; migrer les `console.*` des routes sensibles |
| S7 | Erreurs 401 / 403 | **PASS** (local) | E2E publics (API sans session → 401/403, écritures refusées, crons, webhooks non signés) ; handlers (S2) | local | — | rejouer sur staging |
| S8 | Erreur 404 | **PASS** avec limite | E2E : statut 404, `noindex`, titre non vide | local | HTML serveur d'un `notFound()` de page dynamique = coquille d'erreur Next sans `lang` (limite de Next 16) | suivre la correction côté Next ; impact SEO faible (404 + noindex) |
| S9 | Erreur 500 | **PASS** | `server-error.spec.ts` : corps générique, aucun détail SQL/hôte/e-mail ; 503 neutre sans nom de variable ; détail uniquement au journal | local | routes qui construisent leur propre 500 sans `serverError()` non recensées | rechercher les `status: 500` directs |
| S10 | Staging jamais indexé | **PASS** (build local `VERCEL_ENV=preview`) | `indexable-deployment.spec.ts` ; préflight : `robots.txt` fermé, `noindex` | local | non vu sur un déploiement Vercel Preview réel | `staging-preflight.mjs` sur l'URL de staging |
| S11 | Adresse canonique du staging | **FAIL conditionnel** | constaté : `canonical` = `NEXT_PUBLIC_SITE_URL` ; sans elle → domaine de production | local | un staging sans cette variable se déclare canonique de la production | variable obligatoire (`STAGING_SETUP.md` §4) ; le préflight échoue si le canonical est la production |
| S12 | Clé `service_role` jamais exposée | **PASS** (analyse) / **NOT TESTED** (déploiement) | aucun `SUPABASE_SERVICE_ROLE_KEY` dans un `NEXT_PUBLIC_*` du code ; `.env.example` ne contient que des valeurs fictives ; aucun secret dans le commit `d103437` (recherche de motifs : seulement des faux jetons dans des tests) | dépôt | bundle déployé non inspecté | préflight (variables) + recherche de la clé dans `.next/static` après build de staging |
| S13 | Dépendances | **PASS** | `npm audit --omit=dev --audit-level=high` : 0 vulnérabilité | local | échéance de nouveaux avis | audit déjà dans la CI |
| S14 | Possible oracle d'existence d'agence (404 avant 401) | **PASS** pour le contrôle d'accès | `api-isolation` : aucune route ne lit la base ni le client service-role avant de refuser ; un anonyme reçoit 401 partout | local | une route avec une lecture avant la barrière serait détectée (fil piégé) | — |

## Corrections de code issues de cette validation

| Fichier | Changement | Pourquoi |
|---|---|---|
| `components/shared/BrandMarquee.tsx` | espace réelle entre nom et nombre ; badges typographiques : nom accessible issu du contenu (texte réservé aux lecteurs d'écran), `relative` pour contenir ce texte | règle axe `label-content-name-mismatch` (21 + 3 nœuds) ; un premier essai sans `relative` a provoqué un débordement horizontal de la page, détecté par l'E2E et corrigé |
| `components/booking/RentalCalendar.tsx`, `lib/i18n/format.ts` | nom accessible des champs de date = date courte visible + jour de la semaine (« Départ, 12 juil. 2026, samedi ») | même règle axe ; ces champs faisaient partie des « six échecs » attribués à tort au seul carrousel |
| `lib/auth/admin-api.ts` | 401 sans session au lieu de 403 | cohérence avec les autres barrières ; révélé par `api-isolation` |
| `config/site.ts`, `app/robots.ts`, `app/root-document.tsx` | hors production Vercel : `robots.txt` fermé et `noindex` | un staging public ne doit pas être indexé |

Tests ajoutés : `api-isolation.spec.ts` (1 218), `indexable-deployment.spec.ts` (7), `server-error.spec.ts` (4), `staging-scripts.spec.ts` (2), 2 tests `BrandMarquee`, 2 tests `BookingCard` adaptés.

## Verdict sécurité

Local : **PASS**. Staging : **BLOCKED** (aucun environnement). Aucune faille exploitable n'a été trouvée dans les barrières d'accès des routes agence et admin ; la preuve repose sur un client Supabase simulé et sur la base PGlite, pas sur l'hébergé.
