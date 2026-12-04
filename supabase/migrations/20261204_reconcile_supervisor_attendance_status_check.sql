-- ==============================================================================
-- TSR SITE MANAGER PRO — RECONCILE SUPERVISOR ATTENDANCE STATUS CHECK CONSTRAINT
-- File: supabase/migrations/20261204_reconcile_supervisor_attendance_status_check.sql
-- ==============================================================================
-- PURPOSE:
--   Resolves PostgreSQL 23514 check constraint errors when active Project Managers
--   or Administrators save Supervisor Personal Attendance (`Present`, `Absent`,
--   `Half Day`, `Leave`) on databases where `public.supervisor_attendance` was
--   originally created with a legacy status CHECK constraint (e.g. lowercase
--   'present'/'absent'/'half_day'/'leave' or missing 'Half Day'/'Leave').
--
-- SAFETY:
--   - Idempotent & transactional.
--   - Preserves existing rows by normalizing any legacy status values first.
--   - Does NOT modify unrelated constraints or column grants.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
  v_con RECORD;
BEGIN
  IF to_regclass('public.supervisor_attendance') IS NULL THEN
    RETURN;
  END IF;

  -- 1. Drop any pre-existing CHECK constraints on `supervisor_attendance` touching `status`
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = cl.relnamespace
    WHERE ns.nspname = 'public'
      AND cl.relname = 'supervisor_attendance'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.supervisor_attendance DROP CONSTRAINT IF EXISTS %I;',
      v_con.conname
    );
  END LOOP;

  -- 2. Normalize any legacy lowercase or hyphenated status values safely
  UPDATE public.supervisor_attendance
  SET status = CASE lower(trim(status))
    WHEN 'present' THEN 'Present'
    WHEN 'absent' THEN 'Absent'
    WHEN 'half_day' THEN 'Half Day'
    WHEN 'half-day' THEN 'Half Day'
    WHEN 'half day' THEN 'Half Day'
    WHEN 'leave' THEN 'Leave'
    WHEN 'on_leave' THEN 'Leave'
    WHEN 'on-leave' THEN 'Leave'
    WHEN 'on leave' THEN 'Leave'
    ELSE status
  END
  WHERE lower(trim(status)) IN (
    'present',
    'absent',
    'half_day',
    'half-day',
    'half day',
    'leave',
    'on_leave',
    'on-leave',
    'on leave'
  )
  AND status IS DISTINCT FROM CASE lower(trim(status))
    WHEN 'present' THEN 'Present'
    WHEN 'absent' THEN 'Absent'
    WHEN 'half_day' THEN 'Half Day'
    WHEN 'half-day' THEN 'Half Day'
    WHEN 'half day' THEN 'Half Day'
    WHEN 'leave' THEN 'Leave'
    WHEN 'on_leave' THEN 'Leave'
    WHEN 'on-leave' THEN 'Leave'
    WHEN 'on leave' THEN 'Leave'
    ELSE status
  END;

  -- 3. Install canonical CHECK constraint matching client applications
  ALTER TABLE public.supervisor_attendance
    ADD CONSTRAINT supervisor_attendance_status_check
    CHECK (status IN ('Present', 'Absent', 'Half Day', 'Leave'));
END;
$$;

COMMIT;
