-- =============================================================================
-- Migration: 20261206_worker_multi_site_and_daily_supervisor_attendance.sql
-- Purpose:
--   1. Support assigning Workers Directory members (including Field Supervisors)
--      to MULTIPLE construction sites via public.worker_site_assignments +
--      public.sync_worker_site_assignments(worker_id, site_ids[]).
--   2. Allow recording daily personal attendance in public.supervisor_attendance
--      (one record per supervisor per calendar day) IGNORING site_memberships
--      assignment (removes the blocking trigger check and makes site_id optional).
-- =============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Multi-Site Worker Assignments (public.worker_site_assignments)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.worker_site_assignments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id   UUID NOT NULL REFERENCES public.workers(id) ON DELETE CASCADE,
  site_id     UUID NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  assigned_by UUID REFERENCES auth.users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT worker_site_assignments_uniq UNIQUE (worker_id, site_id)
);

CREATE INDEX IF NOT EXISTS idx_worker_site_assignments_worker
  ON public.worker_site_assignments (worker_id);

CREATE INDEX IF NOT EXISTS idx_worker_site_assignments_site
  ON public.worker_site_assignments (site_id);

-- Reconcile columns & unique constraint if worker_site_assignments already existed
DO $$
BEGIN
  IF to_regclass('public.worker_site_assignments') IS NOT NULL THEN
    ALTER TABLE public.worker_site_assignments
      ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid();
    ALTER TABLE public.worker_site_assignments
      ADD COLUMN IF NOT EXISTS worker_id UUID REFERENCES public.workers(id) ON DELETE CASCADE;
    ALTER TABLE public.worker_site_assignments
      ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES public.sites(id) ON DELETE CASCADE;
    ALTER TABLE public.worker_site_assignments
      ADD COLUMN IF NOT EXISTS assigned_by UUID REFERENCES auth.users(id);
    ALTER TABLE public.worker_site_assignments
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    -- Remove any duplicate (worker_id, site_id) rows before enforcing uniqueness
    DELETE FROM public.worker_site_assignments a
    USING public.worker_site_assignments b
    WHERE a.ctid < b.ctid
      AND a.worker_id = b.worker_id
      AND a.site_id = b.site_id;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_site_assignments_worker_site_uniq
  ON public.worker_site_assignments (worker_id, site_id);

-- Backfill existing single-site worker assignments idempotently
DO $$
BEGIN
  IF to_regclass('public.workers') IS NOT NULL AND to_regclass('public.sites') IS NOT NULL THEN
    INSERT INTO public.worker_site_assignments (worker_id, site_id)
    SELECT w.id, w.site_id
    FROM public.workers w
    JOIN public.sites s ON s.id = w.site_id
    WHERE w.site_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM public.worker_site_assignments wsa
        WHERE wsa.worker_id = w.id
          AND wsa.site_id = w.site_id
      );
  END IF;
END $$;

ALTER TABLE public.worker_site_assignments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.worker_site_assignments FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON TABLE public.worker_site_assignments TO authenticated;

DROP POLICY IF EXISTS "worker_site_assignments_select" ON public.worker_site_assignments;
CREATE POLICY "worker_site_assignments_select"
  ON public.worker_site_assignments
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_user()
    AND (public.is_pm_or_admin() OR public.has_site_access(site_id))
  );

DROP POLICY IF EXISTS "worker_site_assignments_pm_admin_insert" ON public.worker_site_assignments;
CREATE POLICY "worker_site_assignments_pm_admin_insert"
  ON public.worker_site_assignments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_active_user()
    AND public.is_pm_or_admin()
  );

DROP POLICY IF EXISTS "worker_site_assignments_pm_admin_delete" ON public.worker_site_assignments;
CREATE POLICY "worker_site_assignments_pm_admin_delete"
  ON public.worker_site_assignments
  FOR DELETE
  TO authenticated
  USING (
    public.is_active_user()
    AND public.is_pm_or_admin()
  );

-- Update workers SELECT policy so Supervisors see workers assigned to their site
-- via either legacy workers.site_id OR multi-site worker_site_assignments.
DO $$
BEGIN
  IF to_regclass('public.workers') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'workers' AND column_name = 'site_id'
    ) THEN
      DROP POLICY IF EXISTS "workers_active_user_select" ON public.workers;
      CREATE POLICY "workers_active_user_select"
        ON public.workers FOR SELECT TO authenticated
        USING (
          public.is_active_user()
          AND (
            public.is_pm_or_admin()
            OR site_id IS NULL
            OR public.has_site_access(site_id)
            OR EXISTS (
              SELECT 1
              FROM public.worker_site_assignments wsa
              WHERE wsa.worker_id = workers.id
                AND public.has_site_access(wsa.site_id)
            )
          )
        );
    END IF;
  END IF;
END $$;

-- Atomic RPC: sync_worker_site_assignments(p_worker_id, p_site_ids[])
-- Replaces the worker's assigned sites and keeps workers.site_id (primary) &
-- workers.assigned_site (comma-separated site names) synchronized cleanly.
CREATE OR REPLACE FUNCTION public.sync_worker_site_assignments(
  p_worker_id UUID,
  p_site_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_valid_site_ids UUID[];
  v_site_names TEXT[];
  v_primary_site_id UUID;
  v_assigned_site_text TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() OR NOT public.is_pm_or_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only active Project Managers and Administrators can update worker site assignments.'
      USING ERRCODE = '42501';
  END IF;

  IF p_worker_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.workers WHERE id = p_worker_id) THEN
    RAISE EXCEPTION 'Target worker record not found.'
      USING ERRCODE = 'P0002';
  END IF;

  WITH ordered_input AS (
    SELECT DISTINCT ON (s.id)
      s.id,
      s.name,
      u.ord
    FROM unnest(COALESCE(p_site_ids, ARRAY[]::UUID[])) WITH ORDINALITY AS u(id, ord)
    JOIN public.sites s ON s.id = u.id
    ORDER BY s.id, u.ord
  ),
  final_sites AS (
    SELECT id, name, ord
    FROM ordered_input
    ORDER BY ord
  )
  SELECT
    COALESCE(array_agg(id ORDER BY ord), ARRAY[]::UUID[]),
    COALESCE(array_agg(name ORDER BY ord), ARRAY[]::TEXT[])
  INTO v_valid_site_ids, v_site_names
  FROM final_sites;

  DELETE FROM public.worker_site_assignments
  WHERE worker_id = p_worker_id
    AND NOT (site_id = ANY(v_valid_site_ids));

  IF array_length(v_valid_site_ids, 1) IS NOT NULL THEN
    INSERT INTO public.worker_site_assignments (worker_id, site_id, assigned_by)
    SELECT p_worker_id, s_id, auth.uid()
    FROM unnest(v_valid_site_ids) AS s_id
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.worker_site_assignments wsa
      WHERE wsa.worker_id = p_worker_id
        AND wsa.site_id = s_id
    );

    v_primary_site_id := v_valid_site_ids[1];
    v_assigned_site_text := array_to_string(v_site_names, ', ');
  ELSE
    v_primary_site_id := NULL;
    v_assigned_site_text := NULL;
  END IF;

  UPDATE public.workers
  SET site_id = v_primary_site_id,
      assigned_site = v_assigned_site_text
  WHERE id = p_worker_id;

  RETURN jsonb_build_object(
    'success', TRUE,
    'worker_id', p_worker_id,
    'site_ids', to_jsonb(v_valid_site_ids),
    'site_names', to_jsonb(v_site_names),
    'assigned_site', v_assigned_site_text
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sync_worker_site_assignments(UUID, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_worker_site_assignments(UUID, UUID[]) TO authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Daily Personal Supervisor Attendance — Ignore Assigned Site Requirement
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.supervisor_attendance') IS NOT NULL THEN
    -- Allow marking supervisor daily attendance globally (without tying to one site)
    ALTER TABLE public.supervisor_attendance ALTER COLUMN site_id DROP NOT NULL;
  END IF;
END $$;

GRANT SELECT, DELETE ON public.supervisor_attendance TO authenticated;
GRANT INSERT (site_id, supervisor_id, attendance_date, status, remarks) ON public.supervisor_attendance TO authenticated;
GRANT UPDATE (site_id, status, remarks) ON public.supervisor_attendance TO authenticated;

CREATE OR REPLACE FUNCTION public.validate_and_audit_supervisor_attendance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_role   TEXT;
  v_status TEXT;
BEGIN
  -- 1. Immutability & audit field preservation
  IF TG_OP = 'INSERT' THEN
    NEW.recorded_by := auth.uid();
    NEW.created_at  := NOW();
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Supervisor attendance ID is immutable.';
    END IF;
    IF NEW.supervisor_id IS DISTINCT FROM OLD.supervisor_id THEN
      RAISE EXCEPTION 'Supervisor ID is immutable after insert.';
    END IF;
    IF NEW.attendance_date IS DISTINCT FROM OLD.attendance_date THEN
      RAISE EXCEPTION 'Attendance date is immutable after insert.';
    END IF;

    NEW.recorded_by := OLD.recorded_by;
    NEW.created_at  := OLD.created_at;
    IF NEW.site_id IS NULL THEN
      NEW.site_id := OLD.site_id;
    END IF;
  END IF;

  -- 2. Self-marking prohibition
  IF auth.uid() IS NOT NULL AND auth.uid() = NEW.supervisor_id THEN
    RAISE EXCEPTION
      'Supervisors are prohibited from recording or editing their own personal attendance.';
  END IF;

  -- 3. Verify target supervisor exists, is active, and has role "supervisor"
  SELECT role, status INTO v_role, v_status
  FROM public.user_profiles
  WHERE id = NEW.supervisor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Target supervisor ID % does not exist in user_profiles.', NEW.supervisor_id;
  END IF;

  IF v_status != 'active' THEN
    RAISE EXCEPTION 'Cannot record attendance for a disabled user account.';
  END IF;

  IF v_role != 'supervisor' THEN
    RAISE EXCEPTION
      'Target user must have role "supervisor". Current role: %', v_role;
  END IF;

  -- 4. Optional site_id reference validation ONLY (never requires site_memberships)
  IF NEW.site_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.sites s WHERE s.id = NEW.site_id) THEN
      RAISE EXCEPTION 'Target construction site % does not exist.', NEW.site_id;
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_and_audit_supervisor_attendance
  ON public.supervisor_attendance;
CREATE TRIGGER trg_validate_and_audit_supervisor_attendance
  BEFORE INSERT OR UPDATE ON public.supervisor_attendance
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_and_audit_supervisor_attendance();

-- Update RPC so NULL p_site_id returns ALL active supervisors cleanly for
-- site-independent daily attendance marking.
CREATE OR REPLACE FUNCTION public.get_site_supervisors_for_attendance(
  p_site_id UUID DEFAULT NULL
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

  RETURN QUERY
  SELECT
    up.id,
    COALESCE(NULLIF(TRIM(up.name), ''), split_part(COALESCE(up.email, ''), '@', 1))::TEXT AS name,
    COALESCE(up.email, '')::TEXT AS email,
    CASE
      WHEN p_site_id IS NULL THEN EXISTS (
        SELECT 1
        FROM public.site_memberships sm
        WHERE sm.user_id = up.id
          AND sm.is_active = TRUE
      )
      ELSE EXISTS (
        SELECT 1
        FROM public.site_memberships sm
        WHERE sm.site_id = p_site_id
          AND sm.user_id = up.id
          AND sm.is_active = TRUE
      )
    END AS is_assigned_to_site
  FROM public.user_profiles up
  WHERE up.role = 'supervisor'
    AND up.status = 'active'
  ORDER BY up.name ASC NULLS LAST, up.email ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_site_supervisors_for_attendance(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_site_supervisors_for_attendance(UUID) TO authenticated;

COMMIT;
