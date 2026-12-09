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
| C | Réponses d'API : 149 `NextResponse.json({ success … })` écrits à la main → helper `ok()/fail()` commun | `app/api/**` | Moyen‑élevé (contrat consommé par le client) | Cohérence |
| D | Dédupliquer les `Field` locaux (Contact, AgencySettings, tracking/ui, BookingRequestModal) vers `ui/Field` | 4 composants | Moyen (rendu visuel, 44 px, design à préserver) | Design system |
| E | Découper les gros composants clients (> 40 ko : CarDetailsClient, SearchClient, AgencyWorkspace, VehicleFormModal, UnifiedPortalLogin, BookingRequestModal, Navbar) | 7 fichiers | Élevé | Maintenabilité, JS client |
| F | Retirer le mot `export` des ~100 exports non utilisés, et la barrel `lib/services/index.ts` partiellement | divers | Faible, gain faible | Surface d'API |
| G | Fin de la migration ISR (deux layouts racine, cf. note `isr-static-pages-structure`) | `app/(site)` | Élevé | Performance |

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
