# Checklist Go / No-Go — ClickDrive

Mise à jour : 9 décembre 2026.

## DÉCISION : **READY FOR STAGING**

**Pas READY FOR PRODUCTION.** Définitions utilisées :
- **NOT READY** : le code ou les procédures ne peuvent pas encore être déployés sur un staging.
- **READY FOR STAGING** : le code est testé en local, les procédures et garde-fous sont écrits ; il peut être déployé sur un staging pour validation. Le staging lui-même **n'existe pas encore** (voir `STAGING_SETUP.md`).
- **READY FOR PRODUCTION** : interdit tant que les parcours authentifiés et les migrations sur staging ne sont pas validés (règle de la Phase 3).

Légende : **PASS** (preuve dans le dépôt ou exécutée) · **FAIL** · **BLOCKED** (dépend d'un environnement ou d'un accès manquant) · **NOT TESTED**. « Local » ≠ « staging ».

## A. Critères pour déployer sur le staging (tous PASS aujourd'hui, sauf mention)

| # | Critère | Résultat | Preuve | Environnement |
|---|---|---|---|---|
| A1 | Tests Vitest | **PASS** | 3 690 tests, 220 fichiers, 0 échec | local |
| A2 | `tsc --noEmit` | **PASS** | 0 erreur hors `.next/` | local |
| A3 | ESLint | **PASS** avec réserve | 0 erreur ; 10 avertissements (`any` dans des tests et du code existant, `window.location`) | local |
| A4 | Build de production | **PASS** | `next build` réussi (build normal et build `VERCEL_ENV=preview`) | local |
| A5 | E2E publics | **PASS** | 151 réussis, 3 ignorés, 0 échec (build de production, Edge, 2 workers) | local |
| A6 | Accessibilité axe sur les pages publiques | **PASS** | 0 violation (`/`, `/search`, `/motos`, `/agencies`, `/login`, fiche véhicule) | local |
| A7 | Règles de migrations | **PASS** | `check-migrations.mjs` : 57 fichiers conformes contre `origin/main` | local |
| A8 | 57 migrations rejouées sur base vierge | **PASS** | 498 tests base (PGlite) | local |
| A9 | Isolation et droits | **PASS** | RBAC 100 tests (base) ; handlers 1 218 vérifications ; mutation détectée | local |
| A10 | Dépendances | **PASS** | `npm audit --omit=dev --audit-level=high` : 0 | local |
| A11 | Aucun secret dans le dépôt | **PASS** | recherche de motifs sur le diff `main..HEAD` : seulement de faux jetons de tests ; `.env.example` = valeurs fictives ; `.env.local` ignoré | dépôt |
| A12 | Fusion propre vers `main` | **PASS** | `main` est l'ancêtre direct de `hardening/phase2` (0 commit de retard), aucun conflit | Git |
| A13 | Staging jamais indexé | **PASS** | `robots.txt` fermé + `noindex` hors production | local |
| A14 | Procédures écrites | **PASS** | `STAGING_SETUP`, `DEPLOYMENT_RUNBOOK`, `ci-cd-staging` | dépôt |
| A15 | Travail commité et relu | **NOT TESTED** | la Phase 1-2 est commitée (`d103437`, une seule grosse validation) ; les changements de la Phase 3 ne le sont pas ; aucune pull request ouverte | Git |

## B. Critères pour la PRODUCTION (aucun n'est encore atteint)

### B1. Environnement et migrations
| # | Critère | Résultat | Action |
|---|---|---|---|
| B1.1 | Projet Supabase de staging distinct, créé | **BLOCKED** | `STAGING_SETUP.md` §2 |
| B1.2 | 57 migrations appliquées sur staging (aperçu puis application, avec autorisation) | **BLOCKED** | job `staging` |
| B1.3 | Contrôles SQL post-migration (RLS, politiques, index, buckets, droits de fonction) | **BLOCKED** | `STAGING_SETUP.md` §2-3 |
| B1.4 | Historique de migrations de la production connu (20261206 → 20261211 appliquées ou non) | **BLOCKED** | accès Supabase production en lecture |
| B1.5 | Préflight staging : 0 FAIL, 0 WARN non justifié | **NOT TESTED** | `staging-preflight.mjs` |
| B1.6 | Secrets GitHub créés ; `main` protégée ; relecteurs d'environnement | **NOT TESTED** | `STAGING_SETUP.md` §6, §8 |
| B1.7 | Workflows exécutés au moins une fois (CI complète, staging, production en aperçu) | **NOT TESTED** | exécution GitHub |

### B2. Parcours authentifiés sur staging (obligatoires)
| # | Parcours | Résultat |
|---|---|---|
| B2.1 | Inscription, connexion, déconnexion | **BLOCKED** |
| B2.2 | Profil client | **BLOCKED** |
| B2.3 | Demande de réservation + effet en base | **BLOCKED** |
| B2.4 | Confirmation / refus par l'agence | **BLOCKED** |
| B2.5 | Disponibilités cohérentes | **BLOCKED** |
| B2.6 | Isolation entre deux agences (comptes A et B) | **BLOCKED** |
| B2.7 | Permissions de chaque rôle | **BLOCKED** |
| B2.8 | Véhicules et photos (envoi > 4,5 Mo) | **BLOCKED** |
| B2.9 | Contrat réel (génération, accès, lien temporaire expiré) | **BLOCKED** |
| B2.10 | Notifications (sans envoi réel) | **BLOCKED** |
| B2.11 | Administration : clients (pagination), agences | **BLOCKED** |
| B2.12 | Avis | **BLOCKED** |
| B2.13 | Six tâches planifiées | **BLOCKED** |

### B3. Sécurité, performance, exploitation
| # | Critère | Résultat | Action |
|---|---|---|---|
| B3.1 | Isolation et permissions rejouées sur Supabase réel | **BLOCKED** | E2E avec comptes A/B |
| B3.2 | Journaux réels relus (masquage) | **NOT TESTED** | 24 h de staging |
| B3.3 | TTFB p50/p95 mesuré sur staging, sous les seuils de `PERFORMANCE_BASELINE.md` §6 | **NOT TESTED** | `measure-ttfb.mjs` |
| B3.4 | `EXPLAIN (ANALYZE, BUFFERS)` des requêtes critiques sur volume réaliste | **NOT TESTED** | `PERFORMANCE_BASELINE.md` §2 |
| B3.5 | Sentry : un événement réel reçu, données masquées | **NOT TESTED** | DSN de staging |
| B3.6 | Speed Insights actif et données reçues | **NOT TESTED** | activation Vercel |
| B3.7 | Sauvegarde de production prise **et restaurée dans un projet de test** | **NOT TESTED** | `DEPLOYMENT_RUNBOOK.md` §3 |
| B3.8 | Sauvegarde / stratégie du Storage | **NOT TESTED** | idem |
| B3.9 | Retour arrière Vercel exercé sur staging | **NOT TESTED** | promouvoir un déploiement précédent |
| B3.10 | Revue manuelle d'accessibilité (clavier, lecteur d'écran, zoom 200 %) | **NOT TESTED** | — |

## C. Risques acceptés ou connus (à valider par le propriétaire)

| Risque | Gravité | Statut |
|---|---|---|
| Pages catalogue sans cache HTML (une fonction par visite) | Moyenne (charge) | accepté pour l'instant ; ISR = chantier séparé |
| ≈ 250 `console.*` non migrés vers le logger structuré | Moyenne | à traiter route par route |
| Tâches planifiées sur GitHub Actions (ponctualité non garantie) | Moyenne | surveillée par `cron.run` et l'échec des workflows |
| 404 des pages dynamiques : coquille d'erreur Next sans `lang` | Faible | limite de Next 16 |
| Restructuration des routes (deux layouts racine, `globalNotFound` expérimental) | Moyenne | publiques testées (E2E), zones privées à rejouer sur staging |
| Caches HTTP des API publiques non purgés (15-90 s) | Faible | accepté |
| Une seule grosse validation Git (`d103437`, 174 fichiers) | Moyenne | découper avant fusion |

## D. Règle de décision

- **READY FOR PRODUCTION** exige : A entièrement PASS **et** B1, B2, B3.1 à B3.9 PASS, aucun risque de la section C non accepté par écrit.
- Tout FAIL en B2 ou B3.1-B3.3 = **NO-GO** ; un BLOCKED ou NOT TESTED en B = **NO-GO** (jamais assimilé à un succès).
- Signatures (à remplir à la décision) : technique ________ · propriétaire ________ · date ________.
