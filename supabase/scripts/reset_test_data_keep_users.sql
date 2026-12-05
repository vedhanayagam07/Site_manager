-- =============================================================================
-- Maintenance Script: reset_test_data_keep_users.sql
-- Purpose:
--   Permanently removes ALL test / operational data (including all sites,
--   site memberships, workers, attendance, supervisor attendance, workforce
--   counts, materials, loading memos, progress updates/photos, and activity
--   logs) WHILE STRICTLY PRESERVING ALL USER ACCOUNTS:
--     - auth.users
--     - public.user_profiles
--     - public.user_permissions
--
-- How to run:
--   Open Supabase Dashboard -> SQL Editor -> New Query, paste this script,
--   and click Run. (Note: old photo files in Supabase Storage bucket
--   "site-progress-photos" can also be emptied separately in Storage UI.)
-- =============================================================================

BEGIN;

DO $$
DECLARE
  r_child RECORD;
BEGIN
  -- 1. Activity / audit logs first (activity_logs.site_id references public.sites)
  IF to_regclass('public.activity_logs') IS NOT NULL THEN
    DELETE FROM public.activity_logs;
  END IF;

  -- 2. Site Progress photos, updates, and cleanup queue (child -> parent order)
  IF to_regclass('public.site_progress_photos') IS NOT NULL THEN
    DELETE FROM public.site_progress_photos;
  END IF;

  IF to_regclass('public.site_progress_updates') IS NOT NULL THEN
    DELETE FROM public.site_progress_updates;
  END IF;

  -- Cleared after site_progress_photos so BEFORE DELETE trigger staging rows
  -- from deleted test photos are also cleared cleanly.
  IF to_regclass('public.storage_cleanup_queue') IS NOT NULL THEN
    DELETE FROM public.storage_cleanup_queue;
  END IF;

  -- 2. Workforce & Attendance records
  IF to_regclass('public.daily_workforce_category_counts') IS NOT NULL THEN
    DELETE FROM public.daily_workforce_category_counts;
  END IF;

  IF to_regclass('public.daily_workforce_counts') IS NOT NULL THEN
    DELETE FROM public.daily_workforce_counts;
  END IF;

  IF to_regclass('public.daily_workforce_attendance') IS NOT NULL THEN
    DELETE FROM public.daily_workforce_attendance;
  END IF;

  IF to_regclass('public.supervisor_attendance') IS NOT NULL THEN
    DELETE FROM public.supervisor_attendance;
  END IF;

  IF to_regclass('public.site_attendance') IS NOT NULL THEN
    DELETE FROM public.site_attendance;
  END IF;

  -- 3. Loading memos & Materials inventory
  IF to_regclass('public.loading_memos') IS NOT NULL THEN
    DELETE FROM public.loading_memos;
  END IF;

  IF to_regclass('public.material_transactions') IS NOT NULL THEN
    DELETE FROM public.material_transactions;
  END IF;

  IF to_regclass('public.materials') IS NOT NULL THEN
    DELETE FROM public.materials;
  END IF;

  -- 4. Workers, multi-site assignments, memberships, legacy links, and Sites
  IF to_regclass('public.worker_site_assignments') IS NOT NULL THEN
    DELETE FROM public.worker_site_assignments;
  END IF;

  IF to_regclass('public.workers') IS NOT NULL THEN
    DELETE FROM public.workers;
  END IF;

  IF to_regclass('public.site_memberships') IS NOT NULL THEN
    DELETE FROM public.site_memberships;
  END IF;

  IF to_regclass('public.site_supervisors') IS NOT NULL THEN
    DELETE FROM public.site_supervisors;
  END IF;

  -- Safety pass: clear any activity_logs & remaining public.* child FKs referencing public.sites
  IF to_regclass('public.activity_logs') IS NOT NULL THEN
    DELETE FROM public.activity_logs;
  END IF;

  IF to_regclass('public.sites') IS NOT NULL THEN
    FOR r_child IN
      SELECT DISTINCT n.nspname AS schema_name, c.relname AS table_name
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE con.contype = 'f'
        AND con.confrelid = 'public.sites'::regclass
        AND n.nspname = 'public'
        AND c.relname NOT IN ('user_profiles', 'user_permissions')
    LOOP
      EXECUTE format('DELETE FROM %I.%I;', r_child.schema_name, r_child.table_name);
    END LOOP;

    DELETE FROM public.sites;
  END IF;
END $$;

COMMIT;

-- Verification summary: all business tables should show 0 while users remain intact
SELECT
  (SELECT COUNT(*) FROM public.sites) AS sites_remaining,
  (SELECT COUNT(*) FROM public.site_memberships) AS memberships_remaining,
  (SELECT COUNT(*) FROM public.workers) AS workers_remaining,
  (SELECT COUNT(*) FROM public.supervisor_attendance) AS supervisor_attendance_remaining,
  (SELECT COUNT(*) FROM public.site_attendance) AS site_attendance_remaining,
  (SELECT COUNT(*) FROM public.daily_workforce_attendance) AS workforce_attendance_remaining,
  (SELECT COUNT(*) FROM public.materials) AS materials_remaining,
  (SELECT COUNT(*) FROM public.loading_memos) AS loading_memos_remaining,
  (SELECT COUNT(*) FROM public.site_progress_updates) AS progress_updates_remaining,
  (SELECT COUNT(*) FROM public.activity_logs) AS activity_logs_remaining,
  (SELECT COUNT(*) FROM public.user_profiles) AS user_profiles_preserved,
  (SELECT COUNT(*) FROM auth.users) AS auth_users_preserved;
