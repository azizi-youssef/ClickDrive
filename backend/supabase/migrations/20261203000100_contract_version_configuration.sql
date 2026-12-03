-- ============================================================================
-- ClickDrive : contrats — enregistrement atomique de la configuration d'une version (brouillon)
-- Migration additive : 20261203000100_contract_version_configuration.sql
--
-- contract_version_save_configuration() remplace, en UNE transaction, les correspondances de champs, les clauses et la
-- personnalisation d'une version de modèle tant qu'elle est un BROUILLON (les déclencheurs de la phase 1 refusent toute
-- modification d'une version finalisée). Le serveur a déjà validé le contenu (liste blanche des champs, formats, textes) ;
-- la base revérifie l'acteur (contracts.manage sur l'agence de la version), l'état de la version, les tailles et la forme.
--
-- Clauses : modifier le contenu d'une clause d'ORIGINE exige une confirmation explicite (confirmModification) ; la
-- base inscrit alors l'acteur et la date, jamais une valeur fournie par le navigateur.
--
-- Rollback : DROP FUNCTION IF EXISTS public.contract_version_save_configuration(UUID, UUID, UUID, JSONB, JSONB, JSONB);
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.contract_version_save_configuration(
    p_agency_id UUID,
    p_version_id UUID,
    p_actor_id UUID,
    p_mappings JSONB,
    p_clauses JSONB,
    p_customization JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_version public.agency_contract_template_versions%ROWTYPE;
    v_mapping_count INTEGER;
    v_clause_count INTEGER;
    v_unconfirmed TEXT;
BEGIN
    IF jsonb_typeof(p_mappings) IS DISTINCT FROM 'array'
       OR jsonb_typeof(p_clauses) IS DISTINCT FROM 'array'
       OR jsonb_typeof(p_customization) IS DISTINCT FROM 'object' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
    END IF;
    IF jsonb_array_length(p_mappings) > 200 OR jsonb_array_length(p_clauses) > 100
       OR octet_length(p_customization::TEXT) > 60000 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_too_large');
    END IF;

    SELECT * INTO v_version FROM public.agency_contract_template_versions
     WHERE id = p_version_id AND agency_id = p_agency_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF NOT public.user_has_agency_permission(p_actor_id, p_agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF v_version.finalized_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'version_finalized');
    END IF;

    -- Une clause d'origine dont le contenu change doit porter la confirmation explicite de l'acteur
    SELECT c.title INTO v_unconfirmed
      FROM jsonb_to_recordset(p_clauses) AS c(
          title TEXT, "contentModified" BOOLEAN, "confirmModification" BOOLEAN
      )
     WHERE COALESCE(c."contentModified", false) AND NOT COALESCE(c."confirmModification", false)
     LIMIT 1;
    IF FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'modification_not_confirmed', 'title', v_unconfirmed);
    END IF;

    DELETE FROM public.agency_contract_field_mappings WHERE template_version_id = p_version_id;
    DELETE FROM public.contract_clauses WHERE template_version_id = p_version_id;

    INSERT INTO public.agency_contract_field_mappings (
        template_version_id, agency_id, field_key, source_path, mapping_type, required, target_configuration
    )
    SELECT p_version_id, p_agency_id, m."fieldKey", m."sourcePath", m."mappingType",
           COALESCE(m.required, false), COALESCE(m.target, '{}'::JSONB)
      FROM jsonb_to_recordset(p_mappings) AS m(
          "fieldKey" TEXT, "sourcePath" TEXT, "mappingType" TEXT, required BOOLEAN, target JSONB
      );
    GET DIAGNOSTICS v_mapping_count = ROW_COUNT;

    INSERT INTO public.contract_clauses (
        template_version_id, agency_id, title, content, position, is_enabled, origin,
        content_modified, modification_confirmed_by, modification_confirmed_at
    )
    SELECT p_version_id, p_agency_id, c.title, c.content, c.position, COALESCE(c.enabled, true),
           COALESCE(c.origin, 'AGENCY_ADDED'), COALESCE(c."contentModified", false),
           CASE WHEN COALESCE(c."contentModified", false) THEN p_actor_id END,
           CASE WHEN COALESCE(c."contentModified", false) THEN now() END
      FROM jsonb_to_recordset(p_clauses) AS c(
          title TEXT, content TEXT, position INTEGER, enabled BOOLEAN, origin TEXT, "contentModified" BOOLEAN
      );
    GET DIAGNOSTICS v_clause_count = ROW_COUNT;

    UPDATE public.agency_contract_template_versions SET customization_config = p_customization WHERE id = p_version_id;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, p_agency_id, 'CONTRACT_VERSION_CONFIGURED', 'contract_template_version', p_version_id::TEXT,
            jsonb_build_object('templateId', v_version.template_id, 'version', v_version.version_number,
                               'mappings', v_mapping_count, 'clauses', v_clause_count));

    RETURN jsonb_build_object('ok', true, 'mappings', v_mapping_count, 'clauses', v_clause_count);
END;
$$;

REVOKE ALL ON FUNCTION public.contract_version_save_configuration(UUID, UUID, UUID, JSONB, JSONB, JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_version_save_configuration(UUID, UUID, UUID, JSONB, JSONB, JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
