# backend — serveur Express historique (développement uniquement)

**Ce dossier n'est pas déployé en production.** Le site passe par le BFF Next.js (`frontend/src/app/api/*`) :
voir `ARCHITECTURE.md`. Le processus Express (port 4000) refuse de démarrer avec `NODE_ENV=production`.

Il sert encore à deux choses :

- `npm run dev -w backend` : API Express optionnelle, utilisée seulement si `NEXT_PUBLIC_API_URL` est défini côté frontend ;
- **`supabase/`** : source de vérité de la base — `migrations/`, `schema.sql`, `seed.sql`, `tests/` (tests SQL) et `data-fixes/`.
  Ce sous-dossier reste actif et ne doit pas être supprimé avec le serveur Express.

Retrait du serveur Express (`src/`) : possible dès que plus aucun environnement ne définit `NEXT_PUBLIC_API_URL`.
Supprimer alors `src/`, `dist/`, le script `dev:legacy` du `package.json` racine et la dépendance `concurrently` si elle n'est plus utilisée.

## Migrations

Appliquer une migration sur la base hébergée : voir `docs/configuration-production.md` (section « Migrations »).
