-- ClickDrive : quotas de véhicules INDÉPENDANTS pour les voitures et pour les motos.
--
-- Avant : max_vehicles plafonnait la flotte totale (voitures + motos). Une agence Starter avec 15 voitures ne
-- pouvait plus ajouter aucune moto.
-- Maintenant : la capacité d'une formule vaut pour CHAQUE type. Starter (15) = 15 voitures ET 15 motos.
--   - enforce_vehicle_capacity() ne compte que le type du véhicule ajouté (contrôle aussi le changement de type) ;
--   - le palier déduit (sans abonnement valide) se lit sur le type le plus nombreux ;
--   - une formule demandée ou modifiée ne doit pas être dépassée par le type le plus nombreux de l'agence
--     (admin_manage_subscription, admin_decide_plan_change, admin_set_plan_capacity) ;
--   - custom_vehicle_limit s'applique aussi à chaque type.
-- Aucune donnée n'est modifiée : les formules gardent leurs valeurs ; seule leur interprétation change.
--
-- Retour arrière : recréer ces quatre fonctions depuis 20261212000100 et 20261201000100.

BEGIN;

-- 1. Contrôle à l'ajout ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_vehicle_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count INTEGER;       -- véhicules actifs du MÊME type que celui ajouté
    v_tier_count INTEGER;  -- flotte du type le plus nombreux : sert au palier déduit
    v_max INTEGER;
    v_custom INTEGER;
    v_sub_status TEXT;
    v_tier_active BOOLEAN;
BEGIN
    -- Un véhicule archivé n'occupe pas de place
    IF NEW.archived_at IS NOT NULL THEN
        RETURN NEW;
    END IF;
    -- Mise à jour : contrôle seulement si le véhicule change d'agence, change de type ou est désarchivé
    IF TG_OP = 'UPDATE'
       AND NEW.agency_id IS NOT DISTINCT FROM OLD.agency_id
       AND NEW.vehicle_type IS NOT DISTINCT FROM OLD.vehicle_type
       AND NOT (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL) THEN
        RETURN NEW;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('vehicle_capacity:' || NEW.agency_id::TEXT, 0));

    -- Voitures et motos ont chacune leur quota : v_count ne compte que le type du véhicule ajouté
    SELECT count(*)::INTEGER INTO v_count
      FROM public.vehicles
     WHERE agency_id = NEW.agency_id
       AND archived_at IS NULL
       AND id IS DISTINCT FROM NEW.id
       AND vehicle_type = NEW.vehicle_type;

    SELECT coalesce(max(c), 0)::INTEGER INTO v_tier_count
      FROM (SELECT count(*) AS c FROM public.vehicles
             WHERE agency_id = NEW.agency_id AND archived_at IS NULL AND id IS DISTINCT FROM NEW.id
             GROUP BY vehicle_type) per_type;

    SELECT p.max_vehicles, s.custom_vehicle_limit, s.status INTO v_max, v_custom, v_sub_status
      FROM public.agency_subscriptions s
      JOIN public.subscription_plans p ON p.id = s.plan_id
     WHERE s.agency_id = NEW.agency_id;

    IF FOUND AND v_sub_status IN ('ACTIVE', 'TRIAL', 'PAST_DUE') THEN
        v_max := coalesce(v_custom, v_max);
    ELSE
        -- Sans abonnement valide : palier déduit de la flotte = plus petite formule dont la capacité la couvre
        -- (NULL = illimitée, en dernier) ; au-delà de toutes les formules, la plus grande (plafond atteint).
        -- Si la formule du palier est désactivée : refus (fail-closed), comme avant.
        SELECT p.max_vehicles, p.is_active INTO v_max, v_tier_active
          FROM public.subscription_plans p
         WHERE p.max_vehicles IS NULL OR p.max_vehicles >= v_tier_count
         ORDER BY p.max_vehicles ASC NULLS LAST
         LIMIT 1;
        IF NOT FOUND THEN
            SELECT p.max_vehicles, p.is_active INTO v_max, v_tier_active
              FROM public.subscription_plans p
             ORDER BY p.max_vehicles DESC NULLS FIRST
             LIMIT 1;
        END IF;
        IF NOT FOUND OR NOT v_tier_active THEN
            RAISE EXCEPTION 'VEHICLE_CAPACITY_UNVERIFIABLE'
                USING ERRCODE = 'P0001',
                      HINT = 'Aucune formule active ne couvre cette agence.';
        END IF;
    END IF;

    IF v_max IS NOT NULL AND v_count >= v_max THEN
        RAISE EXCEPTION 'VEHICLE_CAPACITY_REACHED'
            USING ERRCODE = 'P0001',
                  DETAIL = format('%s/%s %s', v_count, v_max, CASE WHEN NEW.vehicle_type = 'MOTORCYCLE' THEN 'motos' ELSE 'voitures' END);
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_vehicle_capacity() FROM PUBLIC, anon, authenticated;

-- Le contrôle doit aussi se déclencher quand un véhicule change de type
DROP TRIGGER IF EXISTS trg_enforce_vehicle_capacity ON public.vehicles;
CREATE TRIGGER trg_enforce_vehicle_capacity
    BEFORE INSERT OR UPDATE OF agency_id, archived_at, vehicle_type ON public.vehicles
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_vehicle_capacity();

-- 2. Modification de la capacité d'une formule ------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_plan_capacity(
    p_plan_slug TEXT,
    p_max_vehicles INTEGER,
    p_admin_id UUID,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_reason TEXT := NULLIF(btrim(coalesce(p_reason, '')), '');
    v_plan public.subscription_plans%ROWTYPE;
    v_prev public.subscription_plans%ROWTYPE;
    v_next public.subscription_plans%ROWTYPE;
    v_has_prev BOOLEAN;
    v_has_next BOOLEAN;
    v_over INTEGER;
    v_biggest INTEGER;
    v_agencies INTEGER;
BEGIN
    IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'reason_required');
    END IF;
    IF p_max_vehicles IS NULL OR p_max_vehicles < 1 OR p_max_vehicles > 10000 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'capacity_invalid');
    END IF;

    SELECT * INTO v_plan FROM public.subscription_plans WHERE slug = p_plan_slug FOR UPDATE;
    IF NOT FOUND OR NOT v_plan.is_active THEN
        RETURN jsonb_build_object('ok', false, 'code', 'plan_unavailable');
    END IF;
    IF v_plan.max_vehicles IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'plan_unlimited');
    END IF;

    SELECT * INTO v_prev FROM public.subscription_plans
     WHERE is_active AND sort_order < v_plan.sort_order ORDER BY sort_order DESC LIMIT 1 FOR UPDATE;
    v_has_prev := FOUND;
    SELECT * INTO v_next FROM public.subscription_plans
     WHERE is_active AND sort_order > v_plan.sort_order ORDER BY sort_order ASC LIMIT 1 FOR UPDATE;
    v_has_next := FOUND;

    -- L'ordre des formules est conservé : pas de trou, pas de chevauchement
    IF v_has_prev AND v_prev.max_vehicles IS NOT NULL AND p_max_vehicles <= v_prev.max_vehicles THEN
        RETURN jsonb_build_object('ok', false, 'code', 'below_previous_plan', 'bound', v_prev.max_vehicles, 'plan', v_prev.name);
    END IF;
    IF v_has_next AND v_next.max_vehicles IS NOT NULL AND p_max_vehicles >= v_next.max_vehicles THEN
        RETURN jsonb_build_object('ok', false, 'code', 'above_next_plan', 'bound', v_next.max_vehicles, 'plan', v_next.name);
    END IF;

    IF p_max_vehicles = v_plan.max_vehicles THEN
        RETURN jsonb_build_object('ok', true, 'changed', false, 'slug', v_plan.slug, 'maxVehicles', v_plan.max_vehicles);
    END IF;

    -- Aucune agence abonnée (sans limite sur mesure) ne doit dépasser la nouvelle capacité, type par type (voitures, motos)
    WITH fleets AS (
        SELECT s.agency_id,
               (SELECT coalesce(max(c), 0) FROM (SELECT count(*) AS c FROM public.vehicles v WHERE v.agency_id = s.agency_id AND v.archived_at IS NULL GROUP BY v.vehicle_type) per_type)::INTEGER AS n
          FROM public.agency_subscriptions s
         WHERE s.plan_id = v_plan.id
           AND s.status IN ('ACTIVE', 'TRIAL', 'PAST_DUE')
           AND s.custom_vehicle_limit IS NULL
    )
    SELECT count(*) FILTER (WHERE n > p_max_vehicles)::INTEGER, max(n)::INTEGER, count(*)::INTEGER
      INTO v_over, v_biggest, v_agencies
      FROM fleets;
    IF coalesce(v_over, 0) > 0 THEN
        RETURN jsonb_build_object('ok', false, 'code', 'agencies_exceed', 'agencies', v_over, 'vehicles', v_biggest);
    END IF;

    UPDATE public.subscription_plans SET max_vehicles = p_max_vehicles, updated_at = now() WHERE id = v_plan.id;
    IF v_has_next THEN
        UPDATE public.subscription_plans SET min_vehicles = p_max_vehicles + 1, updated_at = now() WHERE id = v_next.id;
    END IF;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (
        p_admin_id, NULL, 'SUBSCRIPTION_PLAN_CAPACITY_UPDATED', 'subscription_plan', v_plan.id::TEXT,
        jsonb_build_object(
            'slug', v_plan.slug,
            'before', jsonb_build_object('maxVehicles', v_plan.max_vehicles, 'nextMinVehicles', CASE WHEN v_has_next THEN v_next.min_vehicles END),
            'after', jsonb_build_object('maxVehicles', p_max_vehicles, 'nextMinVehicles', CASE WHEN v_has_next THEN p_max_vehicles + 1 END),
            'subscribedAgencies', coalesce(v_agencies, 0),
            'reason', v_reason
        )
    );

    RETURN jsonb_build_object('ok', true, 'changed', true, 'slug', v_plan.slug, 'maxVehicles', p_max_vehicles, 'agencies', coalesce(v_agencies, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_plan_capacity(TEXT, INTEGER, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_plan_capacity(TEXT, INTEGER, UUID, TEXT) TO service_role;

-- 3. Changement de formule par l'administration ------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_manage_subscription(
    p_agency_id UUID,
    p_action TEXT,
    p_admin_id UUID,
    p_reason TEXT DEFAULT NULL,
    p_plan_slug TEXT DEFAULT NULL,
    p_months INTEGER DEFAULT 1,
    p_amount NUMERIC DEFAULT NULL,
    p_payment_reference TEXT DEFAULT NULL,
    p_days INTEGER DEFAULT NULL,
    p_limit INTEGER DEFAULT NULL,
    p_auto_renew BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_agency public.agencies%ROWTYPE;
    v_sub public.agency_subscriptions%ROWTYPE;
    v_has_sub BOOLEAN;
    v_plan public.subscription_plans%ROWTYPE;
    v_current_plan public.subscription_plans%ROWTYPE;
    v_count INTEGER;
    v_reason TEXT := NULLIF(btrim(coalesce(p_reason, '')), '');
    v_reference TEXT := NULLIF(btrim(coalesce(p_payment_reference, '')), '');
    v_today DATE := CURRENT_DATE;
    v_base DATE;
    v_end DATE;
    v_start DATE;
    v_amount NUMERIC(10, 2);
    v_before JSONB;
    v_after JSONB;
BEGIN
    IF p_action NOT IN ('change_plan', 'record_payment', 'start_trial', 'set_custom_limit', 'cancel', 'set_auto_renew') THEN
        RAISE EXCEPTION 'SUBSCRIPTION_ACTION_INVALID' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_agency FROM public.agencies WHERE id = p_agency_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;

    -- Même verrou que enforce_vehicle_capacity() : aucun ajout de véhicule pendant le contrôle
    PERFORM pg_advisory_xact_lock(hashtextextended('vehicle_capacity:' || p_agency_id::TEXT, 0));

    -- Quota indépendant par type : la flotte à comparer est celle du type le plus nombreux
    SELECT coalesce(max(c), 0)::INTEGER INTO v_count
      FROM (SELECT count(*) AS c FROM public.vehicles
             WHERE agency_id = p_agency_id AND archived_at IS NULL GROUP BY vehicle_type) per_type;

    SELECT * INTO v_sub FROM public.agency_subscriptions WHERE agency_id = p_agency_id FOR UPDATE;
    v_has_sub := FOUND;
    IF v_has_sub THEN
        SELECT * INTO v_current_plan FROM public.subscription_plans WHERE id = v_sub.plan_id;
        v_before := jsonb_build_object(
            'plan', v_current_plan.slug, 'status', v_sub.status, 'cycleEnd', v_sub.billing_cycle_end,
            'autoRenew', v_sub.auto_renew, 'customLimit', v_sub.custom_vehicle_limit
        );
    ELSE
        v_before := '{}'::JSONB;
    END IF;

    IF p_action = 'change_plan' OR p_action = 'start_trial' THEN
        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'reason_required');
        END IF;
        IF p_plan_slug IS NOT NULL THEN
            SELECT * INTO v_plan FROM public.subscription_plans WHERE slug = p_plan_slug AND is_active;
        ELSIF v_has_sub AND p_action = 'start_trial' THEN
            v_plan := v_current_plan;
        END IF;
        IF v_plan.id IS NULL THEN
            RETURN jsonb_build_object('ok', false, 'code', 'plan_unavailable');
        END IF;
        IF v_plan.max_vehicles IS NOT NULL AND v_count > v_plan.max_vehicles THEN
            RETURN jsonb_build_object('ok', false, 'code', 'fleet_exceeds_plan',
                                      'vehicles', v_count, 'max_vehicles', v_plan.max_vehicles);
        END IF;
    END IF;

    IF p_action = 'change_plan' THEN
        v_amount := COALESCE(p_amount, 0);
        IF v_amount < 0 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'amount_invalid');
        END IF;
        IF v_amount > 0 AND v_reference IS NULL THEN
            RETURN jsonb_build_object('ok', false, 'code', 'payment_reference_required');
        END IF;
        v_start := v_today;
        v_end := (v_today + INTERVAL '1 month')::DATE;

        INSERT INTO public.agency_subscriptions (
            agency_id, plan_id, status, price_paid, billing_cycle_start, billing_cycle_end,
            auto_renew, custom_vehicle_limit, updated_at
        ) VALUES (p_agency_id, v_plan.id, 'ACTIVE', v_plan.price_monthly, v_start, v_end, true, NULL, now())
        ON CONFLICT (agency_id) DO UPDATE
           SET plan_id = EXCLUDED.plan_id, status = 'ACTIVE', price_paid = EXCLUDED.price_paid,
               billing_cycle_start = EXCLUDED.billing_cycle_start, billing_cycle_end = EXCLUDED.billing_cycle_end,
               auto_renew = true, custom_vehicle_limit = NULL, updated_at = now();

        INSERT INTO public.subscription_payments (
            agency_id, agency_name, plan_id, plan_name, kind, amount, period_start, period_end,
            payment_reference, recorded_by, note
        ) VALUES (
            p_agency_id, v_agency.name, v_plan.id, v_plan.name,
            CASE WHEN v_amount > 0 THEN 'PLAN_CHANGE' ELSE 'ADJUSTMENT' END,
            v_amount, v_start, v_end, v_reference, p_admin_id, v_reason
        );

    ELSIF p_action = 'record_payment' THEN
        IF NOT v_has_sub THEN
            RETURN jsonb_build_object('ok', false, 'code', 'no_subscription');
        END IF;
        IF v_reference IS NULL THEN
            RETURN jsonb_build_object('ok', false, 'code', 'payment_reference_required');
        END IF;
        IF p_months IS NULL OR p_months < 1 OR p_months > 12 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'months_invalid');
        END IF;
        v_amount := COALESCE(p_amount, v_current_plan.price_monthly * p_months);
        IF v_amount <= 0 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'amount_invalid');
        END IF;
        -- La période payée prolonge l'échéance actuelle ; un abonnement en retard repart d'aujourd'hui
        v_base := GREATEST(v_sub.billing_cycle_end, v_today);
        v_end := (v_base + (p_months::TEXT || ' month')::INTERVAL)::DATE;
        v_start := CASE WHEN v_sub.billing_cycle_end < v_today THEN v_today ELSE v_sub.billing_cycle_start END;

        UPDATE public.agency_subscriptions
           SET status = 'ACTIVE',
               billing_cycle_start = v_start,
               billing_cycle_end = v_end,
               price_paid = v_current_plan.price_monthly,
               auto_renew = COALESCE(p_auto_renew, true),
               updated_at = now()
         WHERE agency_id = p_agency_id;

        INSERT INTO public.subscription_payments (
            agency_id, agency_name, plan_id, plan_name, kind, amount, period_start, period_end,
            payment_reference, recorded_by, note
        ) VALUES (
            p_agency_id, v_agency.name, v_current_plan.id, v_current_plan.name, 'RENEWAL',
            v_amount, v_base, v_end, v_reference, p_admin_id, v_reason
        );

    ELSIF p_action = 'start_trial' THEN
        IF p_days IS NULL OR p_days < 1 OR p_days > 90 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'days_invalid');
        END IF;
        v_end := v_today + p_days;
        INSERT INTO public.agency_subscriptions (
            agency_id, plan_id, status, price_paid, billing_cycle_start, billing_cycle_end,
            auto_renew, custom_vehicle_limit, updated_at
        ) VALUES (p_agency_id, v_plan.id, 'TRIAL', 0, v_today, v_end, true, NULL, now())
        ON CONFLICT (agency_id) DO UPDATE
           SET plan_id = EXCLUDED.plan_id, status = 'TRIAL', price_paid = 0,
               billing_cycle_start = EXCLUDED.billing_cycle_start, billing_cycle_end = EXCLUDED.billing_cycle_end,
               auto_renew = true, custom_vehicle_limit = NULL, updated_at = now();

    ELSIF p_action = 'set_custom_limit' THEN
        IF NOT v_has_sub THEN
            RETURN jsonb_build_object('ok', false, 'code', 'no_subscription');
        END IF;
        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'reason_required');
        END IF;
        IF p_limit IS NOT NULL AND (p_limit < 1 OR p_limit < v_count) THEN
            RETURN jsonb_build_object('ok', false, 'code', 'limit_below_fleet', 'vehicles', v_count);
        END IF;
        UPDATE public.agency_subscriptions
           SET custom_vehicle_limit = p_limit, updated_at = now()
         WHERE agency_id = p_agency_id;

    ELSIF p_action = 'cancel' THEN
        IF NOT v_has_sub THEN
            RETURN jsonb_build_object('ok', false, 'code', 'no_subscription');
        END IF;
        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
            RETURN jsonb_build_object('ok', false, 'code', 'reason_required');
        END IF;
        UPDATE public.agency_subscriptions
           SET status = 'CANCELLED', auto_renew = false, updated_at = now()
         WHERE agency_id = p_agency_id;

    ELSE -- set_auto_renew
        IF NOT v_has_sub THEN
            RETURN jsonb_build_object('ok', false, 'code', 'no_subscription');
        END IF;
        IF p_auto_renew IS NULL THEN
            RETURN jsonb_build_object('ok', false, 'code', 'auto_renew_required');
        END IF;
        UPDATE public.agency_subscriptions
           SET auto_renew = p_auto_renew, updated_at = now()
         WHERE agency_id = p_agency_id;
    END IF;

    SELECT jsonb_build_object(
               'plan', p.slug, 'status', s.status, 'cycleEnd', s.billing_cycle_end,
               'autoRenew', s.auto_renew, 'customLimit', s.custom_vehicle_limit
           )
      INTO v_after
      FROM public.agency_subscriptions s
      JOIN public.subscription_plans p ON p.id = s.plan_id
     WHERE s.agency_id = p_agency_id;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (
        p_admin_id, p_agency_id, 'SUBSCRIPTION_' || upper(p_action), 'agency_subscription', p_agency_id::TEXT,
        jsonb_build_object('before', v_before, 'after', v_after, 'reason', v_reason,
                           'paymentReference', v_reference, 'amount', v_amount)
    );

    RETURN jsonb_build_object('ok', true, 'status', v_after ->> 'status', 'cycleEnd', v_after ->> 'cycleEnd');
END;
$$;

REVOKE ALL ON FUNCTION public.admin_manage_subscription(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, NUMERIC, TEXT, INTEGER, INTEGER, BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_subscription(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, NUMERIC, TEXT, INTEGER, INTEGER, BOOLEAN)
    TO service_role;

-- 4. Décision sur une demande de changement de formule -----------------------------------------
CREATE OR REPLACE FUNCTION public.admin_decide_plan_change(
    p_request_id UUID,
    p_decision TEXT,
    p_admin_id UUID,
    p_payment_reference TEXT DEFAULT NULL,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_request public.subscription_change_requests%ROWTYPE;
    v_plan public.subscription_plans%ROWTYPE;
    v_agency_name TEXT;
    v_count INTEGER;
    v_reference TEXT := NULLIF(btrim(coalesce(p_payment_reference, '')), '');
    v_end DATE := (CURRENT_DATE + INTERVAL '1 month')::DATE;
BEGIN
    IF p_decision NOT IN ('APPROVED', 'REJECTED') THEN
        RAISE EXCEPTION 'PLAN_DECISION_INVALID' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_request
      FROM public.subscription_change_requests
     WHERE id = p_request_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF v_request.status <> 'PENDING_PAYMENT' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'already_decided', 'status', v_request.status);
    END IF;

    IF p_decision = 'APPROVED' THEN
        IF v_reference IS NULL THEN
            RETURN jsonb_build_object('ok', false, 'code', 'payment_reference_required');
        END IF;

        SELECT * INTO v_plan FROM public.subscription_plans WHERE id = v_request.requested_plan_id;
        IF NOT FOUND OR v_plan.is_active IS NOT TRUE THEN
            RETURN jsonb_build_object('ok', false, 'code', 'plan_unavailable');
        END IF;

        PERFORM pg_advisory_xact_lock(hashtextextended('vehicle_capacity:' || v_request.agency_id::TEXT, 0));
        SELECT coalesce(max(c), 0)::INTEGER INTO v_count
          FROM (SELECT count(*) AS c FROM public.vehicles
                 WHERE agency_id = v_request.agency_id AND archived_at IS NULL GROUP BY vehicle_type) per_type;
        IF v_plan.max_vehicles IS NOT NULL AND v_count > v_plan.max_vehicles THEN
            RETURN jsonb_build_object('ok', false, 'code', 'fleet_exceeds_plan',
                                      'vehicles', v_count, 'max_vehicles', v_plan.max_vehicles);
        END IF;

        INSERT INTO public.agency_subscriptions (
            agency_id, plan_id, status, price_paid, billing_cycle_start, billing_cycle_end,
            auto_renew, custom_vehicle_limit, updated_at
        ) VALUES (
            v_request.agency_id, v_plan.id, 'ACTIVE', v_plan.price_monthly, CURRENT_DATE, v_end, true, NULL, now()
        )
        ON CONFLICT (agency_id) DO UPDATE
           SET plan_id = EXCLUDED.plan_id,
               status = 'ACTIVE',
               price_paid = EXCLUDED.price_paid,
               billing_cycle_start = EXCLUDED.billing_cycle_start,
               billing_cycle_end = EXCLUDED.billing_cycle_end,
               auto_renew = true,
               custom_vehicle_limit = NULL,
               updated_at = now();

        SELECT name INTO v_agency_name FROM public.agencies WHERE id = v_request.agency_id;
        INSERT INTO public.subscription_payments (
            agency_id, agency_name, plan_id, plan_name, kind, amount, period_start, period_end,
            payment_reference, change_request_id, recorded_by, note
        ) VALUES (
            v_request.agency_id, COALESCE(v_agency_name, '—'), v_plan.id, v_plan.name, 'PLAN_CHANGE',
            v_request.amount_due, CURRENT_DATE, v_end, v_reference, v_request.id, p_admin_id,
            NULLIF(btrim(coalesce(p_note, '')), '')
        );
    END IF;

    UPDATE public.subscription_change_requests
       SET status = p_decision,
           decided_by = p_admin_id,
           decided_at = now(),
           payment_reference = v_reference,
           decision_note = NULLIF(btrim(coalesce(p_note, '')), ''),
           updated_at = now()
     WHERE id = p_request_id;

    INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
    VALUES (
        p_admin_id, v_request.agency_id, 'SUBSCRIPTION_PLAN_CHANGE_' || p_decision, 'subscription_change_request',
        v_request.id::TEXT,
        jsonb_build_object('requestedPlanId', v_request.requested_plan_id, 'amountDue', v_request.amount_due,
                           'paymentReference', v_reference)
    );

    RETURN jsonb_build_object('ok', true, 'status', p_decision);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_decide_plan_change(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_decide_plan_change(UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
