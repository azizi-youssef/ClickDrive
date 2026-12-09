-- ClickDrive : RLS — évaluer auth.uid() une seule fois par requête (« initPlan ») au lieu d'une fois par ligne examinée.
--
-- Dans une politique, `auth.uid()` nu est réévalué pour chaque ligne ; `(select auth.uid())` ne l'est qu'une fois.
-- La logique ne change pas : seule la forme de l'appel est modifiée. La migration relit les politiques RÉELLEMENT présentes
-- (pg_policies) au lieu de les recopier : elle s'applique donc à l'identique sur une base vierge et sur la base hébergée,
-- quelle que soit la dernière version de chaque politique, et elle est idempotente (une politique déjà enveloppée est ignorée).
-- Concerne le schéma public ; au moment de l'écriture, 6 politiques (agency_members, booking_events, bookings, profiles,
-- reviews, tracking_support_grants).
--
-- Retour arrière : ALTER POLICY … avec `(select auth.uid())` remplacé par `auth.uid()` (même boucle, remplacement inverse) ;
-- sans conséquence fonctionnelle, seulement de performance.

DO $$
DECLARE
    p RECORD;
    v_qual TEXT;
    v_check TEXT;
    v_sql TEXT;
BEGIN
    FOR p IN
        SELECT schemaname, tablename, policyname, qual, with_check
          FROM pg_policies
         WHERE schemaname = 'public'
           AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'auth\.uid\(\)'
           AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) !~* 'select\s+auth\.uid\(\)'
    LOOP
        v_qual := CASE WHEN p.qual IS NULL THEN NULL
                       ELSE regexp_replace(p.qual, 'auth\.uid\(\)', '(select auth.uid())', 'g') END;
        v_check := CASE WHEN p.with_check IS NULL THEN NULL
                        ELSE regexp_replace(p.with_check, 'auth\.uid\(\)', '(select auth.uid())', 'g') END;

        v_sql := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
        IF v_qual IS NOT NULL THEN
            v_sql := v_sql || format(' USING (%s)', v_qual);
        END IF;
        IF v_check IS NOT NULL THEN
            v_sql := v_sql || format(' WITH CHECK (%s)', v_check);
        END IF;
        EXECUTE v_sql;
    END LOOP;
END;
$$;
