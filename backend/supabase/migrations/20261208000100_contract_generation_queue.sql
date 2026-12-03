-- ============================================================================
-- ClickDrive : contrats — file de génération asynchrone, idempotence, historique détaillé, métriques
-- Migration additive : 20261208000100_contract_generation_queue.sql
--
-- 1. FILE. contract_generation_jobs : une demande de génération = une ligne (QUEUED → RUNNING → SUCCEEDED | FAILED | DEAD).
--    Un travailleur (route cron) réserve les lignes avec un bail (FOR UPDATE SKIP LOCKED) : jamais deux travailleurs sur la même ligne ;
--    un bail expiré (travailleur mort) remet la ligne en file. Reprises automatiques avec délai croissant, puis DEAD (à traiter à la main).
-- 2. IDEMPOTENCE. Au plus UNE demande active (QUEUED/RUNNING) par contrat ; une même clé d'idempotence rejouée renvoie la demande existante.
-- 3. HISTORIQUE. Chaque étape (mise en file, démarrage, reprise, succès, échec) écrit un événement contract_events détaillé
--    (tentative, durée, code d'erreur ; jamais de donnée d'identité).
-- 4. MÉTRIQUES. contract_reliability_metrics() : compteurs de la file et des contrats pour les alertes.
--
-- Rollback
--   DROP FUNCTION IF EXISTS public.contract_job_enqueue(UUID, UUID, UUID, BOOLEAN, TEXT);
--   DROP FUNCTION IF EXISTS public.contract_job_claim(INTEGER, INTEGER);
--   DROP FUNCTION IF EXISTS public.contract_job_finish(UUID, TEXT, TEXT, INTEGER);
--   DROP FUNCTION IF EXISTS public.contract_reliability_metrics();
--   DROP TABLE IF EXISTS public.contract_generation_jobs;
-- ============================================================================

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.contract_events') IS NULL OR to_regclass('public.contracts') IS NULL THEN
        RAISE EXCEPTION 'Migration 20261208000100 : appliquez d''abord 20261202000100 (contrats).';
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.contract_generation_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    contract_id UUID NOT NULL,
    agency_id UUID NOT NULL,
    requested_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    regenerate BOOLEAN NOT NULL DEFAULT false,
    idempotency_key TEXT CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 8 AND 120),
    status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'DEAD')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts INTEGER NOT NULL DEFAULT 4 CHECK (max_attempts BETWEEN 1 AND 10),
    run_after TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_until TIMESTAMPTZ,
    last_error_code TEXT CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_]{1,60}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
    CONSTRAINT contract_generation_jobs_contract_fk FOREIGN KEY (contract_id, agency_id)
        REFERENCES public.contracts (id, agency_id) ON DELETE CASCADE
);

-- Au plus une demande active par contrat (idempotence) ; une clé rejouée ne crée rien
CREATE UNIQUE INDEX IF NOT EXISTS uq_contract_jobs_active
    ON public.contract_generation_jobs (contract_id) WHERE status IN ('QUEUED', 'RUNNING');
CREATE UNIQUE INDEX IF NOT EXISTS uq_contract_jobs_idempotency
    ON public.contract_generation_jobs (contract_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contract_jobs_due
    ON public.contract_generation_jobs (run_after) WHERE status IN ('QUEUED', 'RUNNING');
CREATE INDEX IF NOT EXISTS idx_contract_jobs_contract
    ON public.contract_generation_jobs (contract_id, created_at DESC);

ALTER TABLE public.contract_generation_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contract_generation_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.contract_generation_jobs TO authenticated;
GRANT ALL ON public.contract_generation_jobs TO service_role;

DROP POLICY IF EXISTS "Members read contract generation jobs" ON public.contract_generation_jobs;
CREATE POLICY "Members read contract generation jobs"
    ON public.contract_generation_jobs FOR SELECT TO authenticated
    USING (public.has_agency_permission(agency_id, 'contracts.read'));

-- Mise en file (idempotente). Retourne la demande active existante au lieu d'en créer une seconde.
CREATE OR REPLACE FUNCTION public.contract_job_enqueue(
    p_contract_id UUID,
    p_agency_id UUID,
    p_actor_id UUID,
    p_regenerate BOOLEAN DEFAULT false,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_c public.contracts%ROWTYPE;
    v_job public.contract_generation_jobs%ROWTYPE;
BEGIN
    SELECT * INTO v_c FROM public.contracts WHERE id = p_contract_id AND agency_id = p_agency_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;

    -- Même clé : même demande, quel que soit son état
    IF p_idempotency_key IS NOT NULL THEN
        SELECT * INTO v_job FROM public.contract_generation_jobs
         WHERE contract_id = p_contract_id AND idempotency_key = p_idempotency_key;
        IF FOUND THEN
            RETURN jsonb_build_object('ok', true, 'jobId', v_job.id, 'status', v_job.status, 'duplicate', true);
        END IF;
    END IF;

    -- Une demande est déjà en cours pour ce contrat
    SELECT * INTO v_job FROM public.contract_generation_jobs
     WHERE contract_id = p_contract_id AND status IN ('QUEUED', 'RUNNING');
    IF FOUND THEN
        RETURN jsonb_build_object('ok', true, 'jobId', v_job.id, 'status', v_job.status, 'duplicate', true);
    END IF;

    -- Seuls les états qui permettent une génération (ou une régénération avant signature) sont acceptés
    IF v_c.status NOT IN ('READY_FOR_GENERATION', 'GENERATED', 'UNDER_REVIEW', 'READY_FOR_SIGNATURE') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'transition_conflict', 'status', v_c.status);
    END IF;
    IF v_c.status <> 'READY_FOR_GENERATION' AND NOT COALESCE(p_regenerate, false) THEN
        RETURN jsonb_build_object('ok', true, 'jobId', NULL, 'status', v_c.status, 'alreadyGenerated', true);
    END IF;

    INSERT INTO public.contract_generation_jobs (contract_id, agency_id, requested_by, regenerate, idempotency_key)
    VALUES (p_contract_id, p_agency_id, p_actor_id, COALESCE(p_regenerate, false), p_idempotency_key)
    RETURNING * INTO v_job;

    INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, from_status, to_status, metadata)
    VALUES (p_contract_id, p_agency_id, p_actor_id, 'GENERATION_QUEUED', v_c.status, v_c.status,
            jsonb_build_object('jobId', v_job.id, 'regenerate', v_job.regenerate));

    RETURN jsonb_build_object('ok', true, 'jobId', v_job.id, 'status', v_job.status, 'duplicate', false);
END;
$$;

-- Réservation de demandes par un travailleur : bail court, jamais deux travailleurs sur la même ligne.
-- Un bail expiré (RUNNING) est repris comme une tentative échouée.
CREATE OR REPLACE FUNCTION public.contract_job_claim(
    p_limit INTEGER DEFAULT 5,
    p_lease_seconds INTEGER DEFAULT 120
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_job public.contract_generation_jobs%ROWTYPE;
    v_out JSONB := '[]'::JSONB;
    v_ids UUID[];
BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 20 OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 900 THEN
        RAISE EXCEPTION 'CONTRACT_JOB_CLAIM_INVALID' USING ERRCODE = '22023';
    END IF;

    -- Baux expirés : le travailleur est mort ou trop lent (la génération elle-même est protégée par le jeton de verrouillage)
    UPDATE public.contract_generation_jobs
       SET status = CASE WHEN attempts >= max_attempts THEN 'DEAD' ELSE 'QUEUED' END,
           last_error_code = 'LEASE_EXPIRED', locked_until = NULL,
           run_after = now() + make_interval(secs => LEAST(attempts * 60, 900)),
           finished_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END
     WHERE status = 'RUNNING' AND locked_until < now();

    SELECT array_agg(id) INTO v_ids FROM (
        SELECT id FROM public.contract_generation_jobs
         WHERE status = 'QUEUED' AND run_after <= now()
         ORDER BY run_after, created_at
         LIMIT p_limit
         FOR UPDATE SKIP LOCKED
    ) q;

    IF v_ids IS NULL THEN
        RETURN v_out;
    END IF;

    FOR v_job IN
        UPDATE public.contract_generation_jobs
           SET status = 'RUNNING', attempts = attempts + 1, started_at = now(),
               locked_until = now() + make_interval(secs => p_lease_seconds)
         WHERE id = ANY(v_ids)
        RETURNING *
    LOOP
        INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, metadata)
        VALUES (v_job.contract_id, v_job.agency_id, NULL, 'GENERATION_STARTED',
                jsonb_build_object('jobId', v_job.id, 'attempt', v_job.attempts));
        v_out := v_out || jsonb_build_array(jsonb_build_object(
            'jobId', v_job.id, 'contractId', v_job.contract_id, 'agencyId', v_job.agency_id,
            'actorId', v_job.requested_by, 'regenerate', v_job.regenerate, 'attempt', v_job.attempts,
            'maxAttempts', v_job.max_attempts));
    END LOOP;

    RETURN v_out;
END;
$$;

-- Fin d'une tentative : SUCCEEDED, RETRY (délai croissant, plafonné) ou FAILED (échec définitif, ex. modèle invalide).
-- Au-delà de max_attempts, RETRY devient DEAD.
CREATE OR REPLACE FUNCTION public.contract_job_finish(
    p_job_id UUID,
    p_outcome TEXT,
    p_error_code TEXT DEFAULT NULL,
    p_retry_in_seconds INTEGER DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_job public.contract_generation_jobs%ROWTYPE;
    v_status TEXT;
    v_duration INTEGER;
    v_event TEXT;
BEGIN
    IF p_outcome NOT IN ('SUCCEEDED', 'RETRY', 'FAILED') THEN
        RAISE EXCEPTION 'CONTRACT_JOB_OUTCOME_INVALID' USING ERRCODE = '22023';
    END IF;
    IF p_error_code IS NOT NULL AND p_error_code !~ '^[A-Za-z0-9_]{1,60}$' THEN
        RAISE EXCEPTION 'CONTRACT_JOB_ERROR_CODE_INVALID' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_job FROM public.contract_generation_jobs WHERE id = p_job_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF v_job.status <> 'RUNNING' THEN
        -- Bail repris par un autre travailleur ou demande déjà close : sans effet
        RETURN jsonb_build_object('ok', false, 'code', 'job_not_running', 'status', v_job.status);
    END IF;

    v_duration := LEAST(GREATEST(floor(extract(epoch FROM (now() - COALESCE(v_job.started_at, now()))) * 1000), 0), 2147483647)::INTEGER;
    v_status := CASE
        WHEN p_outcome = 'SUCCEEDED' THEN 'SUCCEEDED'
        WHEN p_outcome = 'FAILED' THEN 'FAILED'
        WHEN v_job.attempts >= v_job.max_attempts THEN 'DEAD'
        ELSE 'QUEUED' END;

    UPDATE public.contract_generation_jobs
       SET status = v_status, locked_until = NULL, duration_ms = v_duration,
           last_error_code = CASE WHEN p_outcome = 'SUCCEEDED' THEN NULL ELSE p_error_code END,
           run_after = CASE WHEN v_status = 'QUEUED' THEN now() + make_interval(secs => LEAST(GREATEST(COALESCE(p_retry_in_seconds, 60), 5), 900) * v_job.attempts) ELSE run_after END,
           finished_at = CASE WHEN v_status = 'QUEUED' THEN NULL ELSE now() END
     WHERE id = p_job_id;

    v_event := CASE v_status WHEN 'SUCCEEDED' THEN 'GENERATION_SUCCEEDED' WHEN 'QUEUED' THEN 'GENERATION_RETRY_SCHEDULED' WHEN 'DEAD' THEN 'GENERATION_ABANDONED' ELSE 'GENERATION_FAILED' END;
    INSERT INTO public.contract_events (contract_id, agency_id, actor_id, event_type, metadata)
    VALUES (v_job.contract_id, v_job.agency_id, NULL, v_event,
            jsonb_strip_nulls(jsonb_build_object('jobId', v_job.id, 'attempt', v_job.attempts, 'durationMs', v_duration, 'errorCode', p_error_code)));

    RETURN jsonb_build_object('ok', true, 'status', v_status, 'attempt', v_job.attempts);
END;
$$;

-- Compteurs pour les alertes (lecture seule, aucune donnée d'identité)
CREATE OR REPLACE FUNCTION public.contract_reliability_metrics()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_queued INTEGER; v_running INTEGER; v_dead INTEGER; v_failed_24h INTEGER; v_ok_24h INTEGER;
    v_oldest_queued_s INTEGER; v_stuck_generating INTEGER; v_p95 INTEGER; v_retrying INTEGER;
BEGIN
    SELECT count(*) FILTER (WHERE status = 'QUEUED'),
           count(*) FILTER (WHERE status = 'RUNNING'),
           count(*) FILTER (WHERE status = 'DEAD'),
           count(*) FILTER (WHERE status IN ('FAILED', 'DEAD') AND finished_at > now() - interval '24 hours'),
           count(*) FILTER (WHERE status = 'SUCCEEDED' AND finished_at > now() - interval '24 hours'),
           count(*) FILTER (WHERE status = 'QUEUED' AND attempts > 0),
           COALESCE(floor(extract(epoch FROM (now() - min(created_at) FILTER (WHERE status = 'QUEUED' AND run_after <= now()))))::INTEGER, 0)
      INTO v_queued, v_running, v_dead, v_failed_24h, v_ok_24h, v_retrying, v_oldest_queued_s
      FROM public.contract_generation_jobs;

    SELECT count(*)::INTEGER INTO v_stuck_generating
      FROM public.contracts WHERE status = 'GENERATING' AND updated_at < now() - interval '15 minutes';

    SELECT COALESCE(percentile_disc(0.95) WITHIN GROUP (ORDER BY duration_ms), 0)::INTEGER INTO v_p95
      FROM public.contract_generation_jobs WHERE status = 'SUCCEEDED' AND finished_at > now() - interval '24 hours';

    RETURN jsonb_build_object(
        'queued', v_queued, 'running', v_running, 'retrying', v_retrying, 'dead', v_dead,
        'failed24h', v_failed_24h, 'succeeded24h', v_ok_24h,
        'oldestQueuedSeconds', v_oldest_queued_s, 'stuckGenerating', v_stuck_generating,
        'p95DurationMs', v_p95);
END;
$$;

REVOKE ALL ON FUNCTION public.contract_job_enqueue(UUID, UUID, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_job_claim(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_job_finish(UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_reliability_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_job_enqueue(UUID, UUID, UUID, BOOLEAN, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_job_claim(INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_job_finish(UUID, TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_reliability_metrics() TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
