# Audit complet du système — 14 décembre 2026

Légende : **[V]** vérifié (commande exécutée cette session) · **[L]** lu dans le code · **[N]** non vérifié / hors d'accès.
Aucune modification de code, aucune migration, aucun contact avec la production.

## 1. Verdict

Le dépôt est **sain côté code** : 0 erreur TypeScript, 0 erreur ESLint, 0 vulnérabilité npm (production), secrets non versionnés, routes sensibles protégées. Ce qui reste est **opérationnel** (staging jamais exécuté, activation des abonnements, E2E authentifiés) plus quelques points de dette listés ci-dessous. Aucun défaut critique trouvé.

## 2. Mesures

| Contrôle | Résultat |
|---|---|
| `tsc --noEmit` (frontend) | 0 erreur [V] |
| ESLint | 0 erreur, **1 avertissement** : `setState` dans un effet, `admin/settings/abonnements/page.tsx:55` [V] |
| `npm audit --omit=dev` | 0 vulnérabilité [V] |
| Tests unitaires Vitest | 198 fichiers, 3274 tests, 0 échec [V] |
| Fichiers suivis / de tests | 1288 fichiers, 243 fichiers de test, 45 pages, 104 routes API [V] |
| Migrations | 62 fichiers dans `backend/supabase/migrations` [V] |

## 3. Sécurité

**Points solides [L]**
- Sur 104 routes API, 25 n'ont pas de garde d'authentification *visible* ; je les ai relues : 16 routes `agency/tracking/*` passent par `withTracking` (permission `tracking.read` / `tracking.manage`), les autres sont publiques par conception (`contact`, `health`, `vehicles/availability`, `subscriptions/plans`, `auth/logout`) ou protégées par lien signé (`contracts/customer-info`, `reviews/invitation`).
- Routes à lien signé : limitation de débit distribuée, repli mémoire, **503 en production si le limiteur partagé tombe** (fermeture sûre), réponse unique « lien invalide » (pas de fuite d'existence), contrôle d'origine, taille de corps bornée, schémas `zod` stricts.
- `reviews/invitation` interpole la référence dans un filtre PostgREST `.or(...)` : sûr, car validée par `^[A-Z0-9-]{6,40}$` avant usage. À garder en tête si ce schéma est assoupli.
- En-têtes : CSP, HSTS, `X-Frame-Options`, `Permissions-Policy`, `frame-ancestors 'self'` (`next.config.ts`).
- Aucun secret versionné : seuls les `.env.example` sont suivis ; recherche de clés (`sk_live`, JWT, clés privées) sans résultat hors données de test de masquage [V].
- `dangerouslySetInnerHTML` : 6 usages, tous JSON-LD ou feuille de style statique ; `jsonLdScript` et FAQ échappent `<`.

**Points à traiter**
1. **CSP avec `'unsafe-inline'` sur `script-src`** (`next.config.ts:103`). Acceptable tant que rien d'utilisateur n'est injecté, mais c'est le principal affaiblissement XSS. Piste : CSP à nonce via le proxy (impact : pages dynamiques uniquement, incompatible avec le rendu statique/ISR en cours de migration).
2. `root-document.tsx:235` injecte `JSON.stringify(jsonLd)` sans échapper `<`, mais `jsonLd` est une constante de module (aucune donnée utilisateur) : **pas de risque aujourd'hui**, simple incohérence avec `jsonLdScript` ; à aligner par hygiène.
3. **Backend Express legacy** (`backend/src`) : aucune authentification sur ses routes, clé *service role* en priorité. Verrouillé : démarre seulement si `NODE_ENV=development` **et** `ENABLE_LEGACY_EXPRESS_API=true`, écoute sur `127.0.0.1`. Risque faible, mais c'est du code mort dangereux : à **supprimer** ou à documenter comme non déployable. Repli sur la clé *anon* si la clé service manque : à retirer.
4. `.claude/` (207 fichiers, surtout `skills/`) est **versionné** dans le dépôt : alourdit le dépôt, hors périmètre produit.

## 4. Base de données

- 62 migrations ; contrôle automatisé `check-migrations.mjs` et rejeu sur base vierge (PGlite) en CI [L].
- RLS : 45 `ENABLE ROW LEVEL SECURITY` pour 16 fichiers créant des tables ; mon contrôle par script ne remonte qu'un schéma `private` sans RLS (attendu). Non exhaustif : une table créée dans un fichier et sécurisée via une fonction passerait inaperçue.
- Les audits précédents prouvent l'isolation inter-agences au niveau SQL (100 tests RBAC) [L]. **Non prouvé** : isolation au niveau des handlers API (déjà relevé le 9/12).
- Migration `20261201` (abonnements) : **déjà présente sur la base distante** [V, sonde en lecture seule le 15/12]. À régulariser (3 abonnements) avant d'activer `SUBSCRIPTION_LIFECYCLE_ENABLED` (simulation tant que la variable n'est pas `true`). Les migrations 20261202 → 20261216 semblent aussi présentes (contrats, GPS) ; le registre officiel des migrations n'a pas été consulté [N].

## 5. Qualité du code

- 26 879 lignes TS/TSX hors tests. Fichiers les plus gros : `messages/booking.ts` (1703), `Navbar.tsx` (1351), `whatsapp.service.ts` (1293), `VehicleFormModal.tsx` (1236), `BookingRequestModal.tsx` (1188). Candidats au découpage, sans urgence.
- 53 occurrences de `any` / `@ts-ignore` / `eslint-disable`, 11 `TODO/FIXME`, 2 `console.log` hors scripts : niveau correct.
- Dette connue : 6 échecs E2E d'accessibilité (`BrandMarquee` : `aria-label` ≠ texte visible, règle axe `label-content-name-mismatch`) sur `/search`, `/motos`, fiche véhicule — encore ouverts d'après l'audit du 9/12.
- Test d'agence `AgencyWorkspace.spec` « 90d » instable entre minuit et ~1 h (fuseau), sans lien avec le code produit.

## 6. Dépendances

`npm audit` propre. En retard, tous en patch ou mineur sans urgence : Next 16.4.5 → 16.5.1, Supabase JS 2.117 → 2.120, Playwright 1.65 → 1.66, maplibre-gl 6.18 → 6.22, lucide-react 1.49 → 1.91. Majeures à ne pas faire sans besoin : Express 4 → 5, ESLint 9 → 10, `@types/node` 20 → 26 (Node requis ≥ 22.12 : passer `@types/node` à 22 est cohérent).

## 7. Tests

Tests unitaires exécutés cette session : **198 fichiers, 3274 tests, 0 échec** (217 s) [V].

Non exécutés : tests de base de données (PGlite), E2E Playwright, build de production (déjà vérifiés le 9/12 : 2457 tests, 145 E2E publics réussis).

## 8. Actions recommandées, par priorité

| # | Priorité | Action | Effort |
|---|---|---|---|
| 1 | Haute | Staging Supabase + parcours authentifiés (client, agence, admin) : seul vrai bloqueur « production » | moyen |
| 2 | Haute | `20261201` **déjà appliquée** sur la base distante (sonde en lecture seule du 15/12 : tables `subscription_payments` / `subscription_reminders`, les 2 fonctions et la grille 1-15 / 16-25 / 26-35 / 36-45 présentes). Reste à régulariser les 3 abonnements existants avant d'activer `SUBSCRIPTION_LIFECYCLE_ENABLED` | faible |
| 3 | Fait | `jsonLdScript` utilisé dans `root-document.tsx` le 15/12 | très faible |
| 4 | Moyenne | Supprimer le backend Express legacy ou le sortir du workspace | faible |
| 5 | Moyenne | Retirer `.claude/skills/` du suivi git | très faible |
| 6 | — | `BrandMarquee` : déjà corrigé dans le code (cartes à logo texte sans `aria-label`, spec WCAG 2.5.3) ; relancer les E2E axe pour confirmer | faible |
| 7 | Basse | CSP à nonce (supprimer `'unsafe-inline'`) | élevé |
| 8 | Fait | Avertissement ESLint des abonnements corrigé le 15/12 ; mises à jour mineures restantes | faible |
| 9 | Basse | Découper les fichiers > 1000 lignes | moyen |

## 9. Limites de cet audit

Pas d'accès à Supabase, Vercel ni GitHub Actions : configuration de production, variables d'environnement, planification des crons et état réel de la base sont **[N]**. Revue de code par échantillonnage ciblé (routes sans garde visible, en-têtes, secrets, backend), pas une lecture exhaustive des 1288 fichiers.
