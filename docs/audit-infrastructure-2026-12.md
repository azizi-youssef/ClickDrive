# Audit d'infrastructure, d'architecture et de scalabilité — ClickDrive

Date : 8 décembre 2026. Mode : **lecture seule** (aucune modification de code, aucune migration, aucun accès à la production).
Ce rapport **complète** `docs/audit-technique.md` (7 déc., non suivi par git, non modifié) et `docs/capacite-pages-publiques.md`. Les constats déjà établis y sont repris seulement quand je les ai revérifiés.

Légende : **[V]** vérifié dans le dépôt · **[H]** hypothèse à mesurer · **[R]** recommandation.

## 0. Limites d'accès (à lire d'abord)

Non disponibles : base hébergée (pas d'`EXPLAIN`, pas de `pg_stat_statements`), tableaux de bord Vercel/Supabase (région, plan, quotas, journaux), métriques réelles de trafic, tarifs officiels à jour (non vérifiés : tous les montants ci-dessous sont des **estimations à confirmer**). Aucun test de charge n'a été exécuté. Toute phrase de type « supporte N visiteurs » serait donc une invention : je donne des **goulots attendus**, pas des capacités.

---

## 1. Résumé exécutif

ClickDrive est une application Next.js 16 / React 19 sur Vercel, adossée à un seul projet Supabase (Postgres, Auth, Storage, Realtime). Le cœur métier est **solide là où ça compte le plus** : la double réservation est empêchée *par la base* (contrainte d'exclusion), les décisions de réservation sont transactionnelles, les cron/webhooks sont authentifiés en temps constant, les envois de fichiers vérifient le contenu. Le catalogue public est déjà mis en cache (20 s) et le polling remplace Realtime côté visiteurs.

Les faiblesses sont **de latence et d'exploitation**, pas de conception :

1. **Chaque page, publique comprise, appelle Supabase Auth** (`proxy.ts` → `getUser()`), et 53 fichiers sont `force-dynamic`/dynamiques : le CDN ne sert presque rien.
2. **Aucune observabilité** (pas de Sentry, Speed Insights, ni métriques) : le système est aveugle.
3. **Région Vercel non fixée** (aucun `regions` dans `vercel.json`) : valeur par défaut probablement éloignée de Supabase [H].
4. **RLS non optimisée** : 68 `auth.uid()` nus, 0 enveloppé dans `(select …)`.
5. **Historique de migrations non fiable** sur l'hébergé (cause déjà constatée de PGRST202).
6. **Tâches planifiées sur GitHub Actions** (toutes les 5 min, sans garantie d'exécution) au lieu d'un planificateur dédié.

Recommandation centrale : **mesurer et optimiser avant d'ajouter des services**. Upstash Redis n'est pas nécessaire pour le catalogue ; QStash n'est pas nécessaire maintenant.

---

## 2. Architecture existante [V]

| Couche | Constat | Preuve |
|---|---|---|
| Front/BFF | Next.js 16.4.5, App Router, React 19.2.8, TypeScript. 45 `page.tsx`, dont seulement 5 clients intégraux. API en Route Handlers (`app/api/*` : account, admin, agencies, bookings, contact, contracts, cron, health, reviews, stats, subscriptions, vehicles, webhooks) | `frontend/package.json`, `frontend/src/app` |
| Proxy | `proxy.ts` : redirections d'ancien domaine, i18n (préfixes de langue, cookie), puis `updateSession` | `frontend/src/proxy.ts` |
| Auth | Supabase Auth ; garde des zones `/account`, `/agency`, `/admin` + vérification dans chaque route API ; RLS en dernière barrière | `frontend/src/lib/supabase/middleware.ts` |
| Données | Supabase Postgres : 53 migrations, `btree_gist`, `pg_cron` optionnel | `backend/supabase/migrations/` |
| Stockage | Buckets avatars, logos, contrats (créés par migrations) ; bucket `vehicles` utilisé par le code mais **non créé par les migrations** [V par grep : aucun `INSERT INTO storage.buckets` pour `vehicles`] | `…/20261012000300…`, `20261013000200…`, `20261202000200…` |
| Cache | `unstable_cache` 20 s + étiquette `public-catalog` invalidée à l'écriture | `lib/services/public-catalog.service.ts`, `lib/cache/public-catalog.ts` |
| Limiteur de débit | Upstash REST → RPC Postgres → mémoire, en cascade. **Modification non commitée** (`rate-limit.ts`, +46 lignes), à vérifier avant fusion | `git diff` |
| Tâches planifiées | 6 workflows GitHub Actions qui appellent `/api/cron/*` avec `Bearer CRON_SECRET` (toutes les 5, 15, 30 min, quotidiennes) | `.github/workflows/*.yml` |
| Intégrations | WhatsApp (webhook signé HMAC), Resend (e-mails), GPS (webhooks signés), Plausible, MapLibre/OpenFreeMap, convertisseur PDF externe (Gotenberg) | `docs/configuration-production.md` |
| Hébergement | Vercel, build `npm run build:frontend`, **aucune région, aucune config de fonction** | `vercel.json` |
| Absent | Sentry, Vercel Speed Insights/Analytics, QStash, Redis comme cache | grep sur `frontend/src`, `package.json` : seul Upstash apparaît, dans le limiteur |
| Reste historique | `backend/src` (Express) encore dans les workspaces et dans `npm run build` racine | `package.json` racine |

```mermaid
flowchart LR
  U[Visiteur / agence / admin] --> CDN[Vercel Edge]
  CDN --> PX[proxy.ts : i18n + Supabase getUser]
  PX --> PG[Pages App Router : majoritairement dynamiques]
  PX --> API[Route Handlers /api/*]
  PG -->|unstable_cache 20 s| CAT[(Catalogue public)]
  PG --> SB
  API --> SB[(Supabase Postgres + RLS + RPC)]
  CAT --> SB
  API --> ST[(Supabase Storage)]
  API -->|limiteur| UP[Upstash Redis optionnel]
  GH[GitHub Actions cron] -->|Bearer CRON_SECRET| API
  WA[WhatsApp / GPS webhooks] -->|HMAC| API
  API --> EX[Resend, Gotenberg, WhatsApp]
  U -.Realtime agence/admin.-> SB
```

Flux principaux : (1) **visite publique** : proxy → `getUser()` → page → `getPublicCatalog()` (cache 20 s, 1 lecture partagée) ; (2) **demande de réservation** : API → contrôle de disponibilité → insertion ; (3) **décision agence** : `agency_decide_booking` (RPC transactionnelle) ; (4) **tâches** : GitHub Actions → `/api/cron/*` → RPC de maintenance ; (5) **webhooks** entrants signés.

---

## 3. Base de données (Supabase / PostgreSQL)

### Points forts [V]
- **Double réservation : protection au bon niveau.** `no_overlapping_confirmed_bookings` : `EXCLUDE USING gist (vehicle_id WITH =, daterange(start_date,end_date,'[]') WITH &&) WHERE status IN ('APPROVED','CONFIRMED','ACTIVE','READY_FOR_PICKUP')` (`20261013000100_dynamic_vehicle_availability.sql:164-173`). Le code traduit l'erreur `23P01` en conflit métier (`bookings.service.ts:590`, `delivery.service.ts:360`). Une seule transaction gagne, quelle que soit la concurrence : c'est la bonne conception.
- Trigger `validate_booking_vehicle_agency` avec `FOR UPDATE` sur le véhicule : cohérence agence/véhicule.
- Idempotence de réservation (migration `20261011000200`), décisions transactionnelles (`20261116…`), remise atomique (`20261122…`).
- `SET search_path` posé dans ~135 définitions pour 119 `SECURITY DEFINER` [V, comptage approximatif : à confirmer par la requête du §3 de l'audit précédent].
- Purge GPS par lots selon la rétention de chaque agence (`tracking_purge_expired`).

### Problèmes
| # | Constat | Niveau | Preuve |
|---|---|---|---|
| D1 | **RLS : `auth.uid()` nu dans 6 politiques** (`agency_members`, `booking_events`, `bookings`, `profiles`, `reviews`, `tracking_support_grants`) → réévalué par ligne. **Correction du 8/12 :** le chiffre « 68 » comptait des occurrences dans des fonctions et des politiques remplacées ensuite ; sur une base reconstruite il n'y en a que 6. Corrigé par la migration `20261210000200` | Moyen (corrigé en dépôt) | `pg_policies` sur base PGlite reconstruite |
| D2 | **Correction du 8/12 :** `booking_ref` et `contact_messages(status)` sont DÉJÀ indexés (contrainte unique `bookings_booking_ref_key`). Manquaient `bookings.customer_id`/`customer_email` (requêtes en égalité stricte, donc index simple) et 55 clés étrangères sans index, dont 16 utiles : migration `20261210000300`. `lower(profiles.email)` ne servirait pas : le code utilise `ILIKE` sans joker, que cet index ne sert pas | Moyen (corrigé en dépôt) | diagnostic sur base reconstruite |
| D3 | Lectures non paginées (`getBookings`, `/api/admin/customers`) : **troncature silencieuse à 1000 lignes** (`max-rows` PostgREST) | Élevé à terme | `audit-technique.md` §4.1 |
| D4 | `getServerAuth` : `getUser` puis `profiles` puis `agency_members`… séquentiels, avant toute requête métier | Moyen | `lib/auth/server.ts:24-65` |
| D5 | `select('*')` : 20 occurrences hors tests | Faible | grep |
| D6 | Historique de migrations absent de l'hébergé ; `schema.sql` périmé | Élevé (opérationnel) | `audit-technique.md` §5 |
| D7 | Bucket `vehicles` hors migrations : non reproductible, limites et types MIME non versionnés | Moyen | grep |
| D8 | `count: 'exact'` ×7 sur `bookings` (tableau de bord admin) : acceptable aujourd'hui | Faible | audit précédent |
| D9 | Concurrence côté **agence** : le verrou `FOR UPDATE` + contrainte suffisent ; aucun risque de surréservation identifié. Risque résiduel : *refus tardif* (23P01) à la décision, géré par le message métier | Faible | code ci-dessus |

### Connexions
PostgREST via HTTP : pas de pool applicatif à gérer, c'est le point positif de l'architecture. **Aucune connexion Postgres directe** n'a été repérée dans le frontend (le paquet `pg` n'est pas une dépendance). Le goulot est donc le nombre de requêtes HTTP par action, pas les connexions [V pour le paquet ; H pour l'impact].

### Stratégie de montée en charge base
1. Mesurer (`pg_stat_statements`, requêtes de l'audit précédent §7).
2. Index et RLS `(select …)` (migration unique, sans changement de logique).
3. Pagination + fonctions SQL agrégées.
4. Plus tard seulement : réplica de lecture / plan de calcul supérieur ; partitionner `vehicle_locations` si le volume GPS le justifie.

---

## 4. Next.js et performance front

- **Rendu** [V] : 53 fichiers `force-dynamic`. Parmi les pages publiques : `/`, `/search`, `/motos`, `/cars/[slug]`, `/agencies/[slug]`, `/suivi/[reference]`, `/avis/[reference]`, `/contrat/[reference]`. Seules les trois dernières (liées à une référence privée) ont une vraie raison d'être dynamiques.
- **Cause racine** : le catalogue est déjà en cache de données, mais la page reste dynamique parce que le proxy lit les cookies/en-têtes (`LOCALE_HEADER`) et appelle Auth. Le cache de données réduit la charge Supabase mais **pas** les invocations de fonctions ni la latence perçue.
- **Proxy** [V] : `supabase.auth.getUser()` s'exécute pour **toutes** les requêtes hors statiques (`middleware.ts`, appel avant `if (!area) return`). Une visite publique coûte un aller-retour Auth (~100–600 ms selon la région [H]).

| Route | Exigence réelle | Recommandation |
|---|---|---|
| `/`, `/search`, `/motos` | Public, identique pour tous (par langue) | ISR court (`revalidate` 20–60 s) ou rendu statique + hydratation ; plus d'Auth au proxy |
| `/cars/[slug]`, `/agencies/[slug]` | Public + `generateStaticParams` possible | ISR + étiquette `public-catalog` (déjà invalidée à l'écriture) |
| `/suivi`, `/avis`, `/contrat` | Dépendent d'une référence/lien signé | Rester dynamiques, `noindex` |
| `/account`, `/agency`, `/admin` | Privé | Dynamiques, `no-store` (déjà fait) |
| `/api/vehicles`, `/api/agencies` | Public | Déjà `s-maxage=15` |

- **Bundle** [H] : `framer-motion` atteint les pages véhicule (galerie, modal de réservation) ; `jspdf` et `docxtemplater/pizzip/pdf-lib` doivent rester côté serveur. À confirmer avec un analyseur de bundle (non installé : je n'ai rien ajouté).
- **Images** [V] : AVIF/WebP, `minimumCacheTTL: 3600`, `unoptimized` hors production. Le TTL d'une heure est court pour des photos immuables (noms UUID) : 30 jours sont sûrs.
- **Mobile 3G/4G** [H] : le coût dominant est le TTFB dynamique + le JS ; à vérifier par Lighthouse mobile (profil Moto G Power).

---

## 5. Vercel et déploiement

- **Région** [V absence] : `vercel.json` ne définit pas `regions`. Par défaut Vercel exécute les fonctions à `iad1` (Washington). La région du projet Supabase n'est pas connue du dépôt [limite]. Chaque requête API enchaîne plusieurs appels Supabase : un écart transatlantique multiplie la latence par le nombre d'appels (voir D4).
- **Critères de choix de région** (sans migrer à l'aveugle) : (1) lire la région Supabase dans *Project Settings* ; (2) aligner la région des fonctions Vercel dessus (`"regions": ["cdg1"]` ou `fra1`/`lhr1` selon le cas) — changement réversible, sans toucher aux données ; (3) mesurer p50/p95 avant/après ; (4) **ne migrer la base** que si la mesure l'exige, en pesant la résidence des données (les données personnelles de clients marocains relèvent de la loi 09-08/CNDP : à faire valider) et le coût d'une migration.
- **Maroc** [H] : aucune région cloud n'existe au Maroc ; l'Europe de l'Ouest (Paris/Francfort) est le choix usuel. À confirmer par mesure depuis des réseaux marocains.
- **Durées** : `maxDuration` = 60 s sur les cron/contrats, 30 s sur le webhook GPS [V]. Les conversions de contrats passent par un convertisseur externe, bien.
- **Corps de requête** [H important] : les fonctions Vercel limitent le corps d'une requête à environ 4,5 Mo (à vérifier dans la documentation actuelle). La route d'envoi de photos accepte 10 fichiers de 10 Mo (`vehicles/upload/route.ts:10-11`) : **un envoi plus gros que la limite de plateforme échouerait avant d'atteindre le code**, sans le message d'erreur prévu. Tester en préproduction ; si confirmé, passer par des URL d'envoi signées Supabase (envoi direct du navigateur) ou compresser côté client.
- **Rollback** : Vercel conserve les déploiements (retour instantané), mais **les migrations n'ont pas de « down »** ; la procédure de retour de base doit être écrite pour les migrations à risque.
- **Build** : CI complète (lint, types, unitaires, base PGlite, tests hérités). Pas de test d'application des migrations sur Postgres vierge, pas de test e2e dans la CI [V].
- **Environnements** : non vérifiables (prévisualisations, variables par environnement).

---

## 6. Upstash Redis — évaluation

Principe : un service n'est justifié que par un goulot mesuré.

| Candidat | Verdict | Raison |
|---|---|---|
| Catalogue public / recherche | **Non** | Déjà couvert par `unstable_cache` 20 s (une lecture partagée par fenêtre) + CDN `s-maxage`. Redis ajouterait un saut réseau sans gain tant que ISR n'est pas utilisé |
| Limitation de débit | **Oui, déjà codé** | Un `EVAL` atomique par appel, repli SQL puis mémoire. C'est le seul usage rentable : il économise un aller-retour SQL par requête limitée |
| Agrégations coûteuses (tableaux de bord) | Plus tard | Seulement si une requête mesurée dépasse l'objectif ; sinon vue matérialisée |
| Disponibilité / confirmation | **Jamais** | Source de vérité = contrainte d'exclusion Postgres |

Détails si l'usage s'étend : clés `v1:<tenant>:<ressource>:<hash>` (isolation par agence dans la clé), TTL 15–60 s, invalidation par étiquette ou version de clé, anti-ruée (`SET NX` + verrou court ou *stale-while-revalidate*), repli = lecture base, aucune donnée personnelle dans les valeurs. Point d'attention sur le code existant : en cas de panne Upstash, chaque requête attend jusqu'à 1,5 s avant le repli (`UPSTASH_TIMEOUT_MS`) — acceptable, mais un disjoncteur (ignorer Upstash 30 s après un échec) éviterait d'ajouter 1,5 s à chaque appel pendant une panne [R].

**Conclusion : Redis n'est pas nécessaire au catalogue maintenant. Garder la base Upstash (gratuite/au volume) pour le limiteur seulement.**

## 7. QStash — évaluation

État [V] : relances (15 min), worker de contrats (5 min), métriques, rapprochement, abonnements, GPS : tout passe par **GitHub Actions** qui appelle des routes protégées. Limites connues de ce choix [H, à confirmer dans la doc GitHub] : le planificateur peut retarder ou sauter des exécutions, 5 min est la granularité minimale, les dépôts inactifs voient leurs planifications suspendues après une longue période, pas de reprise sur échec, pas de file.

| Option | Pour | Contre |
|---|---|---|
| GitHub Actions (actuel) | Gratuit, simple | Fiabilité et ponctualité non garanties pour des tâches client (relances, contrats) |
| Vercel Cron | Même plate-forme, configuré dans `vercel.json` | Granularité/quotas selon le plan ; pas de reprise |
| Supabase `pg_cron` + `pg_net` | Proche des données, déjà utilisé pour l'expiration | Appels HTTP sortants depuis la base, difficile à observer |
| **QStash** | Reprises automatiques, délais, signature, dédoublonnage, file d'échecs | Une dépendance de plus ; les consommateurs doivent être idempotents |

**Recommandation** : pas maintenant. La file de génération de contrats existe déjà en base (`contract_generation_queue`, avec reprise et « fencing ») : la logique de fiabilité est déjà dans Postgres, et GitHub ne fait que la déclencher. Adopter QStash **si** les métriques montrent des déclenchements manqués ou si l'envoi WhatsApp/e-mail devient critique à la minute ; sinon passer d'abord au Vercel Cron pour les tâches quotidiennes et garder le worker. Quel que soit le choix : consommateurs idempotents, vérification de signature, clé de dédoublonnage par message.

---

## 8. Stockage et médias

- Envoi : limite 10 Mo, 10 fichiers, type lu dans le **contenu** (magic bytes), nom `agencies/<id>/vehicles/<uuid>.<ext>`, contrôle de permission avant tout [V]. Bon.
- Les photos sont servies depuis un **bucket public** et re-servies par l'optimiseur Next (`remotePatterns` limités à `/storage/v1/object/public/**`) [V]. Pas de redimensionnement avant stockage : une photo de 8 Mo reste stockée telle quelle, l'optimiseur Next la convertit à la demande (coût d'optimisation facturable sur Vercel selon le plan [H]).
- [R] Redimensionner/compresser **à l'envoi** (max ~2000 px, WebP), garder l'original hors du chemin public ; `cacheControl` long (1 an) sur les objets immuables ; `minimumCacheTTL` 30 jours ; miniatures pour les listes (`sizes` correct dans `next/image`) ; bucket `vehicles` créé par migration (limite de taille et MIME).
- Documents privés (contrats) : bucket privé avec URL signées ; durée de validité à vérifier [H].

---

## 9. Sécurité

Vérifié favorable [V] : en-têtes (HSTS, CSP restrictive, `frame-ancestors`, `object-src` ajusté seulement là où nécessaire) ; garde de zones fermée en cas de configuration manquante (503 en production) ; comparaison en temps constant (cron, liens signés, WhatsApp) ; permission vérifiée avant l'envoi de fichiers ; ouverture du catalogue sans plaques ni documents ; l'API publique ne renvoie plus la liste complète.

| Niveau | Risque | Action |
|---|---|---|
| **Élevé** | Historique de migrations indéterminé : l'état réel de la base (politiques, contraintes de sécurité récentes comme 20261206/07) n'est pas garanti | `supabase link` + vérification + `migration repair` après comparaison |
| **Élevé** [H] | Limite de corps Vercel vs envois de 10 Mo (voir §5) | Test en préproduction |
| **Moyen** | `dompurify` : 1 vulnérabilité **haute** (dépendance indirecte, correctif disponible via `npm audit`) | Mise à jour contrôlée de la dépendance parente, après lecture des changements |
| **Moyen** | Lectures publiques sans limitation de débit applicative (déjà documenté) | Règle de pare-feu Vercel |
| **Moyen** | `agency:agencies(*)` expose toute la fiche agence dans les réservations ; 20 `select('*')` | Nommer les colonnes |
| **Moyen** | `'unsafe-inline'` dans `script-src` | Nonces Next.js à terme ; non urgent |
| **Faible** | `/api/health` ne vérifie que la lecture de `platform_settings` | Ajouter version/commit, ne rien exposer d'interne |
| **Faible** | `backend/src` mort = surface inutile | Supprimer après confirmation |
| **À vérifier** | Isolation inter-agences : la logique repose sur `requireAgencyPermissionApi` + RLS. Je n'ai pas relu toute la RLS ni testé de cas croisés. Les tests SQL existants (`backend/supabase/tests/agency_access_control.sql`) sont un bon point de départ | Test d'intrusion *non destructif* en préproduction : agence A tentant de lire/écrire l'agence B sur chaque route |

Secrets : aucune valeur lue ni affichée. L'hôte Supabase par défaut est codé en dur dans `next.config.ts` (identifiant public de projet, non secret).

---

## 10. Observabilité

État [V] : **aucun** outil (pas de Sentry, Speed Insights, Analytics Vercel) ; journaux `console.*` ; workflow `contracts-metrics` (bonne initiative) ; `/api/health` minimal.

[R] Minimum utile, par ordre : (1) Vercel Speed Insights + Observability (activation, très peu de code) ; (2) Sentry frontend + serveur avec **scrubbing** des données personnelles (téléphone, e-mail, pièces) ; (3) alertes sur les cron (échec d'un workflow = notification) ; (4) tableau Supabase (rapports de performance, `pg_stat_statements`).

Tableau de bord cible : Web Vitals (LCP, INP, CLS) par route ; latence p50/p95 et taux d'erreur par route API ; durée Supabase par requête ; connexions et CPU base ; échecs de crons/contrats ; demandes de réservation créées/décidées par heure (indicateur métier).

SLO proposés (à ajuster après 30 jours de mesure) : disponibilité pages publiques 99,9 % ; LCP p75 < 2,5 s mobile ; `GET /api/vehicles` p95 < 500 ms ; création de demande p95 < 1,5 s et erreurs 5xx < 0,5 % ; relance envoyée sous 20 min dans 99 % des cas. Incident : sévérité, responsable, canal, retour arrière Vercel d'abord, base ensuite.

---

## 11. Scalabilité (scénarios hypothétiques, sans mesure)

Hypothèse de travail : 5 pages vues par visiteur, pointe = 10× la moyenne.

| Visiteurs/jour | Pages vues/jour | Moyenne | Premier goulot attendu [H] |
|---|---|---|---|
| 1 000 | 5 000 | ~0,06 req/s | Aucun ; la latence perçue vient du proxy (Auth) et de la région |
| 10 000 | 50 000 | ~0,6 req/s | Appels Auth par page vue ; invocations de fonctions dynamiques ; premiers dépassements de quotas du plan gratuit/d'entrée |
| 50 000 | 250 000 | ~3 req/s | Limites de débit de Supabase Auth ; bande passante d'images ; lectures de la liste `bookings` non paginées côté agences |
| 100 000 | 500 000 | ~6 req/s | CPU/IO base (RLS par ligne, `count exact`), Realtime des espaces agence, taille de `vehicle_locations`, tâches GitHub sur-sollicitées |

Pourquoi le catalogue n'est pas le goulot : la lecture est mutualisée (≈ 3 lectures/min quel que soit le trafic). Les vrais coûts sont **par visite** (Auth + fonction dynamique) et **par action d'agence** (RLS, auth multi-requêtes).

**Méthode de test de charge sûre** : environnement de préproduction avec projet Supabase distinct et jeu de données anonymisé ; k6 ou Artillery ; scénarios : navigation catalogue, recherche avec dates, fiche véhicule, création de demande, tableau de bord agence ; paliers 5→50→200 utilisateurs virtuels ; mesurer p95, erreurs, CPU base, quotas Auth ; **jamais contre la production, jamais avec de vraies données clients, jamais avec les envois WhatsApp/e-mail réels** (désactiver ou simuler).

---

## 12. Coûts (estimations non vérifiées : à confirmer sur les pages tarifaires officielles)

| Profil | Composition probable | Ordre de grandeur mensuel |
|---|---|---|
| 1. Lancement professionnel | Vercel Pro (1 siège), Supabase Pro, Upstash gratuit, Sentry gratuit/Developer | ≈ 50–70 USD [estimation] |
| 2. Marketplace en croissance | Idem + calcul Supabase supérieur, quotas Vercel dépassés, Sentry payant, Resend payant | ≈ 150–400 USD [estimation] |
| 3. Forte échelle | Calcul dédié + réplica de lecture, bande passante/images Vercel, Upstash à l'usage, QStash si adopté | ≥ 600 USD, très dépendant de l'usage [estimation] |

Postes variables à surveiller : bande passante et optimisation d'images (Vercel), taille de stockage et sortie (Supabase), utilisateurs actifs Auth, invocations de fonctions. Éviter les doublons : ne pas ajouter Redis *et* un second cache ; ne pas ajouter QStash *et* un second planificateur sans retirer GitHub Actions.

---

## 13. Architecture cible (évolution, pas refonte)

```mermaid
flowchart LR
  U[Visiteurs] --> CDN[Vercel Edge + ISR]
  CDN -->|pages publiques statiques/ISR| APP[Next.js]
  U -->|zones privées seulement| PX[proxy : Auth]
  PX --> APP
  APP -->|même région| SB[(Supabase Postgres + RLS optimisée)]
  APP --> ST[(Storage : images redimensionnées, CDN)]
  APP -->|limiteur| UP[Upstash Redis]
  CRON[Vercel Cron / GitHub Actions] --> APP
  APP --> OBS[Sentry + Speed Insights]
  SB -.réplica plus tard.-> RR[(Lecture seule)]
```

| Changement | Situation → problème → solution | Gain | Complexité / risque | Validation |
|---|---|---|---|---|
| A. Auth hors pages publiques | `getUser()` partout → latence et pas de CDN → ne l'appeler que pour `/account|/agency|/admin|/api` privées | Fort | Faible-moyen / faible (tests de redirection e2e) | TTFB avant/après ; tests `proxy` existants |
| B. ISR sur pages publiques | `force-dynamic` → fonction à chaque visite → `revalidate` + étiquette existante | Fort | Moyen / moyen (langue par en-tête à gérer) | Vérifier `○`/`●` au build ; en-têtes de cache |
| C. Région Vercel alignée | `iad1` par défaut [H] → aller-retours longs → `regions` dans `vercel.json` | Fort, coût nul | Faible / faible | p95 API avant/après |
| D. RLS `(select auth.uid())` | Réévaluation par ligne → une migration recréant les politiques | Moyen | Moyen / moyen (doit rester équivalent) | `backend/supabase/tests/*` + `EXPLAIN` |
| E. Index + pagination | Voir §3 | Moyen-fort | Faible-moyen | `EXPLAIN (ANALYZE, BUFFERS)` en préproduction |
| F. Observabilité | Aucune → Speed Insights + Sentry | Indirect, décisif | Faible | Alertes de test |
| G. Médias | Originaux lourds → redimensionnement à l'envoi | Moyen | Moyen | Poids moyen par page |
| H. Historique de migrations | Inconnu → `link` + `repair` | Fiabilité | Faible-moyen / **élevé si mal fait** | Comparer avant d'agir (voir `docs/configuration-production.md`) |

---

## 14. Feuille de route

| Priorité | Tâche | Sans migration ? | Complexité | Risque | Fichiers |
|---|---|---|---|---|---|
| **P0** | Contrôler l'état des migrations hébergées (20261206 → 20261209), puis `supabase link` | Oui (opération) | Faible | Moyen | `backend/supabase/migrations/`, `docs/configuration-production.md` |
| P0 | Tester l'envoi de photos > 4,5 Mo en préproduction | Oui | Faible | Faible | `app/api/agencies/[id]/vehicles/upload/route.ts` |
| P0 | Mettre à jour la dépendance portant `dompurify` | Oui | Faible | Faible | `frontend/package.json`, lockfile |
| P0 | Relire/valider le diff non commité du limiteur avant commit | Oui | Faible | Faible | `frontend/src/lib/rate-limit.ts` |
| P1 | Aligner `regions` Vercel | Oui | Faible | Faible | `vercel.json` |
| P1 | Exécuter les requêtes de diagnostic (`pg_stat_statements`…) | Oui | Faible | Faible | `docs/audit-technique.md` §7 |
| P1 | Index + RLS `(select …)` | **Non** | Moyen | Moyen | nouvelle migration |
| P1 | Paginer `getBookings`, remplacer `/api/admin/customers` par une RPC | Partiel | Moyen | Moyen | `bookings.service.ts`, `app/api/admin/customers/route.ts` |
| P1 | Paralléliser/regrouper `getServerAuth` | Oui | Moyen | Moyen | `lib/auth/server.ts` |
| P2 | Restreindre le proxy aux zones privées ; ISR sur pages publiques | Oui | Moyen | Moyen | `proxy.ts`, `lib/supabase/middleware.ts`, pages `force-dynamic` |
| P2 | Redimensionnement à l'envoi ; TTL d'images 30 j ; bucket `vehicles` versionné | Partiel | Moyen | Faible | `lib/utils/image-upload.ts`, `next.config.ts` |
| P2 | Mesurer le bundle puis différer `framer-motion` | Oui | Moyen | Faible | galerie, modal de réservation |
| P3 | Disjoncteur sur Upstash | Oui | Faible | Faible | `lib/rate-limit.ts` |
| P3 | Évaluer Vercel Cron/QStash après 30 jours de mesures de fiabilité | Oui | Moyen | Moyen | `.github/workflows/*` |
| P4 | Speed Insights, Sentry (scrubbing), alertes cron, SLO | Oui | Faible | Faible | layout, config |
| P5 | Réplica de lecture, partitionnement GPS, multi-région | Non | Élevé | Élevé | selon mesures |

**Gains rapides** : région, mise à jour de dépendance, Speed Insights, TTL d'images. **Projets d'architecture** : ISR + proxy, RLS/index, pagination/RPC.

---

## 15. Risques techniques majeurs
1. Base hébergée dont l'état réel est inconnu (migrations).
2. Latence structurelle : région × allers-retours séquentiels × Auth sur chaque page.
3. Aveuglement : aucune mesure ni alerte.
4. Tâches métier dépendantes de GitHub Actions.
5. Troncature silencieuse à 1000 lignes sur des vues d'administration.
6. Plateforme : limite de corps de requête vs envois de photos [H].

## 16. Notes (0–10, avec raison)

| Domaine | Note | Raison |
|---|---|---|
| Architecture | 7,5 | Séparation claire, repli en cascade, couche partagée ; reste Express mort, rendu trop dynamique |
| Base de données | 7 | Contraintes et transactions excellentes ; RLS et index non optimisés, historique flou |
| Frontend | 5,5 | Peu de JS client intégral, mais tout dynamique + Auth à chaque page |
| Backend | 6,5 | Contrôles de permission systématiques ; séquences d'appels longues, pas de pagination partout |
| Fiabilité d'infrastructure | 5 | Région non fixée, planificateur non garanti, aucun suivi |
| Sécurité | 7,5 | En-têtes, signatures, validation de contenu ; isolation à tester, 1 dépendance haute |
| Scalabilité | 6 | Catalogue bien protégé ; coûts par visite et par action d'agence |
| Observabilité | 2 | Journaux console seulement |
| Maturité opérationnelle | 5 | Bonne documentation et CI ; migrations non pilotées, pas de retour arrière écrit |

---

## 17. Décisions demandées (réponses explicites)

1. **Adapté à la production ?** Oui pour un lancement maîtrisé, à condition de traiter les P0 (état des migrations, test d'envoi de photos, dépendance) et d'activer une observabilité minimale.
2. **Cinq principaux goulots** : (a) Auth à chaque page ; (b) pages publiques dynamiques ; (c) région Vercel/Supabase [H] ; (d) `getServerAuth` + RLS par ligne ; (e) lectures non paginées/agrégées en JavaScript.
3. **À optimiser avant d'ajouter des services** : (a)–(e) ci-dessus, plus les index.
4. **Redis nécessaire maintenant ?** Non, sauf pour le limiteur déjà codé.
5. **QStash nécessaire maintenant ?** Non ; à réévaluer après mesure des échecs de déclenchement.
6. **Remplacer un composant Supabase ?** Non.
7. **Architecture Vercel suffisante ?** Oui, une fois la région alignée et les pages publiques passées en ISR.
8. **Meilleure configuration pour le Maroc** : fonctions et base dans la même région d'Europe de l'Ouest, CDN Vercel pour le statique, ISR, images compressées ; à valider par mesure depuis des réseaux marocains.
9. **International** : séparer le contenu par langue (déjà en place), garder une base unique tant que la mesure ne prouve pas le contraire, prévoir réplica de lecture puis multi-région seulement sur preuve ; étudier les obligations de données personnelles par pays.
10. **Architecture professionnelle la moins chère** : Vercel + Supabase + Upstash (limiteur) + Sentry, rien d'autre.
11. **Faiblesses les plus risquées** : état des migrations inconnu ; absence d'observabilité ; isolation inter-agences non testée de bout en bout.
12. **À faire en premier** : vérifier les migrations hébergées, puis fixer la région Vercel et activer Speed Insights/Sentry, puis restreindre l'Auth du proxy aux zones privées.

> Principe : mesurer d'abord. Aucun des chiffres de latence ou de coût de ce rapport n'a été mesuré en production.
