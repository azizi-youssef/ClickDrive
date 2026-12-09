# Configuration de production — liste de contrôle

Les valeurs se définissent chez l'hébergeur (Vercel) ; le modèle commenté est `frontend/.env.example`.
Rien ici ne peut être vérifié depuis le dépôt : à contrôler dans le tableau de bord de l'hébergeur.

| Variable | Rôle | Si absente |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Base et authentification | Les services lèvent une erreur explicite |
| `BOOKING_LINK_SECRET` | Signature des liens de dossier et de PDF | Liens refusés |
| `CRON_SECRET` + secrets GitHub `CLICKDRIVE_APP_URL`, `CRON_SECRET` | Relances de réservation et échéances d'abonnement | Tâches planifiées refusées |
| `SUBSCRIPTION_LIFECYCLE_ENABLED` | `true` active réellement l'échéance des abonnements | Simulation seulement (voir `docs/abonnements-agences.md`) |
| `NEXT_PUBLIC_MAP_STYLE_URL` | Fond de carte GPS (OpenFreeMap : `https://tiles.openfreemap.org/styles/liberty`) | Carte sans fond. **Figée au build** : définir avant de compiler |
| `CONTRACT_PDF_RENDERER_URL`, `CONTRACT_PDF_RENDERER_TOKEN` | Conversion Word → PDF (Gotenberg / LibreOffice) | **La génération d'un modèle Word est refusée** (409 `RENDERER_NOT_CONFIGURED`) ; les PDF de formulaire n'en ont pas besoin |
| `CONTRACT_ALLOW_DOCX_OUTPUT` | `true` accepte un simple .docx sans convertisseur (développement) | Laisser vide en production |
| `CONTRACTS_RECONCILE_ENABLED` | `true` : la tâche quotidienne supprime les fichiers `generated/` orphelins | Simulation : rapport seulement |
| `TRACKING_WEBHOOK_SECRET_KLICKDRIVE_GATEWAY`, `TRACKING_WEBHOOK_SECRET_TRACCAR` | Signature des webhooks GPS (32 caractères minimum) | La route répond 503, rien n'est accepté |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_TEMPLATE_*` | WhatsApp | Notifications WhatsApp désactivées |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (ou `KV_REST_API_URL` / `KV_REST_API_TOKEN`) | Limiteur de débit partagé sur Upstash Redis (un seul appel, sans requête SQL) | Repli sur le limiteur SQL `private.api_rate_limits` : tout fonctionne, un peu plus lentement |
| `RESEND_API_KEY`, `EMAIL_FROM`, `CONTACT_INBOX_EMAIL` | E-mails | Pas d'envoi |

Générer un secret : `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

## Migrations

`backend/supabase/migrations/` est la source de vérité. Avant d'appliquer :

1. Vérifier la **cible** : `npx supabase db push --dry-run` affiche `Target: local stack` si aucun projet n'est lié
   (`supabase link --project-ref <réf>` pour viser l'hébergé).
2. Si la CLI signale des versions distantes absentes du dossier, **ne pas lancer** `migration repair` ni `db pull` sans
   comparer d'abord la liste des migrations du tableau de bord (Database > Migrations) avec les noms des fichiers.
3. À défaut, coller le SQL de la migration dans l'éditeur SQL de Supabase, dans l'ordre des noms de fichiers.
