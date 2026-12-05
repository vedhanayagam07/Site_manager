-- =============================================================================
-- Maintenance Script: reset_all_except_primary_users.sql
-- Purpose:
--   Permanently deletes ALL operational test/project data AND all non-primary
--   user accounts/logins:
--     - All site progress photos, updates, feedback, and cleanup queue rows
--     - All workforce headcount records, site attendance, and supervisor attendance
--     - All materials, material transactions, and loading memos
--     - All workers, multi-site worker assignments, site memberships, legacy
--       site_supervisors links, sites/projects, and activity logs
--     - All user permissions, user_profiles, and auth.users logins
--       EXCEPT:
--         * tselvarajesh@gmail.com
--         * admin@tsrbuilders.com
--
-- IMPORTANT (Storage Bucket Photos):
--   Supabase blocks direct SQL `DELETE FROM storage.objects` via its built-in
--   `storage.protect_delete` trigger. After running this SQL script, also open:
--     Supabase Dashboard -> Storage -> site-progress-photos -> Empty bucket
--   so every physical photo object in Storage is also removed.
--
-- How to run:
--   1. Open Supabase Dashboard -> SQL Editor -> New Query.
--   2. Paste this entire script and click Run.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_keep_emails TEXT[] := ARRAY[
    'tselvarajesh@gmail.com',
    'admin@tsrbuilders.com'
  ];
  v_keep_ids UUID[];
  r_child RECORD;
BEGIN
  -- 1. Activity / audit logs first (activity_logs.site_id references public.sites)
  IF to_regclass('public.activity_logs') IS NOT NULL THEN
    DELETE FROM public.activity_logs;
  END IF;

  -- 2. Site progress photos, updates, and storage cleanup queue (child -> parent)
  IF to_regclass('public.site_progress_photos') IS NOT NULL THEN
    DELETE FROM public.site_progress_photos;
  END IF;

  IF to_regclass('public.site_progress_updates') IS NOT NULL THEN
    DELETE FROM public.site_progress_updates;
  END IF;

  -- Clear cleanup queue AFTER site_progress_photos so trigger-staged rows from
  -- deleted progress photos are also emptied cleanly.
  IF to_regclass('public.storage_cleanup_queue') IS NOT NULL THEN
    DELETE FROM public.storage_cleanup_queue;
  END IF;

  -- 3. Workforce & attendance records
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

  -- 4. Loading memos & materials inventory
  IF to_regclass('public.loading_memos') IS NOT NULL THEN
    DELETE FROM public.loading_memos;
  END IF;

  IF to_regclass('public.material_transactions') IS NOT NULL THEN
    DELETE FROM public.material_transactions;
  END IF;

  IF to_regclass('public.materials') IS NOT NULL THEN
    DELETE FROM public.materials;
  END IF;

  -- 5. Workers, multi-site assignments, memberships, legacy links, and sites/projects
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

  -- 6. Identify preserved primary accounts (case/whitespace insensitive)
  SELECT ARRAY(
    SELECT DISTINCT id
    FROM (
      SELECT id FROM auth.users
      WHERE LOWER(TRIM(COALESCE(email, ''))) = ANY(v_keep_emails)
      UNION ALL
      SELECT id FROM public.user_profiles
      WHERE LOWER(TRIM(COALESCE(email, ''))) = ANY(v_keep_emails)
    ) AS preserved
  )
  INTO v_keep_ids;

  IF COALESCE(array_length(v_keep_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION
      'Aborted wipe: neither tselvarajesh@gmail.com nor admin@tsrbuilders.com was found in auth.users or public.user_profiles.';
  END IF;

  -- 7. Remove permissions / grants belonging to non-preserved users
  IF to_regclass('public.user_permissions') IS NOT NULL THEN
    UPDATE public.user_permissions
       SET granted_by = NULL
     WHERE granted_by IS NOT NULL
       AND NOT (granted_by = ANY(v_keep_ids));

    DELETE FROM public.user_permissions
     WHERE NOT (user_id = ANY(v_keep_ids));
  END IF;

  -- 8. Delete all other profiles and auth logins (supervisors & test users)
  IF to_regclass('public.user_profiles') IS NOT NULL THEN
    DELETE FROM public.user_profiles
     WHERE NOT (id = ANY(v_keep_ids))
       AND LOWER(TRIM(COALESCE(email, ''))) <> ALL(v_keep_emails);
  END IF;

  DELETE FROM auth.users
   WHERE NOT (id = ANY(v_keep_ids))
     AND LOWER(TRIM(COALESCE(email, ''))) <> ALL(v_keep_emails);
END $$;

COMMIT;

-- Final verification: operational tables = 0 and only the 2 preserved accounts remain
SELECT
  (SELECT COUNT(*) FROM public.sites) AS sites_remaining,
  (SELECT COUNT(*) FROM public.site_memberships) AS memberships_remaining,
  (SELECT COUNT(*) FROM public.workers) AS workers_remaining,
  (SELECT COUNT(*) FROM public.site_attendance) AS site_attendance_remaining,
  (SELECT COUNT(*) FROM public.materials) AS materials_remaining,
  (SELECT COUNT(*) FROM public.loading_memos) AS loading_memos_remaining,
  (SELECT COUNT(*) FROM public.activity_logs) AS activity_logs_remaining,
  (SELECT COUNT(*) FROM public.user_profiles) AS user_profiles_remaining,
  (SELECT COUNT(*) FROM auth.users) AS auth_users_remaining,
  (
    SELECT COALESCE(
      string_agg(email || ' (' || role || ', ' || status || ')', ', ' ORDER BY email),
      'none'
    )
    FROM public.user_profiles
  ) AS preserved_accounts;
