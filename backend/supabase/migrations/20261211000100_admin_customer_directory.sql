-- ClickDrive : annuaire clients de l'administration, agrégé et paginé en base.
--
-- Avant : /api/admin/customers lisait TOUTES les réservations de la plateforme, les regroupait en mémoire dans la
-- fonction serveur puis renvoyait toute la liste (temps et mémoire proportionnels au volume, réponse non bornée).
-- Maintenant : une fonction agrège par client (e-mail, sinon téléphone, sinon CIN, sinon identifiant de réservation —
-- même règle qu'avant), applique recherche et pays, calcule les indicateurs sur l'ensemble des clients et ne renvoie
-- que la page demandée (200 clients maximum par page, 5 dernières réservations par client).
--
-- Sécurité : fonction réservée au rôle service_role (la route l'appelle après avoir vérifié la permission
-- plateforme customers.read). Aucun accès pour anon ni authenticated : elle manipule des données personnelles.
-- Aucune donnée, aucune table, aucune politique n'est modifiée ; migration purement additive.
--
-- Retour arrière : DROP FUNCTION IF EXISTS public.admin_customer_directory(TEXT, TEXT, INTEGER, INTEGER);
-- (la route d'avant fonctionne sans cette fonction).

CREATE OR REPLACE FUNCTION public.admin_customer_directory(
    p_search TEXT DEFAULT '',
    p_country TEXT DEFAULT 'ALL',
    p_limit INTEGER DEFAULT 50,
    p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    WITH params AS (
        SELECT
            lower(btrim(COALESCE(p_search, ''))) AS q,
            COALESCE(NULLIF(p_country, ''), 'ALL') AS country,
            LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200) AS lim,
            GREATEST(COALESCE(p_offset, 0), 0) AS off
    ),
    base AS (
        SELECT
            b.id,
            COALESCE(
                NULLIF(lower(btrim(b.customer_email)), ''),
                NULLIF(btrim(b.customer_phone), ''),
                NULLIF(b.cin, ''),
                b.id::TEXT
            ) AS ckey,
            COALESCE(NULLIF(b.reference, ''), NULLIF(b.booking_ref, ''), left(b.id::TEXT, 8)) AS ref,
            COALESCE(NULLIF(b.customer_name, ''), NULLIF(btrim(COALESCE(b.first_name, '') || ' ' || COALESCE(b.last_name, '')), ''), 'Client') AS cname,
            COALESCE(NULLIF(b.customer_email, ''), '—') AS cemail,
            COALESCE(NULLIF(b.customer_phone, ''), '—') AS cphone,
            COALESCE(NULLIF(b.cin, ''), '—') AS ccin,
            COALESCE(NULLIF(b.customer_country, ''), 'Maroc') AS ccountry,
            COALESCE(b.total_price, 0) AS price,
            b.status,
            b.start_date,
            b.end_date,
            b.created_at,
            b.vehicle_id
        FROM public.bookings b
    ),
    agg AS (
        SELECT
            ckey,
            count(*)::INTEGER AS booking_count,
            sum(price) AS total_spent,
            min(created_at) AS first_at,
            max(created_at) AS last_at
        FROM base
        GROUP BY ckey
    ),
    ranked AS (
        SELECT base.*, row_number() OVER (PARTITION BY ckey ORDER BY created_at DESC, id DESC) AS rn
        FROM base
    ),
    latest AS (
        SELECT ckey, cname, cemail, cphone, ccin, ccountry, ref, status FROM ranked WHERE rn = 1
    ),
    customers AS (
        SELECT a.*, l.cname, l.cemail, l.cphone, l.ccin, l.ccountry, l.ref AS last_ref, l.status AS last_status
        FROM agg a
        JOIN latest l USING (ckey)
    ),
    kpi AS (
        SELECT
            count(*)::INTEGER AS total_customers,
            count(*) FILTER (WHERE booking_count > 1)::INTEGER AS repeat_customers,
            COALESCE(sum(total_spent), 0) AS total_volume
        FROM customers
    ),
    filtered AS (
        SELECT c.*
        FROM customers c, params p
        WHERE (p.q = '' OR lower(c.cname) LIKE '%' || p.q || '%'
                        OR lower(c.cemail) LIKE '%' || p.q || '%'
                        OR c.cphone LIKE '%' || p.q || '%'
                        OR lower(c.ccin) LIKE '%' || p.q || '%')
          AND (p.country = 'ALL' OR lower(c.ccountry) = lower(p.country))
    ),
    page AS (
        SELECT f.*
        FROM filtered f, params p
        ORDER BY f.last_at DESC, f.ckey
        LIMIT (SELECT lim FROM params) OFFSET (SELECT off FROM params)
    )
    SELECT jsonb_build_object(
        'customers', COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'id', pg.ckey,
                    'name', pg.cname,
                    'email', pg.cemail,
                    'phone', pg.cphone,
                    'cin', pg.ccin,
                    'country', pg.ccountry,
                    'bookingCount', pg.booking_count,
                    'totalSpent', pg.total_spent,
                    'lastBookingDate', pg.last_at,
                    'lastBookingRef', pg.last_ref,
                    'lastStatus', pg.last_status,
                    'firstBookingDate', pg.first_at,
                    'bookings', COALESCE((
                        SELECT jsonb_agg(
                            jsonb_build_object(
                                'id', r.id,
                                'reference', r.ref,
                                'vehicleName', COALESCE(v.brand || ' ' || v.model, 'Véhicule'),
                                'startDate', r.start_date,
                                'endDate', r.end_date,
                                'totalPrice', r.price,
                                'status', r.status
                            )
                            ORDER BY r.created_at DESC, r.id DESC
                        )
                        FROM ranked r
                        LEFT JOIN public.vehicles v ON v.id = r.vehicle_id
                        WHERE r.ckey = pg.ckey AND r.rn <= 5
                    ), '[]'::JSONB)
                )
                ORDER BY pg.last_at DESC, pg.ckey
            )
            FROM page pg
        ), '[]'::JSONB),
        'total', (SELECT count(*) FROM filtered),
        'kpis', (
            SELECT jsonb_build_object(
                'totalCustomers', k.total_customers,
                'repeatCustomers', k.repeat_customers,
                'repeatRate', CASE WHEN k.total_customers > 0 THEN round(k.repeat_customers::NUMERIC * 100 / k.total_customers) ELSE 0 END,
                'averageSpendPerCustomer', CASE WHEN k.total_customers > 0 THEN round(k.total_volume / k.total_customers) ELSE 0 END,
                'totalVolume', k.total_volume
            )
            FROM kpi k
        )
    );
$$;

REVOKE ALL ON FUNCTION public.admin_customer_directory(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_customer_directory(TEXT, TEXT, INTEGER, INTEGER) TO service_role;
