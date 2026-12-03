-- ============================================================================
-- ClickDrive : contrats de location — fonctions transactionnelles
-- Migration additive : 20261202000300_contracts_functions.sql
--
-- Toutes ces fonctions sont réservées au serveur (service_role) : la route BFF authentifie l'utilisateur
-- et lui applique les droits, puis la fonction REVÉRIFIE l'acteur (user_has_agency_permission) sur l'agence
-- DÉRIVÉE de l'enregistrement (réservation, modèle, contrat), jamais d'un paramètre du navigateur.
-- Chaque changement écrit son événement (contract_events) ou son audit (audit_logs) dans la même transaction.
--
--   contract_template_version_finalize()  fige une version de modèle (irréversible)
--   contract_template_set_active()        active un modèle (un seul actif par agence, type de véhicule, langue)
--   contract_template_deactivate()        désactive un modèle
--   resolve_contract_template()           règle de sélection explicite, jamais arbitraire
--   contract_create_for_booking()         création idempotente d'un contrat pour une réservation
--   contract_transition()                 machine à états du contrat
--
-- Statuts (distincts de ceux de la réservation) :
--   PENDING_CUSTOMER_INFO → READY_FOR_GENERATION → GENERATING → GENERATED → UNDER_REVIEW
--   → READY_FOR_SIGNATURE → SIGNED → ARCHIVED ;  VOIDED depuis tout état avant GENERATING ou après GENERATED
--
-- Rollback : DROP FUNCTION IF EXISTS pour chacune des fonctions ci-dessus.
-- ============================================================================

BEGIN;

-- ------------------------------------------------------------------------
-- 1. Finalisation d'une version de modèle
-- ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contract_template_version_finalize(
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
BEGIN
    SELECT * INTO v_version FROM public.agency_contract_template_versions WHERE id = p_version_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF NOT public.user_has_agency_permission(p_actor_id, v_version.agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF v_version.finalized_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'already_finalized');
    END IF;

    UPDATE public.agency_contract_template_versions
       SET finalized_at = now(), finalized_by = p_actor_id
     WHERE id = p_version_id;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, v_version.agency_id, 'CONTRACT_TEMPLATE_VERSION_FINALIZED', 'contract_template_version',
            p_version_id::TEXT,
            jsonb_build_object('templateId', v_version.template_id, 'version', v_version.version_number,
                               'fileSha256', v_version.original_file_sha256));

    RETURN jsonb_build_object('ok', true, 'versionNumber', v_version.version_number);
END;
$$;

-- ------------------------------------------------------------------------
-- 2. Activation / désactivation
-- ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contract_template_set_active(
    p_template_id UUID,
    p_version_id UUID,
    p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_template public.agency_contract_templates%ROWTYPE;
    v_replaced UUID;
BEGIN
    SELECT * INTO v_template FROM public.agency_contract_templates WHERE id = p_template_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF NOT public.user_has_agency_permission(p_actor_id, v_template.agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF v_template.status = 'ARCHIVED' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'template_archived');
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.agency_contract_template_versions v
         WHERE v.id = p_version_id AND v.template_id = p_template_id AND v.finalized_at IS NOT NULL
    ) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'version_not_finalized');
    END IF;

    -- Un seul modèle actif par agence, type de véhicule et langue : l'ancien est désactivé dans la même transaction
    SELECT id INTO v_replaced
      FROM public.agency_contract_templates
     WHERE agency_id = v_template.agency_id AND vehicle_type = v_template.vehicle_type
       AND language = v_template.language AND status = 'ACTIVE' AND id <> p_template_id
     FOR UPDATE;
    IF v_replaced IS NOT NULL THEN
        UPDATE public.agency_contract_templates SET status = 'INACTIVE' WHERE id = v_replaced;
    END IF;

    UPDATE public.agency_contract_templates
       SET status = 'ACTIVE', active_version_id = p_version_id
     WHERE id = p_template_id;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, v_template.agency_id, 'CONTRACT_TEMPLATE_ACTIVATED', 'contract_template', p_template_id::TEXT,
            jsonb_build_object('versionId', p_version_id, 'replacedTemplateId', v_replaced));

    RETURN jsonb_build_object('ok', true, 'replacedTemplateId', v_replaced);
END;
$$;

CREATE OR REPLACE FUNCTION public.contract_template_deactivate(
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
    SELECT * INTO v_template FROM public.agency_contract_templates WHERE id = p_template_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF NOT public.user_has_agency_permission(p_actor_id, v_template.agency_id, 'contracts.manage') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF v_template.status <> 'ACTIVE' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_active');
    END IF;

    UPDATE public.agency_contract_templates SET status = 'INACTIVE' WHERE id = p_template_id;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, v_template.agency_id, 'CONTRACT_TEMPLATE_DEACTIVATED', 'contract_template', p_template_id::TEXT, '{}'::jsonb);

    RETURN jsonb_build_object('ok', true);
END;
$$;

-- ------------------------------------------------------------------------
-- 3. Règle de sélection du modèle
-- ------------------------------------------------------------------------
-- 1) le modèle ACTIF de la langue demandée ; 2) à défaut, l'unique modèle actif du type de véhicule (quelle que soit sa
-- langue) ; 3) plusieurs candidats dans d'autres langues : AMBIGUOUS, l'agence doit choisir ; aucun : NONE.
CREATE OR REPLACE FUNCTION public.resolve_contract_template(
    p_agency_id UUID,
    p_vehicle_type TEXT,
    p_language TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_template public.agency_contract_templates%ROWTYPE;
    v_count INTEGER;
BEGIN
    SELECT * INTO v_template
      FROM public.agency_contract_templates
     WHERE agency_id = p_agency_id AND vehicle_type = p_vehicle_type AND language = p_language AND status = 'ACTIVE';
    IF FOUND THEN
        RETURN jsonb_build_object('ok', true, 'match', 'EXACT', 'templateId', v_template.id, 'versionId', v_template.active_version_id);
    END IF;

    SELECT count(*) INTO v_count
      FROM public.agency_contract_templates
     WHERE agency_id = p_agency_id AND vehicle_type = p_vehicle_type AND status = 'ACTIVE';
    IF v_count = 1 THEN
        SELECT * INTO v_template
          FROM public.agency_contract_templates
         WHERE agency_id = p_agency_id AND vehicle_type = p_vehicle_type AND status = 'ACTIVE';
        RETURN jsonb_build_object('ok', true, 'match', 'ONLY_ACTIVE', 'templateId', v_template.id, 'versionId', v_template.active_version_id);
    END IF;
    IF v_count > 1 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'ambiguous_template');
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'no_template');
END;
$$;

-- ------------------------------------------------------------------------
-- 4. Création idempotente d'un contrat pour une réservation
-- ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contract_create_for_booking(
    p_booking_id UUID,
    p_actor_id UUID,
    p_idempotency_key TEXT DEFAULT NULL,
    p_language TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_booking RECORD;
    v_language TEXT;
    v_resolved JSONB;
    v_version public.agency_contract_template_versions%ROWTYPE;
    v_existing public.contracts%ROWTYPE;
    v_contract_id UUID;
    v_reference TEXT;
    v_attempt INTEGER := 0;
BEGIN
    SELECT b.id, b.agency_id, b.status, b.customer_locale, v.vehicle_type
      INTO v_booking
      FROM public.bookings b
      JOIN public.vehicles v ON v.id = b.vehicle_id
     WHERE b.id = p_booking_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;

    -- L'agence vient de la réservation : l'acteur doit y être membre actif avec le droit de génération
    IF NOT public.user_has_agency_permission(p_actor_id, v_booking.agency_id, 'contracts.generate') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;

    -- Rejeu : le contrat vivant existant est renvoyé tel quel (aucun doublon)
    SELECT * INTO v_existing FROM public.contracts WHERE booking_id = p_booking_id AND status <> 'VOIDED';
    IF FOUND THEN
        RETURN jsonb_build_object('ok', true, 'created', false, 'contractId', v_existing.id, 'status', v_existing.status,
                                  'reference', v_existing.contract_reference);
    END IF;

    IF v_booking.status NOT IN ('APPROVED', 'CONFIRMED', 'READY_FOR_PICKUP', 'ACTIVE') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'booking_not_eligible', 'status', v_booking.status);
    END IF;

    v_language := COALESCE(p_language, v_booking.customer_locale, 'fr');
    v_resolved := public.resolve_contract_template(v_booking.agency_id, v_booking.vehicle_type, v_language);
    IF NOT (v_resolved ->> 'ok')::BOOLEAN THEN
        RETURN v_resolved;
    END IF;

    SELECT * INTO v_version FROM public.agency_contract_template_versions WHERE id = (v_resolved ->> 'versionId')::UUID;

    LOOP
        v_attempt := v_attempt + 1;
        v_reference := 'CTR-' || to_char(now(), 'YYYYMMDD') || '-'
                       || upper(substr(md5(random()::TEXT || clock_timestamp()::TEXT || p_booking_id::TEXT), 1, 6));
        BEGIN
            INSERT INTO public.contracts (
                agency_id, booking_id, template_id, template_version_id, contract_reference, status,
                idempotency_key, mapping_config_snapshot, customization_config_snapshot, created_by
            ) VALUES (
                v_booking.agency_id, p_booking_id, v_version.template_id, v_version.id, v_reference, 'PENDING_CUSTOMER_INFO',
                p_idempotency_key, v_version.mapping_config, v_version.customization_config, p_actor_id
            )
            RETURNING id INTO v_contract_id;
            EXIT;
        EXCEPTION WHEN unique_violation THEN
            -- Création concurrente de la même réservation : renvoyer le contrat gagnant ; sinon nouvelle référence
            SELECT * INTO v_existing FROM public.contracts WHERE booking_id = p_booking_id AND status <> 'VOIDED';
            IF FOUND THEN
                RETURN jsonb_build_object('ok', true, 'created', false, 'contractId', v_existing.id, 'status', v_existing.status,
                                          'reference', v_existing.contract_reference);
            END IF;
            IF v_attempt >= 5 THEN
                RAISE;
            END IF;
        END;
    END LOOP;

    INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, from_status, to_status, metadata)
    VALUES (v_contract_id, v_booking.agency_id, p_actor_id, 'CONTRACT_CREATED', NULL, 'PENDING_CUSTOMER_INFO',
            jsonb_build_object('templateId', v_version.template_id, 'versionId', v_version.id,
                               'versionNumber', v_version.version_number, 'match', v_resolved ->> 'match'));

    RETURN jsonb_build_object('ok', true, 'created', true, 'contractId', v_contract_id, 'status', 'PENDING_CUSTOMER_INFO',
                              'reference', v_reference, 'match', v_resolved ->> 'match');
END;
$$;

-- ------------------------------------------------------------------------
-- 5. Machine à états du contrat
-- ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contract_transition(
    p_contract_id UUID,
    p_to_status TEXT,
    p_actor_id UUID,
    p_expected_status TEXT,
    p_file_path TEXT DEFAULT NULL,
    p_file_sha256 TEXT DEFAULT NULL,
    p_file_size INTEGER DEFAULT NULL,
    p_reason TEXT DEFAULT NULL,
    p_error_code TEXT DEFAULT NULL,
    p_snapshot JSONB DEFAULT NULL,
    p_missing_fields TEXT[] DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_c public.contracts%ROWTYPE;
    v_allowed TEXT[];
    v_permission TEXT;
    v_system BOOLEAN;
    v_prefix TEXT;
    v_reason TEXT := NULLIF(btrim(coalesce(p_reason, '')), '');
    v_event TEXT;
    v_meta JSONB;
BEGIN
    SELECT * INTO v_c FROM public.contracts WHERE id = p_contract_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF p_expected_status IS DISTINCT FROM v_c.status THEN
        RETURN jsonb_build_object('ok', false, 'code', 'transition_conflict', 'status', v_c.status);
    END IF;

    v_allowed := CASE v_c.status
        WHEN 'PENDING_CUSTOMER_INFO' THEN ARRAY['READY_FOR_GENERATION', 'VOIDED']
        WHEN 'READY_FOR_GENERATION' THEN ARRAY['GENERATING', 'PENDING_CUSTOMER_INFO', 'VOIDED']
        WHEN 'GENERATING' THEN ARRAY['GENERATED', 'READY_FOR_GENERATION']
        WHEN 'GENERATED' THEN ARRAY['UNDER_REVIEW', 'READY_FOR_GENERATION', 'VOIDED']
        WHEN 'UNDER_REVIEW' THEN ARRAY['READY_FOR_SIGNATURE', 'READY_FOR_GENERATION', 'VOIDED']
        WHEN 'READY_FOR_SIGNATURE' THEN ARRAY['SIGNED', 'READY_FOR_GENERATION', 'VOIDED']
        WHEN 'SIGNED' THEN ARRAY['ARCHIVED', 'VOIDED']
        ELSE ARRAY[]::TEXT[]
    END;
    IF NOT (p_to_status = ANY (v_allowed)) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'invalid_transition', 'from', v_c.status, 'to', p_to_status);
    END IF;

    -- Droit requis selon la destination ; un acteur « système » (NULL) n'a droit qu'aux reprises automatiques
    v_permission := CASE p_to_status
        WHEN 'SIGNED' THEN 'contracts.sign'
        WHEN 'ARCHIVED' THEN 'contracts.archive'
        WHEN 'VOIDED' THEN 'contracts.archive'
        ELSE 'contracts.generate'
    END;
    v_system := p_actor_id IS NULL;
    IF v_system THEN
        IF NOT ((v_c.status = 'PENDING_CUSTOMER_INFO' AND p_to_status = 'READY_FOR_GENERATION')
             OR (v_c.status = 'READY_FOR_GENERATION' AND p_to_status = 'PENDING_CUSTOMER_INFO')
             OR (v_c.status = 'GENERATING' AND p_to_status = 'READY_FOR_GENERATION')) THEN
            RETURN jsonb_build_object('ok', false, 'code', 'actor_required');
        END IF;
    ELSIF NOT public.user_has_agency_permission(p_actor_id, v_c.agency_id, v_permission) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;

    v_meta := COALESCE(p_metadata, '{}'::JSONB);
    IF jsonb_typeof(v_meta) <> 'object' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'metadata_invalid');
    END IF;

    IF p_to_status = 'PENDING_CUSTOMER_INFO' THEN
        UPDATE public.contracts SET status = p_to_status, missing_fields = COALESCE(p_missing_fields, missing_fields)
         WHERE id = p_contract_id;
        v_event := 'CUSTOMER_INFO_REQUIRED';

    ELSIF p_to_status = 'READY_FOR_GENERATION' THEN
        IF v_c.status = 'PENDING_CUSTOMER_INFO' AND COALESCE(array_length(p_missing_fields, 1), 0) > 0 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'missing_fields_remaining');
        END IF;
        -- Échec de génération (GENERATING) : code d'erreur court conservé, aucun message interne
        UPDATE public.contracts
           SET status = p_to_status,
               missing_fields = '{}',
               last_error_code = CASE WHEN v_c.status = 'GENERATING' THEN p_error_code ELSE last_error_code END
         WHERE id = p_contract_id;
        v_event := CASE v_c.status
            WHEN 'PENDING_CUSTOMER_INFO' THEN 'CUSTOMER_INFO_COMPLETE'
            WHEN 'GENERATING' THEN 'GENERATION_FAILED'
            ELSE 'REGENERATION_REQUESTED'
        END;
        IF v_c.status IN ('GENERATED', 'UNDER_REVIEW', 'READY_FOR_SIGNATURE') THEN
            v_meta := v_meta || jsonb_build_object('previousFileSha256', v_c.generated_file_sha256);
        END IF;
        IF p_error_code IS NOT NULL THEN
            v_meta := v_meta || jsonb_build_object('errorCode', p_error_code);
        END IF;

    ELSIF p_to_status = 'GENERATING' THEN
        IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' OR p_snapshot = '{}'::JSONB THEN
            RETURN jsonb_build_object('ok', false, 'code', 'snapshot_required');
        END IF;
        UPDATE public.contracts
           SET status = p_to_status, contract_data_snapshot = p_snapshot, generation_count = generation_count + 1,
               last_error_code = NULL
         WHERE id = p_contract_id;
        v_event := 'GENERATION_STARTED';
        v_meta := v_meta || jsonb_build_object('generation', v_c.generation_count + 1);

    ELSIF p_to_status = 'GENERATED' THEN
        v_prefix := 'generated/' || v_c.agency_id || '/' || v_c.booking_id || '/' || v_c.id || '/';
        IF p_file_path IS NULL OR left(p_file_path, length(v_prefix)) <> v_prefix
           OR p_file_sha256 IS NULL OR p_file_sha256 !~ '^[0-9a-f]{64}$' THEN
            RETURN jsonb_build_object('ok', false, 'code', 'file_invalid');
        END IF;
        UPDATE public.contracts
           SET status = p_to_status, generated_file_path = p_file_path, generated_file_sha256 = p_file_sha256,
               generated_file_size = p_file_size, generated_at = now(), generated_by = p_actor_id, last_error_code = NULL
         WHERE id = p_contract_id;
        v_event := 'CONTRACT_GENERATED';
        v_meta := v_meta || jsonb_build_object('fileSha256', p_file_sha256, 'fileSize', p_file_size);

    ELSIF p_to_status IN ('UNDER_REVIEW', 'READY_FOR_SIGNATURE') THEN
        UPDATE public.contracts SET status = p_to_status WHERE id = p_contract_id;
        v_event := CASE p_to_status WHEN 'UNDER_REVIEW' THEN 'REVIEW_STARTED' ELSE 'MARKED_READY_FOR_SIGNATURE' END;

    ELSIF p_to_status = 'SIGNED' THEN
        v_prefix := 'signed/' || v_c.agency_id || '/' || v_c.booking_id || '/' || v_c.id || '/';
        IF p_file_path IS NULL OR left(p_file_path, length(v_prefix)) <> v_prefix
           OR p_file_sha256 IS NULL OR p_file_sha256 !~ '^[0-9a-f]{64}$' THEN
            RETURN jsonb_build_object('ok', false, 'code', 'file_invalid');
        END IF;
        UPDATE public.contracts
           SET status = p_to_status, signed_file_path = p_file_path, signed_file_sha256 = p_file_sha256,
               signed_at = now(), signed_by = p_actor_id
         WHERE id = p_contract_id;
        v_event := 'CONTRACT_SIGNED';
        v_meta := v_meta || jsonb_build_object('fileSha256', p_file_sha256);

    ELSIF p_to_status = 'ARCHIVED' THEN
        UPDATE public.contracts SET status = p_to_status, archived_at = now() WHERE id = p_contract_id;
        v_event := 'CONTRACT_ARCHIVED';

    ELSE -- VOIDED
        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'reason_required');
        END IF;
        UPDATE public.contracts
           SET status = p_to_status, voided_at = now(), voided_by = p_actor_id, void_reason = v_reason
         WHERE id = p_contract_id;
        v_event := 'CONTRACT_VOIDED';
        v_meta := v_meta || jsonb_build_object('reason', v_reason);
    END IF;

    INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, from_status, to_status, metadata)
    VALUES (p_contract_id, v_c.agency_id, p_actor_id, v_event, v_c.status, p_to_status, v_meta);

    -- Décisions juridiques : aussi inscrites au journal d'audit de la plateforme
    IF p_to_status IN ('SIGNED', 'ARCHIVED', 'VOIDED') THEN
        INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
        VALUES (p_actor_id, v_c.agency_id, 'CONTRACT_' || p_to_status, 'contract', p_contract_id::TEXT,
                jsonb_build_object('reference', v_c.contract_reference, 'from', v_c.status));
    END IF;

    RETURN jsonb_build_object('ok', true, 'status', p_to_status);
END;
$$;

-- ------------------------------------------------------------------------
-- 6. Privilèges : serveur uniquement
-- ------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.contract_template_version_finalize(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_template_set_active(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_template_deactivate(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_contract_template(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_create_for_booking(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_transition(UUID, TEXT, UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, JSONB, TEXT[], JSONB)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.contract_template_version_finalize(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_template_set_active(UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_template_deactivate(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_contract_template(UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_create_for_booking(UUID, UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_transition(UUID, TEXT, UUID, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, JSONB, TEXT[], JSONB)
    TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
