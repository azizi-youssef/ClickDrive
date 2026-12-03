-- ============================================================================
-- ClickDrive : contrats — informations client complémentaires
-- Migration additive : 20261205000100_contract_customer_info.sql
--
--   contract_submit_customer_info()  enregistre les informations demandées pour le contrat d'une réservation, soit par le client
--                                    (lien signé, sans compte), soit par l'agence à sa place (droit contracts.generate)
--   contract_log_event()             journalise un événement de suivi (liste fermée) : demande d'informations envoyée au client
--   contract_set_missing_fields()    redéfinie : un acteur « système » (NULL) peut mettre la liste à jour après une saisie du client
--
-- Principes
--   * seules les informations ABSENTES et utiles au contrat sont collectées ; le serveur n'envoie que les champs demandés ;
--   * pas de doublon : les informations d'identité propres au contrat vont dans contract_customer_details (une ligne par réservation) ;
--     les champs déjà portés par la réservation (CIN, permis, naissance…) ne sont renseignés que s'ils sont VIDES, jamais écrasés ;
--   * la saisie n'est possible que tant que le contrat attend ses informations (PENDING_CUSTOMER_INFO / READY_FOR_GENERATION) :
--     un contrat généré, signé ou annulé ne change plus ;
--   * traçabilité : qui (client ou agence) et quand (provided_by, provided_at) ; événements et audit SANS valeur d'identité.
--
-- Rollback : DROP FUNCTION IF EXISTS public.contract_submit_customer_info(UUID, JSONB, JSONB, TEXT, UUID);
--            DROP FUNCTION IF EXISTS public.contract_log_event(UUID, UUID, TEXT, JSONB);
--            puis réappliquer contract_set_missing_fields() de 20261204000100.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.contract_submit_customer_info(
    p_booking_id UUID,
    p_details JSONB,
    p_booking_fields JSONB,
    p_provided_by TEXT DEFAULT 'CUSTOMER',
    p_actor_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_booking public.bookings%ROWTYPE;
    v_contract public.contracts%ROWTYPE;
    v_details JSONB := COALESCE(p_details, '{}'::JSONB);
    v_fields JSONB := COALESCE(p_booking_fields, '{}'::JSONB);
    v_key TEXT;
    v_details_count INTEGER := 0;
    v_written TEXT[] := '{}';
    v_skipped TEXT[] := '{}';
BEGIN
    IF p_provided_by NOT IN ('CUSTOMER', 'AGENCY') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
    END IF;
    IF jsonb_typeof(v_details) <> 'object' OR jsonb_typeof(v_fields) <> 'object' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
    END IF;
    FOR v_key IN SELECT jsonb_object_keys(v_details) LOOP
        IF v_key NOT IN ('passport_number', 'customer_address', 'license_issue_date', 'license_category') THEN
            RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
        END IF;
    END LOOP;
    FOR v_key IN SELECT jsonb_object_keys(v_fields) LOOP
        IF v_key NOT IN ('cin', 'license_number', 'birth_date', 'license_expiry', 'customer_country') THEN
            RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
        END IF;
    END LOOP;
    IF v_details = '{}'::JSONB AND v_fields = '{}'::JSONB THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
    END IF;

    SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;

    -- Le client n'a pas d'identité d'agence ; l'agence qui saisit à sa place doit détenir contracts.generate sur CETTE réservation
    IF p_provided_by = 'AGENCY' THEN
        IF NOT public.user_has_agency_permission(p_actor_id, v_booking.agency_id, 'contracts.generate') THEN
            RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
        END IF;
    ELSIF p_actor_id IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
    END IF;

    SELECT * INTO v_contract FROM public.contracts WHERE booking_id = p_booking_id AND status <> 'VOIDED' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'no_contract');
    END IF;
    IF v_contract.status NOT IN ('PENDING_CUSTOMER_INFO', 'READY_FOR_GENERATION') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'contract_not_collecting', 'status', v_contract.status);
    END IF;

    IF v_details <> '{}'::JSONB THEN
        INSERT INTO public.contract_customer_details (
            agency_id, booking_id, passport_number, customer_address, license_issue_date, license_category, provided_by
        ) VALUES (
            v_booking.agency_id, p_booking_id,
            v_details ->> 'passport_number', v_details ->> 'customer_address',
            NULLIF(v_details ->> 'license_issue_date', '')::DATE, v_details ->> 'license_category', p_provided_by
        )
        ON CONFLICT (booking_id) DO UPDATE SET
            passport_number = CASE WHEN v_details ? 'passport_number' THEN EXCLUDED.passport_number ELSE contract_customer_details.passport_number END,
            customer_address = CASE WHEN v_details ? 'customer_address' THEN EXCLUDED.customer_address ELSE contract_customer_details.customer_address END,
            license_issue_date = CASE WHEN v_details ? 'license_issue_date' THEN EXCLUDED.license_issue_date ELSE contract_customer_details.license_issue_date END,
            license_category = CASE WHEN v_details ? 'license_category' THEN EXCLUDED.license_category ELSE contract_customer_details.license_category END,
            provided_by = p_provided_by,
            provided_at = now(),
            updated_at = now();
        v_details_count := (SELECT count(*) FROM jsonb_object_keys(v_details))::INTEGER;
    END IF;

    -- Champs portés par la réservation : renseignés seulement s'ils sont vides, jamais écrasés
    IF v_fields ? 'cin' THEN
        IF v_booking.cin IS NULL OR btrim(v_booking.cin) = '' THEN
            UPDATE public.bookings SET cin = v_fields ->> 'cin' WHERE id = p_booking_id;
            v_written := array_append(v_written, 'cin');
        ELSE v_skipped := array_append(v_skipped, 'cin'); END IF;
    END IF;
    IF v_fields ? 'license_number' THEN
        IF v_booking.license_number IS NULL OR btrim(v_booking.license_number) = '' THEN
            UPDATE public.bookings SET license_number = v_fields ->> 'license_number' WHERE id = p_booking_id;
            v_written := array_append(v_written, 'license_number');
        ELSE v_skipped := array_append(v_skipped, 'license_number'); END IF;
    END IF;
    IF v_fields ? 'birth_date' THEN
        IF v_booking.birth_date IS NULL THEN
            UPDATE public.bookings SET birth_date = (v_fields ->> 'birth_date')::DATE WHERE id = p_booking_id;
            v_written := array_append(v_written, 'birth_date');
        ELSE v_skipped := array_append(v_skipped, 'birth_date'); END IF;
    END IF;
    IF v_fields ? 'license_expiry' THEN
        IF v_booking.license_expiry IS NULL THEN
            UPDATE public.bookings SET license_expiry = (v_fields ->> 'license_expiry')::DATE WHERE id = p_booking_id;
            v_written := array_append(v_written, 'license_expiry');
        ELSE v_skipped := array_append(v_skipped, 'license_expiry'); END IF;
    END IF;
    IF v_fields ? 'customer_country' THEN
        IF v_booking.customer_country IS NULL OR btrim(v_booking.customer_country) = '' THEN
            UPDATE public.bookings SET customer_country = v_fields ->> 'customer_country' WHERE id = p_booking_id;
            v_written := array_append(v_written, 'customer_country');
        ELSE v_skipped := array_append(v_skipped, 'customer_country'); END IF;
    END IF;

    -- Journal : qui, combien — jamais une valeur d'identité
    INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, from_status, to_status, metadata)
    VALUES (v_contract.id, v_contract.agency_id, p_actor_id, 'CUSTOMER_INFO_SUBMITTED', v_contract.status, v_contract.status,
            jsonb_build_object('by', p_provided_by, 'details', v_details_count, 'booking', COALESCE(array_length(v_written, 1), 0)));
    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor_id, v_contract.agency_id, 'CONTRACT_CUSTOMER_INFO_SUBMITTED', 'contract', v_contract.id::TEXT,
            jsonb_build_object('by', p_provided_by, 'reference', v_contract.contract_reference));

    RETURN jsonb_build_object('ok', true, 'contractId', v_contract.id, 'agencyId', v_contract.agency_id, 'status', v_contract.status,
                              'skipped', to_jsonb(v_skipped));
END;
$$;

CREATE OR REPLACE FUNCTION public.contract_log_event(
    p_contract_id UUID,
    p_actor_id UUID,
    p_event_type TEXT,
    p_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_contract public.contracts%ROWTYPE;
BEGIN
    IF p_event_type NOT IN ('CUSTOMER_INFO_REQUESTED') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
    END IF;
    IF jsonb_typeof(COALESCE(p_metadata, '{}'::JSONB)) <> 'object' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
    END IF;
    SELECT * INTO v_contract FROM public.contracts WHERE id = p_contract_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    -- Un acteur nommé doit détenir contracts.generate ; NULL = automatisme serveur (approbation de la réservation)
    IF p_actor_id IS NOT NULL AND NOT public.user_has_agency_permission(p_actor_id, v_contract.agency_id, 'contracts.generate') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, from_status, to_status, metadata)
    VALUES (p_contract_id, v_contract.agency_id, p_actor_id, p_event_type, v_contract.status, v_contract.status, COALESCE(p_metadata, '{}'::JSONB));
    RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.contract_set_missing_fields(
    p_contract_id UUID,
    p_actor_id UUID,
    p_fields TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_contract public.contracts%ROWTYPE;
    v_fields TEXT[] := COALESCE(p_fields, '{}');
    v_field TEXT;
BEGIN
    SELECT * INTO v_contract FROM public.contracts WHERE id = p_contract_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    -- NULL : acteur « système » (réévaluation après une saisie du client) ; un acteur nommé doit détenir contracts.generate
    IF p_actor_id IS NOT NULL AND NOT public.user_has_agency_permission(p_actor_id, v_contract.agency_id, 'contracts.generate') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
    END IF;
    IF v_contract.status <> 'PENDING_CUSTOMER_INFO' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'invalid_state', 'status', v_contract.status);
    END IF;
    IF COALESCE(array_length(v_fields, 1), 0) > 100 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'payload_too_large');
    END IF;
    FOREACH v_field IN ARRAY v_fields LOOP
        IF v_field !~ '^[A-Za-z0-9_.-]{1,80}$' THEN
            RETURN jsonb_build_object('ok', false, 'code', 'payload_invalid');
        END IF;
    END LOOP;

    IF v_contract.missing_fields IS DISTINCT FROM v_fields THEN
        UPDATE public.contracts SET missing_fields = v_fields WHERE id = p_contract_id;
        INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, from_status, to_status, metadata)
        VALUES (p_contract_id, v_contract.agency_id, p_actor_id, 'MISSING_FIELDS_UPDATED', v_contract.status, v_contract.status,
                jsonb_build_object('count', COALESCE(array_length(v_fields, 1), 0)));
    END IF;
    RETURN jsonb_build_object('ok', true, 'count', COALESCE(array_length(v_fields, 1), 0));
END;
$$;

REVOKE ALL ON FUNCTION public.contract_submit_customer_info(UUID, JSONB, JSONB, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_log_event(UUID, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_set_missing_fields(UUID, UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_submit_customer_info(UUID, JSONB, JSONB, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_log_event(UUID, UUID, TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_set_missing_fields(UUID, UUID, TEXT[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
