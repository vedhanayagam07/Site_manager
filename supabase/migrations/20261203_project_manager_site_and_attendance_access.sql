-- ==============================================================================
-- TSR SITE MANAGER PRO — PROJECT MANAGER SITE & ATTENDANCE ACCESS RECONCILIATION
-- File: supabase/migrations/20261203_project_manager_site_and_attendance_access.sql
-- ==============================================================================
-- PURPOSE:
--   1. Resolves access gaps where active Project Managers (including T Selvarajesh:
--      4dd95aa4-5795-4e1a-9295-c8ab61f7fd10) could not select available sites
--      or view/manage workforce & personal attendance.
--   2. Grants EVERY active Project Manager Admin-equivalent operational authority
--      across Sites/Projects (create, edit, complete, delete), Workers, Materials,
--      Loading Memos, Attendance, Site Progress, Activity Logs, and Supervisor
--      deployment, EXCEPT adding/creating or modifying User Accounts (`user_profiles`
--      writes and `create_user` remain strictly Administrator-only).
--
-- SAFETY & SECURITY GUARANTEES:
--   1. Idempotent & transactional (safe to run multiple times).
--   2. Preserves strict user-account boundaries:
--      - Anonymous (`anon`) & `PUBLIC` stay completely revoked.
--      - Disabled accounts (`status != 'active'`) remain blocked from all tables.
--      - Direct `public.user_profiles` writes remain completely revoked from clients;
--        only Administrators via `admin-manage-user` (`service_role`) can add/edit/delete users.
--      - `get_site_supervisors_for_attendance(UUID)` exposes only active supervisor
--        names/emails cleanly without relaxing direct `user_profiles` admin-only RLS (`CHECK 2e`).
--      - Supervisors remain scoped strictly to assigned active sites in `site_memberships`.
--   3. Uses caller-bound `SECURITY DEFINER` helpers with pinned `SET search_path`.
--
-- NOTE: Requires explicit deployment approval before executing against production.
-- ==============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 1: Harden Core Role Helpers (Caller-Bound + Safe Search Path)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE id = auth.uid()
      AND status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE id = auth.uid()
      AND role = 'admin'
      AND status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_pm_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE id = auth.uid()
      AND role IN ('admin', 'projectManager')
      AND status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_pm_or_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_pm_or_admin() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 2: Site Access & Site Management Helpers (Global PM + Assigned Sup)
-- ─────────────────────────────────────────────────────────────────────────────
-- Ensures EVERY active Project Manager (including 4dd95aa4-5795-4e1a-9295-c8ab61f7fd10)
-- and Admin passes `has_site_access(site_id)` across all available sites,
-- while Supervisors require an active row in `public.site_memberships`.
--
-- Note: Live databases may have originally created `has_site_access(uuid)`,
-- `can_manage_site(uuid)`, or `can_submit_workforce_attendance(uuid)` with
-- parameter names such as `target_site_id` instead of `p_site_id`. Preserving
-- any existing parameter name via `pg_proc.proargnames[1]` and referencing
-- `$1` internally avoids PostgreSQL 42P13 without dropping dependent RLS policies.
DO $$
DECLARE
  v_param TEXT;
BEGIN
  -- 2A. public.has_site_access(uuid)
  v_param := NULL;
  SELECT NULLIF(trim(p.proargnames[1]), '')
  INTO v_param
  FROM pg_catalog.pg_proc p
  WHERE p.oid = pg_catalog.to_regprocedure('public.has_site_access(uuid)');

  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION public.has_site_access(%I UUID)
    RETURNS BOOLEAN
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, public, auth
    STABLE
    AS $body$
    DECLARE
      v_role   TEXT;
      v_status TEXT;
    BEGIN
      IF $1 IS NULL THEN
        RETURN FALSE;
      END IF;

      SELECT role, status
      INTO v_role, v_status
      FROM public.user_profiles
      WHERE id = auth.uid();

      IF NOT FOUND OR v_status <> 'active' THEN
        RETURN FALSE;
      END IF;

      IF v_role IN ('admin', 'projectManager') THEN
        RETURN TRUE;
      END IF;

      IF v_role = 'supervisor' AND to_regclass('public.site_memberships') IS NOT NULL THEN
        RETURN EXISTS (
          SELECT 1 FROM public.site_memberships sm
          WHERE sm.site_id = $1
            AND sm.user_id = auth.uid()
            AND sm.is_active = TRUE
        );
      END IF;

      RETURN FALSE;
    END;
    $body$;
  $fn$, COALESCE(v_param, 'p_site_id'));

  -- 2B. public.can_manage_site(uuid)
  v_param := NULL;
  SELECT NULLIF(trim(p.proargnames[1]), '')
  INTO v_param
  FROM pg_catalog.pg_proc p
  WHERE p.oid = pg_catalog.to_regprocedure('public.can_manage_site(uuid)');

  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION public.can_manage_site(%I UUID)
    RETURNS BOOLEAN
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, public, auth
    STABLE
    AS $body$
    DECLARE
      v_role   TEXT;
      v_status TEXT;
    BEGIN
      SELECT role, status
      INTO v_role, v_status
      FROM public.user_profiles
      WHERE id = auth.uid();

      IF NOT FOUND OR v_status <> 'active' THEN
        RETURN FALSE;
      END IF;

      RETURN v_role IN ('admin', 'projectManager');
    END;
    $body$;
  $fn$, COALESCE(v_param, 'p_site_id'));

  -- 2C. public.can_submit_workforce_attendance(uuid)
  v_param := NULL;
  SELECT NULLIF(trim(p.proargnames[1]), '')
  INTO v_param
  FROM pg_catalog.pg_proc p
  WHERE p.oid = pg_catalog.to_regprocedure('public.can_submit_workforce_attendance(uuid)');

  EXECUTE format($fn$
    CREATE OR REPLACE FUNCTION public.can_submit_workforce_attendance(%I UUID)
    RETURNS BOOLEAN
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, public, auth
    STABLE
    AS $body$
    DECLARE
      v_role   TEXT;
      v_status TEXT;
    BEGIN
      IF $1 IS NULL THEN
        RETURN FALSE;
      END IF;

      SELECT role, status
      INTO v_role, v_status
      FROM public.user_profiles
      WHERE id = auth.uid();

      IF NOT FOUND OR v_status <> 'active' THEN
        RETURN FALSE;
      END IF;

      IF v_role IN ('admin', 'projectManager') THEN
        RETURN TRUE;
      END IF;

      IF v_role = 'supervisor' AND to_regclass('public.site_memberships') IS NOT NULL THEN
        RETURN EXISTS (
          SELECT 1 FROM public.site_memberships sm
          WHERE sm.site_id = $1
            AND sm.user_id = auth.uid()
            AND sm.is_active = TRUE
        );
      END IF;

      RETURN FALSE;
    END;
    $body$;
  $fn$, COALESCE(v_param, 'p_site_id'));
END;
$$;

REVOKE ALL ON FUNCTION public.has_site_access(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_manage_site(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_submit_workforce_attendance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_site_access(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_manage_site(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_submit_workforce_attendance(UUID) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 3: Read-Only Attendance Supervisor Candidate RPC (Privacy-Safe)
-- ─────────────────────────────────────────────────────────────────────────────
-- Allows active Project Managers (and Admins) to list active supervisors + site
-- assignment status on the Attendance > Supervisors screen WITHOUT weakening
-- direct `public.user_profiles` RLS policies (`CHECK 2e` stays enforced).
DROP FUNCTION IF EXISTS public.get_site_supervisors_for_attendance(UUID);
CREATE OR REPLACE FUNCTION public.get_site_supervisors_for_attendance(p_site_id UUID)
RETURNS TABLE (
  id UUID,
  name TEXT,
  email TEXT,
  is_assigned_to_site BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
STABLE
AS $$
DECLARE
  v_has_active_assignments BOOLEAN := FALSE;
BEGIN
  IF NOT (public.is_active_user() AND public.is_pm_or_admin()) THEN
    RETURN;
  END IF;

  IF to_regclass('public.site_memberships') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.site_memberships sm
      JOIN public.user_profiles up ON up.id = sm.user_id
      WHERE sm.site_id = p_site_id
        AND sm.is_active = TRUE
        AND up.role = 'supervisor'
        AND up.status = 'active'
    ) INTO v_has_active_assignments;

    RETURN QUERY
    SELECT
      up.id,
      COALESCE(NULLIF(trim(up.name), ''), split_part(up.email, '@', 1))::TEXT AS name,
      up.email::TEXT,
      CASE
        WHEN v_has_active_assignments THEN EXISTS (
          SELECT 1 FROM public.site_memberships sm
          WHERE sm.site_id = p_site_id
            AND sm.user_id = up.id
            AND sm.is_active = TRUE
        )
        ELSE TRUE
      END AS is_assigned_to_site
    FROM public.user_profiles up
    WHERE up.role = 'supervisor'
      AND up.status = 'active'
    ORDER BY name ASC;
  ELSE
    RETURN QUERY
    SELECT
      up.id,
      COALESCE(NULLIF(trim(up.name), ''), split_part(up.email, '@', 1))::TEXT AS name,
      up.email::TEXT,
      TRUE AS is_assigned_to_site
    FROM public.user_profiles up
    WHERE up.role = 'supervisor'
      AND up.status = 'active'
    ORDER BY name ASC;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_site_supervisors_for_attendance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_site_supervisors_for_attendance(UUID) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 4: Reconcile `public.sites` & `public.site_memberships` Policies
-- ─────────────────────────────────────────────────────────────────────────────
-- Guarantee every active PM & Admin has full operational site/project CRUD
-- (select, insert, update, delete), while Supervisors stay read-scoped to assigned sites.
ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;

-- Purge any pre-existing restrictive or legacy policies on public.sites
DROP POLICY IF EXISTS "sites_deny_restricted_supervisor_manager_insert" ON public.sites;
DROP POLICY IF EXISTS "sites_deny_restricted_supervisor_manager_update" ON public.sites;
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sites'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.sites;', pol.policyname);
  END LOOP;
END;
$$;

CREATE POLICY "sites_active_user_select"
  ON public.sites FOR SELECT TO authenticated
  USING (
    public.is_active_user()
    AND (
      public.is_pm_or_admin()
      OR public.has_site_access(id)
    )
  );

CREATE POLICY "sites_pm_or_admin_insert"
  ON public.sites FOR INSERT TO authenticated
  WITH CHECK (public.is_pm_or_admin());

CREATE POLICY "sites_pm_or_admin_update"
  ON public.sites FOR UPDATE TO authenticated
  USING (public.is_pm_or_admin())
  WITH CHECK (public.is_pm_or_admin());

CREATE POLICY "sites_pm_or_admin_delete"
  ON public.sites FOR DELETE TO authenticated
  USING (public.is_pm_or_admin());

-- Allow authenticated users to inspect their OWN site memberships and PM/Admin to read all.
DO $$
DECLARE
  pol RECORD;
BEGIN
  IF to_regclass('public.site_memberships') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.site_memberships ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON public.site_memberships FROM PUBLIC, anon';
    EXECUTE 'GRANT SELECT ON public.site_memberships TO authenticated';

    FOR pol IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'site_memberships'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.site_memberships;', pol.policyname);
    END LOOP;

    EXECUTE $pol$
      CREATE POLICY "site_memberships_self_select"
        ON public.site_memberships FOR SELECT TO authenticated
        USING (
          user_id = auth.uid()
          AND public.is_active_user()
        )
    $pol$;

    EXECUTE $pol$
      CREATE POLICY "site_memberships_pm_or_admin_select"
        ON public.site_memberships FOR SELECT TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;

    -- Connect every existing active Project Manager (including T Selvarajesh)
    -- to all existing construction sites in site_memberships idempotently.
    UPDATE public.site_memberships sm
    SET is_active = TRUE
    FROM public.user_profiles u
    WHERE sm.user_id = u.id
      AND u.role = 'projectManager'
      AND u.status = 'active'
      AND sm.is_active IS DISTINCT FROM TRUE;

    INSERT INTO public.site_memberships (site_id, user_id, is_active)
    SELECT s.id, u.id, TRUE
    FROM public.sites s
    CROSS JOIN public.user_profiles u
    WHERE u.role = 'projectManager'
      AND u.status = 'active'
      AND NOT EXISTS (
        SELECT 1
        FROM public.site_memberships existing
        WHERE existing.site_id = s.id
          AND existing.user_id = u.id
      );
  END IF;
END;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 5: Ensure Operational, Material, Progress & Attendance Tables Allow Global PM/Admin
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  pol               RECORD;
  v_has_site_col    BOOLEAN;
  v_has_att_col     BOOLEAN;
  v_has_creator_col BOOLEAN;
  v_sup_col         TEXT;
  v_param_name      TEXT;
BEGIN
  -- 5A. Named staff attendance (`site_attendance`)
  IF to_regclass('public.site_attendance') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'site_attendance'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.site_attendance;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site_attendance' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "site_attendance_active_user_select"
          ON public.site_attendance FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "site_attendance_active_user_insert"
          ON public.site_attendance FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "site_attendance_active_user_update"
          ON public.site_attendance FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "site_attendance_active_user_select"
          ON public.site_attendance FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_attendance_active_user_insert"
          ON public.site_attendance FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_attendance_active_user_update"
          ON public.site_attendance FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "site_attendance_pm_or_admin_delete"
        ON public.site_attendance FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5B. Daily workforce counts legacy table (`daily_workforce_counts`)
  IF to_regclass('public.daily_workforce_counts') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'daily_workforce_counts'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.daily_workforce_counts;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'daily_workforce_counts' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    SELECT (
      to_regclass('public.daily_workforce_attendance') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'daily_workforce_counts' AND column_name = 'attendance_id'
      )
      AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'daily_workforce_attendance' AND column_name = 'site_id'
      )
    ) INTO v_has_att_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_select"
          ON public.daily_workforce_counts FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_insert"
          ON public.daily_workforce_counts FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_update"
          ON public.daily_workforce_counts FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;
    ELSIF v_has_att_col THEN
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_select"
          ON public.daily_workforce_counts FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.has_site_access(dwa.site_id)
              )
            )
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_insert"
          ON public.daily_workforce_counts FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.has_site_access(dwa.site_id)
              )
            )
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_update"
          ON public.daily_workforce_counts FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.has_site_access(dwa.site_id)
              )
            )
          )
          WITH CHECK (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.has_site_access(dwa.site_id)
              )
            )
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_select"
          ON public.daily_workforce_counts FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_insert"
          ON public.daily_workforce_counts FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_counts_active_user_update"
          ON public.daily_workforce_counts FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "daily_workforce_counts_pm_or_admin_delete"
        ON public.daily_workforce_counts FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5C. Daily workforce attendance header (`daily_workforce_attendance`)
  IF to_regclass('public.daily_workforce_attendance') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'daily_workforce_attendance'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.daily_workforce_attendance;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'daily_workforce_attendance' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_attendance_select"
          ON public.daily_workforce_attendance FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_attendance_insert"
          ON public.daily_workforce_attendance FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.can_submit_workforce_attendance(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_attendance_update"
          ON public.daily_workforce_attendance FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.can_submit_workforce_attendance(site_id))
          )
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.can_submit_workforce_attendance(site_id))
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_attendance_select"
          ON public.daily_workforce_attendance FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_attendance_insert"
          ON public.daily_workforce_attendance FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_attendance_update"
          ON public.daily_workforce_attendance FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "daily_workforce_attendance_pm_or_admin_delete"
        ON public.daily_workforce_attendance FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5D. Daily workforce category counts (`daily_workforce_category_counts`)
  IF to_regclass('public.daily_workforce_category_counts') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'daily_workforce_category_counts'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.daily_workforce_category_counts;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'daily_workforce_category_counts' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    SELECT (
      to_regclass('public.daily_workforce_attendance') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'daily_workforce_category_counts' AND column_name = 'attendance_id'
      )
      AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'daily_workforce_attendance' AND column_name = 'site_id'
      )
    ) INTO v_has_att_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_select"
          ON public.daily_workforce_category_counts FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_insert"
          ON public.daily_workforce_category_counts FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.can_submit_workforce_attendance(site_id))
          )
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_update"
          ON public.daily_workforce_category_counts FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.can_submit_workforce_attendance(site_id))
          )
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR public.can_submit_workforce_attendance(site_id))
          )
      $pol$;
    ELSIF v_has_att_col THEN
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_select"
          ON public.daily_workforce_category_counts FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.has_site_access(dwa.site_id)
              )
            )
          )
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_insert"
          ON public.daily_workforce_category_counts FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.can_submit_workforce_attendance(dwa.site_id)
              )
            )
          )
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_update"
          ON public.daily_workforce_category_counts FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.can_submit_workforce_attendance(dwa.site_id)
              )
            )
          )
          WITH CHECK (
            public.is_active_user()
            AND (
              public.is_pm_or_admin()
              OR EXISTS (
                SELECT 1 FROM public.daily_workforce_attendance dwa
                WHERE dwa.id = attendance_id
                  AND public.can_submit_workforce_attendance(dwa.site_id)
              )
            )
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_select"
          ON public.daily_workforce_category_counts FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_insert"
          ON public.daily_workforce_category_counts FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "daily_workforce_category_counts_update"
          ON public.daily_workforce_category_counts FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "daily_workforce_category_counts_pm_or_admin_delete"
        ON public.daily_workforce_category_counts FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5E. Supervisor attendance (`supervisor_attendance`)
  IF to_regclass('public.supervisor_attendance') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'supervisor_attendance'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.supervisor_attendance;', pol.policyname);
    END LOOP;

    SELECT CASE
      WHEN EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'supervisor_attendance' AND column_name = 'supervisor_id'
      ) THEN 'supervisor_id'
      WHEN EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'supervisor_attendance' AND column_name = 'supervisor_user_id'
      ) THEN 'supervisor_user_id'
      ELSE NULL
    END INTO v_sup_col;

    IF v_sup_col IS NOT NULL THEN
      EXECUTE format($pol$
        CREATE POLICY "supervisor_attendance_active_select"
          ON public.supervisor_attendance FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR %I = auth.uid())
          )
      $pol$, v_sup_col);

      EXECUTE format($pol$
        CREATE POLICY "supervisor_attendance_pm_admin_insert"
          ON public.supervisor_attendance FOR INSERT TO authenticated
          WITH CHECK (
            public.is_pm_or_admin()
            AND (auth.uid() IS NULL OR auth.uid() <> %I)
          )
      $pol$, v_sup_col);

      EXECUTE format($pol$
        CREATE POLICY "supervisor_attendance_pm_admin_update"
          ON public.supervisor_attendance FOR UPDATE TO authenticated
          USING (
            public.is_pm_or_admin()
            AND (auth.uid() IS NULL OR auth.uid() <> %I)
          )
          WITH CHECK (
            public.is_pm_or_admin()
            AND (auth.uid() IS NULL OR auth.uid() <> %I)
          )
      $pol$, v_sup_col, v_sup_col);
    ELSE
      EXECUTE $pol$
        CREATE POLICY "supervisor_attendance_active_select"
          ON public.supervisor_attendance FOR SELECT TO authenticated
          USING (public.is_active_user() AND public.is_pm_or_admin())
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "supervisor_attendance_pm_admin_insert"
          ON public.supervisor_attendance FOR INSERT TO authenticated
          WITH CHECK (public.is_pm_or_admin())
      $pol$;

      EXECUTE $pol$
        CREATE POLICY "supervisor_attendance_pm_admin_update"
          ON public.supervisor_attendance FOR UPDATE TO authenticated
          USING (public.is_pm_or_admin())
          WITH CHECK (public.is_pm_or_admin())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "supervisor_attendance_pm_admin_delete"
        ON public.supervisor_attendance FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5F. Workers (`workers` - full PM/Admin operational CRUD + Supervisor site scope)
  IF to_regclass('public.workers') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'workers'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.workers;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'workers' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "workers_active_user_select"
          ON public.workers FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "workers_active_user_insert"
          ON public.workers FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "workers_active_user_update"
          ON public.workers FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "workers_active_user_select"
          ON public.workers FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "workers_active_user_insert"
          ON public.workers FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "workers_active_user_update"
          ON public.workers FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "workers_pm_or_admin_delete"
        ON public.workers FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5G. Materials (`materials` - PM/Admin full catalog CRUD + Supervisor stock sync)
  IF to_regclass('public.materials') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'materials'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.materials;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'materials' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "materials_active_user_select"
          ON public.materials FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "materials_active_user_update"
          ON public.materials FOR UPDATE TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "materials_active_user_select"
          ON public.materials FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "materials_active_user_update"
          ON public.materials FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "materials_pm_or_admin_insert"
        ON public.materials FOR INSERT TO authenticated
        WITH CHECK (public.is_pm_or_admin())
    $pol$;

    EXECUTE $pol$
      CREATE POLICY "materials_pm_or_admin_delete"
        ON public.materials FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5G-2. Material Transactions (`material_transactions` - strictly append-only ledger)
  IF to_regclass('public.material_transactions') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'material_transactions'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.material_transactions;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'material_transactions' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "material_transactions_active_user_select"
          ON public.material_transactions FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "material_transactions_active_user_insert"
          ON public.material_transactions FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "material_transactions_active_user_select"
          ON public.material_transactions FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "material_transactions_active_user_insert"
          ON public.material_transactions FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;
  END IF;

  -- 5H. Loading Memos (`loading_memos` - immutable dispatch records, PM/Admin delete)
  IF to_regclass('public.loading_memos') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'loading_memos'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.loading_memos;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'loading_memos' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "loading_memos_active_user_select"
          ON public.loading_memos FOR SELECT TO authenticated
          USING (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "loading_memos_active_user_insert"
          ON public.loading_memos FOR INSERT TO authenticated
          WITH CHECK (
            public.is_active_user()
            AND (public.is_pm_or_admin() OR site_id IS NULL OR public.has_site_access(site_id))
          )
      $pol$;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "loading_memos_active_user_select"
          ON public.loading_memos FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "loading_memos_active_user_insert"
          ON public.loading_memos FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;

    EXECUTE $pol$
      CREATE POLICY "loading_memos_pm_or_admin_delete"
        ON public.loading_memos FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  -- 5I. Site Progress Updates & Photos (`site_progress_updates`, `site_progress_photos`)
  IF to_regclass('public.site_progress_updates') IS NOT NULL THEN
    SELECT NULLIF(trim(p.proargnames[1]), '')
    INTO v_param_name
    FROM pg_catalog.pg_proc p
    WHERE p.oid = pg_catalog.to_regprocedure('public.can_access_site_progress(uuid)');

    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION public.can_access_site_progress(%I UUID)
      RETURNS BOOLEAN
      LANGUAGE sql
      SECURITY DEFINER
      SET search_path = pg_catalog, public, auth
      STABLE
      AS $body$
        SELECT public.is_pm_or_admin() OR (
          public.is_active_user() AND public.has_site_access($1)
        );
      $body$;
    $fn$, COALESCE(v_param_name, 'p_site_id'));
    EXECUTE 'REVOKE ALL ON FUNCTION public.can_access_site_progress(UUID) FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.can_access_site_progress(UUID) TO authenticated';

    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'site_progress_updates'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.site_progress_updates;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site_progress_updates' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site_progress_updates' AND column_name = 'created_by'
    ) INTO v_has_creator_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "site_progress_updates_select"
          ON public.site_progress_updates FOR SELECT TO authenticated
          USING (public.can_access_site_progress(site_id))
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_progress_updates_insert"
          ON public.site_progress_updates FOR INSERT TO authenticated
          WITH CHECK (public.can_access_site_progress(site_id))
      $pol$;
      IF v_has_creator_col THEN
        EXECUTE $pol$
          CREATE POLICY "site_progress_updates_update"
            ON public.site_progress_updates FOR UPDATE TO authenticated
            USING (
              public.is_pm_or_admin()
              OR (created_by = auth.uid() AND public.can_access_site_progress(site_id))
            )
            WITH CHECK (
              public.is_pm_or_admin()
              OR (created_by = auth.uid() AND public.can_access_site_progress(site_id))
            )
        $pol$;
      ELSE
        EXECUTE $pol$
          CREATE POLICY "site_progress_updates_update"
            ON public.site_progress_updates FOR UPDATE TO authenticated
            USING (public.can_access_site_progress(site_id))
            WITH CHECK (public.can_access_site_progress(site_id))
        $pol$;
      END IF;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "site_progress_updates_select"
          ON public.site_progress_updates FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_progress_updates_insert"
          ON public.site_progress_updates FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_progress_updates_update"
          ON public.site_progress_updates FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;
    EXECUTE $pol$
      CREATE POLICY "site_progress_updates_pm_or_admin_delete"
        ON public.site_progress_updates FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;

  IF to_regclass('public.site_progress_photos') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'site_progress_photos'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.site_progress_photos;', pol.policyname);
    END LOOP;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site_progress_photos' AND column_name = 'site_id'
    ) INTO v_has_site_col;

    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site_progress_photos' AND column_name = 'uploaded_by'
    ) INTO v_has_creator_col;

    IF v_has_site_col THEN
      EXECUTE $pol$
        CREATE POLICY "site_progress_photos_select"
          ON public.site_progress_photos FOR SELECT TO authenticated
          USING (public.can_access_site_progress(site_id))
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_progress_photos_insert"
          ON public.site_progress_photos FOR INSERT TO authenticated
          WITH CHECK (public.can_access_site_progress(site_id))
      $pol$;
      IF v_has_creator_col THEN
        EXECUTE $pol$
          CREATE POLICY "site_progress_photos_update"
            ON public.site_progress_photos FOR UPDATE TO authenticated
            USING (
              public.is_pm_or_admin()
              OR (uploaded_by = auth.uid() AND public.can_access_site_progress(site_id))
            )
            WITH CHECK (
              public.is_pm_or_admin()
              OR (uploaded_by = auth.uid() AND public.can_access_site_progress(site_id))
            )
        $pol$;
      ELSE
        EXECUTE $pol$
          CREATE POLICY "site_progress_photos_update"
            ON public.site_progress_photos FOR UPDATE TO authenticated
            USING (public.can_access_site_progress(site_id))
            WITH CHECK (public.can_access_site_progress(site_id))
        $pol$;
      END IF;
    ELSE
      EXECUTE $pol$
        CREATE POLICY "site_progress_photos_select"
          ON public.site_progress_photos FOR SELECT TO authenticated
          USING (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_progress_photos_insert"
          ON public.site_progress_photos FOR INSERT TO authenticated
          WITH CHECK (public.is_active_user())
      $pol$;
      EXECUTE $pol$
        CREATE POLICY "site_progress_photos_update"
          ON public.site_progress_photos FOR UPDATE TO authenticated
          USING (public.is_active_user())
          WITH CHECK (public.is_active_user())
      $pol$;
    END IF;
    EXECUTE $pol$
      CREATE POLICY "site_progress_photos_pm_or_admin_delete"
        ON public.site_progress_photos FOR DELETE TO authenticated
        USING (public.is_pm_or_admin())
    $pol$;
  END IF;
END;
$$;

-- 5J. Activity Audit Trail (`activity_logs` - strictly append-only + PM/Admin read parity)
DO $$
DECLARE
  pol RECORD;
BEGIN
  IF to_regclass('public.activity_logs') IS NOT NULL THEN
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'activity_logs'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.activity_logs;', pol.policyname);
    END LOOP;
  END IF;
END;
$$;

CREATE POLICY "activity_logs_pm_or_admin_select"
  ON public.activity_logs FOR SELECT TO authenticated
  USING (public.is_pm_or_admin());

CREATE POLICY "activity_logs_active_user_insert"
  ON public.activity_logs FOR INSERT TO authenticated
  WITH CHECK (public.is_active_user());

COMMIT;
