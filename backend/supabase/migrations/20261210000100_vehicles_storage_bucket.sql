-- ClickDrive : le bucket « vehicles » (photos de véhicules, envoyées par app/api/agencies/[id]/vehicles/upload) n'était créé
-- par aucune migration : une base vierge n'avait donc pas de stockage de photos. Migration additive et idempotente :
-- si le bucket existe déjà (cas de la base hébergée), RIEN n'est modifié (ni visibilité, ni limites).
--
-- Retour arrière : DELETE FROM storage.buckets WHERE id = 'vehicles' (seulement si le bucket est vide ; Supabase refuse sinon).
-- Les écritures passent par la clé service role (routes serveur, permission vérifiée avant) : aucune politique d'écriture
-- pour les rôles anon/authenticated n'est créée ici. Le bucket est public en lecture (photos affichées sur le site).

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'vehicles',
    'vehicles',
    TRUE,
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;
