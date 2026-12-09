-- ClickDrive : le limiteur de débit partagé accepte les limites élevées (webhooks GPS).
--
-- Constat (audit GPS du 09/12/2026, V-01) : consume_api_rate_limit() (20261011000500) refuse toute limite > 1000 par une
-- exception 42501. Le webhook GPS demande 1 200 requêtes/minute : sans Upstash, le limiteur SQL levait une erreur et la
-- route répondait 503 à chaque livraison en production.
--
-- Second défaut découvert en écrivant le test : dans la définition de 20261011000500, la clause RETURNING référence
-- « private.api_rate_limits » alors que la table est aliasée « current_limit » ; PostgreSQL répond « invalid reference to
-- FROM-clause entry for table "api_rate_limits" » : le limiteur SQL échouait pour TOUTE limite, pas seulement > 1000.
--
-- Changements : (1) RETURNING utilise l'alias ; (2) le plafond de p_limit passe de 1 000 à 100 000. Le reste est inchangé
-- (mêmes droits : service_role uniquement, clé hachée, fenêtre 1 s – 24 h). hit_count est un INTEGER : 100 000 est très en deçà.
--
-- Retour arrière : réappliquer la définition de 20261011000500_security_remediation.sql (plafond p_limit > 1000) ;
-- le webhook GPS recommencerait alors à répondre 503 sans Upstash.

CREATE OR REPLACE FUNCTION public.consume_api_rate_limit(
    p_key_hash TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (allowed BOOLEAN, retry_after_sec INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private
AS $$
DECLARE
    v_now TIMESTAMPTZ := clock_timestamp();
    v_count INTEGER;
    v_expiry TIMESTAMPTZ;
BEGIN
    IF auth.role() <> 'service_role'
       OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_limit < 1 OR p_limit > 100000
       OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
        RAISE EXCEPTION 'Invalid rate limit request' USING ERRCODE = '42501';
    END IF;

    INSERT INTO private.api_rate_limits AS current_limit (
        key_hash, hit_count, window_started_at, expires_at
    )
    VALUES (p_key_hash, 1, v_now, v_now + make_interval(secs => p_window_seconds))
    ON CONFLICT (key_hash) DO UPDATE
       SET hit_count = CASE
               WHEN current_limit.expires_at <= v_now THEN 1
               ELSE current_limit.hit_count + 1
           END,
           window_started_at = CASE
               WHEN current_limit.expires_at <= v_now THEN v_now
               ELSE current_limit.window_started_at
           END,
           expires_at = CASE
               WHEN current_limit.expires_at <= v_now
                   THEN v_now + make_interval(secs => p_window_seconds)
               ELSE current_limit.expires_at
           END
    RETURNING current_limit.hit_count, current_limit.expires_at
         INTO v_count, v_expiry;

    WITH expired_keys AS (
        SELECT key_hash
        FROM private.api_rate_limits
        WHERE expires_at <= v_now
        ORDER BY expires_at
        LIMIT 500
    )
    DELETE FROM private.api_rate_limits rl
    USING expired_keys
    WHERE rl.key_hash = expired_keys.key_hash;

    RETURN QUERY SELECT
        v_count <= p_limit,
        GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_expiry - v_now)))::INTEGER);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_api_rate_limit(TEXT, INTEGER, INTEGER)
      FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_api_rate_limit(TEXT, INTEGER, INTEGER)
      TO service_role;
