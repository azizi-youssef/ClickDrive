# ClickDrive — Vérification UX de toutes les pages (16 décembre 2026)

## Méthode et limites

- **Inventaire** : 45 pages (`app/**/page.tsx`) : 22 publiques ou semi-publiques, 5 « liens signés » (suivi, avis, contrat, invitation), 18 protégées (compte 2, agence 8, admin 14… voir détail dans le code).
- **Rendu mesuré** (Edge/Playwright, `next dev` sur :3002) : 23 URLs × 4 largeurs (1440, 768, 390, 360 px) : statut, débordement horizontal, `h1`, `main`, `alt`, champs sans libellé, cibles < 24 px, texte < 11 px, erreurs console/réseau, titre/description/langue.
- **Code** : états d'erreur/chargement, formulaire de réservation, dashboards, indicateurs transverses.
- **Non couvert** : pages derrière connexion (redirigées vers `/login` : aucun identifiant utilisé), Lighthouse, lecteur d'écran, langues autres que le français, temps de chargement (mode dev, non représentatif).

## Ce qui est conforme

- Aucun débordement horizontal, image cassée ou image sans `alt` sur les 23 URLs × 4 largeurs.
- Titre, description et `lang` présents partout ; un seul `h1` partout ; vrai statut 404 ; pages de lien invalide (`/suivi`, `/avis`, `/contrat`) avec titre explicite « Lien invalide ou expiré ».
- Pages protégées redirigées vers la connexion, sans fuite de contenu.
- Lien d'évitement présent (sauf connexion), formulaire de connexion étiqueté.
- Formulaire de réservation soigné : `autoComplete`, `inputMode`, `enterKeyHint`, `autoCapitalize`, champ date borné.
- Aucun `window.confirm`/`alert` ; 66 fichiers avec `aria-live`/`role=alert|status` ; 247 styles de focus ; 20 références à `prefers-reduced-motion`.
- Les 4 « boutons sans nom » détectés sur mobile sont des faux positifs (accordéons du footer nommés par `aria-labelledby`).

## Constats

| # | Gravité | Constat | Preuve |
|---|---------|---------|--------|
| U1 | Élevée | **Aucune page d'erreur applicative** : ni `error.tsx`, ni `global-error.tsx`, ni `loading.tsx`. Une exception de rendu affiche l'écran d'erreur par défaut de Next, sans message français ni bouton « Réessayer ». | `find app -name error.tsx` → aucun résultat |
| U2 | Moyenne | **`/agency/join` : deux `<main>`** (régression du point M3 de l'audit de novembre, noté corrigé). | Mesuré aux 4 largeurs |
| U3 | Moyenne | **Cibles tactiles < 24 px** : fils d'Ariane (« Accueil » 42×16, « Location de voitures » 117×16), liens légaux croisés CGV/confidentialité/mentions (20 px), e-mail et WhatsApp de `/contact` (18 px), noms d'agences sur `/agencies` et pages SEO (22 px), « Commencer l'inscription » (20 px), « politique de confidentialité » (15 px), « Espace client » sur la connexion admin (18 px). | Mesuré ; le point M4 était noté corrigé pour les fils d'Ariane |
| U4 | Moyenne | **Accueil très long en tablette** : 9 667 px à 768 px, contre 7 079 px à 1440 px et 4 155 px sur mobile, car la section « voitures populaires » liste ~20 cartes sur 2 colonnes. | Capture 768 px |
| U5 | Faible | Connexion sans lien d'évitement (hors `AppShell`). | Mesuré |
| U6 | Faible | Texte < 11 px résiduel : 1 sur `/search`, 2 sur `/motos`, 3 sur la fiche agence ; 9 occurrences `text-[8–10px]` dans le code. | Mesuré + grep |
| U7 | À vérifier | Le `<title>` de la 404 est celui de l'accueil, pas « Page introuvable » (peut être propre au mode dev). | Mesuré |
| U8 | Info | 6 balises `<img>` brutes restantes (L1 de novembre, 14 à l'époque). | grep |
| U9 | Info | Pages protégées non rendues. Code : 21 `<table>` pour 26 `overflow-x-auto` ; composants volumineux (`AgencyWorkspace` 987 lignes, `AdminUI` 613, `AdminShell` 582) ; tests de structure de titres et d'ergonomie mobile existent pour l'agence. `AgencyWorkspace.tsx` a des modifications non validées dans l'arbre de travail. | Code |

Points de l'audit de novembre toujours ouverts : M6 (photos), M7 (longueur de l'accueil, voir U4), L2 (« Aeroport »), L3 (plaque visible).

## Recommandations

1. **U1** : ajouter `app/(app)/error.tsx` et `global-error.tsx` (message, « Réessayer », lien d'accueil, identifiant d'erreur). Ne pas ajouter `loading.tsx` sur les routes qui appellent `notFound()` (voir `ARCHITECTURE.md`).
2. **U2** : retirer le `<main>` en double de `/agency/join` et ajouter un test de landmarks sur toutes les pages publiques.
3. **U3** : rendre ≥ 24 px (idéalement 44 px sur mobile) les liens autonomes ; centraliser dans un composant `TextLink`.
4. **U4** : limiter « voitures populaires » à 6–8 cartes avec « Voir les N voitures ».
5. Audit connecté (compte, agence, admin) avec un compte de test fourni par vous, puis Lighthouse en build de production.

## Suivi des corrections (16 décembre 2026)

| Point | Statut | Correction |
|-------|--------|------------|
| U1 | Corrigé | `app/(app)/error.tsx`, `app/(site)/site-static/[lang]/error.tsx` (composant partagé `components/shared/ErrorView.tsx`, textes traduits dans les 6 langues, `retry()`, retour à l'accueil, référence `digest`) et `app/global-error.tsx` (document autonome bilingue). Conforme à la doc de cette version de Next (`retry`, `error: unknown`). Test : `ErrorView.spec.tsx`. Pas testé en conditions réelles (aucune erreur de rendu provoquée dans le navigateur). |
| U2 | Corrigé | `<main>` de `/agency/join` remplacé par un `<div>` (le `<main>` vient d'AppShell). Mesuré : 1 seul `<main>`. |
| U3 | Corrigé | Liens ≥ 24 px : fils d'Ariane (agences, fiche agence, catalogue, pages SEO), liens légaux croisés (CGV, confidentialité, mentions légales), e-mails de `/contact`, « Commencer l'inscription », « Espace client » (connexion admin), « Voir tous les véhicules » (pages SEO). Mesuré sur 10 pages × 2 largeurs : plus aucun lien autonome < 24 px. Exemptés : liens dans une phrase (WCAG 2.5.8) et nom d'agence des cartes (lien étiré sur toute la carte). |
| U4 | Corrigé | Sélection de l'accueil plafonnée à 9 cartes (18 avant) ; en tablette (2 colonnes), seules les 6 premières sont affichées (`sm:max-lg:hidden`, nouvelle prop `className` de `VehicleCard`). Bouton « Voir les N voitures » adapté à chaque largeur. Hauteur de l'accueil mesurée : 768 px 9 667 → 6 567 ; 1440 px 7 079 → 5 432 ; 390 px 4 155 → 4 139 (carrousel). || U5 | Corrigé | Lien d'évitement ajouté à la connexion (`UnifiedPortalLogin`, style `.cd-skip`) vers le formulaire ; premier élément atteint au clavier, visible au focus. Portail client : texte traduit ; admin/agence : français. |
| U5 | Corrigé | Lien d'évitement ajouté à la connexion (`UnifiedPortalLogin`, style `.cd-skip`) vers le formulaire ; premier élément atteint au clavier, visible au focus. Portail client : texte traduit ; admin/agence : français. |
| U6 | Corrigé | 9 occurrences de `text-[10px]` passées à 11 px (pastilles de compteur, initiales d'avatar, graphiques, détail de réservation) ; plus aucune dans le code. Restent, mesurés à 6 et 8,5 px, deux libellés de marque (`LAND ROVER`, `KAWASAKI`) : texte d'un logo SVG mis à l'échelle, non lisible comme du texte courant, laissé tel quel. |
| U7 | Corrigé | `global-not-found.tsx` : titre « Page introuvable | ClickDrive Nador » et description propres (HTTP 404, `noindex`) au lieu du titre de l'accueil. |
| U8 | Justifié, sans changement de code | Les 6 `<img>` restantes sont voulues : image générée (`apple-icon`), avatars et logos d'URL distante dans les espaces privés (agence, admin, compte). Chacune porte maintenant un commentaire `eslint-disable` avec sa raison (2 en manquaient dans `account/page.tsx`, 1 dans `AccountProfileSettings`). |
| U9 | Partiel | Audit **par le code** des espaces protégés (aucun rendu : pas de compte de test, aucun identifiant saisi ni compte créé). Conforme : tous les champs ont un libellé (`Field` ou `<label>` englobant), aucun `div onClick` non accessible, aucun `tabIndex` positif, aucune icône-bouton sans nom, tableaux dans un conteneur `overflow-x-auto`, coquille admin avec lien d'évitement et landmarks nommés. Corrigé : `scope="col"` sur les 14 `<th>` des tableaux clients, finances, accès et calendrier ; noms accessibles pour 4 tableaux (clients, finances, calendrier, permissions) ; menu latéral agence nommé ("Menu latéral du tableau de bord"). **Reste non vérifié** : rendu réel (mise en page, contrastes, focus visible, états vides et de chargement, parcours complets) des 18 pages protégées. |

Vérifications : `tsc --noEmit` sans erreur ; 200 fichiers / 3 286 tests unitaires passent.
