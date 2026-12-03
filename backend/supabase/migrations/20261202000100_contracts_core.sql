-- ============================================================================
-- ClickDrive : contrats de location multi-agences — schéma, permissions, RLS
-- Migration additive : 20261202000100_contracts_core.sql
--
-- Décisions structurantes (voir docs/contrats-agences.md) :
--   * chaque agence possède ses propres modèles de contrat ; ClickDrive n'impose aucun texte juridique ;
--   * un modèle a des VERSIONS. Une version est modifiable tant qu'elle n'est pas « finalisée » (assistant
--     de configuration) ; une fois finalisée, elle et ses champs / clauses sont immuables (déclencheurs) ;
--   * un contrat généré référence la version exacte et conserve des instantanés ; modifier un modèle ne
--     change jamais un contrat existant ; un contrat signé ne peut plus être remplacé ni réécrit ;
--   * les contrats et pièces d'identité sont des données sensibles : aucune écriture directe par les sessions
--     utilisateur (serveur uniquement), lecture sous RLS par permission, instantané des données client et
--     détails d'identité accessibles par le serveur seulement ;
--   * le Super Admin n'a AUCUN accès implicite aux contrats (même règle que le suivi GPS) ;
--   * les statuts du contrat sont distincts de ceux de la réservation.
--
-- Les fonctions (transitions, création idempotente, finalisation, activation) sont dans la migration
-- 20261202000300_contracts_functions.sql ; le stockage privé dans 20261202000200_contracts_storage.sql.
--
-- Rollback
--   DROP TABLE IF EXISTS public.contract_events, public.contracts, public.contract_customer_details,
--     public.contract_clauses, public.agency_contract_field_mappings,
--     public.agency_contract_template_versions, public.agency_contract_templates CASCADE;
--   DELETE FROM public.role_permissions WHERE permission_key LIKE 'contracts.%';
--   DELETE FROM public.permissions WHERE permission_key LIKE 'contracts.%';
--   puis réappliquer has_agency_permission() de 20261119000100.
-- ============================================================================

BEGIN;

DO $$
DECLARE
    v_missing TEXT;
BEGIN
    SELECT string_agg(t, ', ') INTO v_missing
      FROM unnest(ARRAY[
          'public.agencies', 'public.bookings', 'public.vehicles', 'public.profiles', 'public.audit_logs',
          'public.permissions', 'public.role_permissions', 'public.agency_members'
      ]) AS t
     WHERE to_regclass(t) IS NULL;
    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION 'Migration 20261202000100 : tables absentes de cette base (%).', v_missing
            USING HINT = 'Appliquez d''abord le schéma de base puis les migrations précédentes, dans l''ordre de leur nom.';
    END IF;
    IF to_regprocedure('public.has_agency_permission(uuid,text)') IS NULL
       OR to_regprocedure('public.is_super_admin()') IS NULL THEN
        RAISE EXCEPTION 'Migration 20261202000100 : fonctions de droits absentes (20261010000100_agency_access_control.sql).';
    END IF;
END;
$$;

-- ------------------------------------------------------------------------
-- 1. Permissions et matrice de rôles
-- ------------------------------------------------------------------------
INSERT INTO public.permissions (permission_key, description) VALUES
    ('contracts.read', 'Consulter les modèles et les contrats de location de l’agence'),
    ('contracts.manage', 'Gérer les modèles de contrat de l’agence (import, champs, clauses, activation)'),
    ('contracts.generate', 'Générer et relire les contrats de location'),
    ('contracts.sign', 'Confirmer la signature physique et déposer le contrat signé'),
    ('contracts.archive', 'Archiver ou annuler un contrat de location')
ON CONFLICT (permission_key) DO UPDATE SET description = EXCLUDED.description;

-- agency_admin : tout ; agency_manager et agency_agent : lecture, génération, signature (remise du véhicule) ;
-- viewer : aucun accès (les contrats contiennent des données d'identité). super_admin n'est volontairement PAS ajouté.
INSERT INTO public.role_permissions (role_key, permission_key) VALUES
    ('agency_admin', 'contracts.read'),
    ('agency_admin', 'contracts.manage'),
    ('agency_admin', 'contracts.generate'),
    ('agency_admin', 'contracts.sign'),
    ('agency_admin', 'contracts.archive'),
    ('agency_manager', 'contracts.read'),
    ('agency_manager', 'contracts.generate'),
    ('agency_manager', 'contracts.sign'),
    ('agency_agent', 'contracts.read'),
    ('agency_agent', 'contracts.generate'),
    ('agency_agent', 'contracts.sign')
ON CONFLICT DO NOTHING;

-- Le Super Admin garde ses droits globaux, sauf sur le suivi GPS (migration précédente) et les contrats
CREATE OR REPLACE FUNCTION public.has_agency_permission(
    p_agency_id UUID,
    p_permission TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT (public.is_super_admin()
            AND p_permission NOT LIKE 'tracking.%'
            AND p_permission NOT LIKE 'contracts.%')
       OR EXISTS (
           SELECT 1
           FROM public.agency_members am
           JOIN public.agencies a ON a.id = am.agency_id
           JOIN public.role_permissions rp ON rp.role_key = am.role
           WHERE am.agency_id = p_agency_id
             AND am.user_id = auth.uid()
             AND am.status = 'ACTIVE'
             AND a.status = 'ACTIVE'
             AND a.archived_at IS NULL
             AND rp.permission_key = p_permission
       );
$$;

-- Même règle pour un utilisateur donné (sans session) : le serveur revérifie l'acteur dans les fonctions
CREATE OR REPLACE FUNCTION public.user_has_agency_permission(
    p_user_id UUID,
    p_agency_id UUID,
    p_permission TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT p_user_id IS NOT NULL
       AND EXISTS (
           SELECT 1
           FROM public.agency_members am
           JOIN public.agencies a ON a.id = am.agency_id
           JOIN public.role_permissions rp ON rp.role_key = am.role
           WHERE am.agency_id = p_agency_id
             AND am.user_id = p_user_id
             AND am.status = 'ACTIVE'
             AND a.status = 'ACTIVE'
             AND a.archived_at IS NULL
             AND rp.permission_key = p_permission
       );
$$;

REVOKE ALL ON FUNCTION public.user_has_agency_permission(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_has_agency_permission(UUID, UUID, TEXT) TO service_role;

-- ------------------------------------------------------------------------
-- 2. Clés composites : cohérence agence ↔ réservation (aucune référence entre agences)
-- ------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'bookings_id_agency_id_key' AND conrelid = 'public.bookings'::regclass
    ) THEN
        ALTER TABLE public.bookings ADD CONSTRAINT bookings_id_agency_id_key UNIQUE (id, agency_id);
    END IF;
END $$;

-- ------------------------------------------------------------------------
-- 3. Modèles de contrat
-- ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_contract_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE RESTRICT,
    name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
    vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('CAR', 'MOTORCYCLE')),
    language TEXT NOT NULL CHECK (language IN ('fr', 'en', 'es', 'de', 'nl', 'ar')),
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED')),
    active_version_id UUID,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT agency_contract_templates_id_agency_key UNIQUE (id, agency_id),
    CONSTRAINT agency_contract_templates_active_needs_version CHECK (status <> 'ACTIVE' OR active_version_id IS NOT NULL)
);

-- Règle de sélection explicite : au plus UN modèle actif par agence, type de véhicule et langue
CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_contract_templates_active
    ON public.agency_contract_templates (agency_id, vehicle_type, language)
    WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_agency_contract_templates_agency
    ON public.agency_contract_templates (agency_id, status);

CREATE TABLE IF NOT EXISTS public.agency_contract_template_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID NOT NULL,
    agency_id UUID NOT NULL,
    version_number INTEGER NOT NULL CHECK (version_number >= 1),
    original_file_path TEXT NOT NULL CHECK (char_length(original_file_path) BETWEEN 10 AND 400),
    original_file_name TEXT NOT NULL CHECK (char_length(original_file_name) BETWEEN 1 AND 200),
    original_file_sha256 TEXT NOT NULL CHECK (original_file_sha256 ~ '^[0-9a-f]{64}$'),
    original_file_size INTEGER NOT NULL CHECK (original_file_size > 0),
    file_format TEXT NOT NULL CHECK (file_format IN ('DOCX', 'PDF_ACROFORM', 'PDF_OVERLAY')),
    page_count INTEGER CHECK (page_count IS NULL OR page_count BETWEEN 1 AND 200),
    mapping_config JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(mapping_config) = 'object'),
    customization_config JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(customization_config) = 'object'),
    change_summary TEXT CHECK (change_summary IS NULL OR char_length(change_summary) <= 500),
    -- NULL : brouillon en cours de configuration ; renseigné : version figée, immuable pour toujours
    finalized_at TIMESTAMPTZ,
    finalized_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT agency_contract_template_versions_number_key UNIQUE (template_id, version_number),
    CONSTRAINT agency_contract_template_versions_id_agency_key UNIQUE (id, agency_id),
    CONSTRAINT agency_contract_template_versions_id_template_key UNIQUE (id, template_id),
    CONSTRAINT agency_contract_template_versions_template_fk
        FOREIGN KEY (template_id, agency_id)
        REFERENCES public.agency_contract_templates (id, agency_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_agency_contract_template_versions_template
    ON public.agency_contract_template_versions (template_id, version_number DESC);

-- La version active appartient au même modèle (clé composite ; sans effet tant qu'elle est NULL)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'agency_contract_templates_active_version_fk'
          AND conrelid = 'public.agency_contract_templates'::regclass
    ) THEN
        ALTER TABLE public.agency_contract_templates
            ADD CONSTRAINT agency_contract_templates_active_version_fk
            FOREIGN KEY (active_version_id, id)
            REFERENCES public.agency_contract_template_versions (id, template_id)
            ON DELETE RESTRICT DEFERRABLE INITIALLY IMMEDIATE;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.agency_contract_field_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_version_id UUID NOT NULL,
    agency_id UUID NOT NULL,
    field_key TEXT NOT NULL CHECK (field_key ~ '^[A-Za-z0-9_.\-]{1,80}$'),
    -- Chemin source : liste blanche vérifiée par l'application ; la base impose seulement la forme
    source_path TEXT NOT NULL CHECK (source_path ~ '^(agency|customer|vehicle|booking)\.[a-z_]{1,60}$'),
    mapping_type TEXT NOT NULL CHECK (mapping_type IN ('PLACEHOLDER', 'ACROFORM_FIELD', 'OVERLAY')),
    required BOOLEAN NOT NULL DEFAULT false,
    target_configuration JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(target_configuration) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT agency_contract_field_mappings_key UNIQUE (template_version_id, field_key),
    CONSTRAINT agency_contract_field_mappings_version_fk
        FOREIGN KEY (template_version_id, agency_id)
        REFERENCES public.agency_contract_template_versions (id, agency_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.contract_clauses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_version_id UUID NOT NULL,
    agency_id UUID NOT NULL,
    title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
    content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 20000),
    position INTEGER NOT NULL CHECK (position >= 0),
    is_enabled BOOLEAN NOT NULL DEFAULT true,
    -- ORIGINAL : clause du document importé ; AGENCY_ADDED : ajoutée par l'agence dans ClickDrive
    origin TEXT NOT NULL DEFAULT 'AGENCY_ADDED' CHECK (origin IN ('ORIGINAL', 'AGENCY_ADDED')),
    -- Modifier le contenu d'une clause d'origine exige une confirmation explicite, tracée
    content_modified BOOLEAN NOT NULL DEFAULT false,
    modification_confirmed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    modification_confirmed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT contract_clauses_position_key UNIQUE (template_version_id, position),
    CONSTRAINT contract_clauses_modification_confirmed
        CHECK (NOT content_modified OR (modification_confirmed_by IS NOT NULL AND modification_confirmed_at IS NOT NULL)),
    CONSTRAINT contract_clauses_version_fk
        FOREIGN KEY (template_version_id, agency_id)
        REFERENCES public.agency_contract_template_versions (id, agency_id) ON DELETE RESTRICT
);

-- ------------------------------------------------------------------------
-- 4. Informations client complémentaires (absentes de la réservation)
-- ------------------------------------------------------------------------
-- Aucune lecture ni écriture par les sessions utilisateur : le serveur (service-role) les lit après contrôle des droits.
CREATE TABLE IF NOT EXISTS public.contract_customer_details (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID NOT NULL,
    booking_id UUID NOT NULL,
    passport_number TEXT CHECK (passport_number IS NULL OR char_length(passport_number) BETWEEN 4 AND 30),
    customer_address TEXT CHECK (customer_address IS NULL OR char_length(customer_address) BETWEEN 5 AND 300),
    license_issue_date DATE,
    license_category TEXT CHECK (license_category IS NULL OR char_length(license_category) BETWEEN 1 AND 20),
    provided_by TEXT NOT NULL DEFAULT 'CUSTOMER' CHECK (provided_by IN ('CUSTOMER', 'AGENCY')),
    provided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT contract_customer_details_booking_key UNIQUE (booking_id),
    CONSTRAINT contract_customer_details_booking_fk
        FOREIGN KEY (booking_id, agency_id)
        REFERENCES public.bookings (id, agency_id) ON DELETE RESTRICT
);

-- ------------------------------------------------------------------------
-- 5. Contrats
-- ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contracts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID NOT NULL,
    booking_id UUID NOT NULL,
    template_id UUID NOT NULL,
    template_version_id UUID NOT NULL,
    contract_reference TEXT NOT NULL UNIQUE CHECK (contract_reference ~ '^CTR-[0-9]{8}-[A-Z0-9]{6}$'),
    status TEXT NOT NULL DEFAULT 'PENDING_CUSTOMER_INFO' CHECK (status IN (
        'PENDING_CUSTOMER_INFO', 'READY_FOR_GENERATION', 'GENERATING', 'GENERATED', 'UNDER_REVIEW',
        'READY_FOR_SIGNATURE', 'SIGNED', 'ARCHIVED', 'VOIDED'
    )),
    -- Remplacement explicite : le contrat remplacé reste intact (VOIDED) et conservé
    supersedes_contract_id UUID REFERENCES public.contracts(id) ON DELETE RESTRICT,
    idempotency_key TEXT CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 8 AND 120),
    missing_fields TEXT[] NOT NULL DEFAULT '{}',
    -- Instantanés : données du contrat (sensibles : serveur seulement), mappings et personnalisation utilisés
    contract_data_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(contract_data_snapshot) = 'object'),
    mapping_config_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(mapping_config_snapshot) = 'object'),
    customization_config_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(customization_config_snapshot) = 'object'),
    generation_count INTEGER NOT NULL DEFAULT 0 CHECK (generation_count >= 0),
    generated_file_path TEXT,
    generated_file_sha256 TEXT CHECK (generated_file_sha256 IS NULL OR generated_file_sha256 ~ '^[0-9a-f]{64}$'),
    generated_file_size INTEGER CHECK (generated_file_size IS NULL OR generated_file_size > 0),
    generated_at TIMESTAMPTZ,
    generated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    -- Dernier échec de génération : code court et stable, jamais de message interne ni de contenu
    last_error_code TEXT CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Z0-9_]{3,60}$'),
    signed_file_path TEXT,
    signed_file_sha256 TEXT CHECK (signed_file_sha256 IS NULL OR signed_file_sha256 ~ '^[0-9a-f]{64}$'),
    signed_at TIMESTAMPTZ,
    signed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    voided_at TIMESTAMPTZ,
    voided_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    void_reason TEXT CHECK (void_reason IS NULL OR char_length(void_reason) BETWEEN 3 AND 500),
    archived_at TIMESTAMPTZ,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT contracts_id_agency_key UNIQUE (id, agency_id),
    CONSTRAINT contracts_booking_fk FOREIGN KEY (booking_id, agency_id)
        REFERENCES public.bookings (id, agency_id) ON DELETE RESTRICT,
    CONSTRAINT contracts_template_fk FOREIGN KEY (template_id, agency_id)
        REFERENCES public.agency_contract_templates (id, agency_id) ON DELETE RESTRICT,
    CONSTRAINT contracts_version_fk FOREIGN KEY (template_version_id, agency_id)
        REFERENCES public.agency_contract_template_versions (id, agency_id) ON DELETE RESTRICT,
    CONSTRAINT contracts_version_template_fk FOREIGN KEY (template_version_id, template_id)
        REFERENCES public.agency_contract_template_versions (id, template_id) ON DELETE RESTRICT,
    CONSTRAINT contracts_generated_complete CHECK (
        status NOT IN ('GENERATED', 'UNDER_REVIEW', 'READY_FOR_SIGNATURE', 'SIGNED', 'ARCHIVED')
        OR (generated_file_path IS NOT NULL AND generated_file_sha256 IS NOT NULL AND generated_at IS NOT NULL)
    ),
    CONSTRAINT contracts_signed_complete CHECK (
        status NOT IN ('SIGNED', 'ARCHIVED')
        OR (signed_file_path IS NOT NULL AND signed_file_sha256 IS NOT NULL AND signed_at IS NOT NULL AND signed_by IS NOT NULL)
    ),
    CONSTRAINT contracts_voided_complete CHECK (status <> 'VOIDED' OR (voided_at IS NOT NULL AND void_reason IS NOT NULL)),
    CONSTRAINT contracts_not_self_superseding CHECK (supersedes_contract_id IS DISTINCT FROM id)
);

-- Un seul contrat « vivant » par réservation ; un remplacement exige d'annuler (VOIDED) le précédent
CREATE UNIQUE INDEX IF NOT EXISTS uq_contracts_live_per_booking
    ON public.contracts (booking_id) WHERE status <> 'VOIDED';
-- Rejouer la même demande de création ne crée pas de doublon
CREATE UNIQUE INDEX IF NOT EXISTS uq_contracts_idempotency
    ON public.contracts (booking_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contracts_agency_status
    ON public.contracts (agency_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contracts_template_version
    ON public.contracts (template_version_id);

CREATE TABLE IF NOT EXISTS public.contract_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    contract_id UUID NOT NULL,
    agency_id UUID NOT NULL,
    actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type ~ '^[A-Z][A-Z0-9_]{2,60}$'),
    from_status TEXT,
    to_status TEXT,
    -- Jamais de donnée d'identité : références, empreintes, codes d'erreur, motifs
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 8000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT contract_events_contract_fk FOREIGN KEY (contract_id, agency_id)
        REFERENCES public.contracts (id, agency_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_contract_events_contract
    ON public.contract_events (contract_id, created_at);

-- ------------------------------------------------------------------------
-- 6. Immutabilité (déclencheurs)
-- ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.contracts_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agency_contract_templates_touch ON public.agency_contract_templates;
CREATE TRIGGER trg_agency_contract_templates_touch
    BEFORE UPDATE ON public.agency_contract_templates
    FOR EACH ROW EXECUTE FUNCTION public.contracts_touch_updated_at();

DROP TRIGGER IF EXISTS trg_contracts_touch ON public.contracts;
CREATE TRIGGER trg_contracts_touch
    BEFORE UPDATE ON public.contracts
    FOR EACH ROW EXECUTE FUNCTION public.contracts_touch_updated_at();

-- Version : modifiable seulement en brouillon ; la finalisation est à sens unique et fige le fichier d'origine
CREATE OR REPLACE FUNCTION public.guard_contract_template_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.finalized_at IS NOT NULL THEN
            RAISE EXCEPTION 'CONTRACT_VERSION_IMMUTABLE' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.finalized_at IS NOT NULL THEN
        RAISE EXCEPTION 'CONTRACT_VERSION_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    -- Identité et fichier d'origine : jamais modifiables, même en brouillon
    IF NEW.template_id IS DISTINCT FROM OLD.template_id
       OR NEW.agency_id IS DISTINCT FROM OLD.agency_id
       OR NEW.version_number IS DISTINCT FROM OLD.version_number
       OR NEW.original_file_path IS DISTINCT FROM OLD.original_file_path
       OR NEW.original_file_sha256 IS DISTINCT FROM OLD.original_file_sha256
       OR NEW.original_file_size IS DISTINCT FROM OLD.original_file_size
       OR NEW.file_format IS DISTINCT FROM OLD.file_format THEN
        RAISE EXCEPTION 'CONTRACT_VERSION_ORIGINAL_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_contract_template_version ON public.agency_contract_template_versions;
CREATE TRIGGER trg_guard_contract_template_version
    BEFORE UPDATE OR DELETE ON public.agency_contract_template_versions
    FOR EACH ROW EXECUTE FUNCTION public.guard_contract_template_version();

-- Champs et clauses : modifiables seulement tant que leur version est un brouillon
CREATE OR REPLACE FUNCTION public.guard_contract_version_children()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_version_id UUID := CASE WHEN TG_OP = 'INSERT' THEN NEW.template_version_id ELSE OLD.template_version_id END;
    v_finalized TIMESTAMPTZ;
BEGIN
    SELECT finalized_at INTO v_finalized FROM public.agency_contract_template_versions WHERE id = v_version_id;
    IF v_finalized IS NOT NULL THEN
        RAISE EXCEPTION 'CONTRACT_VERSION_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.template_version_id IS DISTINCT FROM OLD.template_version_id THEN
        RAISE EXCEPTION 'CONTRACT_VERSION_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_contract_mappings ON public.agency_contract_field_mappings;
CREATE TRIGGER trg_guard_contract_mappings
    BEFORE INSERT OR UPDATE OR DELETE ON public.agency_contract_field_mappings
    FOR EACH ROW EXECUTE FUNCTION public.guard_contract_version_children();

DROP TRIGGER IF EXISTS trg_guard_contract_clauses ON public.contract_clauses;
CREATE TRIGGER trg_guard_contract_clauses
    BEFORE INSERT OR UPDATE OR DELETE ON public.contract_clauses
    FOR EACH ROW EXECUTE FUNCTION public.guard_contract_version_children();

-- Modèle : seule une version finalisée de CE modèle peut être active ; un contrat ne référence qu'une version finalisée
CREATE OR REPLACE FUNCTION public.guard_contract_template_active()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF NEW.agency_id IS DISTINCT FROM OLD.agency_id
       OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type AND OLD.status = 'ACTIVE' THEN
        RAISE EXCEPTION 'CONTRACT_TEMPLATE_IDENTITY_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.active_version_id IS NOT NULL
       AND NEW.active_version_id IS DISTINCT FROM OLD.active_version_id
       AND NOT EXISTS (
           SELECT 1 FROM public.agency_contract_template_versions v
            WHERE v.id = NEW.active_version_id AND v.template_id = NEW.id AND v.finalized_at IS NOT NULL
       ) THEN
        RAISE EXCEPTION 'CONTRACT_VERSION_NOT_FINALIZED' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status = 'ACTIVE' AND NOT EXISTS (
           SELECT 1 FROM public.agency_contract_template_versions v
            WHERE v.id = NEW.active_version_id AND v.finalized_at IS NOT NULL
       ) THEN
        RAISE EXCEPTION 'CONTRACT_VERSION_NOT_FINALIZED' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_contract_template_active ON public.agency_contract_templates;
CREATE TRIGGER trg_guard_contract_template_active
    BEFORE UPDATE ON public.agency_contract_templates
    FOR EACH ROW EXECUTE FUNCTION public.guard_contract_template_active();

CREATE OR REPLACE FUNCTION public.guard_contract_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_booking_vehicle_type TEXT;
    v_template_vehicle_type TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.agency_contract_template_versions v
         WHERE v.id = NEW.template_version_id AND v.finalized_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'CONTRACT_VERSION_NOT_FINALIZED' USING ERRCODE = 'P0001';
    END IF;

    -- Le modèle doit correspondre au type du véhicule réservé (voiture / moto)
    SELECT v.vehicle_type INTO v_booking_vehicle_type
      FROM public.bookings b JOIN public.vehicles v ON v.id = b.vehicle_id
     WHERE b.id = NEW.booking_id;
    SELECT t.vehicle_type INTO v_template_vehicle_type
      FROM public.agency_contract_templates t WHERE t.id = NEW.template_id;
    IF v_booking_vehicle_type IS DISTINCT FROM v_template_vehicle_type THEN
        RAISE EXCEPTION 'CONTRACT_TEMPLATE_VEHICLE_TYPE_MISMATCH' USING ERRCODE = 'P0001';
    END IF;

    IF NEW.supersedes_contract_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.contracts c
         WHERE c.id = NEW.supersedes_contract_id AND c.agency_id = NEW.agency_id
           AND c.booking_id = NEW.booking_id AND c.status = 'VOIDED'
    ) THEN
        RAISE EXCEPTION 'CONTRACT_SUPERSEDE_INVALID' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_contract_insert ON public.contracts;
CREATE TRIGGER trg_guard_contract_insert
    BEFORE INSERT ON public.contracts
    FOR EACH ROW EXECUTE FUNCTION public.guard_contract_insert();

-- Contrat : l'identité, le modèle et les instantanés sont figés ; un document signé n'est jamais réécrit ni remplacé
CREATE OR REPLACE FUNCTION public.guard_contract_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF NEW.agency_id IS DISTINCT FROM OLD.agency_id
       OR NEW.booking_id IS DISTINCT FROM OLD.booking_id
       OR NEW.template_id IS DISTINCT FROM OLD.template_id
       OR NEW.template_version_id IS DISTINCT FROM OLD.template_version_id
       OR NEW.contract_reference IS DISTINCT FROM OLD.contract_reference
       OR NEW.supersedes_contract_id IS DISTINCT FROM OLD.supersedes_contract_id THEN
        RAISE EXCEPTION 'CONTRACT_IDENTITY_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;

    IF OLD.status IN ('SIGNED', 'ARCHIVED', 'VOIDED') THEN
        -- Fichiers et instantanés : intouchables après signature ou annulation
        IF NEW.generated_file_path IS DISTINCT FROM OLD.generated_file_path
           OR NEW.generated_file_sha256 IS DISTINCT FROM OLD.generated_file_sha256
           OR NEW.generated_file_size IS DISTINCT FROM OLD.generated_file_size
           OR NEW.generated_at IS DISTINCT FROM OLD.generated_at
           OR NEW.signed_file_path IS DISTINCT FROM OLD.signed_file_path
           OR NEW.signed_file_sha256 IS DISTINCT FROM OLD.signed_file_sha256
           OR NEW.signed_at IS DISTINCT FROM OLD.signed_at
           OR NEW.contract_data_snapshot IS DISTINCT FROM OLD.contract_data_snapshot
           OR NEW.mapping_config_snapshot IS DISTINCT FROM OLD.mapping_config_snapshot
           OR NEW.customization_config_snapshot IS DISTINCT FROM OLD.customization_config_snapshot THEN
            RAISE EXCEPTION 'CONTRACT_FINAL_IMMUTABLE' USING ERRCODE = 'P0001';
        END IF;
        -- Transitions autorisées depuis un état final : SIGNED → ARCHIVED | VOIDED seulement
        IF NEW.status IS DISTINCT FROM OLD.status
           AND NOT (OLD.status = 'SIGNED' AND NEW.status IN ('ARCHIVED', 'VOIDED')) THEN
            RAISE EXCEPTION 'CONTRACT_STATUS_FINAL' USING ERRCODE = 'P0001';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_contract_update ON public.contracts;
CREATE TRIGGER trg_guard_contract_update
    BEFORE UPDATE ON public.contracts
    FOR EACH ROW EXECUTE FUNCTION public.guard_contract_update();

CREATE OR REPLACE FUNCTION public.guard_contracts_no_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'CONTRACT_RECORDS_APPEND_ONLY' USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS trg_contracts_no_delete ON public.contracts;
CREATE TRIGGER trg_contracts_no_delete
    BEFORE DELETE ON public.contracts
    FOR EACH ROW EXECUTE FUNCTION public.guard_contracts_no_delete();

DROP TRIGGER IF EXISTS trg_contract_events_append_only ON public.contract_events;
CREATE TRIGGER trg_contract_events_append_only
    BEFORE UPDATE OR DELETE ON public.contract_events
    FOR EACH ROW EXECUTE FUNCTION public.guard_contracts_no_delete();

-- ------------------------------------------------------------------------
-- 7. Privilèges et RLS : lecture seule sous session, écriture par le serveur
-- ------------------------------------------------------------------------
ALTER TABLE public.agency_contract_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_contract_template_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_contract_field_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_clauses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_customer_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.agency_contract_templates, public.agency_contract_template_versions,
    public.agency_contract_field_mappings, public.contract_clauses, public.contract_customer_details,
    public.contracts, public.contract_events FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.agency_contract_templates, public.agency_contract_template_versions,
    public.agency_contract_field_mappings, public.contract_clauses, public.contract_events TO authenticated;
-- Contrats : toutes les colonnes SAUF l'instantané des données client (lu par le serveur seulement)
GRANT SELECT (
    id, agency_id, booking_id, template_id, template_version_id, contract_reference, status,
    supersedes_contract_id, missing_fields, generation_count, generated_file_path, generated_file_sha256,
    generated_file_size, generated_at, generated_by, last_error_code, signed_file_path, signed_file_sha256,
    signed_at, signed_by, voided_at, voided_by, void_reason, archived_at, created_by, created_at, updated_at,
    mapping_config_snapshot, customization_config_snapshot
) ON public.contracts TO authenticated;

GRANT ALL ON public.agency_contract_templates, public.agency_contract_template_versions,
    public.agency_contract_field_mappings, public.contract_clauses, public.contract_customer_details,
    public.contracts, public.contract_events TO service_role;

DROP POLICY IF EXISTS "Members read contract templates" ON public.agency_contract_templates;
CREATE POLICY "Members read contract templates"
    ON public.agency_contract_templates FOR SELECT TO authenticated
    USING (public.has_agency_permission(agency_id, 'contracts.read'));

DROP POLICY IF EXISTS "Members read contract template versions" ON public.agency_contract_template_versions;
CREATE POLICY "Members read contract template versions"
    ON public.agency_contract_template_versions FOR SELECT TO authenticated
    USING (public.has_agency_permission(agency_id, 'contracts.read'));

DROP POLICY IF EXISTS "Members read contract field mappings" ON public.agency_contract_field_mappings;
CREATE POLICY "Members read contract field mappings"
    ON public.agency_contract_field_mappings FOR SELECT TO authenticated
    USING (public.has_agency_permission(agency_id, 'contracts.read'));

DROP POLICY IF EXISTS "Members read contract clauses" ON public.contract_clauses;
CREATE POLICY "Members read contract clauses"
    ON public.contract_clauses FOR SELECT TO authenticated
    USING (public.has_agency_permission(agency_id, 'contracts.read'));

DROP POLICY IF EXISTS "Members read contracts" ON public.contracts;
CREATE POLICY "Members read contracts"
    ON public.contracts FOR SELECT TO authenticated
    USING (public.has_agency_permission(agency_id, 'contracts.read'));

DROP POLICY IF EXISTS "Members read contract events" ON public.contract_events;
CREATE POLICY "Members read contract events"
    ON public.contract_events FOR SELECT TO authenticated
    USING (public.has_agency_permission(agency_id, 'contracts.read'));
-- contract_customer_details : aucune politique, aucun privilège de session → accessible au serveur seulement

NOTIFY pgrst, 'reload schema';

COMMIT;
