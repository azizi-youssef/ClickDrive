-- ============================================================================
-- ClickDrive : cycle de vie des abonnements, registre des paiements, gestion administrateur
-- ============================================================================
--
-- Objet
--   Jusqu'ici, un abonnement restait « ACTIVE » indéfiniment : aucune échéance n'était appliquée,
--   les paiements n'étaient pas historisés (seule la dernière valeur price_paid était gardée) et
--   l'administration pouvait imposer une formule sans trace ni contrôle de la flotte.
--
--   1. subscription_payments : registre des paiements d'abonnement (une ligne par règlement validé,
--      changement de formule ou régularisation). Écriture par le serveur uniquement.
--   2. subscription_reminders : journal des relances d'échéance envoyées (une relance par agence,
--      type et échéance : aucun doublon, même si la tâche planifiée est rejouée).
--   3. process_subscription_lifecycle() : applique les échéances.
--        ACTIVE  + échéance dépassée + renouvellement attendu  -> PAST_DUE (délai de grâce, 7 jours par défaut)
--        ACTIVE  + échéance dépassée + renouvellement refusé   -> CANCELLED
--        TRIAL   + échéance dépassée                           -> EXPIRED
--        PAST_DUE + grâce écoulée                              -> EXPIRED
--      Chaque changement est journalisé (audit_logs). Par défaut elle ne fait que COMPTER (p_apply = false) :
--      la bascule réelle est un choix explicite de l'administration (voir la route /api/cron/subscriptions).
--   4. subscription_reminder_candidates() : abonnements à relancer (J-7, J-1, retard, expiration).
--   5. admin_manage_subscription() : toutes les actions de l'administration en une transaction
--      (changement direct avec motif et contrôle de flotte, enregistrement d'un paiement / renouvellement,
--      essai, limite sur mesure, résiliation, renouvellement automatique), avec journal d'audit.
--   6. admin_decide_plan_change() : reprise de la version précédente + référence de paiement obligatoire
--      à la validation + ligne dans le registre.
--   7. Grille : bornes sans chevauchement (1-15, 16-25, 26-35, 36-45), nom de la dernière formule aligné
--      sur l'application (« Concession Premium »), fonctionnalités réduites à ce que la plateforme fournit.
--
-- Additive côté schéma ; seules les formules (bornes, nom, texte des fonctionnalités) sont mises à jour.
-- Aucun abonnement existant n'est modifié.
--
-- Rollback
--   DROP FUNCTION IF EXISTS public.admin_manage_subscription(UUID, TEXT, UUID, TEXT, TEXT, INTEGER, NUMERIC, TEXT, INTEGER, INTEGER, BOOLEAN);
--   DROP FUNCTION IF EXISTS public.subscription_reminder_candidates(DATE);
--   DROP FUNCTION IF EXISTS public.process_subscription_lifecycle(BOOLEAN, DATE, INTEGER);
--   DROP TABLE IF EXISTS public.subscription_reminders, public.subscription_payments;
--   puis réappliquer admin_decide_plan_change() de 20261116000100.
-- ============================================================================

BEGIN;

DO $$
DECLARE
    v_missing TEXT;
BEGIN
    SELECT string_agg(t, ', ') INTO v_missing
      FROM unnest(ARRAY[
          'public.agencies', 'public.vehicles', 'public.subscription_plans', 'public.agency_subscriptions',
          'public.subscription_change_requests', 'public.audit_logs'
      ]) AS t
     WHERE to_regclass(t) IS NULL;
    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 20261201000100 : tables absentes de cette base (%).', v_missing
            USING HINT = 'Appliquez d''abord le schéma de base puis les migrations précédentes, dans l''ordre de leur nom.';
    END IF;
    IF to_regprocedure('public.has_platform_permission(text)') IS NULL
       OR to_regprocedure('public.has_agency_permission(uuid,text)') IS NULL THEN
        RAISE EXCEPTION 'Migration 20261201000100 : fonctions de droits absentes.'
            USING HINT = 'Appliquez d''abord 20261010000100_agency_access_control.sql. Rien n''a été appliqué.';
    END IF;
END;
$$;

-- 1. Registre des paiements d'abonnement ---------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID REFERENCES public.agencies(id) ON DELETE SET NULL,
    agency_name TEXT NOT NULL,
    plan_id UUID REFERENCES public.subscription_plans(id) ON DELETE SET NULL,
    plan_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('PLAN_CHANGE', 'RENEWAL', 'ADJUSTMENT')),
    amount NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
    currency TEXT NOT NULL DEFAULT 'MAD',
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    payment_method TEXT NOT NULL DEFAULT 'VIREMENT',
    payment_reference TEXT CHECK (payment_reference IS NULL OR char_length(payment_reference) <= 120),
    change_request_id UUID REFERENCES public.subscription_change_requests(id) ON DELETE SET NULL,
    recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    note TEXT CHECK (note IS NULL OR char_length(note) <= 500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT subscription_payments_period CHECK (period_end >= period_start),
    -- Un paiement encaissé porte toujours sa référence ; seule une régularisation à 0 peut s'en passer
    CONSTRAINT subscription_payments_reference CHECK (amount = 0 OR payment_reference IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_subscription_payments_agency_created
    ON public.subscription_payments (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_subscription_payments_created
    ON public.subscription_payments (created_at DESC);
-- Une demande de changement ne produit qu'une seule ligne de registre
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscription_payments_change_request
    ON public.subscription_payments (change_request_id) WHERE change_request_id IS NOT NULL;

ALTER TABLE public.subscription_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscription_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.subscription_payments TO authenticated;
GRANT ALL ON public.subscription_payments TO service_role;

DROP POLICY IF EXISTS "Agencies read own subscription payments" ON public.subscription_payments;
CREATE POLICY "Agencies read own subscription payments"
    ON public.subscription_payments FOR SELECT
    TO authenticated
    USING (
        (agency_id IS NOT NULL AND public.has_agency_permission(agency_id, 'agencies.read'))
        OR public.has_platform_permission('agencies.read')
    );

-- 2. Journal des relances ------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_reminders (
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('DUE_SOON_7', 'DUE_SOON_1', 'PAST_DUE', 'EXPIRED')),
    cycle_end DATE NOT NULL,
    channel_status TEXT NOT NULL DEFAULT 'sent',
    sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (agency_id, kind, cycle_end)
);

ALTER TABLE public.subscription_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscription_reminders FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.subscription_reminders TO service_role;

-- 3. Application des échéances --------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_subscription_lifecycle(
    p_apply BOOLEAN DEFAULT false,
    p_today DATE DEFAULT CURRENT_DATE,
    p_grace_days INTEGER DEFAULT 7
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_to_past_due INTEGER := 0;
    v_to_cancelled INTEGER := 0;
    v_trial_expired INTEGER := 0;
    v_to_expired INTEGER := 0;
    v_agencies JSONB;
BEGIN
    IF p_grace_days < 0 OR p_grace_days > 60 THEN
        RAISE EXCEPTION 'SUBSCRIPTION_GRACE_INVALID' USING ERRCODE = '22023';
    END IF;

    -- Simulation : ce qui changerait, sans rien écrire
    IF NOT p_apply THEN
        SELECT
            count(*) FILTER (WHERE s.status = 'ACTIVE' AND s.billing_cycle_end < p_today AND s.auto_renew),
            count(*) FILTER (WHERE s.status = 'ACTIVE' AND s.billing_cycle_end < p_today AND NOT s.auto_renew),
            count(*) FILTER (WHERE s.status = 'TRIAL' AND s.billing_cycle_end < p_today),
            count(*) FILTER (WHERE s.status = 'PAST_DUE' AND s.billing_cycle_end + p_grace_days < p_today),
            COALESCE(jsonb_agg(jsonb_build_object('agency', a.name, 'status', s.status, 'cycleEnd', s.billing_cycle_end)
                               ORDER BY s.billing_cycle_end), '[]'::jsonb)
          INTO v_to_past_due, v_to_cancelled, v_trial_expired, v_to_expired, v_agencies
          FROM public.agency_subscriptions s
          JOIN public.agencies a ON a.id = s.agency_id
         WHERE (s.status IN ('ACTIVE', 'TRIAL') AND s.billing_cycle_end < p_today)
            OR (s.status = 'PAST_DUE' AND s.billing_cycle_end + p_grace_days < p_today);

        RETURN jsonb_build_object(
            'applied', false,
            'toPastDue', v_to_past_due,
            'toCancelled', v_to_cancelled,
            'trialsExpired', v_trial_expired,
            'toExpired', v_to_expired,
            'agencies', v_agencies
        );
    END IF;

    -- Échéance dépassée : retard (renouvellement attendu), résiliation (renouvellement refusé) ou fin d'essai
    WITH moved AS (
        UPDATE public.agency_subscriptions s
           SET status = CASE
                   WHEN o.old_status = 'TRIAL' THEN 'EXPIRED'
                   WHEN s.auto_renew THEN 'PAST_DUE'
                   ELSE 'CANCELLED'
               END,
               updated_at = now()
          FROM (
              SELECT id, status AS old_status
                FROM public.agency_subscriptions
               WHERE status IN ('ACTIVE', 'TRIAL') AND billing_cycle_end < p_today
                 FOR UPDATE
          ) o
         WHERE s.id = o.id
        RETURNING s.agency_id, o.old_status, s.status AS new_status, s.billing_cycle_end
    ), logged AS (
        INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
        SELECT NULL, m.agency_id, 'SUBSCRIPTION_' || m.new_status, 'agency_subscription', m.agency_id::TEXT,
               jsonb_build_object('from', m.old_status, 'to', m.new_status, 'cycleEnd', m.billing_cycle_end, 'source', 'lifecycle')
          FROM moved m
        RETURNING 1
    )
    SELECT
        count(*) FILTER (WHERE new_status = 'PAST_DUE'),
        count(*) FILTER (WHERE new_status = 'CANCELLED'),
        count(*) FILTER (WHERE new_status = 'EXPIRED')
      INTO v_to_past_due, v_to_cancelled, v_trial_expired
      FROM moved;

    -- Délai de grâce écoulé : expiration
    WITH moved AS (
        UPDATE public.agency_subscriptions s
           SET status = 'EXPIRED', updated_at = now()
          FROM (
              SELECT id FROM public.agency_subscriptions
               WHERE status = 'PAST_DUE' AND billing_cycle_end + p_grace_days < p_today
                 FOR UPDATE
          ) o
         WHERE s.id = o.id
        RETURNING s.agency_id, s.billing_cycle_end
    ), logged AS (
        INSERT INTO public.audit_logs (user_id, agency_id, action, entity_type, entity_id, metadata)
        SELECT NULL, m.agency_id, 'SUBSCRIPTION_EXPIRED', 'agency_subscription', m.agency_id::TEXT,
               jsonb_build_object('from', 'PAST_DUE', 'to', 'EXPIRED', 'cycleEnd', m.billing_cycle_end, 'source', 'lifecycle')
          FROM moved m
        RETURNING 1
    )
    SELECT count(*) INTO v_to_expired FROM moved;

    RETURN jsonb_build_object(
        'applied', true,
        'toPastDue', v_to_past_due,
        'toCancelled', v_to_cancelled,
        'trialsExpired', v_trial_expired,
        'toExpired', v_to_expired
    );
END;
$$;

REVOKE ALL ON FUNCTION public.process_subscription_lifecycle(BOOLEAN, DATE, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_subscription_lifecycle(BOOLEAN, DATE, INTEGER) TO service_role;

-- 4. Abonnements à relancer ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.subscription_reminder_candidates(p_today DATE DEFAULT CURRENT_DATE)
RETURNS TABLE (
    agency_id UUID,
    agency_name TEXT,
    agency_email TEXT,
    plan_name TEXT,
    amount NUMERIC,
    billing_cycle_end DATE,
    status TEXT,
    kind TEXT,
    days_left INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT s.agency_id,
           a.name,
           a.email,
           p.name,
           COALESCE(NULLIF(s.price_paid, 0), p.price_monthly),
           s.billing_cycle_end,
           s.status,
           CASE
               WHEN s.status = 'PAST_DUE' THEN 'PAST_DUE'
               WHEN s.status = 'EXPIRED' THEN 'EXPIRED'
               WHEN (s.billing_cycle_end - p_today) <= 1 THEN 'DUE_SOON_1'
               ELSE 'DUE_SOON_7'
           END,
           (s.billing_cycle_end - p_today)
      FROM public.agency_subscriptions s
      JOIN public.agencies a ON a.id = s.agency_id
      JOIN public.subscription_plans p ON p.id = s.plan_id
     WHERE a.status = 'ACTIVE'
       AND a.archived_at IS NULL
       AND (
            -- Échéance proche : renouvellement attendu seulement (un essai prévient aussi de sa fin)
            (s.status IN ('ACTIVE', 'TRIAL') AND (s.auto_renew OR s.status = 'TRIAL')
                AND (s.billing_cycle_end - p_today) BETWEEN 0 AND 7)
            -- Retard ou expiration récents : pas de relance d'un abonnement abandonné depuis longtemps
            OR (s.status IN ('PAST_DUE', 'EXPIRED') AND s.billing_cycle_end >= p_today - 45)
       )
       AND NOT EXISTS (
            SELECT 1 FROM public.subscription_reminders r
             WHERE r.agency_id = s.agency_id
               AND r.cycle_end = s.billing_cycle_end
               AND r.kind = CASE
                   WHEN s.status = 'PAST_DUE' THEN 'PAST_DUE'
                   WHEN s.status = 'EXPIRED' THEN 'EXPIRED'
                   WHEN (s.billing_cycle_end - p_today) <= 1 THEN 'DUE_SOON_1'
                   ELSE 'DUE_SOON_7'
               END
       )
     ORDER BY s.billing_cycle_end
     LIMIT 200;
$$;

REVOKE ALL ON FUNCTION public.subscription_reminder_candidates(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.subscription_reminder_candidates(DATE) TO service_role;

-- 5. Gestion de l'abonnement par l'administration -----------------------------------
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

    SELECT count(*)::INTEGER INTO v_count
      FROM public.vehicles WHERE agency_id = p_agency_id AND archived_at IS NULL;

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

-- 6. Décision sur un changement de formule : référence obligatoire, registre, audit ---------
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
        SELECT count(*)::INTEGER INTO v_count
          FROM public.vehicles
         WHERE agency_id = v_request.agency_id AND archived_at IS NULL;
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

-- 7. Grille tarifaire : bornes sans chevauchement, textes limités à ce que la plateforme fournit ---
-- Les prix ne changent pas. Starter couvre désormais 1 à 15 véhicules (une agence de moins de 5 véhicules
-- était déjà classée Starter par le palier déduit : la grille affiche enfin la même chose).
UPDATE public.subscription_plans
   SET min_vehicles = CASE slug WHEN 'starter' THEN 1 WHEN 'pro' THEN 16 WHEN 'business' THEN 26 WHEN 'unlimited' THEN 36 END,
       name = CASE slug WHEN 'unlimited' THEN 'Concession Premium' ELSE name END,
       badge = CASE slug WHEN 'starter' THEN 'Petite flotte' WHEN 'unlimited' THEN 'Flotte étendue' ELSE badge END,
       features = CASE slug
           WHEN 'starter' THEN jsonb_build_array(
               'Jusqu’à 15 véhicules actifs au catalogue',
               'Montant des locations encaissé en totalité par l’agence',
               'Gestion en direct du calendrier et des indisponibilités',
               'Demandes de réservation reçues par e-mail et WhatsApp',
               'Assistance standard par WhatsApp')
           WHEN 'pro' THEN jsonb_build_array(
               'De 16 à 25 véhicules actifs au catalogue',
               'Montant des locations encaissé en totalité par l’agence',
               'Gestion multi-utilisateurs (propriétaire et collaborateurs)',
               'Exports Excel des réservations et des finances',
               'Assistance prioritaire 7j/7')
           WHEN 'business' THEN jsonb_build_array(
               'De 26 à 35 véhicules actifs au catalogue',
               'Montant des locations encaissé en totalité par l’agence',
               'Gestion multi-utilisateurs (propriétaire et collaborateurs)',
               'Exports Excel des réservations et des finances',
               'Interlocuteur ClickDrive dédié')
           WHEN 'unlimited' THEN jsonb_build_array(
               'De 36 à 45 véhicules actifs au catalogue',
               'Montant des locations encaissé en totalité par l’agence',
               'Gestion multi-utilisateurs (propriétaire et collaborateurs)',
               'Exports Excel des réservations et des finances',
               'Au-delà de 45 véhicules : limite sur mesure sur devis')
       END,
       updated_at = now()
 WHERE slug IN ('starter', 'pro', 'business', 'unlimited');

NOTIFY pgrst, 'reload schema';

COMMIT;
