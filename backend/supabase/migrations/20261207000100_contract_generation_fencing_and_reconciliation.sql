-- ============================================================================
-- ClickDrive : contrats — jeton de verrouillage (fencing) de la génération + réconciliation Storage / PostgreSQL
-- Migration additive : 20261207000100_contract_generation_fencing_and_reconciliation.sql
--
-- 1. FENCING. Une génération qui traîne (processus lent, plus de 10 minutes) peut être libérée par
--    contract_reset_stale_generation puis remplacée par une seconde génération. Avant ce correctif, la première, en finissant,
--    passait quand même GENERATING → GENERATED (la garde ne contrôlait que le statut) et écrasait le résultat de la seconde.
--    Le compteur `generation_count`, incrémenté à chaque passage en GENERATING, sert de jeton : une génération ne peut
--    terminer ou abandonner QUE si le compteur est encore le sien, et le fichier doit porter son numéro.
-- 2. RÉCONCILIATION. contract_storage_reconciliation() compare le bucket privé et la base (lecture seule) : fichiers sans ligne,
--    lignes sans fichier. La suppression des fichiers se fait par l'API Storage (jamais en SQL, qui laisserait les octets).
--
-- Rollback
--   DROP FUNCTION IF EXISTS public.contract_complete_generation(UUID, INTEGER, UUID, TEXT, TEXT, INTEGER);
--   DROP FUNCTION IF EXISTS public.contract_abort_generation(UUID, INTEGER, TEXT);
--   DROP FUNCTION IF EXISTS public.contract_begin_generation(UUID, UUID, JSONB);
--   DROP FUNCTION IF EXISTS public.contract_storage_reconciliation(INTEGER, INTEGER);
-- ============================================================================

BEGIN;

DO $$
BEGIN
    IF to_regprocedure('public.contract_transition(uuid,text,uuid,text,text,text,integer,text,text,jsonb,text[],jsonb)') IS NULL THEN
        RAISE EXCEPTION 'Migration 20261207000100 : appliquez d''abord 20261202000300 (contract_transition).';
    END IF;
END;
$$;

-- Début d'une génération : READY_FOR_GENERATION → GENERATING ET lecture du jeton dans le MÊME appel (une seule transaction, ligne verrouillée).
-- Lire le compteur après coup, par une requête séparée, laisserait une génération concurrente s'intercaler et faire prendre son jeton à l'autre.
CREATE OR REPLACE FUNCTION public.contract_begin_generation(
    p_contract_id UUID,
    p_actor_id UUID,
    p_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_result JSONB;
    v_generation INTEGER;
BEGIN
    v_result := public.contract_transition(p_contract_id, 'GENERATING', p_actor_id, 'READY_FOR_GENERATION', NULL, NULL, NULL, NULL, NULL, p_snapshot);
    IF COALESCE((v_result->>'ok')::BOOLEAN, false) IS NOT TRUE THEN
        RETURN v_result;
    END IF;
    SELECT generation_count INTO v_generation FROM public.contracts WHERE id = p_contract_id;
    RETURN v_result || jsonb_build_object('generation', v_generation);
END;
$$;

-- Fin d'une génération : seulement si elle est toujours la génération courante, avec un fichier de SON numéro
CREATE OR REPLACE FUNCTION public.contract_complete_generation(
    p_contract_id UUID,
    p_generation INTEGER,
    p_actor_id UUID,
    p_file_path TEXT,
    p_file_sha256 TEXT,
    p_file_size INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_c public.contracts%ROWTYPE;
    v_prefix TEXT;
BEGIN
    SELECT * INTO v_c FROM public.contracts WHERE id = p_contract_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF v_c.status <> 'GENERATING' THEN
        RETURN jsonb_build_object('ok', false, 'code', 'transition_conflict', 'status', v_c.status);
    END IF;
    IF p_generation IS NULL OR p_generation < 1 OR p_generation <> v_c.generation_count THEN
        RETURN jsonb_build_object('ok', false, 'code', 'stale_generation', 'current', v_c.generation_count);
    END IF;
    v_prefix := 'generated/' || v_c.agency_id || '/' || v_c.booking_id || '/' || v_c.id || '/contract-' || p_generation || '.';
    IF p_file_path IS NULL OR left(p_file_path, length(v_prefix)) <> v_prefix
       OR substr(p_file_path, length(v_prefix) + 1) NOT IN ('pdf', 'docx') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'file_invalid');
    END IF;
    RETURN public.contract_transition(p_contract_id, 'GENERATED', p_actor_id, 'GENERATING', p_file_path, p_file_sha256, p_file_size);
END;
$$;

-- Abandon d'une génération : ne touche le contrat que si la génération est toujours la courante (sinon sans effet)
CREATE OR REPLACE FUNCTION public.contract_abort_generation(
    p_contract_id UUID,
    p_generation INTEGER,
    p_error_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_c public.contracts%ROWTYPE;
BEGIN
    SELECT * INTO v_c FROM public.contracts WHERE id = p_contract_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'code', 'not_found');
    END IF;
    IF v_c.status <> 'GENERATING' OR p_generation IS NULL OR p_generation <> v_c.generation_count THEN
        RETURN jsonb_build_object('ok', false, 'code', 'stale_generation', 'status', v_c.status, 'current', v_c.generation_count);
    END IF;
    RETURN public.contract_transition(p_contract_id, 'READY_FOR_GENERATION', NULL, 'GENERATING', NULL, NULL, NULL, NULL, p_error_code);
END;
$$;

-- Écarts entre le bucket privé et la base (lecture seule). Seuls des fichiers `generated/` sont proposés à la suppression :
--   • non référencés par un contrat, plus vieux que le délai, et dont le contrat n'est pas en cours de génération ;
--   • `signed/` et `templates/` non référencés sont SIGNALÉS seulement (pièces à conserver tant qu'un humain n'a pas tranché).
CREATE OR REPLACE FUNCTION public.contract_storage_reconciliation(
    p_min_age_minutes INTEGER DEFAULT 1440,
    p_limit INTEGER DEFAULT 500
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, storage, pg_temp
AS $$
DECLARE
    v_cutoff TIMESTAMPTZ;
    v_generated JSONB;
    v_signed JSONB;
    v_templates JSONB;
    v_missing JSONB;
BEGIN
    IF p_min_age_minutes IS NULL OR p_min_age_minutes < 5 OR p_min_age_minutes > 43200 THEN
        RAISE EXCEPTION 'CONTRACT_RECONCILE_AGE_INVALID' USING ERRCODE = '22023';
    END IF;
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 2000 THEN
        RAISE EXCEPTION 'CONTRACT_RECONCILE_LIMIT_INVALID' USING ERRCODE = '22023';
    END IF;
    v_cutoff := now() - make_interval(mins => p_min_age_minutes);

    SELECT COALESCE(jsonb_agg(name ORDER BY created_at), '[]'::JSONB) INTO v_generated FROM (
        SELECT o.name, o.created_at FROM storage.objects o
         WHERE o.bucket_id = 'clickdrive-contracts' AND o.name LIKE 'generated/%' AND o.created_at < v_cutoff
           AND NOT EXISTS (SELECT 1 FROM public.contracts c WHERE c.generated_file_path = o.name)
           AND NOT EXISTS (
               SELECT 1 FROM public.contracts c
                WHERE c.status = 'GENERATING'
                  AND o.name LIKE 'generated/' || c.agency_id || '/' || c.booking_id || '/' || c.id || '/%')
         ORDER BY o.created_at LIMIT p_limit
    ) g;

    SELECT COALESCE(jsonb_agg(name ORDER BY created_at), '[]'::JSONB) INTO v_signed FROM (
        SELECT o.name, o.created_at FROM storage.objects o
         WHERE o.bucket_id = 'clickdrive-contracts' AND o.name LIKE 'signed/%' AND o.created_at < v_cutoff
           AND NOT EXISTS (SELECT 1 FROM public.contracts c WHERE c.signed_file_path = o.name)
         ORDER BY o.created_at LIMIT p_limit
    ) s;

    SELECT COALESCE(jsonb_agg(name ORDER BY created_at), '[]'::JSONB) INTO v_templates FROM (
        SELECT o.name, o.created_at FROM storage.objects o
         WHERE o.bucket_id = 'clickdrive-contracts' AND o.name LIKE 'templates/%' AND o.created_at < v_cutoff
           AND NOT EXISTS (SELECT 1 FROM public.agency_contract_template_versions v WHERE v.original_file_path = o.name)
         ORDER BY o.created_at LIMIT p_limit
    ) t;

    -- Lignes dont le fichier a disparu : la plus grave (contrat sans pièce) ; jamais corrigé automatiquement
    SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', kind, 'id', id, 'path', path)), '[]'::JSONB) INTO v_missing FROM (
        SELECT 'generated' AS kind, c.id, c.generated_file_path AS path FROM public.contracts c
         WHERE c.generated_file_path IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'clickdrive-contracts' AND o.name = c.generated_file_path)
        UNION ALL
        SELECT 'signed', c.id, c.signed_file_path FROM public.contracts c
         WHERE c.signed_file_path IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'clickdrive-contracts' AND o.name = c.signed_file_path)
        UNION ALL
        SELECT 'template', v.id, v.original_file_path FROM public.agency_contract_template_versions v
         WHERE NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'clickdrive-contracts' AND o.name = v.original_file_path)
        LIMIT p_limit
    ) m;

    RETURN jsonb_build_object(
        'ok', true,
        'unreferencedGenerated', v_generated,
        'unreferencedSigned', v_signed,
        'unreferencedTemplates', v_templates,
        'missingObjects', v_missing
    );
END;
$$;

REVOKE ALL ON FUNCTION public.contract_complete_generation(UUID, INTEGER, UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
-- Index de la réconciliation (anti-jointures sur les chemins de fichiers) et des métriques (contrats bloqués)
CREATE INDEX IF NOT EXISTS idx_contracts_generated_path ON public.contracts (generated_file_path) WHERE generated_file_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contracts_signed_path ON public.contracts (signed_file_path) WHERE signed_file_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contract_versions_original_path ON public.agency_contract_template_versions (original_file_path);
CREATE INDEX IF NOT EXISTS idx_contracts_generating ON public.contracts (updated_at) WHERE status = 'GENERATING';

REVOKE ALL ON FUNCTION public.contract_begin_generation(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_abort_generation(UUID, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.contract_storage_reconciliation(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_complete_generation(UUID, INTEGER, UUID, TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_begin_generation(UUID, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_abort_generation(UUID, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.contract_storage_reconciliation(INTEGER, INTEGER) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
