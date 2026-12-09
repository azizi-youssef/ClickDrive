# Audit technique ClickDrive — Next.js, Supabase, SQL, performances, infrastructure

Date : 7 décembre 2026. Périmètre : `frontend/` (Next.js 16.4.5 / React 19), `backend/supabase/` (53 migrations), CI et hébergement Vercel.
Méthode : lecture du code et des migrations, recherches ciblées. **Aucune mesure sur la base hébergée** (pas d'accès, pas d'`EXPLAIN`) : les points « base » sont des risques déduits du code, à confirmer avec les requêtes de la section 7.

## 1. Synthèse

| # | Constat | Gravité | Effort |
|---|---------|---------|--------|
| 1 | Migrations 20261206 et 20261207 non appliquées sur la base hébergée (PGRST202 : finances, contrats) | Critique | 10 min (manuel) |
| 2 | Lectures sans pagination : `getBookings`, `/api/admin/customers` chargent toutes les réservations. PostgREST plafonne à 1000 lignes par défaut : **troncature silencieuse** | Critique à moyen terme | 0,5–1 j |
| 3 | `proxy.ts` appelle `supabase.auth.getUser()` (aller-retour réseau) sur chaque page, publiques comprises | Important | 0,5 j |
| 4 | `getServerAuth` = 4 allers-retours séquentiels + RPC de permission par requête API (API à 2–4 s en dev) | Important | 1 j |
| 5 | Index manquants sur `bookings` (`customer_id`, `customer_email`, `booking_ref`) et `reviews`/`contact_messages`/`subscription_*` | Important | 0,5 j |
| 6 | Hygiène des migrations : pas d'historique sur la base hébergée, CLI non liée, `schema.sql` périmé (8 nov.), nom de fichier non standard, migrations non idempotentes | Important | 0,5–1 j |
| 7 | Politiques RLS : `auth.uid()` jamais enveloppé dans `(select auth.uid())` (≈65 occurrences) → réévalué par ligne | Moyen | 0,5 j |
| 8 | `select('*')` et jointures `agencies(*)` sur des listes (réservations, agences) | Moyen | 0,5 j |
| 9 | Images d'en-tête en basse résolution et non versionnées ; pas de région Vercel explicite | Mineur | 0,5 h |

## 2. Architecture et infrastructure

- **Monorepo** npm workspaces : `frontend` (Next.js, BFF dans `app/api/*`), `backend/supabase` (SQL), `packages/shared`. Le dossier `backend/src` (Express) est un reste historique : à confirmer et supprimer s'il est inutilisé (surface d'attaque et confusion).
- **Hébergement** : Vercel (`vercel.json`, build `npm run build:frontend`, sortie `frontend/.next`). Aucune région définie → fonctions en `iad1` (Washington) par défaut, alors que la base Supabase et les utilisateurs (Maroc/Europe) sont ailleurs. Chaque requête API fait plusieurs allers-retours vers Supabase : la latence transatlantique se multiplie. **Aligner la région des fonctions Vercel sur celle du projet Supabase** (`"regions": ["cdg1"]` ou la plus proche) est le gain le moins coûteux de tout l'audit.
- **Données** : Supabase (Postgres + Auth + Storage + Realtime), projet `wviqbscbnrrpxpojhqql`. Clients : navigateur (RLS), serveur (session), service-role (`createAdminClient`).
- **Cache et limitation** : `unstable_cache` + étiquettes pour le catalogue public (invalidation branchée sur les routes d'écriture), limiteur Upstash → RPC Postgres → mémoire (repli en cascade). Upstash n'est actif qu'une fois les variables définies.
- **CI** (`.github/workflows/ci.yml`) : lint, types, tests. Pas de test d'application des migrations sur une base vide ni d'`EXPLAIN` automatisé.
- **Observabilité** : uniquement `console.*`. Pas de suivi d'erreurs ni de métriques de durée par route. Sans cela, les « ralentissements » ne se mesurent que par hasard.

## 3. Next.js

1. **`proxy.ts`** : le matcher couvre tout sauf les ressources statiques ; `updateSession` appelle `auth.getUser()` pour toutes les pages, y compris les pages SEO et le catalogue publics. C'est 300–600 ms de latence ajoutée (visible dans les journaux de dev) et cela empêche une mise en cache efficace par le CDN.
   - Correctif : n'exécuter la vérification d'authentification que pour `/agency`, `/admin`, `/account`, `/api` privées ; ne rafraîchir la session que si un cookie `sb-*` est présent. Alternative : `getClaims()` (vérification locale du JWT) au lieu de `getUser()` pour le simple rafraîchissement.
2. **Rendu** : 53 fichiers déclarent `force-dynamic` ou `revalidate`. Seulement 5 pages `page.tsx` sont des composants client intégraux (bien). Le catalogue est servi par `unstable_cache`, ce qui est correct. À vérifier au build : lister les routes `ƒ` (dynamiques) parmi les pages publiques ; toute page SEO dynamique sans raison perd le CDN.
3. **Bundle** : `maplibre-gl` est bien chargé en différé (`TrackingMapLazy` + `import()`). `jspdf` (`pdf.service.ts`) et `framer-motion` (3 composants : réservation, galerie, abonnement) sont à vérifier : `BookingRequestModal` et `VehicleGallery` sont sur les pages publiques, donc `framer-motion` (~50–100 ko) arrive dans le JS des pages de véhicule. Piste : `LazyMotion` + `m` ou chargement différé du modal. Mesurer avec `ANALYZE` (`@next/bundle-analyzer`) avant d'agir.
4. **Images** : `remotePatterns` restreints (Unsplash, stockage public Supabase) — bon. Les héros `nador_airport.jpg` et `frontera melilla.jpeg` sont de faible résolution et non suivis par git.
5. **En-têtes de sécurité / CSP** : en place et restrictifs. Rien à signaler.

## 4. Supabase — requêtes et API

### 4.1 Pagination absente (constat 2)
- `bookingsService.getBookings` (`bookings.service.ts:270`) : pas de `.limit`/`.range`, jointure `agency:agencies(*)`, `vehicle:vehicles(*)` (côté service-role) et `events:booking_events(...)` imbriqués. Utilisée par `GET /api/bookings`. Une agence active ou un client fidèle charge tout son historique à chaque appel.
- `GET /api/admin/customers` (`admin/customers/route.ts:44`) : charge **toutes** les réservations de la plateforme, puis agrège en JavaScript. PostgREST renvoie au plus 1000 lignes (réglage `max-rows` par défaut) : au-delà, les clients, les totaux et le « volume » sont **faux sans erreur visible**. À remplacer par une fonction SQL (`GROUP BY` sur l'identifiant client) paginée, sur le modèle de `admin/overview` qui, lui, est correct (décomptes `head: true`, 8 lignes récentes).
- `admin/overview` : 7 décomptes `count: exact` en parallèle sur `bookings`. Corrects aujourd'hui ; `count: 'exact'` devient coûteux au-delà de ~100 000 lignes (envisager `estimated` ou une vue matérialisée).

### 4.2 Filtres sans index adapté (constat 5)
Index existants sur `bookings` : `reference`, `(status, start_date, end_date)`, `(agency_id, created_at)`, `(agency_id, status)`, `gist (vehicle_id, rental_period)`, clé d'idempotence unique, `created_at`.
Requêtes sans index correspondant :
- `bookings.customer_id` / `bookings.customer_email` (`getBookings`, espace client) → balayage séquentiel.
- `bookings.booking_ref` dans `.or('reference.eq.X,booking_ref.eq.X')` (6 endroits : suivi, avis, contrat, WhatsApp, API) : un `OR` sur deux colonnes ne peut utiliser un index que si **les deux** sont indexées ; `booking_ref` ne l'est pas.
- `profiles` : recherche `ilike('email', …)` (3 routes admin) — un `ILIKE` sans motif joker équivaut à une égalité insensible à la casse ; index `lower(email)` nécessaire.
- `vehicles.ilike('category' | 'brand', …)` : les index existants (`category`, `(brand, model)`) ne servent pas à `ILIKE` ; préférer des valeurs normalisées et `eq`, ou un index sur `lower(...)`.
- `admin/audit` : `ilike '%x%'` sur trois colonnes → balayage ; acceptable à faible volume, sinon `pg_trgm`.
- `contact_messages(status)`, `subscription_change_requests(status)`, `reviews` (seulement `vehicle_id`), `whatsapp_messages` : vérifier.

Migration proposée (à relire, `CREATE INDEX CONCURRENTLY` hors transaction sur la base hébergée) :
```sql
create index if not exists idx_bookings_customer_id    on public.bookings (customer_id) where customer_id is not null;
create index if not exists idx_bookings_customer_email on public.bookings (lower(customer_email));
create index if not exists idx_bookings_booking_ref    on public.bookings (booking_ref) where booking_ref is not null;
create index if not exists idx_profiles_email_lower    on public.profiles (lower(email));
create index if not exists idx_contact_messages_status on public.contact_messages (status, created_at desc);
```
Les requêtes de code devront utiliser `lower(...)` de façon cohérente pour que les index servent.

### 4.3 Authentification et permissions par requête (constat 4)
`getServerAuth` enchaîne `getUser` → `profiles` → `agency_members` → `agencies`, puis `hasAccessPermission` appelle la RPC `has_agency_permission`. Soit 4 à 6 allers-retours **séquentiels** avant la première ligne métier. Pistes, par ordre de rentabilité : (a) région Vercel alignée ; (b) paralléliser `profiles` / `agency_members` après `getUser` ; (c) fonction SQL unique qui renvoie profil, rattachements et permissions en un appel ; (d) `React.cache` par requête (déjà partiellement), puis cache court des permissions (décision à valider : délai de révocation).

### 4.4 `select('*')`
15 occurrences dans 8 fichiers (`agencies.service.ts`, `vehicles`, `settings`, `reviews`, `delivery`, `subscription`). Les listes doivent nommer leurs colonnes (volume réseau, colonnes privées, stabilité si une colonne est ajoutée). `agency:agencies(*)` dans les réservations expose toute la fiche agence pour afficher un nom.

## 5. Migrations et index

- **Volume** : 53 fichiers ; ≈ 78 index, 39 tables, 72 politiques, 119 fonctions `SECURITY DEFINER`, RLS activée dans 14 fichiers.
- **Historique absent sur la base hébergée** : `supabase_migrations.schema_migrations` n'existe pas ; la CLI n'est pas liée (elle vise la pile locale 127.0.0.1:54322). Conséquence : personne ne sait avec certitude quelles migrations sont appliquées (c'est exactement ce qui a produit les erreurs PGRST202). Action : `supabase link`, puis `supabase migration repair --status applied <versions>` pour les migrations vérifiées, et n'appliquer ensuite que par `db push`.
- **Non appliquées (confirmé)** : `20261206000100_contract_path_hardening.sql` (`ALTER TABLE … ADD CONSTRAINT`, non idempotente : à n'exécuter qu'une fois) et `20261207000100_contract_generation_fencing_and_reconciliation.sql`. Après exécution : `notify pgrst, 'reload schema';`. À vérifier aussi : 20261208 (file de génération) et 20261209 (définition du chiffre d'affaires), plus récentes.
- **Nom non standard** : `20261005_booking_system_v2.sql` (sans heure) ; l'ordre lexical le place avant `20261010000100…` : correct, mais incohérent avec l'outil. Ne pas renommer une migration déjà appliquée sans `repair`.
- **`schema.sql`** : dernier commit le 8 nov. ; ne reflète plus 40+ migrations. Le déclarer « historique » en en-tête ou le régénérer (`supabase db dump --schema public`) pour éviter qu'on s'en serve.
- **Idempotence** : la plupart des migrations utilisent `IF NOT EXISTS` ; les `ADD CONSTRAINT` n'en ont pas. Ajouter des blocs `DO $$ … IF NOT EXISTS (select 1 from pg_constraint …)`.
- **Retour arrière** : aucun script « down ». Acceptable, mais documenter la procédure par migration à risque.
- **Index sur tables de télémétrie** : `vehicle_locations` (4 index dont l'unique de dédoublonnage) croît vite ; prévoir partitionnement mensuel ou purge/rétention (aucune trouvée dans les migrations). `api_rate_limits` a un index d'expiration ; vérifier qu'une purge planifiée existe.

## 6. RLS et fonctions SQL (constat 7)
- ≈65 appels `auth.uid()` répartis dans 9 migrations, **aucun** sous la forme `(select auth.uid())`. Dans une politique, la forme nue est réévaluée pour chaque ligne examinée ; la forme enveloppée n'est évaluée qu'une fois (« initPlan »). Gain notable sur les listes (réservations, véhicules, traçabilité). Correctif : une migration qui recrée les politiques concernées avec `(select auth.uid())`, sans changer la logique.
- Les fonctions de permission (`has_agency_permission`) appelées depuis une politique doivent être `STABLE` et indexées par `agency_members(user_id, status)` (index présent : `idx_agency_members_user_status`).
- 119 fonctions `SECURITY DEFINER` : vérifier qu'elles fixent toutes `set search_path = ''` (ou `public, pg_temp`) et que `EXECUTE` est retiré à `public`/`anon` quand ce n'est pas voulu. À contrôler par requête (section 7).

## 7. Requêtes de diagnostic à exécuter sur la base hébergée (lecture seule)

```sql
-- Requêtes les plus coûteuses (extension pg_stat_statements, activée par défaut sur Supabase)
select round(total_exec_time::numeric) as total_ms, calls, round(mean_exec_time::numeric,1) as mean_ms, left(query,120) as query
from pg_stat_statements order by total_exec_time desc limit 20;

-- Tables lues en balayage séquentiel
select relname, seq_scan, seq_tup_read, idx_scan, n_live_tup
from pg_stat_user_tables where seq_scan > 100 order by seq_tup_read desc limit 20;

-- Index jamais utilisés
select s.relname, s.indexrelname, pg_size_pretty(pg_relation_size(s.indexrelid)) as size
from pg_stat_user_indexes s join pg_index i on i.indexrelid = s.indexrelid
where s.idx_scan = 0 and not i.indisunique order by pg_relation_size(s.indexrelid) desc limit 20;

-- Clés étrangères sans index
select c.conrelid::regclass as table_name, a.attname as column_name
from pg_constraint c
join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
where c.contype = 'f'
  and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1]);

-- Fonctions SECURITY DEFINER sans search_path fixé
select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public','private') and p.prosecdef
  and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%');

-- Taille des tables
select relname, pg_size_pretty(pg_total_relation_size(relid)) from pg_catalog.pg_statio_user_tables order by pg_total_relation_size(relid) desc limit 15;
```

## 8. Plan d'action recommandé

**Cette semaine (impact fort, risque faible)**
1. Appliquer 20261206 puis 20261207 (puis vérifier 20261208/20261209) + `notify pgrst, 'reload schema'`.
2. Définir la région des fonctions Vercel proche de Supabase.
3. Créer la base Upstash et ses variables (limiteur déjà codé).
4. Exécuter les requêtes de la section 7 et joindre les résultats.

**Sous 2 semaines**
5. Paginer `getBookings` et remplacer `/api/admin/customers` par une fonction SQL agrégée paginée.
6. Migration d'index (section 4.2) après lecture de `pg_stat_statements`.
7. Restreindre `proxy.ts` aux zones privées.
8. Lier la CLI Supabase et réparer l'historique de migrations.

**Ensuite**
9. Migration RLS `(select auth.uid())`.
10. Une fonction SQL unique pour le contexte d'authentification ; réduire `select('*')`.
11. Suivi d'erreurs et durées (Sentry ou Vercel Observability), analyse de bundle, rétention des tables de télémétrie, suppression de `backend/src` si mort.

## 9. Limites de l'audit
Pas de mesure de charge, pas d'`EXPLAIN ANALYZE`, pas d'accès aux journaux Vercel/Supabase ni aux réglages du tableau de bord (SMTP, `max-rows`, extensions). Les chiffres de latence viennent des journaux de développement local. Les éléments marqués « à vérifier » doivent l'être avant d'agir.
