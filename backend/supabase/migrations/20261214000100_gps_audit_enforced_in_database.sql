-- ClickDrive : suivi GPS — la traçabilité des consultations sensibles est imposée par la base.
--
-- Constat (audit GPS du 09/12/2026, V-03) : `vehicle_locations` et `vehicle_trips` étaient lisibles en SELECT direct par tout
-- membre `tracking.read` (et par un Super Admin sous autorisation de support) via PostgREST, sans trace dans
-- `tracking_audit_log` et sans la limite de 31 jours. L'audit n'était écrit que par les routes Next.js.
--
-- Changements :
--   1. SELECT retiré à `authenticated` sur `vehicle_locations` et `vehicle_trips`. Les fonctions de lecture sont
--      SECURITY DEFINER : elles continuent de fonctionner. Realtime ne diffuse que `vehicle_tracking_latest` et
--      `tracking_alerts` (inchangées). Les politiques RLS restent en place (défense en profondeur).
--   2. `tracking_vehicle_history` et `tracking_trip_route` écrivent elles-mêmes la consultation dans
--      `tracking_audit_log` (même transaction, après les contrôles de permission et d'appartenance) : elles deviennent
--      VOLATILE. Une lecture dont l'audit échoue échoue. Les routes n'appellent plus `tracking_record_access` pour
--      ces deux actions (pas de double entrée) ; `tracking_record_access` reste disponible (lecture de support).
--
-- Aucune coordonnée dans les métadonnées d'audit. Signatures et formats de retour inchangés.
--
-- Retour arrière : GRANT SELECT ON public.vehicle_locations, public.vehicle_trips TO authenticated ; réappliquer les
-- définitions STABLE de 20261119000200_gps_tracking_functions.sql pour les deux fonctions (la consultation redeviendrait
-- contournable et les routes devraient rappeler tracking_record_access).

REVOKE SELECT ON TABLE public.vehicle_locations, public.vehicle_trips FROM authenticated;

CREATE OR REPLACE FUNCTION public.tracking_trip_route(p_agency_id UUID, p_trip_id UUID, p_max_points INTEGER DEFAULT 800)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_trip public.vehicle_trips%ROWTYPE;
    v_max INTEGER := LEAST(GREATEST(COALESCE(p_max_points, 800), 20), 1500);
    v_total BIGINT;
    v_points JSONB;
BEGIN
    IF v_actor IS NULL OR NOT public.has_tracking_permission(p_agency_id, 'tracking.read') THEN
        RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_trip FROM public.vehicle_trips WHERE id = p_trip_id AND agency_id = p_agency_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'trip not found' USING ERRCODE = 'P0002';
    END IF;

    SELECT count(*) INTO v_total
    FROM public.vehicle_locations
    WHERE vehicle_id = v_trip.vehicle_id AND quality = 'OK'
      AND recorded_at BETWEEN v_trip.started_at AND COALESCE(v_trip.ended_at, v_trip.last_position_at);

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'recorded_at', recorded_at, 'latitude', latitude, 'longitude', longitude, 'speed_kmh', speed_kmh
    ) ORDER BY recorded_at, id), '[]'::jsonb) INTO v_points
    FROM (
        SELECT l.id, l.recorded_at, l.latitude, l.longitude, l.speed_kmh,
               row_number() OVER (ORDER BY l.recorded_at, l.id) AS rn
        FROM public.vehicle_locations l
        WHERE l.vehicle_id = v_trip.vehicle_id AND l.quality = 'OK'
          AND l.recorded_at BETWEEN v_trip.started_at AND COALESCE(v_trip.ended_at, v_trip.last_position_at)
    ) s
    WHERE s.rn = 1 OR s.rn = v_total OR (s.rn - 1) % GREATEST(1, ceil(v_total::numeric / v_max)::integer) = 0;

    PERFORM public.tracking_write_audit(
        p_agency_id, v_actor,
        CASE WHEN public.has_agency_permission(p_agency_id, 'tracking.read') THEN 'user' ELSE 'platform_support' END,
        'trip_route.read', 'vehicle_trip', p_trip_id::text,
        jsonb_build_object('points', jsonb_array_length(v_points))
    );

    RETURN jsonb_build_object(
        'trip_id', v_trip.id, 'total_points', v_total, 'points', v_points
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.tracking_vehicle_history(
    p_agency_id UUID,
    p_vehicle_id UUID,
    p_from TIMESTAMPTZ,
    p_to TIMESTAMPTZ,
    p_limit INTEGER DEFAULT 500,
    p_after_recorded_at TIMESTAMPTZ DEFAULT NULL,
    p_after_id BIGINT DEFAULT NULL,
    p_include_suspect BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000);
    v_rows JSONB;
    v_count INTEGER;
    v_last_at TIMESTAMPTZ;
    v_last_id BIGINT;
BEGIN
    IF v_actor IS NULL OR NOT public.has_tracking_permission(p_agency_id, 'tracking.read') THEN
        RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.vehicles WHERE id = p_vehicle_id AND agency_id = p_agency_id) THEN
        RAISE EXCEPTION 'vehicle not found' USING ERRCODE = 'P0002';
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '31 days' THEN
        RAISE EXCEPTION 'invalid date range (31 days maximum)' USING ERRCODE = '22023';
    END IF;
    IF (p_after_recorded_at IS NULL) <> (p_after_id IS NULL) THEN
        RAISE EXCEPTION 'invalid cursor' USING ERRCODE = '22023';
    END IF;

    -- limit + 1 lignes : la ligne supplémentaire indique qu'une page suivante existe
    WITH page AS (
        SELECT l.id, l.recorded_at, l.latitude, l.longitude, l.speed_kmh, l.heading_deg, l.ignition, l.quality
        FROM public.vehicle_locations l
        WHERE l.vehicle_id = p_vehicle_id AND l.agency_id = p_agency_id
          AND l.recorded_at >= p_from AND l.recorded_at < p_to
          AND (p_include_suspect OR l.quality = 'OK')
          AND (p_after_recorded_at IS NULL OR (l.recorded_at, l.id) > (p_after_recorded_at, p_after_id))
        ORDER BY l.recorded_at, l.id
        LIMIT v_limit + 1
    ),
    numbered AS (
        SELECT page.*, row_number() OVER (ORDER BY page.recorded_at, page.id) AS rn FROM page
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', n.id, 'recorded_at', n.recorded_at, 'latitude', n.latitude, 'longitude', n.longitude,
               'speed_kmh', n.speed_kmh, 'heading_deg', n.heading_deg, 'ignition', n.ignition, 'quality', n.quality
           ) ORDER BY n.recorded_at, n.id) FILTER (WHERE n.rn <= v_limit), '[]'::jsonb),
           count(*),
           (array_agg(n.recorded_at ORDER BY n.rn) FILTER (WHERE n.rn = v_limit))[1],
           (array_agg(n.id ORDER BY n.rn) FILTER (WHERE n.rn = v_limit))[1]
    INTO v_rows, v_count, v_last_at, v_last_id
    FROM numbered n;

    PERFORM public.tracking_write_audit(
        p_agency_id, v_actor,
        CASE WHEN public.has_agency_permission(p_agency_id, 'tracking.read') THEN 'user' ELSE 'platform_support' END,
        'history.read', 'vehicle', p_vehicle_id::text,
        jsonb_build_object('from', p_from, 'to', p_to, 'returned', jsonb_array_length(v_rows))
    );

    RETURN jsonb_build_object(
        'points', v_rows,
        'limit', v_limit,
        'next_cursor', CASE WHEN v_count > v_limit
            THEN jsonb_build_object('recorded_at', v_last_at, 'id', v_last_id) END
    );
END;
$$;

-- CREATE OR REPLACE conserve les droits existants ; ils sont réaffirmés par prudence.
REVOKE ALL ON FUNCTION public.tracking_trip_route(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.tracking_vehicle_history(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ, BIGINT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tracking_trip_route(UUID, UUID, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tracking_vehicle_history(UUID, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ, BIGINT, BOOLEAN) TO authenticated, service_role;
