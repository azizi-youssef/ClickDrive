-- ClickDrive : suivi GPS — un boîtier ne peut être enregistré que par l'agence à laquelle la plateforme l'a attribué.
--
-- Constat (audit GPS du 09/12/2026, V-02) : l'enregistrement d'un boîtier était « premier arrivé ». Avec un serveur Traccar
-- commun à toutes les agences (un seul secret), une agence connaissant l'identifiant (IMEI) d'un boîtier d'une autre pouvait
-- l'enregistrer avant elle et recevoir ses positions ; la réponse 201 / 409 servait aussi d'oracle d'énumération.
--
-- Changements :
--   1. Table `tracking_provisioned_devices` (provider, external_device_id) → agence : la plateforme (Super Admin) déclare
--      quel appareil appartient à quelle agence, au moment où elle le provisionne dans Traccar. Aucun droit pour
--      `anon`/`authenticated` sur la table ; accès par fonctions.
--   2. `register_vehicle_tracker` exige un appareil provisionné pour CETTE agence. Sinon : 22023 « device not provisioned »
--      (même réponse qu'il soit libre, provisionné pour une autre agence ou inexistant : plus d'oracle).
--   3. Fonctions Super Admin : provision_tracking_device, unprovision_tracking_device, tracking_provisioned_devices_list
--      (audit dans tracking_audit_log, actor_kind = platform_support).
--   4. Reprise : les boîtiers déjà enregistrés (non déconnectés) sont déclarés pour leur agence (aucune coupure).
--
-- Non couvert ici (V-05) : le secret d'ingestion reste commun à tous les appareils d'un fournisseur ; un secret par agence
-- reste à faire. Cette migration supprime l'usurpation par enregistrement, pas la fuite du secret du fournisseur.
--
-- Retour arrière : réappliquer register_vehicle_tracker de 20261119000200 (sans le contrôle), puis
-- DROP FUNCTION provision_tracking_device, unprovision_tracking_device, tracking_provisioned_devices_list ;
-- DROP TABLE public.tracking_provisioned_devices. L'enregistrement redeviendrait « premier arrivé ».

CREATE TABLE IF NOT EXISTS public.tracking_provisioned_devices (
    provider TEXT NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_-]{1,39}$'),
    external_device_id TEXT NOT NULL CHECK (
        char_length(external_device_id) BETWEEN 1 AND 128 AND external_device_id ~ '^[A-Za-z0-9._:-]+$'
    ),
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
    provisioned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    note TEXT CHECK (note IS NULL OR char_length(note) <= 200),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, external_device_id)
);
CREATE INDEX IF NOT EXISTS idx_tracking_provisioned_devices_agency ON public.tracking_provisioned_devices (agency_id);

ALTER TABLE public.tracking_provisioned_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tracking_provisioned_devices FROM PUBLIC, anon, authenticated;

-- Reprise de l'existant : chaque boîtier déjà enregistré reste valable pour son agence
INSERT INTO public.tracking_provisioned_devices (provider, external_device_id, agency_id, note)
SELECT DISTINCT ON (provider, external_device_id) provider, external_device_id, agency_id, 'Reprise de l’existant'
FROM public.vehicle_trackers
WHERE status <> 'DISCONNECTED'
ORDER BY provider, external_device_id, created_at
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.provision_tracking_device(
    p_agency_id UUID, p_provider TEXT, p_external_device_id TEXT, p_note TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_actor UUID := auth.uid();
BEGIN
    IF v_actor IS NULL OR NOT public.is_super_admin() THEN
        RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.agencies WHERE id = p_agency_id AND archived_at IS NULL) THEN
        RAISE EXCEPTION 'agency not found' USING ERRCODE = 'P0002';
    END IF;
    -- Un appareil en service chez une autre agence ne se réattribue pas : il faut d'abord le déconnecter
    IF EXISTS (
        SELECT 1 FROM public.vehicle_trackers
        WHERE provider = p_provider AND external_device_id = p_external_device_id
          AND status <> 'DISCONNECTED' AND agency_id <> p_agency_id
    ) THEN
        RAISE EXCEPTION 'device is in use by another agency' USING ERRCODE = '23505';
    END IF;

    INSERT INTO public.tracking_provisioned_devices (provider, external_device_id, agency_id, provisioned_by, note)
    VALUES (p_provider, p_external_device_id, p_agency_id, v_actor, left(NULLIF(btrim(p_note), ''), 200))
    ON CONFLICT (provider, external_device_id) DO UPDATE
       SET agency_id = EXCLUDED.agency_id, provisioned_by = EXCLUDED.provisioned_by, note = EXCLUDED.note;

    PERFORM public.tracking_write_audit(
        p_agency_id, v_actor, 'platform_support', 'device.provisioned', 'tracking_provisioned_device',
        p_provider || ':' || p_external_device_id, '{}'::jsonb
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.unprovision_tracking_device(p_provider TEXT, p_external_device_id TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_row public.tracking_provisioned_devices%ROWTYPE;
BEGIN
    IF v_actor IS NULL OR NOT public.is_super_admin() THEN
        RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_row FROM public.tracking_provisioned_devices
    WHERE provider = p_provider AND external_device_id = p_external_device_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'device not found' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.vehicle_trackers
        WHERE provider = p_provider AND external_device_id = p_external_device_id AND status <> 'DISCONNECTED'
    ) THEN
        RAISE EXCEPTION 'device is in use' USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.tracking_provisioned_devices WHERE provider = p_provider AND external_device_id = p_external_device_id;
    PERFORM public.tracking_write_audit(
        v_row.agency_id, v_actor, 'platform_support', 'device.unprovisioned', 'tracking_provisioned_device',
        p_provider || ':' || p_external_device_id, '{}'::jsonb
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.tracking_provisioned_devices_list(p_agency_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
        RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'provider', d.provider, 'external_device_id', d.external_device_id, 'note', d.note, 'created_at', d.created_at,
            'registered', EXISTS (
                SELECT 1 FROM public.vehicle_trackers t
                WHERE t.provider = d.provider AND t.external_device_id = d.external_device_id AND t.status <> 'DISCONNECTED'
            )
        ) ORDER BY d.created_at DESC)
        FROM public.tracking_provisioned_devices d WHERE d.agency_id = p_agency_id
    ), '[]'::jsonb);
END;
$$;

-- register_vehicle_tracker : corps de 20261119000200 + contrôle de provisionnement (signature inchangée)
CREATE OR REPLACE FUNCTION public.register_vehicle_tracker(
    p_agency_id UUID,
    p_provider TEXT,
    p_external_device_id TEXT,
    p_label TEXT DEFAULT NULL,
    p_vehicle_id UUID DEFAULT NULL,
    p_installed_at TIMESTAMPTZ DEFAULT NULL,
    p_device_model TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_id UUID;
BEGIN
    IF v_actor IS NULL OR NOT public.has_tracking_permission(p_agency_id, 'tracking.manage') THEN
        RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
    END IF;
    IF p_vehicle_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.vehicles WHERE id = p_vehicle_id AND agency_id = p_agency_id AND archived_at IS NULL
    ) THEN
        RAISE EXCEPTION 'vehicle not found' USING ERRCODE = 'P0002';
    END IF;
    -- Même réponse que l'appareil soit libre, attribué à une autre agence ou inconnu : aucun oracle d'énumération
    IF NOT EXISTS (
        SELECT 1 FROM public.tracking_provisioned_devices
        WHERE provider = p_provider AND external_device_id = p_external_device_id AND agency_id = p_agency_id
    ) THEN
        RAISE EXCEPTION 'device not provisioned for this agency' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.tracking_settings (agency_id) VALUES (p_agency_id) ON CONFLICT DO NOTHING;

    INSERT INTO public.vehicle_trackers (
        agency_id, vehicle_id, provider, external_device_id, label, device_model, installed_at, created_by
    ) VALUES (
        p_agency_id, p_vehicle_id, p_provider, p_external_device_id, NULLIF(btrim(p_label), ''),
        NULLIF(btrim(p_device_model), ''), p_installed_at, v_actor
    ) RETURNING id INTO v_id;

    IF p_vehicle_id IS NOT NULL THEN
        INSERT INTO public.vehicle_tracker_assignments (agency_id, tracker_id, vehicle_id, assigned_by, reason)
        VALUES (p_agency_id, v_id, p_vehicle_id, v_actor, 'Enregistrement');
    END IF;

    PERFORM public.tracking_write_audit(
        p_agency_id, v_actor, 'user', 'tracker.registered', 'vehicle_tracker', v_id::text,
        jsonb_build_object('provider', p_provider, 'vehicle_id', p_vehicle_id)
    );
    RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_tracking_device(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.unprovision_tracking_device(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.tracking_provisioned_devices_list(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_vehicle_tracker(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_tracking_device(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unprovision_tracking_device(TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tracking_provisioned_devices_list(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_vehicle_tracker(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT) TO authenticated, service_role;
