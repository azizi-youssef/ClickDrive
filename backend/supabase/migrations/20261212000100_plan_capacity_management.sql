-- ClickDrive : capacité des formules d'abonnement modifiable par l'administration.
--
-- Avant : le nombre de véhicules de chaque formule (15 / 25 / 35 / illimité) n'était modifiable que par SQL, et le
-- palier « déduit » d'une agence sans abonnement valide reposait sur des seuils codés en dur dans le trigger
-- enforce_vehicle_capacity() (15, 25, 35) : changer max_vehicles les aurait rendus incohérents.
--
-- Maintenant :
--   1. Le palier déduit est lu dans les formules : la plus petite dont la capacité couvre la flotte
--      (capacité NULL = illimitée, en dernier ; formule désactivée = refus, comme avant). Avec la grille actuelle le résultat est strictement identique.
--   2. admin_set_plan_capacity() modifie la capacité d'une formule en une transaction, avec garde-fous :
--        - motif obligatoire (3 caractères minimum), journal d'audit (avant / après, nombre d'agences concernées) ;
--        - capacité entière de 1 à 10 000 ; la formule illimitée n'est pas modifiable ici ;
--        - l'ordre des formules est conservé (strictement supérieure à la précédente, strictement inférieure à la
--          suivante) et le minimum de la formule suivante est recalculé (capacité + 1) : plus aucun trou ni chevauchement ;
--        - refus si une agence abonnée à la formule (sans limite sur mesure) a déjà plus de véhicules que la
--          nouvelle capacité : aucune agence n'est jamais mise en infraction par une modification.
--      Réservée au rôle service_role (la route vérifie la permission plateforme agencies.update).
--
-- Aucune donnée n'est modifiée par cette migration (les formules gardent leurs valeurs).
--
-- Retour arrière : recréer enforce_vehicle_capacity() depuis 20261116000100 (CASE 15 / 25 / 35) puis
--   DROP FUNCTION IF EXISTS public.admin_set_plan_capacity(TEXT, INTEGER, UUID, TEXT);

BEGIN;

-- 1. Palier déduit lu en base ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_vehicle_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count INTEGER;
    v_max INTEGER;
    v_custom INTEGER;
    v_sub_status TEXT;
    v_tier_active BOOLEAN;
BEGIN
    -- Un véhicule archivé n'occupe pas de place
    IF NEW.archived_at IS NOT NULL THEN
        RETURN NEW;
    END IF;
    -- Mise à jour : contrôle seulement si le véhicule change d'agence ou est désarchivé
    IF TG_OP = 'UPDATE'
       AND NEW.agency_id IS NOT DISTINCT FROM OLD.agency_id
       AND NOT (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL) THEN
        RETURN NEW;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('vehicle_capacity:' || NEW.agency_id::TEXT, 0));

    SELECT count(*)::INTEGER INTO v_count
      FROM public.vehicles
     WHERE agency_id = NEW.agency_id
       AND archived_at IS NULL
       AND id IS DISTINCT FROM NEW.id;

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
         WHERE p.max_vehicles IS NULL OR p.max_vehicles >= v_count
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
                  DETAIL = format('%s/%s véhicules', v_count, v_max);
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_vehicle_capacity() FROM PUBLIC, anon, authenticated;

-- 2. Modification de la capacité d'une formule ---------------------------------------------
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

    -- Aucune agence abonnée (sans limite sur mesure) ne doit dépasser la nouvelle capacité
    WITH fleets AS (
        SELECT s.agency_id,
               (SELECT count(*) FROM public.vehicles v WHERE v.agency_id = s.agency_id AND v.archived_at IS NULL)::INTEGER AS n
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

NOTIFY pgrst, 'reload schema';

COMMIT;
