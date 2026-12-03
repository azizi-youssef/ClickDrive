-- ============================================================================
-- ClickDrive : contrats — création atomique d'un modèle ou d'une version, archivage
-- Migration additive : 20261202000400_contract_template_upload_functions.sql
--
-- Le fichier d'origine est déposé dans le stockage privé PAR LE SERVEUR avant l'appel ; ces fonctions
-- enregistrent ensuite, en une transaction, le modèle ou la version (brouillon) et l'audit. Le serveur
-- supprime le fichier déposé si la fonction échoue (aucun fichier orphelin, aucun enregistrement sans fichier).
-- Les identifiants viennent du serveur ; l'agence est celle que l'acteur gère (contracts.manage revérifié ici),
-- et le chemin du fichier doit correspondre exactement à l'agence, au modèle et à la version.
--
--   contract_template_create()       nouveau modèle + version 1 (brouillon)
--   contract_template_add_version()  nouvelle version (brouillon) d'un modèle existant
--   contract_template_archive()      archive un modèle inactif (jamais un modèle actif)
--   contract_template_discard_draft() abandonne un brouillon (jamais une version finalisée)
--
-- Rollback : DROP FUNCTION IF EXISTS pour chacune des fonctions ci-dessus.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.contract_template_create(
    p_agency_id UUID,
    p_actor_id UUID,
    p_template_id UUID,
    p_version_id UUID,
    p_name TEXT,
    p_vehicle_type TEXT,
    p_language TEXT,
    p_file_path TEXT,
    p_file_name TEXT,
    p_file_sha256 TEXT,
    p_file_size INTEGER,
    p_file_format TEXT,
    p_page_count INTEGER DEFAULT NULL,
    p_mapping_config JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_name TEXT := btrim(coalesce(p_name, ''));
BEGIN
    IF NOT public.user_has_agency_permission(p_actor_id, p_agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF p_file_path IS DISTINCT FROM ('templates/' || p_agency_id || '/' || p_template_id || '/' || p_version_id || '/original') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'file_path_invalid');
    END IF;
    IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'name_invalid');
    END IF;

    INSERT INTO public.agency_contract_templates (id, agency_id, name, vehicle_type, language, status, created_by)
    VALUES (p_template_id, p_agency_id, v_name, p_vehicle_type, p_language, 'DRAFT', p_actor_id);

    INSERT INTO public.agency_contract_template_versions (
        id, template_id, agency_id, version_number, original_file_path, original_file_name, original_file_sha256,
        original_file_size, file_format, page_count, mapping_config, created_by
    ) VALUES (
        p_version_id, p_template_id, p_agency_id, 1, p_file_path, p_file_name, p_file_sha256,
        p_file_size, p_file_format, p_page_count, COALESCE(p_mapping_config, '{}'::JSONB), p_actor_id
    );

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, p_agency_id, 'CONTRACT_TEMPLATE_CREATED', 'contract_template', p_template_id::TEXT,
            jsonb_build_object('versionId', p_version_id, 'format', p_file_format, 'fileSha256', p_file_sha256,
                               'vehicleType', p_vehicle_type, 'language', p_language));

    RETURN jsonb_build_object('ok', true, 'templateId', p_template_id, 'versionId', p_version_id, 'versionNumber', 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.contract_template_add_version(
    p_agency_id UUID,
    p_actor_id UUID,
    p_template_id UUID,
    p_version_id UUID,
    p_file_path TEXT,
    p_file_name TEXT,
    p_file_sha256 TEXT,
    p_file_size INTEGER,
    p_file_format TEXT,
    p_page_count INTEGER DEFAULT NULL,
    p_change_summary TEXT DEFAULT NULL,
    p_mapping_config JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_template public.agency_contract_templates%ROWTYPE;
    v_next INTEGER;
    v_draft UUID;
BEGIN
    -- L'agence du modèle est lue en base : un identifiant de modèle d'une autre agence est « introuvable »
    SELECT * INTO v_template FROM public.agency_contract_templates
     WHERE id = p_template_id AND agency_id = p_agency_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF NOT public.user_has_agency_permission(p_actor_id, p_agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF v_template.status = 'ARCHIVED' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'template_archived');
    END IF;
    IF p_file_path IS DISTINCT FROM ('templates/' || p_agency_id || '/' || p_template_id || '/' || p_version_id || '/original') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'file_path_invalid');
    END IF;

    -- Un seul brouillon à la fois : finaliser ou abandonner le brouillon en cours avant d'en ouvrir un autre
    SELECT id INTO v_draft FROM public.agency_contract_template_versions
     WHERE template_id = p_template_id AND finalized_at IS NULL LIMIT 1;
    IF v_draft IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'draft_exists', 'versionId', v_draft);
    END IF;

    SELECT COALESCE(max(version_number), 0) + 1 INTO v_next
      FROM public.agency_contract_template_versions WHERE template_id = p_template_id;

    INSERT INTO public.agency_contract_template_versions (
        id, template_id, agency_id, version_number, original_file_path, original_file_name, original_file_sha256,
        original_file_size, file_format, page_count, mapping_config, change_summary, created_by
    ) VALUES (
        p_version_id, p_template_id, p_agency_id, v_next, p_file_path, p_file_name, p_file_sha256,
        p_file_size, p_file_format, p_page_count, COALESCE(p_mapping_config, '{}'::JSONB),
        NULLIF(btrim(coalesce(p_change_summary, '')), ''), p_actor_id
    );

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, p_agency_id, 'CONTRACT_TEMPLATE_VERSION_CREATED', 'contract_template', p_template_id::TEXT,
            jsonb_build_object('versionId', p_version_id, 'version', v_next, 'format', p_file_format, 'fileSha256', p_file_sha256));

    RETURN jsonb_build_object('ok', true, 'templateId', p_template_id, 'versionId', p_version_id, 'versionNumber', v_next);
END;
$$;

CREATE OR REPLACE FUNCTION public.contract_template_archive(
    p_agency_id UUID,
    p_template_id UUID,
    p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_template public.agency_contract_templates%ROWTYPE;
BEGIN
    SELECT * INTO v_template FROM public.agency_contract_templates
     WHERE id = p_template_id AND agency_id = p_agency_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF NOT public.user_has_agency_permission(p_actor_id, p_agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF v_template.status = 'ACTIVE' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'template_active');
    END IF;
    IF v_template.status = 'ARCHIVED' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'already_archived');
    END IF;

    UPDATE public.agency_contract_templates SET status = 'ARCHIVED' WHERE id = p_template_id;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, p_agency_id, 'CONTRACT_TEMPLATE_ARCHIVED', 'contract_template', p_template_id::TEXT, '{}'::JSONB);

    RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.contract_template_discard_draft(
    p_agency_id UUID,
    p_version_id UUID,
    p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_version public.agency_contract_template_versions%ROWTYPE;
    v_remaining INTEGER;
    v_template_removed BOOLEAN := false;
BEGIN
    SELECT * INTO v_version FROM public.agency_contract_template_versions
     WHERE id = p_version_id AND agency_id = p_agency_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF NOT public.user_has_agency_permission(p_actor_id, p_agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    -- Seul un brouillon peut être abandonné : une version finalisée est conservée pour toujours
    IF v_version.finalized_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'version_finalized');
    END IF;

    DELETE FROM public.agency_contract_field_mappings WHERE template_version_id = p_version_id;
    DELETE FROM public.contract_clauses WHERE template_version_id = p_version_id;
    DELETE FROM public.agency_contract_template_versions WHERE id = p_version_id;

    SELECT count(*) INTO v_remaining FROM public.agency_contract_template_versions WHERE template_id = v_version.template_id;
    IF v_remaining = 0 THEN
        DELETE FROM public.agency_contract_templates WHERE id = v_version.template_id AND status = 'DRAFT';
        v_template_removed := FOUND;
    END IF;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, p_agency_id, 'CONTRACT_TEMPLATE_DRAFT_DISCARDED', 'contract_template', v_version.template_id::TEXT,
            jsonb_build_object('versionId', p_version_id, 'version', v_version.version_number, 'templateRemoved', v_template_removed));

    -- Le serveur supprime ensuite le fichier d'origine du brouillon (chemin renvoyé)
    RETURN jsonb_build_object('ok', true, 'filePath', v_version.original_file_path, 'templateRemoved', v_template_removed);
END;
$$;

REVOKE ALL ON FUNCTION public.contract_template_create(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_template_add_version(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, TEXT, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_template_archive(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_template_discard_draft(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_template_create(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_template_add_version(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER, TEXT, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_template_archive(UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_template_discard_draft(UUID, UUID, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
