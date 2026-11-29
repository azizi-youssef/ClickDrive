# Mise en page et espacements : règles du site public

Mis en place le 29/11/2026. Source unique : `frontend/src/app/globals.css`, section « 4. Mise en page ».
Aucun changement d'identité visuelle (palette, logo, typographie, rayons inchangés).

## Conteneur

| Besoin | Classe | Valeur |
|---|---|---|
| Conteneur de page (en-tête, pied de page, sections) | `page-container` | 1280 px max (`--container-page`, 80 rem), gouttières 16 / 24 / 32 px (mobile / ≥ 640 / ≥ 1024) |
| Largeur seule, avec d'autres marges | `max-w-page` | 1280 px |
| Pages de lecture (CGV, confidentialité, mentions) | `max-w-4xl` | 896 px |
| Texte d'introduction étroit | `max-w-3xl` | 768 px |

`BrandMarquee` reprend 80 rem dans `--edge` (défilement des marques aligné sur le conteneur) : modifier les deux ensemble.
Ne plus écrire `max-w-7xl`, `max-w-[1240px]`, `max-w-[1360px]` ni `max-w-[1180px]` : l'en-tête, le pied de page et les pages doivent partager la même largeur, sinon le contenu se désaligne du logo sur écran large.

## Rythme vertical (échelle de 4 px)

| Besoin | Classe | mobile → ≥ 640 → ≥ 1024 |
|---|---|---|
| Padding vertical d'une section | `section-y` | 40 → 56 → 64 px |
| Haut d'un bandeau sombre (hero de page) | `hero-pt` | 32 → 48 → 64 px |
| Grille de cartes | `gap-4 sm:gap-6` | 16 → 24 px |
| Carte | `p-5 sm:p-6` | 20 → 24 px |
| Champs de formulaire (deux colonnes) | `gap-4` | 16 px |

Exceptions voulues : accueil (haut du hero à 24 px sur mobile, pour garder la recherche en première vue), pages de recherche (`pt-8 sm:pt-10`, outil avant bandeau), bandeau de confiance de l'accueil (`py-5 sm:py-8`).

## Titres

Les jetons de typographie sont utilisés partout, sans taille arbitraire :

| Rôle | Classe | Taille |
|---|---|---|
| Accroche de hero (accueil, présentation, contact, FAQ, agences, partenaire, pages SEO, 404) | `text-display` | 28 → 56 px |
| Titre de page de travail (catalogue, fiche véhicule) | `text-h1` | 28 → 44 px |
| Titre de page de lecture, nom d'agence | `text-h2` | 24 → 36 px |
| Titre de section | `text-h2` | 24 → 36 px |

## Points de rupture

Ceux de Tailwind, inchangés : `sm` 640, `md` 768, `lg` 1024, `xl` 1280. Mobile < 640, tablette 640–1023, bureau ≥ 1024. Éviter les valeurs `min-[…px]` arbitraires.

## Distribution par appareil (pas une simple réduction du bureau)

Chaque format a sa propre organisation ; la cohérence vient des jetons ci-dessus, pas d'une disposition identique.

- **Bureau** : exploiter la largeur (colonnes, panneaux latéraux collants : filtres, réservation, coordonnées).
- **Tablette (640–1023 px)** : équilibre horizontal / vertical. Les blocs qui sont en colonne unique sur téléphone passent en deux colonnes dès qu'ils sont courts, au lieu d'occuper 720 px chacun.
- **Mobile** : lisibilité et priorité de l'information. Le contenu principal vient d'abord, l'explication ensuite.

Dispositions repensées (29/11/2026) :

| Page | Mobile | Tablette | Bureau |
|---|---|---|---|
| Accueil, tuiles de style | carrousel | 2 colonnes ; si le nombre est impair, la dernière tuile prend les 2 colonnes (`sm:max-lg:odd:last:col-span-2`) | 3 colonnes |
| Contact, coordonnées | cartes empilées | coordonnées et horaires côte à côte, liens utiles en 2 cellules (`md:grid md:grid-cols-2`) | colonne latérale collante |
| Partenaires, avantages | liste | 2 colonnes (`md:grid-cols-2`) | 1 colonne à gauche du formulaire (`lg:grid-cols-1`) |
| Profil d'agence | la flotte juste après la carte d'identité (`max-lg:order-2`), explications et description ensuite | idem | ordre d'origine : explications, description, flotte |
| Fiche véhicule, caractéristiques | 2 colonnes, icône au-dessus du texte | 3 colonnes (colonne unique de 720 px) | 2 colonnes à 1024 px (colonne de 520 px), 3 à partir de 1280 px |

Règle pour réordonner avec `order` : seulement entre blocs sans élément focalisable (sinon l'ordre de tabulation ne suit plus l'ordre visuel).

## Vérifier après une modification

Les pages publiques (16 pages) doivent rester sans débordement horizontal de 320 à 1920 px, en français, anglais et arabe, avec le bord gauche du H1 (droit en arabe) aligné sur celui du logo à 1440 px.
