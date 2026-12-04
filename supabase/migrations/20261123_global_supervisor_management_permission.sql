-- ==============================================================================
-- TSR BUILDERS — HARDENED GLOBAL SUPERVISOR MANAGEMENT PERMISSION MIGRATION
-- File: supabase/migrations/20261123_global_supervisor_management_permission.sql
-- ==============================================================================
-- PURPOSE:
--   1. Create dedicated public.user_permissions junction table with strict RLS.
--   2. Enforce privilege layer: REVOKE ALL from anon, authenticated, PUBLIC;
--      GRANT SELECT strictly to authenticated. No client-side INSERT/UPDATE/DELETE.
--   3. Caller-bound helper public.can_manage_supervisors_globally():
--      - Evaluates auth.uid() internally (zero arguments).
--      - Requires exact UUID: 4dd95aa4-5795-4e1a-9295-c8ab61f7fd10.
--      - Requires role = 'projectManager'.
--      - Requires status = 'active'.
--      - Requires explicit is_granted = TRUE on user_permissions.
--      - Preserves active administrators' authority.
--      - Rejects all other project managers and supervisors.
--   4. Safe initial provisioning:
--      - Uses ON CONFLICT DO NOTHING to preserve prior administrator revocations.
--      - Rerunning the migration CANNOT silently re-enable the capability.
--   5. Hardened RLS policies:
--      - user_profiles: Selvarajesh can only read active supervisors.
--      - site_memberships: Selvarajesh can only read active supervisor memberships
--        (explicitly requiring is_active = TRUE).
--      - Administrators and other PMs are strictly protected.
-- ==============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 1: Dedicated Capability / Permission Junction Table
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.user_permissions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL,
  is_granted  BOOLEAN NOT NULL DEFAULT TRUE,
  granted_by  UUID REFERENCES public.user_profiles(id),
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure all required columns and constraints exist even if table was pre-created
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user_permissions' AND column_name = 'is_granted'
  ) THEN
    ALTER TABLE public.user_permissions ADD COLUMN is_granted BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user_permissions' AND column_name = 'granted_by'
  ) THEN
    ALTER TABLE public.user_permissions ADD COLUMN granted_by UUID REFERENCES public.user_profiles(id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_permissions_user_permission_uniq'
      AND conrelid = 'public.user_permissions'::regclass
  ) THEN
    ALTER TABLE public.user_permissions
      ADD CONSTRAINT user_permissions_user_permission_uniq UNIQUE (user_id, permission);
  END IF;
END $$;

-- High-performance lookup index for permission checks
CREATE INDEX IF NOT EXISTS idx_user_permissions_active_lookup
  ON public.user_permissions (user_id, permission)
  WHERE is_granted = TRUE;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 2: Strict Table Privileges & RLS on public.user_permissions
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.user_permissions ENABLE ROW LEVEL SECURITY;

-- Base Table Grants:
-- Explicitly revoke all privileges from anon, authenticated, and PUBLIC.
-- Authenticated users receive strictly SELECT privileges.
-- NO client-side INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, or TRIGGER is granted.
REVOKE ALL PRIVILEGES ON TABLE public.user_permissions FROM anon, authenticated, PUBLIC;
GRANT SELECT ON TABLE public.user_permissions TO authenticated;

-- Users may view only their own granted permissions (for client capability reads)
DROP POLICY IF EXISTS "user_permissions_self_select" ON public.user_permissions;
CREATE POLICY "user_permissions_self_select"
  ON public.user_permissions
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- Administrators can view all user permissions
DROP POLICY IF EXISTS "user_permissions_admin_select" ON public.user_permissions;
CREATE POLICY "user_permissions_admin_select"
  ON public.user_permissions
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 3: Caller-Bound Helper Functions (Pinned search_path, Internal auth.uid())
-- ─────────────────────────────────────────────────────────────────────────────

-- Safe cleanup of dependent policies and legacy signatures
DROP POLICY IF EXISTS "user_profiles_supervisor_manager_read" ON public.user_profiles;
DROP POLICY IF EXISTS "site_memberships_supervisor_manager_select" ON public.site_memberships;

DROP FUNCTION IF EXISTS public.has_permission(UUID, TEXT);
DROP FUNCTION IF EXISTS public.can_manage_supervisors_globally(UUID);

-- 3a. Generic permission evaluation helper (Caller-bound)
CREATE OR REPLACE FUNCTION public.has_permission(p_permission TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
STABLE
AS $$
DECLARE
  v_caller_id UUID;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL OR p_permission IS NULL THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.user_permissions up
    JOIN public.user_profiles prof ON prof.id = up.user_id
    WHERE up.user_id = v_caller_id
      AND up.permission = p_permission
      AND up.is_granted = TRUE
      AND prof.status = 'active'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.has_permission(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(TEXT) TO authenticated;

-- 3b. Dedicated Global Supervisor Manager helper (Caller-bound, zero arguments)
-- Evaluates TRUE only if:
--   - Caller is an active administrator (public.user_profiles.role = 'admin')
--   OR
--   - Caller is the exact designated user: 4dd95aa4-5795-4e1a-9295-c8ab61f7fd10
--   - Caller's profile has status = 'active'
--   - Caller's profile has role = 'projectManager'
--   - Caller has explicit permission 'manage_supervisors_globally' with is_granted = TRUE
CREATE OR REPLACE FUNCTION public.can_manage_supervisors_globally()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
STABLE
AS $$
DECLARE
  v_caller_id UUID;
  v_caller_role TEXT;
  v_caller_status TEXT;
  v_has_perm BOOLEAN;
BEGIN
  -- Bind strictly to authenticated caller session; never accept untrusted input
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Verify caller exists in public.user_profiles and capture role and status
  SELECT role, status
  INTO v_caller_role, v_caller_status
  FROM public.user_profiles
  WHERE id = v_caller_id;

  -- User must exist and have status = 'active'
  IF v_caller_status IS NULL OR v_caller_status <> 'active' THEN
    RETURN FALSE;
  END IF;

  -- 1. Full Administrators always have supervisor management authority
  IF v_caller_role = 'admin' THEN
    RETURN TRUE;
  END IF;

  -- 2. T Selvarajesh explicit capability check:
  -- - Must match designated UUID: 4dd95aa4-5795-4e1a-9295-c8ab61f7fd10
  -- - Must have role = 'projectManager'
  -- - Must have status = 'active' (verified above)
  -- - Must hold explicit 'manage_supervisors_globally' grant
  IF v_caller_id = '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10'::UUID 
     AND v_caller_role = 'projectManager' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.user_permissions
      WHERE user_id = v_caller_id
        AND permission = 'manage_supervisors_globally'
        AND is_granted = TRUE
    ) INTO v_has_perm;

    RETURN COALESCE(v_has_perm, FALSE);
  END IF;

  -- All other users, ordinary project managers, and supervisors are strictly rejected
  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_manage_supervisors_globally() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_manage_supervisors_globally() TO authenticated;

-- ---------------------------------------------------------------------------
-- Security verification guard: ensure helper functions safely bypass RLS on
-- public.user_profiles and public.user_permissions to prevent 42P17 recursion
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_checked_count INTEGER := 0;
  v_func_rec RECORD;
  v_table_rec RECORD;
BEGIN
  FOR v_func_rec IN
    SELECT
      p.oid,
      p.proname,
      pg_catalog.pg_get_function_identity_arguments(p.oid) AS identity_args,
      p.prosecdef,
      r.oid AS owner_oid,
      r.rolname AS owner_name,
      r.rolsuper,
      r.rolbypassrls
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
    WHERE n.nspname = 'public'
      AND p.proname IN ('has_permission', 'can_manage_supervisors_globally')
  LOOP
    v_checked_count := v_checked_count + 1;

    IF NOT v_func_rec.prosecdef THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = format(
          'Security verification failed: public.%I(%s) must be SECURITY DEFINER.',
          v_func_rec.proname,
          v_func_rec.identity_args
        );
    END IF;

    FOR v_table_rec IN
      SELECT
        c.relname,
        c.relrowsecurity,
        c.relforcerowsecurity,
        c.relowner,
        tr.rolname AS table_owner_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
      JOIN pg_catalog.pg_roles tr ON tr.oid = c.relowner
      WHERE cn.nspname = 'public'
        AND c.relname IN ('user_profiles', 'user_permissions')
    LOOP
      IF v_table_rec.relrowsecurity
         AND NOT v_func_rec.rolsuper
         AND NOT v_func_rec.rolbypassrls
         AND (
           v_table_rec.relforcerowsecurity
           OR v_func_rec.owner_oid <> v_table_rec.relowner
         )
      THEN
        RAISE EXCEPTION USING
          ERRCODE = '42501',
          MESSAGE = format(
            'RLS recursion hazard (42P17): public.%I(%s) owned by %I cannot bypass RLS on public.%I (owner=%I, force_rls=%s). Execute as table owner or a BYPASSRLS role without FORCE ROW LEVEL SECURITY.',
            v_func_rec.proname,
            v_func_rec.identity_args,
            v_func_rec.owner_name,
            v_table_rec.relname,
            v_table_rec.table_owner_name,
            v_table_rec.relforcerowsecurity
          );
      END IF;
    END LOOP;
  END LOOP;

  IF v_checked_count <> 2 THEN
    RAISE EXCEPTION 'Expected 2 permission helper functions (has_permission, can_manage_supervisors_globally), found %.', v_checked_count;
  END IF;
END
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 4: Hardened RLS Policies for Profiles and Site Memberships
-- ─────────────────────────────────────────────────────────────────────────────

-- 4a. Allow global supervisor manager to read active supervisor profiles only.
-- Combined with user_profiles_self_read and user_profiles_admin_read via OR.
-- Administrator and other project manager profiles remain completely invisible.
CREATE POLICY "user_profiles_supervisor_manager_read"
  ON public.user_profiles
  FOR SELECT
  TO authenticated
  USING (
    role = 'supervisor'
    AND status = 'active'
    AND public.can_manage_supervisors_globally()
  );

-- 4b. Allow global supervisor manager to view site memberships for active supervisors only.
-- Explicitly requires is_active = TRUE and target user is an active supervisor.
-- Excludes memberships belonging to administrators and project managers.
CREATE POLICY "site_memberships_supervisor_manager_select"
  ON public.site_memberships
  FOR SELECT
  TO authenticated
  USING (
    is_active = TRUE
    AND public.can_manage_supervisors_globally()
    AND EXISTS (
      SELECT 1
      FROM public.user_profiles up
      WHERE up.id = site_memberships.user_id
        AND up.role = 'supervisor'
        AND up.status = 'active'
    )
  );

-- ---------------------------------------------------------------------------
-- Restrictive RLS policies on public.sites:
-- Block the designated global supervisor manager (4dd95aa4-5795-4e1a-9295-c8ab61f7fd10)
-- from creating or editing sites while keeping all other active PMs and admins intact.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "sites_deny_restricted_supervisor_manager_insert" ON public.sites;
CREATE POLICY "sites_deny_restricted_supervisor_manager_insert"
  ON public.sites
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() <> '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10'::UUID
  );

DROP POLICY IF EXISTS "sites_deny_restricted_supervisor_manager_update" ON public.sites;
CREATE POLICY "sites_deny_restricted_supervisor_manager_update"
  ON public.sites
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() <> '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10'::UUID
  )
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() <> '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10'::UUID
  );

-- ─────────────────────────────────────────────────────────────────────────────
-- STEP 5: Safe Permission Provisioning for T Selvarajesh
-- ─────────────────────────────────────────────────────────────────────────────
-- Initial provisioning uses DO NOTHING on conflict.
-- If an administrator previously revoked this permission (setting is_granted = FALSE),
-- rerunning the migration preserves the FALSE value and does NOT re-enable it.
INSERT INTO public.user_permissions (
  user_id,
  permission,
  is_granted
)
VALUES (
  '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10'::UUID,
  'manage_supervisors_globally',
  TRUE
)
ON CONFLICT (user_id, permission)
DO NOTHING;

COMMIT;
