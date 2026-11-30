# Capacité des pages publiques : cache, sondage et limites

Mis en place le 30/11/2026 (correctifs P0 du rapport de capacité). Objectif : que la charge sur Supabase ne
dépende presque plus du nombre de visiteurs.

## Ce qui est servi depuis le cache

- **Catalogue public** (`getPublicCatalog`, `lib/services/public-catalog.service.ts`) : `unstable_cache` de
  **20 s**, partagé entre visiteurs, lu avec la clé service role et sans cookies. Il alimente le pied de page,
  l'accueil, la recherche (`/search`, `/motos`), la fiche véhicule (et ses alternatives), la fiche agence
  (flotte) et les API publiques. Sans clé service role (développement), lecture directe.
- **Filtres en mémoire** (`lib/catalog/public-filters.ts`) : agence, catégorie, marque, boîte, carburant, prix, tri.
  Avec des dates, une seule lecture : la fonction SQL `vehicle_availability` sur les véhicules retenus.
- **Fiche agence** : agence mise en cache 60 s par adresse (jamais un « introuvable »), délai de réponse mis en
  cache 10 min par agence.
- **En-têtes** : `GET /api/vehicles`, `/api/agencies`, `/api/vehicles/[ref]` : `public, s-maxage=15` ;
  `GET /api/reviews` : `public, s-maxage=30`. Ces réponses sont identiques pour tout le monde.

## Changement de comportement à connaître

- `GET /api/vehicles` ne renvoie **plus jamais** la liste complète (plaques, documents) sur l'adresse publique,
  même à un SUPER_ADMIN : l'adresse porte la vue. Le tableau de bord admin appelle
  `/api/vehicles?scope=admin&…` (réservé au SUPER_ADMIN, lecture directe, `no-store`).
- Un filtre `category` ou `brand` est désormais un texte exact sans tenir compte de la casse (plus de joker `%`).

## Fraîcheur

Les pages publiques n'utilisent plus Supabase Realtime (aucun WebSocket par visiteur) : sondage toutes les
**45 s ±20 %** (accueil : 60 s), onglet visible seulement, et au retour sur l'onglet. Un changement de prix ou
de statut apparaît donc en une à deux minutes au plus. La disponibilité est revérifiée par la carte de
réservation (30 s) et par le serveur à l'envoi d'une demande. Les espaces agence et admin gardent Realtime.

## À configurer hors du dépôt (non fait)

- **Limitation de débit des lectures au bord** : règle du pare-feu Vercel (ou Cloudflare) sur `/api/*`, par
  exemple 60 à 120 requêtes par minute et par IP. Aucune limite sur les lectures publiques dans l'application.
- Région des fonctions Vercel alignée sur celle de Supabase (`regions` dans `vercel.json`), à décider une fois
  la région Supabase connue.
