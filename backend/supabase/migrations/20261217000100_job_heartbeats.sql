-- ClickDrive : supervision des tâches planifiées (« battement de cœur »).
--
-- Constat : les tâches (relances, contrats, GPS, abonnements) sont déclenchées par GitHub Actions, dont la ponctualité n'est
-- pas garantie. Rien ne permettait de savoir, depuis la base, qu'une tâche n'avait plus tourné depuis des heures
-- (seulement un journal `cron.run`, non conservé). Cette migration ajoute, de façon purement additive :
--   * private.job_heartbeats   : une ligne par tâche (dernier début, dernier succès, dernier échec, échecs consécutifs) ;
--   * record_job_heartbeat()   : écriture atomique du résultat d'une exécution (service_role uniquement) ;
--   * list_job_heartbeats()    : lecture pour le contrôle de santé détaillé (service_role uniquement).
-- Aucune donnée personnelle : le message d'erreur est tronqué à 300 caractères et fourni par le serveur, jamais par un client.
--
-- Retour arrière :
--   DROP FUNCTION IF EXISTS public.list_job_heartbeats();
--   DROP FUNCTION IF EXISTS public.record_job_heartbeat(TEXT, TEXT, INTEGER, TEXT);
--   DROP TABLE IF EXISTS private.job_heartbeats;
-- (le code applicatif ignore l'absence de la table : la supervision est alors simplement désactivée.)

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.job_heartbeats (
    job                  TEXT PRIMARY KEY CHECK (job ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
    last_started_at      TIMESTAMPTZ,
    last_success_at      TIMESTAMPTZ,
    last_failure_at      TIMESTAMPTZ,
    last_status          TEXT NOT NULL CHECK (last_status IN ('ok', 'failed')),
    last_duration_ms     INTEGER CHECK (last_duration_ms IS NULL OR last_duration_ms >= 0),
    consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    last_error           TEXT,
    run_count            BIGINT NOT NULL DEFAULT 0,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.job_heartbeats FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_job_heartbeat(
    p_job TEXT,
    p_status TEXT,
    p_duration_ms INTEGER DEFAULT NULL,
    p_error TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, private
AS $$
DECLARE
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF auth.role() <> 'service_role'
       OR p_job !~ '^[a-z0-9][a-z0-9-]{1,63}$'
       OR p_status NOT IN ('ok', 'failed') THEN
        RAISE EXCEPTION 'Invalid job heartbeat' USING ERRCODE = '42501';
    END IF;

    INSERT INTO private.job_heartbeats AS h (
        job, last_started_at, last_success_at, last_failure_at, last_status,
        last_duration_ms, consecutive_failures, last_error, run_count, updated_at
    )
    VALUES (
        p_job,
        v_now,
        CASE WHEN p_status = 'ok' THEN v_now END,
        CASE WHEN p_status = 'failed' THEN v_now END,
        p_status,
        GREATEST(p_duration_ms, 0),
        CASE WHEN p_status = 'failed' THEN 1 ELSE 0 END,
        CASE WHEN p_status = 'failed' THEN left(p_error, 300) END,
        1,
        v_now
    )
    ON CONFLICT (job) DO UPDATE
       SET last_started_at      = v_now,
           last_success_at      = CASE WHEN p_status = 'ok' THEN v_now ELSE h.last_success_at END,
           last_failure_at      = CASE WHEN p_status = 'failed' THEN v_now ELSE h.last_failure_at END,
           last_status          = p_status,
           last_duration_ms     = GREATEST(p_duration_ms, 0),
           consecutive_failures = CASE WHEN p_status = 'failed' THEN h.consecutive_failures + 1 ELSE 0 END,
           last_error           = CASE WHEN p_status = 'failed' THEN left(p_error, 300) ELSE NULL END,
           run_count            = h.run_count + 1,
           updated_at           = v_now;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_job_heartbeats()
RETURNS TABLE (
    job TEXT,
    last_started_at TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    last_status TEXT,
    last_duration_ms INTEGER,
    consecutive_failures INTEGER,
    last_error TEXT,
    run_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, private
AS $$
BEGIN
    IF auth.role() <> 'service_role' THEN
        RAISE EXCEPTION 'Invalid job heartbeat request' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT h.job, h.last_started_at, h.last_success_at, h.last_failure_at, h.last_status,
           h.last_duration_ms, h.consecutive_failures, h.last_error, h.run_count
    FROM private.job_heartbeats h
    ORDER BY h.job;
END;
$$;

REVOKE ALL ON FUNCTION public.record_job_heartbeat(TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_job_heartbeat(TEXT, TEXT, INTEGER, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.list_job_heartbeats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_job_heartbeats() TO service_role;
