# Audit indépendant du module GPS — validation préproduction

**Date :** 9 décembre 2026 · **Branche auditée :** `cleanup/architecture` (copie de travail, y compris les modifications non commitées du module `lib/tracking/`) · **Nature :** audit en **lecture seule** (aucun fichier de code, aucune migration, aucune donnée, aucun secret modifiés ; seul ce rapport est ajouté).

**Légende des preuves.** **[V]** = vérifié dans le code ou exécuté (fichier cité) · **[T]** = couvert par un test automatisé qui passe · **[E]** = estimation à partir d'hypothèses écrites, **jamais une mesure** · **[?]** = non vérifiable sans matériel, staging ou service externe.

---

## 1. Résumé exécutif

Le module est **bien conçu côté base de données** : isolation entre agences par RLS et clés composites, fonctions `SECURITY DEFINER` à `search_path` figé qui revérifient la permission, audit immuable, Super Admin sans accès implicite, ingestion idempotente et ordonnée, trajets et alertes sans doublon. La documentation `docs/gps-tracking.md` est **honnête** sur ses limites (Traccar « non validé », Flespi `pending`, pas de partitionnement, pas d'intégration contractuelle) et, sur les points que j'ai recoupés, **conforme au code**. Les tests passent : **14 fichiers, 433 tests, 0 échec** (voir § 7).

Mais **le module n'est pas prêt pour une exploitation commerciale**. Quatre constats bloquants, tous vérifiés dans le code :

1. **P0 — Le webhook est probablement inopérant en production par défaut.** `webhook.ts` demande au limiteur partagé une limite de **1 200** req/min ; la fonction SQL `consume_api_rate_limit` (dernière définition : `20261011000500_security_remediation.sql`, ligne 97) **lève une exception si `p_limit > 1000`**. Sans Upstash (optionnel, absent des variables de production documentées), toute livraison tombe en `RateLimiterUnavailableError` → **503 pour 100 % des positions**. En développement le limiteur retombe sur la mémoire locale, ce qui explique que les tests passent. À confirmer sur staging, mais la lecture est sans ambiguïté.
2. **P0 — Usurpation d'identifiant d'appareil entre agences** (déjà connue de la doc, non traitée) : secret Traccar unique pour toutes les agences + enregistrement « premier arrivé ». Une agence qui connaît l'IMEI d'un boîtier d'une autre peut l'enregistrer avant elle et **recevoir ses positions**.
3. **P0 — La « traçabilité des consultations » est contournable.** Les tables `vehicle_locations`, `vehicle_trips` sont lisibles en `SELECT` direct par tout membre `tracking.read` (et par un Super Admin disposant d'une autorisation de support) via PostgREST avec la clé publique ; l'audit n'est écrit que par les routes Next.js. L'accès « audité » du Super Admin et la limite de 31 jours sont donc des garanties **de l'API, pas de la base**.
4. **P0 — Aucune validation matérielle** : aucun boîtier OBD-II, aucune instance Traccar réelle. Format de date, `valid`, attributs, comportement des réémissions, alarmes : tout est déduit du code source de Traccar, pas observé.

S'y ajoutent des limites de **capacité** (plafond dur ≈ 20 positions/s, flotte tronquée à 500 véhicules dans l'interface, Realtime « Postgres Changes » avec RLS, partitionnement nécessaire dès ≈ 800 véhicules), d'**exploitation** (cron sur GitHub Actions, aucune notification d'alerte, aucune supervision de l'ingestion, Traccar non fourni) et de **conformité** (information des locataires non intégrée aux contrats).

**Décision : NO-GO pour l'exploitation commerciale en l'état. GO sous conditions pour un pilote fermé** (une agence, un Traccar dédié, quelques véhicules) une fois les P0-1 à P0-3 corrigés et le plan de test matériel du § 3.4 exécuté. Détail au § 11.

---

## 2. Architecture réellement constatée

```
Boîtier OBD-II ─(protocole propriétaire, TCP/UDP)─► serveur Traccar  ← NON FOURNI par le dépôt (aucun Docker, aucune IaC, aucun runbook)
                                                      │ forward JSON, 1 position / requête, en-tête Authorization: Bearer
                                                      ▼
Vercel (Next.js, fonction à la demande, maxDuration 30 s)
  POST /api/webhooks/tracking/[provider]          lib/tracking/webhook.ts
     provider connu → Content-Type → corps ≤ 256 Ko → limiteur (IP × fournisseur, 1 200/min) → secret → authentification → parse
     │  1 appel RPC par position  (client service_role)
     ▼
Supabase PostgreSQL (un seul projet)
  tracking_ingest_event(provider, device, event)  SECURITY DEFINER, réservé service_role (auth.role())
     verrou du boîtier → validation → idempotence (UNIQUE tracker_id, dedupe_key) → qualité (LATE/JUMP/LOW_ACCURACY)
     → vehicle_locations (append-only) · vehicle_tracking_latest (upsert gardé) · vehicle_trips · tracking_alerts · géozones (Haversine)
  Realtime « Postgres Changes » : vehicle_tracking_latest + tracking_alerts (RLS de l'abonné)
        ▲                                   │
GitHub Actions */5 min ──► GET /api/cron/tracking (Bearer CRON_SECRET) ──► tracking_run_maintenance() + tracking_purge_expired()
        ▲
Navigateur (agence) ──► /api/agency/tracking/* (session → permission SQL → client utilisateur sous RLS → Zod) ──► fonctions SQL de lecture
                    └─► Realtime direct (clé publique + JWT) ; fond de carte tiers : tiles.openfreemap.org
```

Éléments vérifiés **[V]** :

- 2 migrations (`20261119000100` schéma, 599 l. ; `20261119000200` fonctions, 1 990 l.), 12 tables, RLS activée sur toutes, `authenticated` n'a que `SELECT`, `anon` rien. `has_agency_permission` a été redéfinie deux fois (`20261119000100`, puis `20261202000100` l. 90–92) et **conserve** l'exclusion `tracking.%` du Super Admin ; la migration `20261210000200` n'a fait qu'envelopper `auth.uid()` (aucun affaiblissement).
- 19 fichiers `route.ts` dans `app/api/{agency,webhooks,admin,cron}/tracking`, tous enveloppés par `withObservability`/`withCronMonitoring` (comptage par `grep`, nettoyage en cours non commité).
- Adaptateurs : `klickdrive-gateway` (HMAC-SHA256 + horodatage signé 5 min/1 min), `traccar` (Bearer comparé par empreintes SHA-256 en temps constant, aucun horodatage), `flespi` (`pending`, route 501).
- Pas de PostGIS, pas de partitionnement, géozones = cercles seulement (`shape = 'CIRCLE'`), un boîtier par véhicule (`uq_vehicle_trackers_vehicle`).
- `vercel.json` : 5 lignes (framework, install, build, output). **Aucune** région de fonction, **aucun** `crons`, aucun en-tête.
- Aucune notification sortante (e-mail, WhatsApp, push) pour les alertes ; `TrackingShell` passe `notifications={[]}`. Aucun export. Aucun écran d'administration des rejets d'ingestion (`tracking_ingest_failures` n'est lisible qu'en SQL).

---

## 3. Matrice des fonctionnalités

### 3.1 Légende
**Impl.** implémenté dans le code · **Auto** couvert par un test automatisé qui passe (PGlite/Vitest) · **Réel** validé sur un vrai Supabase/Traccar/boîtier · **Manque**.

| Fonction | Impl. | Auto | Réel | Remarque / preuve |
|---|:--:|:--:|:--:|---|
| Matrice de rôles, Super Admin sans accès implicite | ✔ | ✔ | ✘ | `gps-tracking.spec.ts` « Permissions et rôles » ; parité TS/base testée |
| RLS inter-agences (lecture) | ✔ | ✔ | ✘ | PGlite ≠ Supabase (PostgREST, JWT, Realtime non exercés) |
| Enregistrement / affectation / déconnexion de boîtier | ✔ | ✔ | ✘ | audités dans la même transaction |
| Ingestion : validation, doublons, ordre, qualité, (0,0) | ✔ | ✔ | ✘ | `tracking_ingest_event` l. 208–674 |
| Trajets (début, distance, fin, bruit, DEVICE_GAP, STALE) | ✔ | ✔ | ✘ | seuils à calibrer sur données réelles |
| Alertes hors ligne / zone / vitesse / mouvement / matériel | ✔ | ✔ | ✘ | sabotage/débranchement : seulement si le boîtier les émet |
| Webhook `klickdrive-gateway` (HMAC, rejeu, rotation) | ✔ | ✔ | ✘ | `webhook.spec.ts`, `providers.spec.ts` ; **aucun émetteur n'existe** |
| Webhook Traccar | ✔ | ✔ | **✘** | charges utiles **construites** d'après le code source Traccar |
| Limiteur de débit du webhook en production | ✔ | **✘** | ✘ | **faux positif de test** : le test injecte `rateLimit` ; voir V-01 |
| Temps réel (Postgres Changes) + repli par sondage | ✔ | ✔ (logique) | ✘ | WebSocket/JWT/RLS réels non exercés |
| Interface (carte, liste, fiche, trajets, alertes, zones, boîtiers, paramètres) | ✔ | ✔ (composants, carte doublée) | ✘ | WebGL non exercé ; **aucun E2E GPS** |
| Purge selon la rétention par agence | ✔ | ✔ | ✘ | mesure de durée sur gros volume : jamais faite |
| Audit des consultations sensibles | ✔ (API) | ✔ | ✘ | **contournable**, voir V-03 |
| Autorisation de support Super Admin (motivée, ≤ 2 h, révocable) | ✔ | ✔ | ✘ | l'accès direct aux tables n'est pas tracé |
| Fond de carte OpenFreeMap | ✔ | partiel | ✔ (29/11, selon la doc) | dépendance externe sans SLA |
| **Notifications d'alertes (e-mail/WhatsApp/push)** | ✘ | — | — | **Manque** |
| **Supervision de l'ingestion (écran admin, alerte de panne globale)** | ✘ | — | — | **Manque** |
| **Hébergement / exploitation de Traccar** | ✘ | — | — | **Manque** (hors dépôt) |
| Zones polygonales, PostGIS | ✘ | — | — | prévu par `shape`/`geometry`, non implémenté |
| Export (CSV/PDF) des trajets, rapport kilométrique | ✘ | — | — | Manque |
| Information des locataires intégrée au contrat / parcours | ✘ | — | — | reconnu par la doc |
| Droit d'accès d'un locataire à « ses » positions | ✘ | — | — | pas d'outil de recherche par réservation |
| Connecteur Flespi ou autre fournisseur | ✘ (`pending`) | ✔ (501) | — | volontairement non simulé |
| Pagination de la flotte > 500 véhicules (UI) | ✘ | — | — | `useFleetOverview.ts` l. 46 : `limit: 500` |

### 3.2 Cohérence documentation ↔ code (échantillon recoupé)
Conformes **[V]** : matrice de rôles, exclusion Super Admin, plafonds (31 j / 93 j / 1 000 pts / 1 500 pts de tracé), 2 rejets puis 3ᵉ position acceptée comme nouvelle référence (`suspect_streak >= 2`), tolérances d'horodatage (+2 min / −72 h), unités Traccar (nœuds × 1,852 ; odomètre m → km ; `totalDistance` ignoré), `powerCut`/`powerRestored` seuls convertis, purge par lots (5 000 × 10 tours).
Écarts :
- La doc § 3 dit « *Si la trace d'une lecture échoue, la donnée n'est pas servie* » : **vrai pour l'API Next.js seulement** (V-03).
- La doc § 6 chiffre « ≈ 600 véhicules à une position par 30 s » pour le limiteur : arithmétiquement juste (1 200/min = 20/s) **mais sans objet tant que V-01 n'est pas corrigé**.
- La doc § 10 annonce des mises à jour HOT « sans index modifié » : plausible **[E]** (aucun `fillfactor` n'est défini dans les migrations → les mises à jour HOT dépendront de l'espace libre des pages ; voir § 5).

### 3.3 Écart clé : « testé » ≠ « validé »
Les 433 tests prouvent la **logique** (SQL, adaptateurs, composants). Ils ne prouvent ni le comportement d'un vrai Traccar, ni celui d'un vrai Supabase (PostgREST, Realtime, JWT), ni la capacité. La doc le dit elle-même (§ 13) ; je le confirme.

### 3.4 Ce qui doit être testé avec un véritable boîtier OBD-II (liste précise, aucune compatibilité supposée)
Prérequis : une instance Traccar réelle, un boîtier OBD-II, une SIM, un véhicule, le staging ClickDrive.

1. **Capturer le corps réel** envoyé par `forward.type=json` (≥ 50 positions) et le comparer à `traccar.ts` : format et fuseau de `fixTime` (la doc admet que ce point est **non confirmé**), présence de `valid`, `speed` (nœuds ?), `course`, `accuracy` (souvent 0 ?), `attributes.{ignition, sat, odometer, totalDistance, power, battery, alarm}` **selon le protocole réel du boîtier**.
2. **Authentification** : l'en-tête `forward.header` est-il bien envoyé avec `forward.url` ? Comportement sur 401.
3. **Réémission** : réponse 429/503 de ClickDrive → que fait Traccar (file, nombre d'essais, perte) ? La doc ne le sait pas.
4. **Coupure réseau côté boîtier** (garage, tunnel, SIM retirée 30 min, 2 h, 80 h) : ordre d'arrivée des positions mises en mémoire, effet sur `LATE`, `DEVICE_GAP`, trajets, plafond `timestamp_too_old` (72 h), fausse alerte hors ligne puis résolution.
5. **Appareil débranché** : l'OBD-II émet-il `powerCut` avant de s'éteindre ? (beaucoup de boîtiers OBD-II ne le font pas : dans ce cas seule l'alerte « hors ligne » existe.) `powerRestored` est-il émis ?
6. **Contact (ignition)** : présent à chaque message ? Fin de trajet `IGNITION_OFF` réellement déclenchée ? Contact absent → trajet par inactivité seulement.
7. **Vitesse** : comparer `speed_kmh` stocké à un compteur / un téléphone de référence ; seuil « en mouvement » (5 km/h) et bruit à l'arrêt.
8. **Odomètre** : l'attribut `odometer` existe-t-il pour ce boîtier (sinon ClickDrive ne montre rien, et `totalDistance` est volontairement ignoré) ?
9. **Identifiant** : forme réelle de `uniqueId` (IMEI ?) vs la regex `^[A-Za-z0-9._:-]+$` (≤ 128).
10. **Horloge** : boîtier à l'heure fausse → rejet `future_timestamp` / `timestamp_too_old` ; cohérence `fixTime` / `deviceTime` / `serverTime`.
11. **Qualité en conditions réelles** : canyon urbain, tunnel, démarrage à froid → faux `JUMP` ? `LOW_ACCURACY` (satellites < 3, précision > 100 m) trop sévère ou trop laxiste ? Calibrer 250 km/h / 200 m.
12. **Zones** : franchissement réel d'un cercle, hystérésis (5 %, 10–50 m).
13. **Fréquence** : mesurer positions/jour réels (parqué vs roulant) — **remplace l'hypothèse de 700/jour**.
14. **Latence de bout en bout** boîtier → carte (Realtime) et boîtier → alerte hors ligne.
15. **Couverture et SIM** au Maroc (2G/4G, itinérance) : hors périmètre du code, indispensable à l'exploitation.

---

## 4. Matrice des vulnérabilités

Criticité = impact × exploitabilité réelle. « Exploitable » signifie : scénario concret avec les privilèges indiqués.

| ID | Criticité | Constat et **preuve** | Scénario / impact | Correction (sans suppression de fonction) |
|---|---|---|---|---|
| **V-01** | **Élevée (disponibilité) — P0** | `lib/tracking/webhook.ts` : `WEBHOOK_RATE_LIMIT.limit = 1200`. `20261011000500_security_remediation.sql` l. 97 : `IF … p_limit > 1000 THEN RAISE EXCEPTION … 42501`. `lib/rate-limit.ts` : sans Upstash → RPC SQL → erreur → `RateLimitUnavailableError` → `webhook.ts` répond **503** en production. Upstash est « optionnel » et absent de `docs/configuration-production.md`. | Sans Upstash configuré, **aucune position n'est ingérée**. Invisible en test (le test injecte `rateLimit`) et en dev (repli mémoire). | Nouvelle migration (ne pas modifier l'ancienne) élevant le plafond pour ce cas, **ou** limite ≤ 1 000 ; surtout, voir V-04. Ajouter un test `test:db` qui appelle `consume_api_rate_limit` avec la limite réelle du webhook et un test de `defaultRateLimit` en `NODE_ENV=production`. À reproduire d'abord sur staging. |
| **V-01b** | **Élevée — P0 (corrigé en dépôt le 09/12)** | En écrivant le test de régression : dans `20261011000500`, `RETURNING private.api_rate_limits.hit_count` référence la table alors qu'elle est aliasée `current_limit` ⇒ erreur « invalid reference to FROM-clause entry » **pour toute limite**. Le limiteur SQL ne fonctionnait donc jamais (constaté sur PGlite ; à confirmer sur Supabase), pour **tous** les usages (réservations, annulations, API agence…) dès que Upstash est absent. | Même effet que V-01, plus large. | Migration `20261213000100_rate_limit_allow_high_limits.sql` (alias corrigé + plafond 100 000) et `tests/db/rate-limit-high-limits.spec.ts`. **Non appliquée à une base réelle ; non commitée.** |
| **V-02** | **Élevée (confidentialité inter-agences) — P0** | **corrigé en dépôt le 09/12** : migration `20261215000100_gps_device_provisioning.sql` (table `tracking_provisioned_devices` ; `register_vehicle_tracker` exige un appareil attribué à l'agence, refus identique pour libre/étranger/inconnu ; API Super Admin `/api/admin/tracking/devices`). Non appliqué à une base réelle, non commité ; le secret d'ingestion reste commun (V-05). Constat initial : `register_vehicle_tracker` ne vérifie pas que l'appareil appartient à l'agence ; unicité « premier arrivé » (`uq_vehicle_trackers_device_active`) ; secret Traccar unique (`traccar.ts`, `TRACKING_WEBHOOK_SECRET_TRACCAR`). Reconnu par la doc § 6, **non traité**. | L'agence B enregistre l'IMEI de l'agence A (connu par facture, étiquette, fournisseur) avant elle : si ce boîtier est provisionné sur le Traccar commun, **B reçoit les positions de A** ; A reçoit 409. Le 409 vs 201 sert aussi d'**oracle d'énumération** d'IMEI. Prérequis : connaître/deviner l'IMEI. | (a) Liste d'appareils **pré-déclarés** par la plateforme (table de provisionnement `agency_id` ↔ appareil) que `register_vehicle_tracker` exige ; **ou** (b) un secret/sous-compte par agence ; (c) limiter le taux d'essais d'enregistrement par agence. |
| **V-03** | **Moyenne — P0** (promesse d'audit) — **corrigé en dépôt le 09/12** : migration `20261214000100_gps_audit_enforced_in_database.sql` (SELECT retiré sur `vehicle_locations`/`vehicle_trips` ; audit écrit dans `tracking_vehicle_history` et `tracking_trip_route`), routes et tests adaptés. Non appliqué à une base réelle, non commité. Constat initial : | `20261119000100` l. 508–513 : `GRANT SELECT` + politique RLS sur `vehicle_locations`, `vehicle_trips`, `vehicle_tracking_latest`. L'audit n'est écrit que par `tracking_record_access`, appelé depuis `withTracking`/`recordSensitiveAccess` (routes Next.js). Aucun code front ne lit `vehicle_locations` directement (seul `tracking-realtime.ts` touche `latest`/alertes). | Un membre `tracking.read`, ou un Super Admin sous autorisation de support, lit **tout** l'historique (sans la limite de 31 jours, sans journal) avec `supabase.from('vehicle_locations').select()` et la clé publique. L'accès « audité » du Super Admin et la traçabilité CNDP deviennent déclaratifs. | `REVOKE SELECT` sur `vehicle_locations` et `vehicle_trips` pour `authenticated` (Realtime n'en a pas besoin : seules `latest` et `tracking_alerts` sont publiées) ; faire écrire l'audit **dans** `tracking_vehicle_history` / `tracking_trip_route`. Adapter le test « chaque agence ne voit que ses positions » (il lit les tables directement). |
| **V-04** | Moyenne (disponibilité) — P1 | Limiteur appliqué **avant** l'authentification, clé `tracking-webhook:<fournisseur>:<IP>` : **un seul** serveur Traccar = une IP = un seul seau de 1 200/min (≈ 20 positions/s). Au-delà : 429 ; la réaction de Traccar est inconnue (§ 3.4-3). | Plafond dur : 600 véhicules à 30 s, **200 à 10 s**, 1 200 à 60 s. Un robot peut aussi consommer le seau d'une IP partagée. | Limiter par fournisseur **après** authentification avec une limite très supérieure (ou aucune) ; garder un limiteur d'IP bas pour les échecs d'authentification. Relais de regroupement (§ 9). |
| **V-05** | Moyenne — P1 | Secret HMAC/Bearer **commun à tous les appareils et agences** par fournisseur. | Quiconque détient le secret (connecteur compromis, Traccar piraté, ancien prestataire) peut **injecter de fausses positions pour n'importe quel appareil** : faux franchissements de zone, fausse vitesse, déplacement fictif. | Un secret par agence (ou par passerelle) lié à `agency_id` côté serveur ; rotation planifiée ; surveillance des rejets. |
| **V-06** | Faible — P2 | Les fonctions `register_vehicle_tracker`, `update_vehicle_tracker`… sont exécutables par `authenticated` directement (RPC) : le contrôle `isRegistrationAllowed` (fournisseur `pending` refusé), le limiteur 60/min et le schéma Zod ne s'appliquent **qu'à l'API Next.js**. | Un gestionnaire peut enregistrer un boîtier pour un fournisseur `pending` (sans effet) ou contourner le limiteur ; aucune fuite. | Reproduire la liste blanche de fournisseurs dans la fonction SQL. |
| **V-07** | Faible — P2 | Webhook : le corps (≤ 256 Ko) est lu **avant** limiteur et authentification ; chaque requête non authentifiée déclenche un appel limiteur (Upstash ou écriture SQL). | Amplification de coût/charge par un attaquant anonyme (borné par IP). | Vérifier le secret avant de lire le corps complet ; limiteur d'IP en mémoire en première barrière. |
| **V-08** | Info | Traccar : pas d'horodatage signé → rejeu possible **dans la fenêtre de 72 h**, sans effet grâce à la déduplication `(tracker_id, dedupe_key)`. Admis par la doc. Rejeu d'une capture exige déjà le Bearer. | Aucun effet connu. | Aucune (HTTPS obligatoire, rotation). |
| **V-09** | Info | `lib/tracking/log.ts` : `FORBIDDEN_KEYS = /lat|lon|coord|…/i` filtre **aussi** la clé `late` (compteur du log `webhook.processed`) et toute clé contenant « lat » (ex. « platform »). | Le compteur d'événements hors séquence n'apparaît jamais dans les journaux (perte d'observabilité, pas de fuite). | Filtrer sur des clés exactes (`latitude`, `lat`, `lon`, `lng`…). |

**Points vérifiés sans faille trouvée [V]** : exclusion Super Admin dans `has_agency_permission` (3 versions) ; fonctions d'ingestion/maintenance/purge réservées au `service_role` (`auth.role()`) **et** révoquées pour `authenticated`/`anon` ; toutes les fonctions `SECURITY DEFINER` ont `SET search_path = public` et lisent `auth.uid()` (jamais un paramètre d'identité) ; réponse « introuvable » uniforme pour un objet d'une autre agence ; clés composites `(vehicle_id, agency_id)` partout ; Bearer/HMAC comparés en temps constant ; secret < 32 caractères traité comme absent (échec fermé) ; corps JSON borné et type vérifié ; aucune donnée de locataire dans les réponses (référence de réservation seulement) ; journaux sans coordonnées ; `Cache-Control: private, no-store` ; audit immuable (trigger) ; durée d'autorisation de support ≤ 2 h imposée par contrainte.

**Secrets / rotation.** Les secrets restent en variables serveur (non touchés ici). Rotation : `ancien,nouveau` jusqu'à 3 valeurs, mais pour Traccar le changement exige de modifier `traccar.xml` **et de redémarrer Traccar** [E] ; pas de procédure de rotation testée. Le secret `CRON_SECRET` est partagé avec les autres cron.

**Exposition des coordonnées.** Aucune coordonnée dans les API publiques, SEO ou réservations (affirmation de la doc non recontrôlée en détail hors module). Côté navigateur : seules les positions du personnel autorisé ; le fond de carte n'envoie que des numéros de tuiles.

---

## 5. Analyse de scalabilité

**Ce qui est mesuré :** rien en charge. Seuls les 433 tests ont été exécutés. **Tout ce qui suit est une estimation [E]** reposant sur les hypothèses de la doc : 700 positions/véhicule/jour (30 s en roulant ≈ 4 h, 5 min à l'arrêt) ; variante « 10 s en roulant » = ≈ 1 700/jour. Taille d'une ligne `vehicle_locations` : ≈ 200 o de tas + ≈ 150 o d'index [E] ⇒ ≈ 350–380 o (cohérent avec « 40–50 Go pour 130 M de lignes » de la doc).

| Véhicules | Positions/jour (30 s) | Moy. /s | Pointe /s (×5) | Lignes à 90 j | Disque à 90 j (30 s) | Disque à 90 j (10 s) |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 70 k | 0,8 | 4 | 6,3 M | ≈ 2,4 Go | ≈ 5,7 Go |
| 500 | 350 k | 4 | 20 | 31,5 M | ≈ 12 Go | ≈ 29 Go |
| 1 000 | 700 k | 8 | 40 | 63 M | ≈ 24 Go | ≈ 58 Go |
| 2 000 | 1,4 M | 16 | 80 | 126 M | ≈ 48 Go | ≈ 115 Go |

**Goulots d'étranglement, par ordre d'apparition :**

1. **Limiteur webhook (V-01/V-04)** : cassé par défaut ; une fois réparé, plafond de 20 positions/s : atteint dès **≈ 200 véhicules à 10 s**, ≈ 600 à 30 s.
2. **Un appel HTTP par position** (Traccar) = 1 invocation Vercel + 2 appels PostgREST (limiteur + ingestion) ; l'ingestion exécute ≈ 10–12 instructions SQL [V] sous verrou de la ligne du boîtier. Invocations/mois (30 s) : 2 M (100 véh.), 10 M (500), 21 M (1 000), **42 M (2 000)**, ×2,4 à 10 s [E]. Si la région Vercel (non fixée dans `vercel.json`) diffère de celle de Supabase, chaque position paie 2 allers-retours transocéaniques [?].
3. **Interface : flotte limitée à 500 véhicules** (`useFleetOverview.ts` l. 46) sans pagination : au-delà, la carte et les compteurs locaux ne montrent que 500 véhicules triés par état. Chaque sondage (15 s/60 s) re-télécharge la liste (≈ 300 Ko pour 500 véhicules [E]).
4. **Realtime « Postgres Changes » avec RLS** : chaque mise à jour de `vehicle_tracking_latest` déclenche une vérification d'autorisation **par abonné** (la politique appelle `tracking_agency_ids()`), traitée sur un seul fil côté Supabase [?]. Pointe de 80 mises à jour/s × 5 utilisateurs = 400 messages/s à la limite de ce qu'on peut raisonnablement attendre d'un petit plan [?] ⇒ à **mesurer** ; alternative : diffusion Broadcast par agence ou limitation de fréquence d'écriture dans `latest`.
5. **Index d'idempotence `UNIQUE (tracker_id, dedupe_key)`** : le plus gros (≈ 70 o/entrée ⇒ ≈ 9 Go à 126 M de lignes [E]), insertions aléatoires entre boîtiers : dégrade le cache dès que l'index dépasse la RAM de l'instance.
6. **Purge par DELETE** : 1,4 M suppressions/jour à 2 000 véhicules ⇒ bloat et charge `autovacuum` ; aucun réglage (`fillfactor`, `autovacuum_*`) n'est posé sur les tables chaudes `vehicle_tracking_latest`, `vehicle_trackers`, `vehicle_trips` (grep : 0 occurrence).
7. **Partitionnement** : seuil de la doc = 50 M de lignes ⇒ atteint vers **≈ 800 véhicules** (90 j, 700/jour), **bien avant 2 000**. Le décider **maintenant** : partition mensuelle sur `recorded_at`, `DROP PARTITION` pour la rétention (l'unicité devra inclure la clé de partition : `(tracker_id, recorded_at, dedupe_key)`). Le trajet n'a pas besoin de PostGIS.
8. **Maintenance** : `tracking_run_maintenance` parcourt les boîtiers `ACTIVE` (index `(agency_id, status)`) : sans souci à 2 000. En cas de panne **globale** (Traccar tombé), **N alertes « hors ligne » apparaissent d'un coup** (tempête) sans alerte de plateforme dédiée.
9. **Rétention incohérente** : trajets 365 j vs positions 90 j ⇒ `tracking_trip_route` renvoie un tracé vide pour un trajet de plus de 90 jours (le trajet existe, sa route non) — à documenter ou à unifier.

Recommandation de capacité : **valider jusqu'à ≈ 200 véhicules** sans changement d'architecture (après P0) ; au-delà, prérequis = partitionnement + relais de regroupement + Realtime mesuré.

---

## 6. Estimation des coûts d'infrastructure

Je **n'ai pas vérifié les grilles tarifaires du jour** (Vercel, Supabase) : donnez-les-moi et je les applique. Ci-dessous, les **quantités facturables [E]** ; le coût = quantité × tarif courant.

| Poste | 100 véh. | 500 | 1 000 | 2 000 | Dépend de |
|---|---:|---:|---:|---:|---|
| Invocations Vercel/mois (30 s / 10 s) | 2 M / 5 M | 10 M / 25 M | 21 M / 50 M | 42 M / 100 M | 1 position = 1 requête (Traccar) ; un relais de regroupement (100 événements/requête) divise par ≈ 20–100 |
| Temps actif Vercel (150 ms/pos. [E]) | ≈ 90 h | ≈ 440 h | ≈ 875 h | ≈ 1 750 h | latence base ↔ région |
| Disque Supabase à 90 j (30 s) | 2,4 Go | 12 Go | 24 Go | 48 Go | rétention (à 30 j : ÷ 3) |
| Écritures SQL moyennes (instr./s) | ≈ 10 | ≈ 50 | ≈ 100 | ≈ 200 | ×5 en pointe |
| Calcul Supabase | instance de base | à surveiller | **à dimensionner sur mesure** | **à dimensionner sur mesure** | index, RAM, Realtime |
| Realtime | négligeable | à mesurer | à mesurer | à mesurer | utilisateurs × mises à jour/s |
| Sauvegardes / PITR | — | — | — | — | le volume GPS gonfle sauvegardes et WAL |
| Fond de carte OpenFreeMap | 0 | 0 | 0 | 0 | gratuit **sans engagement** (service interruptible) |
| Serveur Traccar (VM, SIM, supervision) | **non chiffré** | | | | hors dépôt : à budgéter (VM, sauvegarde de sa base, TLS, ports des protocoles) |

Remarque : le **coût le plus sous-estimé** est celui du Traccar lui-même et de l'exploitation (astreinte, SIM data, boîtiers), pas celui de Vercel/Supabase.

---

## 7. Preuves d'exécution et tests

**Exécuté pour cet audit (lecture seule) :**
`npx vitest run src/lib/tracking src/app/api/agency/tracking src/components/agency/tracking src/tests/db/gps-tracking.spec.ts src/tests/db/gps-traccar.spec.ts` → **14 fichiers, 433 tests, 0 échec, 33 s** (sortie conservée : `C:\Users\pc\AppData\Local\Temp\claude\s\153241856196\scratchpad\gps-tests.txt`). Non exécuté : build, lint, typecheck, E2E, base Supabase réelle.

### Tests manquants (priorisés)
1. **Webhook ↔ vrai limiteur SQL** (régression V-01) ; `defaultRateLimit` en production.
2. **Lecture directe des tables** : un membre `tracking.read` et un Super Admin sous autorisation **ne doivent plus** lire `vehicle_locations` (après V-03) ; test d'audit écrit par les fonctions SQL.
3. **Squat d'appareil** : agence B enregistre l'ID provisionné pour A ; oracle 201/409.
4. **Concurrence** : deux livraisons simultanées du même boîtier, deux boîtiers/un véhicule, réaffectation pendant l'ingestion (le verrou `FOR UPDATE` n'est testé que séquentiellement).
5. **Rafale hors séquence / réémission massive** après coupure (ordre inversé, 100 événements, > 72 h).
6. **Réémission Traccar** réelle (429/503/timeouts) et **idempotence** sous rejeu à grande échelle.
7. **Realtime réel** (WebSocket + JWT + RLS) : un client d'une autre agence ne reçoit rien ; filtre modifié ; `DELETE` sans coordonnées ; reconnexion.
8. **Charge** : 10 / 100 / 200 positions/s soutenues sur staging ; mesure `pg_stat_statements`, verrous, latence p95 ; **purge de 100 M de lignes** ; taille et croissance réelles de `vehicle_locations`.
9. **E2E Playwright GPS** (aucun aujourd'hui) : parcours agence, rôle refusé, deux agences, carte avec WebGL réel, panne du fond de carte.
10. **Cron** : retard/saut d'exécution GitHub Actions → alerte hors ligne retardée ; secrets absents (le workflow sort **en succès silencieux** : `exit 0`).
11. **Tempête d'alertes** (panne globale du fournisseur) ; alerte durable jamais résolue (débranchement sans `powerRestored`).
12. **Fuseau et DST** (`Africa/Casablanca`, heures calmes, jour de la fiche).
13. **Restauration** : sauvegarde → restauration → cohérence `latest` / trajets / alertes.
14. **Permissions TS ↔ SQL** pour une nouvelle permission (le test de parité existe : le conserver).
15. **Accessibilité** de la carte/liste au clavier et lecteur d'écran (axe sur les pages `/agency/tracking/*`).

---

## 8. Plan de correction priorisé

### P0 — bloquants avant tout pilote
| # | Action | Fichiers | Effort |
|---|---|---|---|
| P0-1 | Réparer le limiteur du webhook (V-01), ajouter les tests de régression, reproduire le 503 sur staging avant/après | nouvelle migration + `webhook.ts` | S |
| P0-2 | Provisionnement d'appareils / secret par agence (V-02, V-05) | nouvelle migration + `register_vehicle_tracker` + adaptateurs | M |
| P0-3 | Rendre l'audit non contournable (V-03) : révoquer `SELECT` sur historique et trajets, auditer dans les fonctions | nouvelle migration + tests | M |
| P0-4 | Exécuter le **plan de test matériel** § 3.4 sur Traccar + OBD-II réels ; corriger l'adaptateur selon les captures | `traccar.ts`, `traccar.spec.ts`, doc | M |
| P0-5 | Héberger Traccar de façon documentée (VM, TLS, sauvegarde, supervision) et documenter la procédure de rotation du secret | nouveau runbook | M |

### P1 — avant l'ouverture à plusieurs agences
1. Limiteur par fournisseur après authentification, relais de regroupement (batch via `klickdrive-gateway`) ; mesurer la capacité réelle (V-04).
2. **Fiabilité du cron** : GitHub Actions peut retarder/sauter/suspendre (§ 5 de `audit-infrastructure-2026-12.md`) ; ajouter Vercel Cron ou `pg_cron` en doublon, alerte sur échec, et **échec explicite** quand les secrets manquent.
3. **Supervision** : écran/alerte plateforme « aucun événement reçu depuis X min », taux de rejets (`tracking_ingest_failures`), tempête d'alertes ; région Vercel alignée sur Supabase (`vercel.json`).
4. **Notifications d'alertes** (e-mail/WhatsApp) pour `DEVICE_OFFLINE`/`TRACKER_*` critiques pendant une location.
5. Pagination de la flotte > 500 ; décision de **partitionnement** (≈ 800 véhicules) et réglages `fillfactor`/autovacuum ; mesurer Realtime et choisir Broadcast si nécessaire.
6. Information des locataires dans le contrat et le parcours de réservation (juridique) ; clause sous-traitance (§ 10).
7. E2E staging GPS, test de restauration, procédure d'incident.
8. Corriger V-09 (filtre de journaux), V-06, V-07.

### P2 — amélioration continue
Zones polygonales, exports CSV/PDF, rapport kilométrique par réservation, recherche par réservation (droit d'accès), historique des alertes enrichi, tableau de bord plateforme, deuxième fournisseur (une fois documenté et testé), unification des rétentions.

---

## 9. Architecture cible recommandée (évolution, pas réécriture)

```
Boîtiers ─► Traccar (VM dédiée, TLS, sauvegarde) ─► relais léger « gateway » (regroupe 50–100 positions, signe en HMAC par agence)
                                                      │ POST klickdrive-gateway (batch, déjà supporté jusqu'à 100 événements)
                                                      ▼
                                   Next.js (même route) ─► tracking_ingest_event (inchangé)
Supabase : vehicle_locations partitionnée (mensuelle) · latest/trajets/alertes inchangés · audit DANS les fonctions · SELECT direct retiré sur l'historique
Diffusion : Broadcast par agence (ou « latest » écrit au plus toutes les N s) à la place de Postgres Changes si la mesure l'exige
Cron : Vercel Cron + pg_cron (doublon) · supervision plateforme (silence global, rejets, tempête d'alertes) · notifications e-mail/WhatsApp
```
Le contrat `klickdrive-gateway`, l'idempotence, l'ordre, la qualité, les trajets, les alertes, l'isolation et l'audit sont **conservés** : le relais est la seule pièce nouvelle.

---

## 10. Conformité et vie privée (points à vérifier — **aucune certification juridique n'est affirmée**)

À faire valider par un conseil juridique marocain ; je ne cite aucun article de mémoire :
1. **Loi 09-08 / CNDP** : la géolocalisation de véhicules loués relève-t-elle d'une déclaration ou d'une autorisation préalable ? Quel formulaire, quelle délibération applicable ? Qui dépose (l'agence, responsable de traitement) ? Le champ `cndp_reference` est une **déclaration non vérifiée**.
2. **Rôles** : agence = responsable de traitement ; ClickDrive = sous-traitant (hébergement/traitement) ⇒ **contrat de sous-traitance** et clause dans les CGU agences.
3. **Information des locataires** : la case « informés » de l'agence est horodatée, mais **rien n'est inséré dans le contrat de location ni le parcours** (reconnu par la doc). Prévoir mention du suivi, finalité, durée, destinataires, droits.
4. **Proportionnalité** : suivi **continu** pendant la location (décision produit 1). À examiner : mode « positions détaillées consultables seulement en cas d'incident/retard/vol » pendant la location ; suivi hors location = flotte de l'agence, pas le locataire.
5. **Conservation** : 90 j positions, 365 j trajets/alertes, 730 j audit sont des **défauts techniques**. Les sauvegardes Supabase conservent les données purgées pendant leur durée de rétention [?] : à intégrer à la politique.
6. **Traçabilité des accès** : aujourd'hui incomplète (V-03) ; à corriger avant de s'en prévaloir. Journal conservé 2 ans, sans coordonnées.
7. **Droit d'accès / opposition d'un locataire** : aucun outil ne retrouve les positions rattachées à une réservation (lien indirect via `booking_id`) ni ne les exporte.
8. **Prestataires et transferts** : Vercel, Supabase (région de projet : **non lisible dans le dépôt**), OpenFreeMap/Hyperknot (+ CDN), hébergeur de Traccar, opérateur SIM. Vérifier localisation, transferts hors du Maroc et autorisations correspondantes.
9. **Accès Super Admin** : explicite, motivé, ≤ 2 h, visible de l'agence, mais **contournable** tant que V-03 n'est pas corrigé.

---

## UX/UI — améliorations proposées (sans retirer de fonction)

- **Tableau de bord** : ajouter pagination/virtualisation de la liste (> 500), regroupement (clusters) à fort zoom, légende persistante, filtre par agence-groupe/type (voiture/moto), tri configurable.
- **Carte** : bouton « suivre ce véhicule », traînée des 10 dernières minutes, couche des zones toujours visible, indication de fraîcheur (« il y a 2 min ») plus visible que l'état, mode plein écran déjà présent.
- **Fiche véhicule** : chronologie unifiée (trajets + alertes + passages en zone), lien direct vers la réservation en cours, carte de dernier emplacement connu avec précision en cercle.
- **Historique** : rejouer un trajet (lecture animée), export CSV/PDF, comparaison au kilométrage réservé.
- **Alertes** : regroupement des alertes identiques, accusé de réception en masse, **notification sortante** (e-mail/WhatsApp), bouton « appeler l'agence/le client » côté agence.
- **Boîtiers** : assistant d'installation (« envoyer un test », statut « première position reçue »), contrôle de format d'IMEI, aide à la configuration Traccar intégrée, état de la dernière réception par boîtier.
- **Zones** : polygones, import de zones, zones par type (agence, ville, interdictions), test visuel « ce véhicule est-il dedans ? ».
- **Paramètres** : seuils expliqués avec exemples, avertissement quand la rétention est raccourcie, génération du texte d'information locataire intégrable au contrat.
- **Accessibilité** : la liste sert d'alternative à la carte (déjà prévu) ; ajouter tests axe et annonces de changement d'état.

---

## 11. Checklist de mise en production

**Bloquants (rien ne démarre sans) :**
- [ ] V-01 corrigé **et** reproduit sur staging (webhook répond 200 sans Upstash, ou Upstash configuré et testé).
- [ ] V-02/V-05 : provisionnement d'appareils ou secret par agence en place.
- [ ] V-03 : plus de `SELECT` direct sur l'historique ; audit dans les fonctions.
- [ ] Plan de test matériel § 3.4 exécuté, captures archivées, `traccar.ts` ajusté.
- [ ] Traccar hébergé (TLS, pare-feu, sauvegarde, supervision) ; secret `TRACKING_WEBHOOK_SECRET_*` ≥ 32 car. défini **côté hébergeur uniquement**.
- [ ] Migrations 20261119000100/200 appliquées sur production (PostgreSQL ≥ 15) ; Realtime inclut `vehicle_tracking_latest` et `tracking_alerts`.
- [ ] Secrets GitHub `CLICKDRIVE_APP_URL` et `CRON_SECRET` définis ; première exécution du cron vérifiée (`cron.run` = `ok`).
- [ ] `NEXT_PUBLIC_MAP_STYLE_URL` défini **avant** le build.

**Exploitation :**
- [ ] Alerte sur silence global d'ingestion, sur échec du cron, sur taux de 5xx du webhook.
- [ ] Région Vercel alignée avec Supabase ; limites de plan (invocations, disque, Realtime) vérifiées.
- [ ] Sauvegarde/restauration testées ; procédure d'incident Traccar et Supabase écrite ; retour arrière documenté (retirer le secret ⇒ 503 et rejeu).
- [ ] Décision de partitionnement prise avant 500 véhicules ; mesure de charge faite.

**Conformité :**
- [ ] Avis juridique sur 09-08/CNDP ; contrat de sous-traitance ; texte d'information dans le contrat de location ; politique de conservation et de sauvegardes ; procédure de droit d'accès.

---

## 12. Décision finale

**NO-GO pour l'exploitation commerciale en l'état.**
**GO sous conditions pour un pilote fermé** (une agence, un Traccar dédié, quelques véhicules, suivi rapproché) dès que **P0-1, P0-2 (au moins le secret/provisionnement pour l'agence pilote), P0-3 et P0-4** sont faits et vérifiés sur staging, avec un avis juridique préalable.

Justification : la fondation (base, sécurité de principe, logique d'ingestion) est solide et testée ; mais une panne probable en production par défaut (V-01), deux garanties de sécurité contournables ou incomplètes (V-02, V-03) et l'absence totale de validation matérielle empêchent d'affirmer que le service fonctionne, isole et trace comme promis. Ce sont des corrections ciblées, pas une réécriture.

**Limites de cet audit :** pas d'exécution sur un vrai Supabase, Traccar ni boîtier ; pas de test de charge ; tarifs non vérifiés ; fonctionnement du Realtime et de la réémission Traccar **non observés** ; analyse du code de l'état courant de la copie de travail (modifications non commitées incluses) ; aucune opinion juridique.
