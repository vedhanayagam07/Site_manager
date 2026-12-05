-- =============================================================================
-- Migration: 20261205_site_supervisor_assignment_rpcs_and_attendance_fix.sql
-- Purpose:
--   1. Idempotently reconcile public.supervisor_attendance.status CHECK constraint
--      (incorporates 20261204 fix into one runnable migration).
--   2. Fix public.get_site_supervisors_for_attendance(p_site_id) so unassigned
--      supervisors are NEVER falsely marked is_assigned_to_site = TRUE when a
--      site has 0 active memberships (which previously caused trigger failures on save).
--   3. Add caller-bound, active-user-verified SECURITY DEFINER RPCs:
--        - public.get_supervisor_management_directory()
--        - public.assign_supervisor_to_site_rpc(p_site_id, p_supervisor_id)
--        - public.remove_supervisor_from_site_rpc(p_membership_id, p_site_id, p_supervisor_id)
--      so Admin & Project Manager site-supervisor assignment/removal works reliably
--      from Vercel Web & Android APK even if Edge Function CORS origins lag.
-- =============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Reconcile supervisor_attendance status CHECK constraint idempotently
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  IF to_regclass('public.supervisor_attendance') IS NOT NULL THEN
    -- Normalize any legacy casing/variants before applying strict constraint
    UPDATE public.supervisor_attendance
    SET status = CASE UPPER(TRIM(status))
      WHEN 'PRESENT' THEN 'Present'
      WHEN 'ABSENT' THEN 'Absent'
      WHEN 'HALF DAY' THEN 'Half Day'
      WHEN 'HALF_DAY' THEN 'Half Day'
      WHEN 'HALFDAY' THEN 'Half Day'
      WHEN 'LEAVE' THEN 'Leave'
      ELSE 'Present'
    END
    WHERE status IS DISTINCT FROM CASE UPPER(TRIM(status))
      WHEN 'PRESENT' THEN 'Present'
      WHEN 'ABSENT' THEN 'Absent'
      WHEN 'HALF DAY' THEN 'Half Day'
      WHEN 'HALF_DAY' THEN 'Half Day'
      WHEN 'HALFDAY' THEN 'Half Day'
      WHEN 'LEAVE' THEN 'Leave'
      ELSE 'Present'
    END;

    -- Drop any old status check constraints that might reject 'Present'/'Half Day'
    FOR v_constraint IN
      SELECT con.conname
      FROM pg_constraint con
      WHERE con.conrelid = 'public.supervisor_attendance'::regclass
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ~* '\ystatus\y'
    LOOP
      EXECUTE format(
        'ALTER TABLE public.supervisor_attendance DROP CONSTRAINT IF EXISTS %I;',
        v_constraint.conname
      );
    END LOOP;

    ALTER TABLE public.supervisor_attendance
      DROP CONSTRAINT IF EXISTS supervisor_attendance_status_check;

    ALTER TABLE public.supervisor_attendance
      ADD CONSTRAINT supervisor_attendance_status_check
      CHECK (status IN ('Present', 'Absent', 'Half Day', 'Leave'));
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Fix get_site_supervisors_for_attendance(p_site_id UUID)
--    Always report exact active site_memberships state so client UI never attempts
--    to insert supervisor_attendance for an unassigned supervisor.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_site_supervisors_for_attendance(
  p_site_id UUID
)
RETURNS TABLE (
  id UUID,
  name TEXT,
  email TEXT,
  is_assigned_to_site BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, auth
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() OR NOT public.is_pm_or_admin() THEN
    RETURN;
  END IF;

  IF p_site_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    up.id,
    COALESCE(NULLIF(TRIM(up.name), ''), split_part(COALESCE(up.email, ''), '@', 1))::TEXT AS name,
    COALESCE(up.email, '')::TEXT AS email,
    EXISTS (
      SELECT 1
      FROM public.site_memberships sm
      WHERE sm.site_id = p_site_id
        AND sm.user_id = up.id
        AND sm.is_active = TRUE
    ) AS is_assigned_to_site
  FROM public.user_profiles up
  WHERE up.role = 'supervisor'
    AND up.status = 'active'
  ORDER BY up.name ASC NULLS LAST, up.email ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_site_supervisors_for_attendance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_site_supervisors_for_attendance(UUID) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. RPC: get_supervisor_management_directory()
--    Strict PM / Admin directory of active sites, active supervisor profiles,
--    and active site_memberships rows.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_supervisor_management_directory()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_sites JSONB;
  v_supervisors JSONB;
  v_memberships JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() OR NOT public.is_pm_or_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only active administrators and project managers can access the supervisor directory.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(to_jsonb(s) ORDER BY s.name ASC),
    '[]'::jsonb
  )
  INTO v_sites
  FROM public.sites s
  WHERE s.status = 'Active';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', up.id,
        'name', COALESCE(NULLIF(TRIM(up.name), ''), split_part(COALESCE(up.email, ''), '@', 1)),
        'email', COALESCE(up.email, ''),
        'role', up.role,
        'status', up.status,
        'created_at', up.created_at
      )
      ORDER BY up.name ASC NULLS LAST, up.email ASC
    ),
    '[]'::jsonb
  )
  INTO v_supervisors
  FROM public.user_profiles up
  WHERE up.role = 'supervisor'
    AND up.status = 'active';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sm.id,
        'site_id', sm.site_id,
        'user_id', sm.user_id,
        'is_active', sm.is_active,
        'assigned_by', sm.assigned_by,
        'created_at', sm.created_at
      )
      ORDER BY sm.created_at DESC NULLS LAST
    ),
    '[]'::jsonb
  )
  INTO v_memberships
  FROM public.site_memberships sm
  JOIN public.sites s ON s.id = sm.site_id
  JOIN public.user_profiles up ON up.id = sm.user_id
  WHERE sm.is_active = TRUE
    AND s.status = 'Active'
    AND up.role = 'supervisor'
    AND up.status = 'active';

  RETURN jsonb_build_object(
    'sites', v_sites,
    'supervisors', v_supervisors,
    'memberships', v_memberships
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_supervisor_management_directory() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_supervisor_management_directory() TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. RPC: assign_supervisor_to_site_rpc(p_site_id UUID, p_supervisor_id UUID)
--    Creates or reactivates an active site_memberships record for a supervisor.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.assign_supervisor_to_site_rpc(
  p_site_id UUID,
  p_supervisor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_site RECORD;
  v_sup RECORD;
  v_mem public.site_memberships%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() OR NOT public.is_pm_or_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only active administrators and project managers can assign supervisors to sites.'
      USING ERRCODE = '42501';
  END IF;

  IF p_site_id IS NULL OR p_supervisor_id IS NULL THEN
    RAISE EXCEPTION 'Both p_site_id and p_supervisor_id are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT id, name, status
  INTO v_site
  FROM public.sites
  WHERE id = p_site_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target construction site not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_site.status <> 'Active' THEN
    RAISE EXCEPTION 'Supervisors can only be assigned to Active sites (site % is %).', v_site.name, v_site.status
      USING ERRCODE = '22023';
  END IF;

  SELECT id, COALESCE(NULLIF(TRIM(name), ''), email) AS display_name, role, status
  INTO v_sup
  FROM public.user_profiles
  WHERE id = p_supervisor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supervisor user account not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_sup.role <> 'supervisor' THEN
    RAISE EXCEPTION 'Target user must have role "supervisor" (current role: %).', v_sup.role
      USING ERRCODE = '22023';
  END IF;

  IF v_sup.status <> 'active' THEN
    RAISE EXCEPTION 'Cannot assign a disabled supervisor account.'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_mem
  FROM public.site_memberships
  WHERE site_id = p_site_id
    AND user_id = p_supervisor_id
  ORDER BY is_active DESC, created_at DESC NULLS LAST
  LIMIT 1;

  IF FOUND THEN
    IF v_mem.is_active THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'message', format('%s is already assigned to %s.', v_sup.display_name, v_site.name),
        'membership', to_jsonb(v_mem)
      );
    END IF;

    UPDATE public.site_memberships
    SET is_active = TRUE,
        assigned_by = auth.uid()
    WHERE id = v_mem.id
    RETURNING * INTO v_mem;
  ELSE
    INSERT INTO public.site_memberships (site_id, user_id, is_active, assigned_by)
    VALUES (p_site_id, p_supervisor_id, TRUE, auth.uid())
    RETURNING * INTO v_mem;
  END IF;

  RETURN jsonb_build_object(
    'success', TRUE,
    'message', format('Successfully assigned %s to %s.', v_sup.display_name, v_site.name),
    'membership', to_jsonb(v_mem)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.assign_supervisor_to_site_rpc(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_supervisor_to_site_rpc(UUID, UUID) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. RPC: remove_supervisor_from_site_rpc(...)
--    Deactivates a supervisor's active assignment via membershipId OR (siteId, supervisorId).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.remove_supervisor_from_site_rpc(
  p_membership_id UUID DEFAULT NULL,
  p_site_id UUID DEFAULT NULL,
  p_supervisor_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_mem public.site_memberships%ROWTYPE;
  v_role TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() OR NOT public.is_pm_or_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only active administrators and project managers can remove supervisor assignments.'
      USING ERRCODE = '42501';
  END IF;

  IF p_membership_id IS NOT NULL THEN
    SELECT * INTO v_mem FROM public.site_memberships WHERE id = p_membership_id;
  ELSIF p_site_id IS NOT NULL AND p_supervisor_id IS NOT NULL THEN
    SELECT *
    INTO v_mem
    FROM public.site_memberships
    WHERE site_id = p_site_id
      AND user_id = p_supervisor_id
    ORDER BY is_active DESC, created_at DESC NULLS LAST
    LIMIT 1;
  ELSE
    RAISE EXCEPTION 'Either p_membership_id or both p_site_id and p_supervisor_id must be provided.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supervisor site assignment not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT role INTO v_role FROM public.user_profiles WHERE id = v_mem.user_id;
  IF v_role IS DISTINCT FROM 'supervisor' THEN
    RAISE EXCEPTION 'This action only permits removing supervisor assignments.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.site_memberships
  SET is_active = FALSE
  WHERE site_id = v_mem.site_id
    AND user_id = v_mem.user_id
    AND is_active = TRUE;

  SELECT * INTO v_mem FROM public.site_memberships WHERE id = v_mem.id;

  RETURN jsonb_build_object(
    'success', TRUE,
    'message', 'Supervisor removed from site successfully.',
    'membership', to_jsonb(v_mem)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.remove_supervisor_from_site_rpc(UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_supervisor_from_site_rpc(UUID, UUID, UUID) TO authenticated;

COMMIT;
