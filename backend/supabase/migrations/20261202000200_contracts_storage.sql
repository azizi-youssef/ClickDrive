-- ============================================================================
-- ClickDrive : stockage PRIVÉ des contrats de location
-- Migration additive : 20261202000200_contracts_storage.sql
--
-- Bucket privé « clickdrive-contracts » (aucune URL publique permanente). Organisation :
--   templates/{agency_id}/{template_id}/{version_id}/original
--   generated/{agency_id}/{booking_id}/{contract_id}/contract-{n}.pdf
--   signed/{agency_id}/{booking_id}/{contract_id}/signed-contract.pdf
--
-- Contrôle indépendant de la base de données : même si une URL signée est mal émise, une session
-- utilisateur ne lit un objet que si elle détient `contracts.read` sur l'agence du premier niveau du chemin.
-- Aucune politique d'écriture : le dépôt, le remplacement et la suppression passent par le serveur (service-role),
-- qui n'écrase jamais un contrat signé. L'accès navigateur se fait par URL signée de courte durée.
--
-- Rollback
--   DROP POLICY IF EXISTS "Members read contract objects" ON storage.objects;
--   DROP FUNCTION IF EXISTS public.can_read_contract_object(TEXT);
--   (vider puis supprimer le bucket depuis le tableau de bord Supabase)
-- ============================================================================

BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'clickdrive-contracts',
    'clickdrive-contracts',
    false,
    20971520,
    ARRAY[
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ]
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Le premier niveau du chemin est le type de dossier, le second l'agence propriétaire (jamais déduit du navigateur)
CREATE OR REPLACE FUNCTION public.can_read_contract_object(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT CASE
        WHEN split_part(p_name, '/', 1) IN ('templates', 'generated', 'signed')
         AND split_part(p_name, '/', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN public.has_agency_permission(split_part(p_name, '/', 2)::UUID, 'contracts.read')
        ELSE false
    END;
$$;

REVOKE ALL ON FUNCTION public.can_read_contract_object(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_contract_object(TEXT) TO authenticated, service_role;

DROP POLICY IF EXISTS "Members read contract objects" ON storage.objects;
CREATE POLICY "Members read contract objects"
    ON storage.objects FOR SELECT
    TO authenticated
    USING (bucket_id = 'clickdrive-contracts' AND public.can_read_contract_object(name));

COMMIT;
