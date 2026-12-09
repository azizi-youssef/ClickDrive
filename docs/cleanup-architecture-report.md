# Nettoyage et refactorisation — rapport (branche `cleanup/architecture`, 09/12/2026)

## 1. Audit (outils : tsc, ESLint, knip et madge via `npx`, non ajoutés aux dépendances)

| Constat | Détail |
|---|---|
| Dépendance circulaire | 1 seule : `lib/export/spreadsheet.ts` ↔ `xlsx.ts`, **import de type uniquement** (effacé à la compilation) → sans effet, laissée |
| Fichiers inutilisés (knip) | 9, dont 6 supprimés ci‑dessous ; `ui/Button`, `ui/Field`, `ui/PriceDisplay` **conservés** (primitives du design system, cf. `docs/branding/DESIGN_SYSTEM_AUDIT.md`) |
| Dépendance inutilisée | `date-fns` (aucune référence dans frontend, backend, shared) |
| Exports inutilisés | ~100 valeurs, ~43 types : surtout des exports de commodité testés ou internes ; sans risque mais sans gain, **non touchés** |
| ESLint | 10 avertissements |
| Observabilité | 6 routes sur 102 seulement utilisent `withObservability` ; ~250 `console.*` dans 93 fichiers (services surtout : whatsapp 22, vehicles 15, bookings 14, subscription 10) |
| Clé service‑role | `createAdminClient` dans 39 fichiers hors tests (centralisé dans `lib/supabase/server.ts`/`privileged.ts`) |

## 2. Lot 1 et 2 — appliqués (risque faible)

**Supprimés** (aucune référence, vérifiée par recherche + knip + typecheck) :
- `src/components/cars/SameModelAlternatives.tsx` (la fiche véhicule utilise `findSameModelAlternatives` directement)
- `src/lib/api/{vehicles,agencies,bookings}.api.ts` et `src/lib/api/index.ts` (clients HTTP legacy vers l'API Express, jamais importés)
- `src/lib/validations/index.ts` (barrel jamais importé)
- `date-fns` de `frontend/package.json` et `package-lock.json` (retrait manuel via `--package-lock-only`, 12 lignes)

**Modifiés** :
- `src/lib/utils.ts` : retrait de `formatDateFr`, `generateBookingRef` (préfixe obsolète `#NRD-`), `generateWhatsAppLink`, `calculateDaysBetween` (0 usage, tests compris)
- `whatsapp.service.ts` : `processWebhookPayload(payload: any)` → `unknown` + type défensif `MetaWebhookPayload` (même comportement)
- `AdminShell.tsx` : déconnexion en `location.assign` avec dérogation ESLint commentée (navigation complète voulue)
- `AgencyFleetPanel.spec.tsx`, `tests/db/admin-customer-directory.spec.ts` : suppression des `any` / paramètre inutilisé

Aucune migration, aucun changement de schéma, aucun secret touché.

## 3. Plan des lots restants (non appliqués — à valider)

| # | Lot | Fichiers | Risque | Gain |
|---|---|---|---|---|
| A (**fait**) | Envelopper les ~96 Route Handlers restants dans `withObservability` (journal + `requestId` + erreurs 500 uniformes). Mécanique, à faire par groupes (`/api/admin`, `/api/agencies/[id]`, `/api/account`…) avec `api-isolation.spec.ts` comme filet | `src/app/api/**/route.ts` | Moyen (signature des handlers, tests qui appellent les exports) | Uniformité, traçabilité en prod |
| B (**fait**) | Migrer les `console.*` des services vers `logger` (le logger masque e‑mail/téléphone/CIN) ; migrer `tracking/log.ts` (1 seul appelant) vers `logger` | `lib/services/*`, `lib/tracking/log.ts` | Moyen (tests qui espionnent `console`) | Logs structurés et expurgés |
| C (**fait**) | Réponses d'API : 149 `NextResponse.json({ success … })` écrits à la main → helper `ok()/fail()` commun | `app/api/**` | Moyen‑élevé (contrat consommé par le client) | Cohérence |
| D (**étudié, non appliqué**) | Dédupliquer les `Field` locaux (Contact, AgencySettings, tracking/ui, BookingRequestModal) vers `ui/Field` | 4 composants | Moyen (rendu visuel, 44 px, design à préserver) | Design system |
| E (**fait partiellement**) | Découper les gros composants clients (> 40 ko : CarDetailsClient, SearchClient, AgencyWorkspace, VehicleFormModal, UnifiedPortalLogin, BookingRequestModal, Navbar) | 7 fichiers | Élevé | Maintenabilité, JS client |
| F (**fait**) | Retirer le mot `export` des ~100 exports non utilisés, et la barrel `lib/services/index.ts` partiellement | divers | Faible, gain faible | Surface d'API |
| G (**partiel : /about migrée**) | Fin de la migration ISR (deux layouts racine, cf. note `isr-static-pages-structure`) | `app/(site)` | Élevé | Performance |

## 4. Validation réelle (après lots 1‑2)

- `npm run typecheck` : OK (aucune erreur)
- `npm run lint` : 0 erreur, 0 avertissement (10 avant)
- `npm run test:unit -w frontend` : 3234 / 3234 réussis
- `npm run test:db -w frontend` : 506 / 506 réussis (27 fichiers)
- `npm run test:legacy -w frontend` : 0 échec (16 scripts)
- `node frontend/scripts/check-migrations.mjs --base origin/main` : 58 migrations conformes
- `npm run build -w frontend` (PowerShell) : réussi
- E2E Playwright : non relancés (aucun changement de rendu ni de route)

## 5. Lot A — observabilité des routes API (appliqué)

- 90 Route Handlers enveloppés par `withObservability('<modèle de route>', handleX)` (schéma déjà utilisé par `/api/bookings`, `/api/reviews`…). Les 102 routes sont désormais couvertes (12 l'étaient déjà : 6 `withObservability`, 6 crons). Aucune logique de route modifiée : `export async function GET` devient `async function handleGet` + `export const GET = withObservability(…)`.
- `lib/observability/api.ts` : tolère un appel sans objet requête (handlers sans paramètre appelés directement par les tests) ; en production Next fournit toujours la requête.
- `security-static.spec.ts` (garde statique des contrats) et `cache-policy.spec.ts` adaptés à la nouvelle forme ; le premier exige en plus l'enveloppe `withObservability` sur chaque méthode des routes de contrats.
- Validation : typecheck OK, lint 0 avertissement, unitaires 3234/3234, base 506/506, legacy 0 échec, migrations conformes, build OK.
- Remarque : en pleine charge machine, la suite unitaire lancée avec tous les workers a échoué par délais d'attente de workers (fichiers différents à chaque fois, tous verts isolément) ; avec `--maxWorkers=4` : 3234/3234.

## 6. Lot B — logger structuré (appliqué)

- **233 appels `console.*` serveur → `logger.*`** dans 64 fichiers (services, routes API, auth, contrats, e‑mail, rate‑limit, suivi GPS…). Conversion par script puis 31 cas traités à la main (gabarits avec variables ➜ champs structurés : `reference`, `action`, `slug`, `status`…). Format : `logger.error('agency_vehicle.update_error', { error })` ; le logger masque e‑mail, téléphone, CIN, jetons (`redact`).
- `tracking/log.ts` : `trackingLog` délègue désormais à `logger` (même filtre de champs interdits, champ `scope: 'tracking'`, événements préfixés `tracking.`).
- **Durcissement** : `redact` masque aussi `details` et `hint` (une erreur Postgres y recopie les valeurs de la ligne, ex. « Key (cin)=(…) »), car les erreurs sont maintenant journalisées en entier (code + message) et non plus par `.message` seul. Test ajouté.
- Volontairement **non migrés** (code exécuté dans le navigateur, où `logger` — basé sur `node:async_hooks` — est inutilisable) : `lib/api/client.ts`, `lib/analytics/*`, `lib/export/use-xlsx-export.ts`, `lib/supabase/realtime.ts`, `lib/tracking/client.ts`, tous les composants `.tsx`. Le logger lui‑même garde ses `console.*` (sortie).
- Les `console.debug` (visiteur invité) deviennent `logger.debug`, masqués au niveau `info` par défaut (moins de bruit).
- Specs adaptés (3) : ils espionnent désormais `logger` au lieu de `console`.
- Validation : typecheck OK, lint (1 avertissement existant dans `admin/settings/abonnements/page.tsx`, fichier en cours de modification par ailleurs, non touché), unitaires 3235/3235 (un spec lisant les SQL a expiré une fois sous charge, vert isolément), base 506/506, legacy 0 échec, migrations conformes, build OK.

## 7. Lot C — enveloppe de réponse API (appliqué)

- Nouveau `lib/api/response.ts` : `apiOk(data, init?)` → `{ success: true, data }` ; `apiFail(error, status, init?)` → `{ success: false, error }` (statut non écrasable, en-têtes optionnels). Spec dédié (forme JSON et ordre des clés vérifiés).
- **197 appels** `NextResponse.json({ success… })` à forme exacte convertis dans 63 fichiers (routes et helpers), ainsi que `serverError`. Le JSON envoyé est strictement identique : aucun changement de contrat pour le client.
- Imports `NextResponse` devenus inutiles retirés (19 fichiers).
- **Non convertis volontairement** (forme différente, contrat client à ne pas toucher) : réponses avec `meta`, `pagination`, `code`, `fields`, `message`, `booking`… (~50 appels), `health`, `auth/me`, et réponses à corps non littéral. À traiter, si souhaité, par des helpers dédiés (`apiPage`…) après revue du client.
- Validation : typecheck OK, lint (seul avertissement : `abonnements/page.tsx`, en cours de modification par ailleurs), unitaires 3235/3235 + 3 nouveaux, base 506/506, legacy 0 échec, migrations conformes, build OK.

## 8. Lot D — composants `Field` (étudié, volontairement non appliqué)

Comparaison des 5 implémentations (aucune modification de code) :

| Composant | Libellé | Erreur | Aide | Particularités |
|---|---|---|---|---|
| `ui/Field` (0 usage) | `text-label`, `flex gap-1`, `*` accent | `text-label font-medium text-danger`, icône | `text-ink-secondary` | rendu‑prop, `aria-describedby`/`aria-invalid` fournis |
| `ContactClient` (7 usages) | `block text-[13px] font-semibold` | `text-[13px] text-danger`, icône (`FieldError`) | — | `htmlFor` seul |
| `AgencySettingsPanel` (12) | `flex gap-1 text-[13px] font-bold`, `*` | `text-xs font-semibold text-action-hover`, icône | `text-xs text-slate-500` | |
| `BookingRequestModal` (21) | idem + `gap-1.5`, mention « optionnel » | `text-[13px] font-semibold text-action-hover` | idem | contrôles 48 px propres |
| `agency/tracking/ui` (≈10 usages, 3 fichiers) | `block text-sm font-medium` | `text-xs font-medium text-red-700`, `role="alert"`, sans icône | `text-xs` | libellé hors flux flex |

**Décision : ne pas fusionner.** Les cinq diffèrent en taille, graisse, couleur d'erreur et structure (`role="alert"` seulement dans le suivi GPS). Les unifier change le rendu de formulaires déjà validés (réservation, paramètres, contact, suivi) et ne se fait pas « sans changement visuel » ; cela relève de la décision de design système (jetons, état d'erreur unique, hauteurs 44/48 px) déjà ouverte dans `docs/branding/DESIGN_SYSTEM_AUDIT.md` (§ « Étendre `ui/Field`… puis migrer réservation → contact → agence »).

**Recommandation** pour la suite, après validation du design : (1) ajouter à `ui/Field` les tailles `md/lg`, le slot « optionnel » et `role="alert"` ; (2) migrer Réservation → Contact → Paramètres → Suivi, un écran par lot, avec captures avant/après (Playwright/Edge) et en conservant les `id` (`${id}-error`, `${id}-hint`) sur lesquels reposent les tests d'accessibilité.

## 9. Lot F — surface d'exports (appliqué)

- Relevé knip (JSON) des exports sans aucune référence (code et specs compris) : **233 `export` retirés** (valeurs et types utilisés seulement dans leur fichier), dans une centaine de fichiers.
- `lib/services/index.ts` : la barrel n'exporte plus que les instances (les classes ne sont importées nulle part via la barrel).
- **Conservés** : `components/ui/*` et `react-bits/*` (kit de design system), `types/index.ts`, `tests/`, `e2e/`, les barrels `index.ts`.
- **72 symboles gardés exportés** car, une fois l'export retiré, ils seraient du **code mort pur** (ESLint `no-unused-vars`). Je ne les ai pas supprimés : plusieurs sont de la surface d'API voulue (types `*Input` de `lib/validations/*`, gardes d'autorisation `canAccessAdminArea`, `canUpdatePlatformSettings`, `requireAgencyScopeApi`…) et leur suppression demande une décision, pas un script. Liste (dette restante) :

    - `DetailSkeleton`   - `Alert`   - `Price`   - `cachedLogoFit`   - `measureLogo`   - `bookingStatusLabel`   - `TRANSMISSION_LABELS`   - 
  `SiteConfig`   - `LOCATION_IDS`   - `agencyLanguageLabels`   - `withShares`   - `fetchAdminAgencies`   - `getAdminStats`   - `getAgencyStats`   - 
  `requireAgencyScopeApi`   - `canAccessAdminArea`   - `canUpdatePlatformSettings`   - `loadAgencyResponseTime`   - `BRAND_NAME`   - `sameCategory`   - 
  `RELEVANCE_EXPLANATION`   - `POPULAR_BRANDS`   - `expectedMappingType`   - `LOCALE_STORAGE_KEY`   - `formatDailyPrice`   - `AccountProfileMessages`   
  - `WhatsAppPayload`   - `isSupabaseServerConfigured`   - `UUID_PATTERN`   - `PROVIDER_STATUS_LABELS`   - `agencyQuerySchema`   - `TRACKER_STATUSES`   
  - `LOCATION_QUALITIES`   - `agencyMemberRoleEnum`   - `accessPermissionEnum`   - `AdminActionType`   - `adminPlatformConfigSchema`   - 
  `AdminRoleAssignmentInput`   - `AdminAgencyActionInput`   - `AdminAuditQueryInput`   - `AdminPlatformConfigInput`   - `agencyProfileUpdateSchema`   - 
  `AgencyDocumentInput`   - `AgencyRegistrationInput`   - `AgencyProfileUpdateInput`   - `DeliveryRatesInput`   - `WeeklyOpeningHoursInput`   - 
  `resetPasswordRequestSchema`   - `LoginInput`   - `RegisterInput`   - `ResetPasswordRequestInput`   - `UpdatePasswordInput`   - `bookingSchema`   - 
  `BookingInput`   - `TemplateAction`   - `customerDocumentUploadSchema`   - `customerProfileUpdateSchema`   - `CustomerIdentityInput`   - 
  `CustomerDocumentUploadInput`   - `CustomerProfileUpdateInput`   - `PaymentCurrency`   - `PaymentMethod`   - `PaymentStatus`   - `DepositStatus`   - 
  `depositManagementSchema`   - `CreatePaymentInput`   - `UpdatePaymentStatusInput`   - `DepositManagementInput`   - `VehicleCreateInput`   - 
  `VehicleAvailabilityInput`   - `CarCategory`   - `isVehicleCategory`

- Validation : typecheck OK, lint (seul avertissement : `abonnements/page.tsx`, hors périmètre), unitaires 3238/3238, base 506/506, legacy 0 échec, migrations conformes, build OK.

## 10. Lot E — découpage des gros composants clients (appliqué, partie sûre)

Principe : **déplacer sans modifier** les déclarations top-level (aucun état, aucun JSX remanié) vers des modules frères ; aucun comportement ni rendu changé. L'essentiel du poids restant se trouve dans un seul composant à gros état (voir « dette »).

| Composant | Avant → après | Nouveaux modules |
|---|---|---|
| `components/auth/UnifiedPortalLogin.tsx` | 1175 → 591 lignes | `login-styles.tsx` (CSS, 450 l.), `login-brand.tsx` (panneau de marque, textes et pictos par portail) |
| `components/booking/BookingRequestModal.tsx` | 1357 → 1188 | `booking-request-utils.ts` (types, constantes, `maskId`, `ageOn`…), `booking-request-parts.tsx` (`Field`, `StepHeading`, `SummaryBlock`, `MeetingPointIcon`) |
| `app/(app)/search/SearchClient.tsx` | 992 → 824 | `MobileFilterDrawer.tsx`, `search-utils.ts` |
| `components/shared/Navbar.tsx` | 1485 → 1351 | `navbar-account.tsx`, `navbar-destinations.ts` |
| `app/(app)/cars/[slug]/CarDetailsClient.tsx` | 756 → 666 | `car-details-parts.tsx` |
| `components/agency/fleet/VehicleFormModal.tsx` | 1215 → ~1130 | `vehicle-form-defaults.tsx` (type `EditableVehicle` — réexporté —, défauts par type) |
| `components/agency/AgencyWorkspace.tsx` | 1011 → ~980 | `agency-workspace-utils.ts` (droits, pagination, `readJson`…) |

- **Dette restante** : `Navbar` (≈1 200 lignes dans une seule fonction), `BookingRequestModal` (≈1 100) et `PortalLoginForm` (≈540) concentrent état et JSX dans un unique composant ; les scinder demande de remonter l'état dans des hooks (`useBookingForm`, `useNavbarMenus`…), donc une revue visuelle écran par écran. Non fait ici volontairement.
- Validation : typecheck OK, lint (1 avertissement hors périmètre), unitaires 3238/3238 (`agency-queue.spec.ts`, qui lit des fichiers SQL, expire parfois sous charge ; vert isolé), base 506/506, legacy 0 échec, migrations conformes, build OK, **E2E publics (Edge, 2 workers, serveur dev existant sur :3000) : 101 réussis, 3 ignorés, 0 échec**.

## 11. Lot G — ISR (partiel : `/about` migrée)

- État constaté : `cgv`, `confidentialite`, `mentions-legales` et `faq` étaient déjà sous `app/(site)/site-static/[lang]/`. **`/about` migrée** (page 100 % statique par langue, sans cookie ni en-tête) : déplacée sous `site-static/[lang]/about`, langue lue dans `params.lang` (`getMessages(lang)` au lieu de `getTranslations()`), `revalidate = 3600`, ajoutée à `STATIC_LOCALE_PATHS` ; test de routage et E2E étendus (6 langues × 2 écrans).
- Vérifié en production (`next start` sur :3003, arrêté ensuite) : `/nl/about` et `/nl/faq` → `Cache-Control: s-maxage=20, stale-while-revalidate`, même comportement que les autres pages ISR. Build : `/site-static/[lang]/about` prérendue (SSG) en 6 langues. **E2E publics sur ce serveur : 163 réussis, 3 ignorés, 0 échec.** (En `next dev`, toutes les pages répondent `no-store` : le test de cache n'est significatif qu'en production.)
- **Non migrées, volontairement** :
  - `/contact` : formulaire client + `I18nScope` ; migrable, mais à valider avec le flux d'envoi (rate-limit, jeton), donc à traiter à part.
  - `(seo)/[seoSlug]` : slugs et contenu dépendent du catalogue (cartes véhicules/agences) et du proxy ; reste dynamique.
  - Pages catalogue (`/`, `/search`, `/motos`, `/cars`, `/agencies`) : `force-dynamic`, seules les données sont en cache (cf. `cache-policy.spec.ts`).
- Validation : typecheck OK, lint (1 avertissement hors périmètre), specs i18n/cache/proxy 79/79, build OK.
