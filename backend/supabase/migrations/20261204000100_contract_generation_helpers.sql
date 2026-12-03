-- ============================================================================
-- ClickDrive : contrats — aides à la génération
-- Migration additive : 20261204000100_contract_generation_helpers.sql
--
--   contract_set_missing_fields()        met à jour la liste des champs obligatoires manquants d'un contrat qui attend
--                                        encore des informations client (statut inchangé, événement seulement si la liste change)
--   contract_reset_stale_generation()    reprend une génération restée bloquée (processus interrompu) : GENERATING → READY_FOR_GENERATION
--                                        après un délai, jamais pendant qu'une génération récente est en cours
--
-- Réservées au serveur (service_role) ; l'acteur est revérifié sur l'agence du contrat.
-- Rollback : DROP FUNCTION IF EXISTS public.contract_set_missing_fields(UUID, UUID, TEXT[]);
--            DROP FUNCTION IF EXISTS public.contract_reset_stale_generation(UUID, INTEGER);
-- ============================================================================

BEGIN;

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
    IF NOT public.user_has_agency_permission(p_actor_id, v_contract.agency_id, 'contracts.generate') THEN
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
        -- Les clés de champs sont des noms techniques de variables : aucune donnée personnelle
        INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, from_status, to_status, metadata)
        VALUES (p_contract_id, v_contract.agency_id, p_actor_id, 'MISSING_FIELDS_UPDATED', v_contract.status, v_contract.status,
                jsonb_build_object('count', COALESCE(array_length(v_fields, 1), 0)));
    END IF;
    RETURN jsonb_build_object('ok', true, 'count', COALESCE(array_length(v_fields, 1), 0));
END;
$$;

CREATE OR REPLACE FUNCTION public.contract_reset_stale_generation(
    p_contract_id UUID,
    p_stale_minutes INTEGER DEFAULT 10
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_contract public.contracts%ROWTYPE;
BEGIN
    IF p_stale_minutes IS NULL OR p_stale_minutes < 1 OR p_stale_minutes > 1440 THEN
        RAISE EXCEPTION 'CONTRACT_STALE_DELAY_INVALID' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_contract FROM public.contracts WHERE id = p_contract_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF v_contract.status <> 'GENERATING' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_generating', 'status', v_contract.status);
    END IF;
    IF v_contract.updated_at > now() - make_interval(mins => p_stale_minutes) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'generation_in_progress');
    END IF;
    RETURN public.contract_transition(p_contract_id, 'READY_FOR_GENERATION', NULL, 'GENERATING', NULL, NULL, NULL, NULL, 'GENERATION_TIMEOUT');
END;
$$;

REVOKE ALL ON FUNCTION public.contract_set_missing_fields(UUID, UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_reset_stale_generation(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_set_missing_fields(UUID, UUID, TEXT[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_reset_stale_generation(UUID, INTEGER) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
