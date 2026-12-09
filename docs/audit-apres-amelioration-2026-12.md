# Audit après amélioration — ClickDrive

Date : 8 décembre 2026. Fait suite à `docs/audit-infrastructure-2026-12.md` (état initial) et `docs/audit-technique.md` (7 déc.).
Périmètre : ce qui a réellement été modifié dans le dépôt pendant cette intervention. **Rien n'est commité, aucune migration n'est appliquée à distance, aucune base hébergée n'a été consultée.**

Légende : **[V]** vérifié (commande exécutée) · **[N]** non vérifié / hors d'accès.

## 1. Problèmes réellement corrigés

| # | Problème (état initial) | Correction | Preuve |
|---|---|---|---|
| 1 | `proxy.ts` appelait Supabase Auth sur **toute** page, même pour un visiteur anonyme | `updateSession` ne contacte plus Auth si la page est publique **et** qu'aucun cookie de session `sb-…-auth-token` n'est présent. Zones `/account`, `/agency`, `/admin` inchangées | `middleware.spec.ts` (3 tests) [V] |
| 2 | Limiteur Upstash : chaque requête attendait jusqu'à 1,5 s pendant une panne | Disjoncteur : après un échec, Upstash est ignoré 30 s, repli direct sur le limiteur SQL | `rate-limit.circuit.spec.ts` [V] |
| 3 | Bucket Storage `vehicles` créé par aucune migration (base vierge sans stockage de photos) | Migration additive idempotente `20261210000100` (`ON CONFLICT DO NOTHING`) | `migrations.spec.ts` [V] |
| 4 | Pages publiques toutes dynamiques (le layout racine lisait `headers()`) | 4 pages passées en génération statique par langue : `/cgv`, `/confidentialite`, `/mentions-legales`, `/faq` (6 langues chacune) | Sonde en production locale : `x-nextjs-cache: HIT`, bonne `lang`/`dir` [V] |
| 5 | RLS : `auth.uid()` nu réévalué par ligne | Migration `20261210000200` : `(select auth.uid())` sur **6** politiques (corrige aussi le chiffre « 68 » de l'audit précédent) | `rls-initplan-and-indexes.spec.ts` [V] |
| 6 | Clés étrangères sans index (55 constatées) | Migration `20261210000300` : 16 index ciblés (clients, avis, photos, périodes, notifications, audit, WhatsApp) | même spec [V] |
| 7 | Entretien d'un véhicule sans raccourci | Bouton « En cours d'entretien » dans la flotte agence (PATCH de statut existant, aucune API ni migration) | `AgencyFleetPanel.spec.tsx` (+5 tests) [V] |

### Corrections de l'audit initial (constats qui se sont révélés faux)
- « 68 `auth.uid()` nus » : il n'y en a que **6** dans les politiques réelles (les autres sont dans des fonctions ou des politiques remplacées).
- « `booking_ref` non indexé » : faux, il porte une contrainte unique. `contact_messages(status)` est aussi indexé.
- « index `lower(profiles.email)` » : inutile, le code utilise `ILIKE` sans joker, que cet index ne sert pas. Non créé.

## 2. Fichiers modifiés

**Code applicatif**
- `frontend/src/lib/supabase/middleware.ts` (+ `middleware.spec.ts`)
- `frontend/src/lib/rate-limit.ts` (le diff Upstash préexistant n'est pas de moi ; j'y ai ajouté le disjoncteur) (+ `rate-limit.circuit.spec.ts`, et une ligne de réarmement dans `rate-limit.spec.ts`)
- `frontend/src/proxy.ts`, `frontend/src/lib/i18n/routing.ts`, `frontend/src/lib/i18n/server.ts`
- `frontend/src/components/i18n/I18nScope.tsx`, `frontend/src/components/legal/LegalFrenchText.tsx` (langue imposée en option)
- `frontend/next.config.ts` (`experimental.globalNotFound`)
- `frontend/src/components/agency/fleet/AgencyFleetPanel.tsx` (+ spec)
- `frontend/src/lib/contracts/security-static.spec.ts` (chemins `app/(app)/contrat`)

**Restructuration des routes** (déplacements `git mv`, 72 renommages indexés)
- Nouveau `frontend/src/app/root-document.tsx` (document racine partagé), `frontend/src/app/global-not-found.tsx`
- `app/layout.tsx` → `app/(app)/layout.tsx` ; toutes les pages dynamiques sous `app/(app)/`
- `app/(site)/site-static/[lang]/` : layout racine + `cgv`, `confidentialite`, `mentions-legales`, `faq`
- Imports d'images `../../../public/…` ajustés (agences, contact, faq, search)

**Préexistants, non touchés par moi** : `docs/configuration-production.md`, `frontend/.env.example`, 11 routes `api/…`, `public-catalog.service.ts`, `lib/cache/`, `docs/audit-technique.md`.

## 3. Migrations créées (non appliquées à distance)

| Fichier | Contenu | Retour arrière |
|---|---|---|
| `20261210000100_vehicles_storage_bucket.sql` | Bucket `vehicles` public, 10 Mo, JPEG/PNG/WebP, sans effet s'il existe | `DELETE FROM storage.buckets WHERE id='vehicles'` (bucket vide) |
| `20261210000200_rls_initplan_auth_uid.sql` | Boucle sur `pg_policies`, `ALTER POLICY` avec `(select auth.uid())`, idempotente | Même boucle, remplacement inverse |
| `20261210000300_foreign_key_indexes.sql` | 16 `CREATE INDEX IF NOT EXISTS` | `DROP INDEX IF EXISTS` |

## 4. Tests ajoutés

`middleware.spec.ts` (3), `rate-limit.circuit.spec.ts` (1), `static-pages.spec.ts` (1), `rls-initplan-and-indexes.spec.ts` (16 : politiques, idempotence par rejeu des deux migrations, 13 index), `AgencyFleetPanel.spec.tsx` (+5).

## 5. Commandes exécutées et résultats

| Commande | Résultat |
|---|---|
| `vitest run --exclude "src/tests/db/**"` | 178 fichiers, **1791 tests** passés [V] |
| `vitest run src/tests/db` (PGlite, toutes migrations sur base vierge) | 23 fichiers, **381 tests** passés [V] |
| `tsc --noEmit` | 0 erreur hors `.next/` (types de routes régénérés par le build) [V] |
| `eslint` (fichiers touchés) | 0 erreur, 1 avertissement non détaillé [V] |
| `npm run build` (PowerShell) | passe ; `/site-static/<langue>/{cgv,confidentialite,faq,mentions-legales}` en `●` [V]. **Dernier build avant le bouton d'entretien** : à relancer |
| `next start -p 3003` + `curl` | `/cgv`, `/nl/cgv`, `/ar/cgv`, `/de/confidentialite`, `/es/mentions-legales`, `/faq`… `200`, `HIT`, bonne langue ; `/fr/cgv` → 308 ; `/site-static/*` → 404 ; URL inconnue → 404 avec layout [V] |
| `npm audit --omit=dev` | 1 vulnérabilité haute (`dompurify`, indirecte, correctif disponible), **non traitée** [V] |
| Tests e2e Playwright | **non lancés** [N] |

## 6. Problèmes qui restent ouverts

- **Pages encore dynamiques** : `/`, `/search`, `/motos`, `/cars/[slug]`, `/agencies`, `/agencies/[slug]`, `/contact`, `/about`, `/login`. Les pages catalogue demandent plus de travail (catalogue en cache 20 s + invalidation par étiquette + langue).
- **Pagination** de `getBookings` et remplacement de `/api/admin/customers` par une fonction SQL agrégée (troncature silencieuse à 1000 lignes) : non faits.
- `getServerAuth` toujours séquentiel (3–4 requêtes avant toute requête métier) ; `select('*')` (20 occurrences) : non faits.
- **Observabilité** : toujours aucune (ni Sentry ni Speed Insights ni logs structurés).
- **Upload** : photos non redimensionnées ; limite de corps de requête Vercel (~4,5 Mo) face à des envois de 10 Mo non testée ; upload direct vers Storage non fait.
- **Dépendance** `dompurify` (haute).
- **CI** : pas de test de migrations dans le workflow au-delà de `test:db`, pas d'e2e, pas de séparation staging/production vérifiée.
- **Tâches planifiées** : toujours GitHub Actions (ponctualité non garantie).
- `time-to-live` : `/cgv` & co déclarent `revalidate = 3600` mais le `Cache-Control` observé indique `s-maxage=20` : cause non élucidée.
- Matrice RBAC complète (rôles × permissions) et tests d'intrusion inter-agences : non rejoués.

## 7. Vérifications nécessitant un accès Supabase ou Vercel

1. État réel des migrations sur l'hébergé (20261206 → 20261209 : appliquées ?) ; absence d'historique `schema_migrations`.
2. Région Supabase (puis région des fonctions Vercel) et mesure de latence avant tout `regions` dans `vercel.json`.
3. Le bucket `vehicles` existe-t-il déjà côté hébergé, avec quels réglages ?
4. Les 6 politiques réelles de l'hébergé : relancer la requête de contrôle (`pg_policies`) avant et après.
5. `pg_stat_statements`, `EXPLAIN (ANALYZE, BUFFERS)` sur `bookings` (liste client/agence) avant/après index.
6. Quotas Vercel/Supabase, variables d'environnement par environnement, limite de corps de requête.
7. Cookie de session : confirmer en préproduction qu'aucune session n'existe sous un autre nom de cookie (voir risque 2 ci-dessous).

## 8. Risques de déploiement

| Risque | Gravité | Atténuation |
|---|---|---|
| **Restructuration des routes** (deux layouts racine, `globalNotFound` expérimental) : toute page `(app)` change de dossier | Moyen-élevé | Tester en préproduction chaque famille de routes (public, `/account`, `/agency`, `/admin`, API, 404, sitemap, robots) ; e2e Playwright à lancer avant production |
| Proxy : visiteur avec cookie de session sous un autre nom → session non rafraîchie sur page publique | Faible | Zones privées inchangées ; vérifier en préproduction |
| `CREATE INDEX` verrouille les écritures de la table | Faible aujourd'hui | Petites tables ; sinon `CONCURRENTLY` à la main avant la migration |
| `ALTER POLICY` : équivalence logique | Faible | Rejeu testé, suites RLS passées ; comparer `pg_policies` avant/après sur l'hébergé |
| `globalNotFound` : 404 globale en français par défaut | Faible | Les 404 déclenchées par une page gardent la langue |
| Index git : `RD` résiduel sur `cgv` (renommage indexé vers un ancien chemin) | Cosmétique | `git add -A` des chemins `app/` avant le commit |

## 9. Procédure de mise en préproduction

1. **Ne rien commiter directement sur `main`** : créer une branche, séparer en commits (routes/ISR ; migrations ; proxy/limiteur ; bouton d'entretien).
2. Préproduction = projet Supabase **distinct** (pas la production) avec données anonymisées, variables Vercel « Preview » propres.
3. Appliquer les migrations dans l'ordre sur ce projet : état antérieur (20261206–09 si besoin), puis `…100`, `…200`, `…300`. Comparer `select policyname, qual from pg_policies where schemaname='public'` avant/après ; `select indexname from pg_indexes` pour les 13 index.
4. Déployer la branche en Preview Vercel ; lancer `npm run test:e2e` contre l'URL de préproduction.
5. Contrôler à la main : `/cgv`, `/nl/cgv`, `/ar/cgv` (`lang`, `dir`, cache), `/faq` (JSON-LD), une URL inconnue (404), connexion client/agence/admin, redirections de langue, sitemap, robots, envoi de photos > 4,5 Mo.
6. Mesurer TTFB p50/p95 avant/après le proxy sur 2–3 pages publiques.

## 10. Procédure de mise en production et de retour arrière

**Production** : (1) sauvegarde Supabase à jour ; (2) migrations d'abord (additives, sans effet sur l'ancien code) dans l'ordre `…100`, `…200`, `…300`, hors heures de pointe ; (3) `notify pgrst, 'reload schema'` ; (4) déploiement Vercel ; (5) surveiller erreurs, 404 et TTFB pendant 24 h.

**Retour arrière** : (1) code : promouvoir le déploiement Vercel précédent (instantané, sans toucher à la base) ; (2) migrations : elles sont compatibles avec l'ancien code, donc **pas urgent** ; si nécessaire : `DROP INDEX IF EXISTS` pour chaque index, rejouer la boucle RLS avec le remplacement inverse, `DELETE FROM storage.buckets WHERE id='vehicles'` seulement si vide ; (3) ne jamais supprimer le bucket s'il contient des photos.

## 11. Bilan par domaine

| Domaine | État initial | État après intervention | Travail restant |
|---|---|---|---|
| Architecture | Layout racine unique dépendant de `headers()`, tout dynamique ; reste Express mort | Deux layouts racine (`(app)` dynamique, `(site)/site-static/[lang]` statique) ; document partagé ; 404 globale | Migrer les pages catalogue ; supprimer `backend/src` |
| Sécurité | En-têtes/CSP solides ; dépendance `dompurify` haute ; limiteur sans disjoncteur | Disjoncteur du limiteur ; zones privées inchangées et testées | `dompurify` ; test d'intrusion inter-agences ; matrice RBAC |
| RBAC / RLS | `auth.uid()` nu dans 6 politiques ; isolation non rejouée | 6 politiques en `(select auth.uid())`, équivalence par suites RLS existantes | Rejouer la matrice rôles × permissions sur instance de staging |
| PostgreSQL | 55 clés sans index ; bucket `vehicles` hors migrations ; historique hébergé inconnu | 16 index utiles ; bucket versionné ; 381 tests base | Pagination/RPC ; `EXPLAIN` réel ; réparer l'historique de migrations |
| Performance | Auth sur chaque page ; pages publiques dynamiques | Plus d'Auth pour les anonymes ; 4 pages statiques (6 langues) | ISR du catalogue ; regroupement de `getServerAuth` ; bundle/images |
| Cache | Cache de données 20 s ; pages non cacheables | + pages statiques `revalidate=3600` (TTL observé à clarifier) | Étiquettes sur pages catalogue ; en-têtes CDN |
| Uploads | Validation par contenu OK ; limite Vercel non testée ; pas de redimensionnement | Inchangé (bucket versionné seulement) | Upload direct signé ; compression WebP ; test > 4,5 Mo |
| Queues / Cron | File PostgreSQL + GitHub Actions | Inchangé | Mesurer les exécutions manquées avant de changer |
| Observabilité | Aucune | Inchangé | Speed Insights, Sentry (scrubbing), logs structurés, alertes cron |
| CI/CD | Lint, types, unitaires, base | Inchangé (tests ajoutés tournent dans la CI existante) | e2e en CI, migrations sur Postgres vierge, séparation staging/prod |

> Aucun chiffre de latence, de capacité ou de coût de ce document n'a été mesuré en production.
