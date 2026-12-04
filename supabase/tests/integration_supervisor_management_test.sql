-- ==============================================================================
-- INTEGRATION TEST SUITE: GLOBAL SUPERVISOR MANAGEMENT RLS & FUNCTIONS
-- File: supabase/tests/integration_supervisor_management_test.sql
-- ==============================================================================
-- Tests the complete security model against PostgreSQL with real role switching:
--
-- SECTION 1: Privileged Fixture Setup (Database Owner / postgres role)
--   - Genuine Fail-Safe Pre-Checks: Verifies NO collisions in BOTH auth.users AND public.user_profiles.
--   - Precise Foreign Key Check: Queries pg_catalog.pg_constraint to verify exact
--     single-column FK public.user_profiles(id) -> auth.users(id).
--   - Auth Schema Preflight Check: Verifies all NOT NULL without-default columns on auth.users are supplied.
--   - Trigger-Safe Provisioning: Detects whether an auth.users trigger auto-created fixture profiles
--     within the transaction and reconciles isolated fixtures without ever touching pre-existing real profiles.
--   - Real Profile Protection: Never overwrites, mutates, or updates the real Selvarajesh profile.
--   - Isolated Test Identifiers: All test identities use dedicated RFC 2606 .invalid domains and reserved UUIDs.
--   - Seeds isolated active/inactive sites, profiles across all roles (PM, Sup, Admin), and memberships.
--
-- SECTION 2: Role Switch to 'authenticated'
--   - Executes `SET LOCAL ROLE authenticated;` at the transaction level.
--   - PostgreSQL strictly enforces RLS and table privileges for all queries in this section.
--
-- SECTION 3: Authenticated Assertions under 'authenticated' role
--   - Check 1: Helper function public.can_manage_supervisors_globally() for:
--     * Authorized Selvarajesh (returns TRUE)
--     * Ordinary Project Manager (returns FALSE)
--     * Supervisor (returns FALSE)
--     * Active Administrator (returns TRUE)
--     * Inactive account (returns FALSE)
--   - Check 2: Profile Visibility RLS under Selvarajesh Session:
--     * Selvarajesh can see active supervisor profiles.
--     * Selvarajesh CANNOT see other project manager profiles.
--     * Selvarajesh CANNOT see administrator profiles.
--     * Inactive supervisor profiles are completely invisible.
--   - Check 3: Site Memberships Visibility RLS under Selvarajesh Session:
--     * Selvarajesh can see active supervisor site memberships.
--     * Inactive supervisor memberships are completely invisible.
--     * Memberships belonging to other PMs or Administrators are invisible.
--     * Memberships of inactive supervisors are invisible even if is_active is true.
--   - Check 4: Base Table Privilege Denial on public.user_permissions:
--     * Authenticated role cannot INSERT (SQLSTATE 42501: insufficient_privilege).
--     * Authenticated role cannot UPDATE (SQLSTATE 42501: insufficient_privilege).
--     * Authenticated role cannot DELETE (SQLSTATE 42501: insufficient_privilege).
--   - Check 5: Existing Site Policies:
--     * Active sites remain queryable by authenticated users.
--
-- SECTION 4: Role Switch Back to Privileged Role (`RESET ROLE;`)
--
-- SECTION 5: Revocation & Migration Seed Idempotency Test (Privileged Role)
--   - Revocation Check:
--     * Privileged role revokes permission (is_granted = FALSE).
--     * Switch to 'authenticated' and verify Selvarajesh is immediately denied.
--     * Verify supervisor profiles and memberships are no longer visible to him.
--   - Migration Seed Idempotency Check:
--     * While is_granted = FALSE, execute migration seed statement:
--       INSERT INTO public.user_permissions ... ON CONFLICT (user_id, permission) DO NOTHING;
--     * Query user_permissions and assert is_granted remains FALSE (revocation preserved).
--
-- SECTION 6: Rollback
--   - Entire transaction is rolled back with `ROLLBACK;`. Zero persistent changes.
-- ==============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- SECTION 1: Privileged Fixture Setup (Runs as superuser / migration owner)
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  -- Target real user under test
  v_selva_id           UUID := '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10';
  v_selva_email        TEXT := 'tselvarajesh@gmail.com';

  -- Isolated test identities (using reserved RFC 2606 .invalid domain and distinct UUIDs)
  v_other_pm_id        UUID := 'a0000000-0000-0000-0000-000000000001';
  v_sup_id             UUID := 'a0000000-0000-0000-0000-000000000002';
  v_inactive_sup_id    UUID := 'a0000000-0000-0000-0000-000000000003';
  v_admin_id           UUID := 'a0000000-0000-0000-0000-000000000004';
  v_inactive_id        UUID := 'a0000000-0000-0000-0000-000000000005';

  v_site_1_id          UUID := 'b0000000-0000-0000-0000-000000000001';
  v_site_2_id          UUID := 'b0000000-0000-0000-0000-000000000002';

  v_other_pm_email     TEXT := 'isolated-test-pm-a1@tsr-test.invalid';
  v_sup_email          TEXT := 'isolated-test-sup-a2@tsr-test.invalid';
  v_inactive_sup_email TEXT := 'isolated-test-inactivesup-a3@tsr-test.invalid';
  v_admin_email        TEXT := 'isolated-test-admin-a4@tsr-test.invalid';
  v_inactive_email     TEXT := 'isolated-test-inactivepm-a5@tsr-test.invalid';

  v_site_1_name        TEXT := 'Isolated Test Primary Site Alpha';
  v_site_2_name        TEXT := 'Isolated Test Secondary Site Beta';

  v_collision_rec      RECORD;
  v_selva_existing_prof_email  TEXT;
  v_selva_existing_prof_role   TEXT;
  v_selva_existing_prof_status TEXT;
  v_selva_conflicting_prof_id  UUID;

  v_selva_existing_auth_email  TEXT;
  v_selva_conflicting_auth_id  UUID;
  v_selva_existing_grant       BOOLEAN;

  v_selva_profile_preexisted BOOLEAN := FALSE;
  v_selva_auth_preexisted    BOOLEAN := FALSE;
  v_has_auth_fk              BOOLEAN := FALSE;
  v_missing_auth_cols        TEXT;
  v_fixture_rec              RECORD;
  v_triggered_profile_exists BOOLEAN := FALSE;
BEGIN
  RAISE NOTICE '================================================================================';
  RAISE NOTICE 'INTEGRATION TEST: GLOBAL SUPERVISOR MANAGEMENT SECURITY MODEL';
  RAISE NOTICE '================================================================================';
  RAISE NOTICE '[SETUP] Running comprehensive fixture collision guards...';

  -- ── 1. Collision Pre-Checks on public.user_profiles ──
  -- Verify NONE of the isolated test UUIDs exist in public.user_profiles
  FOR v_collision_rec IN
    SELECT id, email FROM public.user_profiles
    WHERE id IN (v_other_pm_id, v_sup_id, v_inactive_sup_id, v_admin_id, v_inactive_id)
  LOOP
    RAISE EXCEPTION 'COLLISION SAFETY ABORT: Test profile UUID % already exists in public.user_profiles (email: %). Fixture creation prohibited.',
      v_collision_rec.id, v_collision_rec.email;
  END LOOP;

  -- Verify NONE of the isolated test emails exist in public.user_profiles
  FOR v_collision_rec IN
    SELECT id, email FROM public.user_profiles
    WHERE email IN (v_other_pm_email, v_sup_email, v_inactive_sup_email, v_admin_email, v_inactive_email)
  LOOP
    RAISE EXCEPTION 'COLLISION SAFETY ABORT: Test profile email % already exists in public.user_profiles (UUID: %). Fixture creation prohibited.',
      v_collision_rec.email, v_collision_rec.id;
  END LOOP;

  -- ── 2. Collision Pre-Checks on auth.users ──
  -- Verify NONE of the isolated test UUIDs exist in auth.users
  FOR v_collision_rec IN
    SELECT id, email FROM auth.users
    WHERE id IN (v_other_pm_id, v_sup_id, v_inactive_sup_id, v_admin_id, v_inactive_id)
  LOOP
    RAISE EXCEPTION 'COLLISION SAFETY ABORT: Test user UUID % already exists in auth.users (email: %). Fixture creation prohibited.',
      v_collision_rec.id, v_collision_rec.email;
  END LOOP;

  -- Verify NONE of the isolated test emails exist in auth.users
  FOR v_collision_rec IN
    SELECT id, email FROM auth.users
    WHERE email IN (v_other_pm_email, v_sup_email, v_inactive_sup_email, v_admin_email, v_inactive_email)
  LOOP
    RAISE EXCEPTION 'COLLISION SAFETY ABORT: Test user email % already exists in auth.users (UUID: %). Fixture creation prohibited.',
      v_collision_rec.email, v_collision_rec.id;
  END LOOP;

  -- ── 3. Collision Pre-Checks on public.sites ──
  -- Verify NONE of the test site UUIDs exist in public.sites
  FOR v_collision_rec IN
    SELECT id, name FROM public.sites
    WHERE id IN (v_site_1_id, v_site_2_id)
  LOOP
    RAISE EXCEPTION 'COLLISION SAFETY ABORT: Test site UUID % already exists in public.sites (name: %). Fixture creation prohibited.',
      v_collision_rec.id, v_collision_rec.name;
  END LOOP;

  -- Verify NONE of the test site names exist in public.sites
  FOR v_collision_rec IN
    SELECT id, name FROM public.sites
    WHERE name IN (v_site_1_name, v_site_2_name)
  LOOP
    RAISE EXCEPTION 'COLLISION SAFETY ABORT: Test site name % already exists in public.sites (UUID: %). Fixture creation prohibited.',
      v_collision_rec.name, v_collision_rec.id;
  END LOOP;

  -- ── 4. Collision Pre-Checks on public.site_memberships ──
  IF EXISTS (
    SELECT 1 FROM public.site_memberships
    WHERE site_id IN (v_site_1_id, v_site_2_id)
       OR user_id IN (v_other_pm_id, v_sup_id, v_inactive_sup_id, v_admin_id, v_inactive_id)
  ) THEN
    RAISE EXCEPTION 'COLLISION SAFETY ABORT: Existing site memberships found for test identifiers.';
  END IF;

  -- ── 5. Safe Inspection of Real Selvarajesh Profile ──
  -- Never mutate or overwrite an existing real user profile.
  SELECT email, role, status
  INTO v_selva_existing_prof_email, v_selva_existing_prof_role, v_selva_existing_prof_status
  FROM public.user_profiles
  WHERE id = v_selva_id;

  IF v_selva_existing_prof_email IS NOT NULL THEN
    -- If profile exists, ensure its baseline role and status match the required preconditions
    IF v_selva_existing_prof_email <> v_selva_email 
       OR v_selva_existing_prof_role <> 'projectManager' 
       OR v_selva_existing_prof_status <> 'active' THEN
      RAISE EXCEPTION 'SAFETY ABORT: Real Selvarajesh profile exists but state is invalid (email=%, role=%, status=% - expected %, projectManager, active). Modifying real profile is strictly prohibited.',
        v_selva_existing_prof_email, v_selva_existing_prof_role, v_selva_existing_prof_status, v_selva_email;
    END IF;
    v_selva_profile_preexisted := TRUE;
    RAISE NOTICE '[SETUP] Verified real Selvarajesh profile exists with role=projectManager and status=active. Leaving untouched.';
  ELSE
    -- Profile does not exist (isolated test database); verify email is not used elsewhere
    SELECT id INTO v_selva_conflicting_prof_id
    FROM public.user_profiles
    WHERE email = v_selva_email
    LIMIT 1;

    IF v_selva_conflicting_prof_id IS NOT NULL THEN
      RAISE EXCEPTION 'SAFETY ABORT: Email % already exists under an unrelated UUID (%) in public.user_profiles.', 
        v_selva_email, v_selva_conflicting_prof_id;
    END IF;
    v_selva_profile_preexisted := FALSE;
  END IF;

  -- ── 6. Query auth.users using Selvarajesh's exact UUID ──
  SELECT email INTO v_selva_existing_auth_email
  FROM auth.users
  WHERE id = v_selva_id;

  IF v_selva_existing_auth_email IS NOT NULL THEN
    -- Existing UUID found: verify email matches expected Selvarajesh email
    IF v_selva_existing_auth_email <> v_selva_email THEN
      RAISE EXCEPTION 'SAFETY ABORT: Real Selvarajesh UUID % exists in auth.users with conflicting email % (expected %). Overwriting or modifying existing Auth account is prohibited.',
        v_selva_id, v_selva_existing_auth_email, v_selva_email;
    END IF;

    v_selva_auth_preexisted := TRUE;
    RAISE NOTICE '[SETUP] Verified real Selvarajesh identity exists in auth.users with matching email (%). Leaving untouched.', v_selva_email;
  ELSE
    -- UUID not found: check whether the email exists under a different UUID
    SELECT id INTO v_selva_conflicting_auth_id
    FROM auth.users
    WHERE email = v_selva_email
    LIMIT 1;

    IF v_selva_conflicting_auth_id IS NOT NULL THEN
      RAISE EXCEPTION 'SAFETY ABORT: Real Selvarajesh email % already exists in auth.users under a different UUID (%). Test cannot safely proceed without identity collision.',
        v_selva_email, v_selva_conflicting_auth_id;
    END IF;

    v_selva_auth_preexisted := FALSE;
    IF v_selva_profile_preexisted THEN
      RAISE NOTICE '[SETUP] Real Selvarajesh profile exists in public.user_profiles without matching auth.users row; will NOT insert auth.users fixture to preserve real profile and avoid trigger collisions.';
    ELSE
      RAISE NOTICE '[SETUP] Real Selvarajesh identity does not exist in auth.users. Will provision transaction-scoped mock Auth fixture if foreign key required.';
    END IF;
  END IF;

  -- ── 7. Verify Precise Single-Column Foreign Key: public.user_profiles(id) -> auth.users(id) ──
  -- Uses pg_catalog.pg_constraint rather than information_schema to avoid
  -- cross-table constraint-name collisions, composite-FK false positives,
  -- contradictory schema joins, and privilege filtering on referenced tables.
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class src_cl
      ON src_cl.oid = c.conrelid
    JOIN pg_catalog.pg_namespace src_ns
      ON src_ns.oid = src_cl.relnamespace
    JOIN pg_catalog.pg_attribute src_att
      ON src_att.attrelid = src_cl.oid
     AND src_att.attnum = c.conkey[1]
     AND NOT src_att.attisdropped
    JOIN pg_catalog.pg_class tgt_cl
      ON tgt_cl.oid = c.confrelid
    JOIN pg_catalog.pg_namespace tgt_ns
      ON tgt_ns.oid = tgt_cl.relnamespace
    JOIN pg_catalog.pg_attribute tgt_att
      ON tgt_att.attrelid = tgt_cl.oid
     AND tgt_att.attnum = c.confkey[1]
     AND NOT tgt_att.attisdropped
    WHERE c.contype = 'f'
      AND src_ns.nspname = 'public'
      AND src_cl.relname = 'user_profiles'
      AND tgt_ns.nspname = 'auth'
      AND tgt_cl.relname = 'users'
      AND array_length(c.conkey, 1) = 1
      AND array_length(c.confkey, 1) = 1
      AND src_att.attname = 'id'
      AND tgt_att.attname = 'id'
  ) INTO v_has_auth_fk;

  -- Provision mock auth identities using pure INSERTs (never ON CONFLICT DO UPDATE/NOTHING)
  IF v_has_auth_fk THEN
    RAISE NOTICE '[SETUP] Exact foreign key public.user_profiles(id) -> auth.users(id) confirmed.';

    -- ── 8. Auth Schema Compatibility Preflight Check ──
    -- Verify NO active non-generated NOT NULL columns without defaults exist on auth.users
    -- outside our explicit fixture column list.
    SELECT string_agg(a.attname, ', ' ORDER BY a.attnum)
    INTO v_missing_auth_cols
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c
      ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n
      ON n.oid = c.relnamespace
    WHERE n.nspname = 'auth'
      AND c.relname = 'users'
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attnotnull
      AND NOT a.atthasdef
      AND a.attgenerated = ''
      AND a.attidentity = ''
      AND a.attname <> ALL (ARRAY[
        'id',
        'aud',
        'role',
        'email',
        'encrypted_password',
        'email_confirmed_at',
        'raw_app_meta_data',
        'raw_user_meta_data',
        'created_at',
        'updated_at'
      ]);

    IF v_missing_auth_cols IS NOT NULL THEN
      RAISE EXCEPTION 'PRECHECK ABORT: auth.users has required NOT NULL column(s) without defaults not supplied by test fixture INSERT: %. Inspect auth.users schema before running.',
        v_missing_auth_cols;
    END IF;

    RAISE NOTICE '[SETUP] auth.users required columns verified. Provisioning transaction-scoped Auth fixtures...';

    -- Insert Selvarajesh mock auth user ONLY if neither Auth user nor Profile pre-existed
    -- (Prevents AFTER INSERT ON auth.users triggers from inserting a duplicate or mutating a pre-existing Selvarajesh profile)
    IF NOT v_selva_auth_preexisted AND NOT v_selva_profile_preexisted THEN
      INSERT INTO auth.users (
        id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at
      )
      VALUES (
        v_selva_id, 'authenticated', 'authenticated', v_selva_email, '', NOW(),
        '{"provider":"email","providers":["email"]}'::jsonb,
        jsonb_build_object('name', 'T Selvarajesh'),
        NOW(), NOW()
      );
    ELSIF NOT v_selva_auth_preexisted AND v_selva_profile_preexisted THEN
      RAISE NOTICE '[SETUP] Skipped auth.users fixture insert for pre-existing Selvarajesh profile (prevents duplicate/mutating trigger execution while leaving real profile untouched).';
    END IF;

    -- Insert isolated test users with pure INSERT (zero ON CONFLICT)
    INSERT INTO auth.users (
      id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    )
    VALUES
      (v_other_pm_id, 'authenticated', 'authenticated', v_other_pm_email, '', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('name', 'Other Project Manager'), NOW(), NOW()),
      (v_sup_id, 'authenticated', 'authenticated', v_sup_email, '', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('name', 'Active Test Supervisor'), NOW(), NOW()),
      (v_inactive_sup_id, 'authenticated', 'authenticated', v_inactive_sup_email, '', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('name', 'Inactive Test Supervisor'), NOW(), NOW()),
      (v_admin_id, 'authenticated', 'authenticated', v_admin_email, '', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('name', 'Enterprise Admin'), NOW(), NOW()),
      (v_inactive_id, 'authenticated', 'authenticated', v_inactive_email, '', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('name', 'Disabled Project Manager'), NOW(), NOW());
  ELSE
    RAISE NOTICE '[SETUP] No foreign key constraint from public.user_profiles(id) to auth.users(id). Skipping auth.users fixtures.';
  END IF;

  -- ── 9. Insert Sites with Pure INSERT (Zero ON CONFLICT) ──
  INSERT INTO public.sites (id, name, status, location)
  VALUES 
    (v_site_1_id, v_site_1_name, 'Active', 'Tuticorin'),
    (v_site_2_id, v_site_2_name, 'Active', 'Tuticorin');

  -- ── 10. Trigger-Safe User Profile Setup (Never Mutates Pre-Existing Real Profiles) ──
  -- If auth.users has a profile-creation trigger (e.g. handle_new_user), newly inserted
  -- Auth fixtures already created rows inside this uncommitted transaction.
  -- Reconcile only fixtures proven absent BEFORE Step 7; never touch pre-existing real rows.
  IF NOT v_selva_profile_preexisted THEN
    SELECT EXISTS (
      SELECT 1 FROM public.user_profiles WHERE id = v_selva_id
    ) INTO v_triggered_profile_exists;

    IF v_triggered_profile_exists THEN
      RAISE NOTICE '[SETUP] Trigger-created profile detected for transaction-local Selvarajesh fixture; reconciling role/status within rollback transaction.';
      UPDATE public.user_profiles
      SET email = v_selva_email,
          name = 'T Selvarajesh',
          role = 'projectManager',
          status = 'active'
      WHERE id = v_selva_id;
    ELSE
      INSERT INTO public.user_profiles (id, email, name, role, status)
      VALUES (v_selva_id, v_selva_email, 'T Selvarajesh', 'projectManager', 'active');
    END IF;
  END IF;

  -- Provision isolated test profiles (proven 0% pre-existing in Steps 1-2)
  FOR v_fixture_rec IN
    SELECT * FROM (
      VALUES
        (v_other_pm_id,     v_other_pm_email,     'Other Project Manager',    'projectManager', 'active'),
        (v_sup_id,          v_sup_email,          'Active Test Supervisor',   'supervisor',     'active'),
        (v_inactive_sup_id, v_inactive_sup_email, 'Inactive Test Supervisor', 'supervisor',     'disabled'),
        (v_admin_id,        v_admin_email,        'Enterprise Admin',         'admin',          'active'),
        (v_inactive_id,     v_inactive_email,     'Disabled Project Manager', 'projectManager', 'disabled')
    ) AS t(id, email, name, role, status)
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM public.user_profiles WHERE id = v_fixture_rec.id
    ) INTO v_triggered_profile_exists;

    IF v_triggered_profile_exists THEN
      RAISE NOTICE '[SETUP] Trigger auto-created profile for isolated test fixture % (%); reconciling test role/status within rollback transaction.',
        v_fixture_rec.id, v_fixture_rec.role;
      UPDATE public.user_profiles
      SET email = v_fixture_rec.email,
          name = v_fixture_rec.name,
          role = v_fixture_rec.role,
          status = v_fixture_rec.status
      WHERE id = v_fixture_rec.id;
    ELSE
      INSERT INTO public.user_profiles (id, email, name, role, status)
      VALUES (v_fixture_rec.id, v_fixture_rec.email, v_fixture_rec.name, v_fixture_rec.role, v_fixture_rec.status);
    END IF;
  END LOOP;

  -- ── 11. User Permissions Setup for Selvarajesh ──
  -- Inspect existing permission state before inserting (scalar variable check)
  SELECT is_granted
  INTO v_selva_existing_grant
  FROM public.user_permissions
  WHERE user_id = v_selva_id AND permission = 'manage_supervisors_globally';

  IF v_selva_existing_grant IS NOT NULL THEN
    IF v_selva_existing_grant IS NOT TRUE THEN
      RAISE EXCEPTION 'SAFETY ABORT: Real Selvarajesh permission is currently revoked (is_granted = FALSE). Overwriting real permission state is prohibited.';
    END IF;
    RAISE NOTICE '[SETUP] Verified Selvarajesh permission is_granted = TRUE already present. Leaving untouched.';
  ELSE
    -- Pure INSERT (zero ON CONFLICT)
    INSERT INTO public.user_permissions (user_id, permission, is_granted)
    VALUES (v_selva_id, 'manage_supervisors_globally', TRUE);
  END IF;

  -- ── 12. Site Memberships Setup with Pure INSERT (Zero ON CONFLICT) ──
  -- 1. Active supervisor on active site 1 (is_active = TRUE)
  -- 2. Active supervisor on secondary site 2 (is_active = FALSE) -> tests inactive assignment exclusion
  -- 3. Inactive supervisor on active site 1 (is_active = TRUE) -> tests inactive supervisor exclusion
  -- 4. Other PM on active site 1 (is_active = TRUE) -> tests PM assignment exclusion
  -- 5. Admin on active site 1 (is_active = TRUE) -> tests Admin assignment exclusion
  INSERT INTO public.site_memberships (site_id, user_id, is_active)
  VALUES
    (v_site_1_id, v_sup_id, TRUE),
    (v_site_2_id, v_sup_id, FALSE),
    (v_site_1_id, v_inactive_sup_id, TRUE),
    (v_site_1_id, v_other_pm_id, TRUE),
    (v_site_1_id, v_admin_id, TRUE);

  RAISE NOTICE '[SETUP] All fixtures initialized cleanly and safely without ON CONFLICT mutations.';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- SECTION 2: Switch to 'authenticated' Role
-- ─────────────────────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- SECTION 3: Authenticated Assertions (Enforces Table Privileges & RLS)
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_selva_id         UUID := '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10';
  v_other_pm_id      UUID := 'a0000000-0000-0000-0000-000000000001';
  v_sup_id           UUID := 'a0000000-0000-0000-0000-000000000002';
  v_inactive_sup_id  UUID := 'a0000000-0000-0000-0000-000000000003';
  v_admin_id         UUID := 'a0000000-0000-0000-0000-000000000004';
  v_inactive_id      UUID := 'a0000000-0000-0000-0000-000000000005';
  v_site_1_id        UUID := 'b0000000-0000-0000-0000-000000000001';
  v_site_2_id        UUID := 'b0000000-0000-0000-0000-000000000002';
  v_count            INT;
BEGIN
  RAISE NOTICE '[TEST] Running assertions under authenticated role: %', CURRENT_USER;

  -- ── Check 1: Helper function authorization logic under authenticated ──
  -- Set both request.jwt.claim.sub and request.jwt.claims for cross-version auth.uid() compatibility
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  PERFORM set_config('request.jwt.claim.sub', v_selva_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_selva_id::TEXT, 'role', 'authenticated')::TEXT, true);
  IF public.can_manage_supervisors_globally() IS NOT TRUE THEN
    RAISE EXCEPTION 'CHECK 1a FAILED: Expected TRUE for active Selvarajesh holding permission.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 1a: Authorized Selvarajesh evaluated to TRUE under authenticated role';

  PERFORM set_config('request.jwt.claim.sub', v_other_pm_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_pm_id::TEXT, 'role', 'authenticated')::TEXT, true);
  IF public.can_manage_supervisors_globally() IS NOT FALSE THEN
    RAISE EXCEPTION 'CHECK 1b FAILED: Expected FALSE for ordinary PM.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 1b: Ordinary Project Manager evaluated to FALSE';

  PERFORM set_config('request.jwt.claim.sub', v_sup_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_sup_id::TEXT, 'role', 'authenticated')::TEXT, true);
  IF public.can_manage_supervisors_globally() IS NOT FALSE THEN
    RAISE EXCEPTION 'CHECK 1c FAILED: Expected FALSE for Supervisor.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 1c: Supervisor evaluated to FALSE';

  PERFORM set_config('request.jwt.claim.sub', v_admin_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id::TEXT, 'role', 'authenticated')::TEXT, true);
  IF public.can_manage_supervisors_globally() IS NOT TRUE THEN
    RAISE EXCEPTION 'CHECK 1d FAILED: Expected TRUE for active Administrator.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 1d: Administrator evaluated to TRUE';

  PERFORM set_config('request.jwt.claim.sub', v_inactive_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_inactive_id::TEXT, 'role', 'authenticated')::TEXT, true);
  IF public.can_manage_supervisors_globally() IS NOT FALSE THEN
    RAISE EXCEPTION 'CHECK 1e FAILED: Expected FALSE for inactive user.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 1e: Inactive user evaluated to FALSE';

  -- ── Check 2: Profile Visibility RLS under Selvarajesh & Ordinary PM Sessions ──
  PERFORM set_config('request.jwt.claim.sub', v_selva_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_selva_id::TEXT, 'role', 'authenticated')::TEXT, true);

  -- 2a. Can see active supervisor
  SELECT COUNT(*) INTO v_count FROM public.user_profiles WHERE id = v_sup_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'CHECK 2a FAILED: Active supervisor profile was not visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 2a: Active supervisor profile is visible to Selvarajesh';

  -- 2b. Cannot see other PM
  SELECT COUNT(*) INTO v_count FROM public.user_profiles WHERE id = v_other_pm_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 2b FAILED: Leak! Other Project Manager profile is visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 2b: Other Project Manager profile is completely hidden';

  -- 2c. Cannot see Administrator
  SELECT COUNT(*) INTO v_count FROM public.user_profiles WHERE id = v_admin_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 2c FAILED: Leak! Administrator profile is visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 2c: Administrator profile is completely hidden';

  -- 2d. Inactive supervisor is invisible
  SELECT COUNT(*) INTO v_count FROM public.user_profiles WHERE id = v_inactive_sup_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 2d FAILED: Leak! Inactive supervisor profile is visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 2d: Inactive supervisor profile is completely hidden';

  -- 2e. Ordinary PM cannot see supervisor via global supervisor policy
  PERFORM set_config('request.jwt.claim.sub', v_other_pm_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_pm_id::TEXT, 'role', 'authenticated')::TEXT, true);
  SELECT COUNT(*) INTO v_count FROM public.user_profiles WHERE id = v_sup_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 2e FAILED: Leak! Ordinary Project Manager can view unrelated supervisor profile (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 2e: Ordinary Project Manager cannot view unrelated supervisor profile';

  -- Switch back to Selvarajesh session for Check 3
  PERFORM set_config('request.jwt.claim.sub', v_selva_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_selva_id::TEXT, 'role', 'authenticated')::TEXT, true);

  -- ── Check 3: Site Memberships Visibility RLS under Selvarajesh Session ──

  -- 3a. Can see active supervisor assignment on site 1
  SELECT COUNT(*) INTO v_count FROM public.site_memberships WHERE user_id = v_sup_id AND site_id = v_site_1_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'CHECK 3a FAILED: Active supervisor site membership was not visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 3a: Active supervisor site membership is visible';

  -- 3b. Inactive assignment on site 2 is invisible
  SELECT COUNT(*) INTO v_count FROM public.site_memberships WHERE user_id = v_sup_id AND site_id = v_site_2_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 3b FAILED: Leak! Inactive site membership is visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 3b: Inactive site membership is completely hidden';

  -- 3c. Inactive supervisor assignment is invisible (even if is_active = true)
  SELECT COUNT(*) INTO v_count FROM public.site_memberships WHERE user_id = v_inactive_sup_id AND site_id = v_site_1_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 3c FAILED: Leak! Inactive supervisor assignment is visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 3c: Inactive supervisor assignment is completely hidden';

  -- 3d. PM membership is invisible
  SELECT COUNT(*) INTO v_count FROM public.site_memberships WHERE user_id = v_other_pm_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 3d FAILED: Leak! Other Project Manager site membership is visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 3d: Other Project Manager site membership is completely hidden';

  -- 3e. Admin membership is invisible
  SELECT COUNT(*) INTO v_count FROM public.site_memberships WHERE user_id = v_admin_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 3e FAILED: Leak! Administrator site membership is visible (count = %).', v_count;
  END IF;
  RAISE NOTICE '[PASS] CHECK 3e: Administrator site membership is completely hidden';

  -- ── Check 4: Base Table Privilege Verification & Denial on public.user_permissions ──
  -- Explicit table-level privilege assertion via has_table_privilege()
  IF NOT has_table_privilege('authenticated', 'public.user_permissions', 'SELECT') THEN
    RAISE EXCEPTION 'CHECK 4pre FAILED: authenticated lacks SELECT privilege on public.user_permissions.';
  END IF;
  IF has_table_privilege('authenticated', 'public.user_permissions', 'INSERT')
     OR has_table_privilege('authenticated', 'public.user_permissions', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.user_permissions', 'DELETE')
     OR has_table_privilege('authenticated', 'public.user_permissions', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.user_permissions', 'REFERENCES')
     OR has_table_privilege('authenticated', 'public.user_permissions', 'TRIGGER') THEN
    RAISE EXCEPTION 'CHECK 4pre FAILED: authenticated holds disallowed write/DDL privilege on public.user_permissions!';
  END IF;
  IF has_table_privilege('anon', 'public.user_permissions', 'SELECT')
     OR has_table_privilege('anon', 'public.user_permissions', 'INSERT')
     OR has_table_privilege('anon', 'public.user_permissions', 'UPDATE')
     OR has_table_privilege('anon', 'public.user_permissions', 'DELETE') THEN
    RAISE EXCEPTION 'CHECK 4pre FAILED: anon holds unexpected privilege on public.user_permissions!';
  END IF;
  RAISE NOTICE '[PASS] CHECK 4pre: Base table grants verified via has_table_privilege() (authenticated=SELECT only; anon=NONE)';

  -- Authenticated role has strictly SELECT grant. INSERT, UPDATE, and DELETE must fail with 42501.
  BEGIN
    INSERT INTO public.user_permissions (user_id, permission, is_granted)
    VALUES (v_selva_id, 'unauthorized_permission', TRUE);
    RAISE EXCEPTION 'CHECK 4a FAILED: Authenticated user was able to INSERT into user_permissions!';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE '[PASS] CHECK 4a: Authenticated INSERT to user_permissions denied (42501 insufficient_privilege)';
  END;

  BEGIN
    UPDATE public.user_permissions
    SET is_granted = TRUE
    WHERE user_id = v_selva_id;
    RAISE EXCEPTION 'CHECK 4b FAILED: Authenticated user was able to UPDATE user_permissions!';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE '[PASS] CHECK 4b: Authenticated UPDATE to user_permissions denied (42501 insufficient_privilege)';
  END;

  BEGIN
    DELETE FROM public.user_permissions WHERE user_id = v_selva_id;
    RAISE EXCEPTION 'CHECK 4c FAILED: Authenticated user was able to DELETE from user_permissions!';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE '[PASS] CHECK 4c: Authenticated DELETE from user_permissions denied (42501 insufficient_privilege)';
  END;

  -- ── Check 5: Existing Site Policies Compatibility ──
  SELECT COUNT(*) INTO v_count FROM public.sites WHERE status = 'Active';
  IF v_count < 1 THEN
    RAISE EXCEPTION 'CHECK 5 FAILED: Active sites could not be queried.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 5: Existing site policies allow active site discovery';

  -- ── Check 5b: Restricted Supervisor Manager CANNOT create or edit sites ──
  PERFORM set_config('request.jwt.claim.sub', v_selva_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_selva_id::TEXT, 'role', 'authenticated')::TEXT, true);

  BEGIN
    INSERT INTO public.sites (id, name, status, location)
    VALUES ('b0000000-0000-0000-0000-000000000099'::UUID, '__selva_forbidden_site__', 'Active', 'Blocked');
    RAISE EXCEPTION 'CHECK 5b-1 FAILED: Restricted supervisor manager was able to INSERT into public.sites!';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE '[PASS] CHECK 5b-1: Restricted supervisor manager INSERT into public.sites denied (42501 insufficient_privilege)';
  END;

  DECLARE
    v_updated_rows INT := 0;
  BEGIN
    UPDATE public.sites
    SET location = '__tampered_location__'
    WHERE id = v_site_1_id;
    GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
    IF v_updated_rows > 0 THEN
      RAISE EXCEPTION 'CHECK 5b-2 FAILED: Restricted supervisor manager updated % row(s) in public.sites!', v_updated_rows;
    END IF;
    RAISE NOTICE '[PASS] CHECK 5b-2: Restricted supervisor manager UPDATE on public.sites blocked (0 rows affected)';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE '[PASS] CHECK 5b-2: Restricted supervisor manager UPDATE on public.sites denied (42501 insufficient_privilege)';
  END;

  -- ── Check 5c: Ordinary Active Project Manager Retains Site Create & Edit Access ──
  PERFORM set_config('request.jwt.claim.sub', v_other_pm_id::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_pm_id::TEXT, 'role', 'authenticated')::TEXT, true);

  DECLARE
    v_pm_test_site_id UUID := 'b0000000-0000-0000-0000-000000000098';
    v_pm_updated_rows INT := 0;
  BEGIN
    IF EXISTS (SELECT 1 FROM public.sites WHERE id = v_pm_test_site_id OR name = '__test_pm_created_site_098__') THEN
      RAISE EXCEPTION 'CHECK 5c PRECONDITION ABORTED: Temporary test site ID or name already exists in public.sites.';
    END IF;

    INSERT INTO public.sites (id, name, status, location)
    VALUES (v_pm_test_site_id, '__test_pm_created_site_098__', 'Active', 'Coimbatore');

    UPDATE public.sites
    SET location = 'Coimbatore Updated'
    WHERE id = v_pm_test_site_id;
    GET DIAGNOSTICS v_pm_updated_rows = ROW_COUNT;
    IF v_pm_updated_rows <> 1 THEN
      RAISE EXCEPTION 'CHECK 5c FAILED: Ordinary active Project Manager updated % rows (expected 1).', v_pm_updated_rows;
    END IF;
    RAISE NOTICE '[PASS] CHECK 5c: Ordinary active Project Manager retains INSERT and UPDATE on public.sites';
  END;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- SECTION 4: Switch Back to Privileged Role
-- ─────────────────────────────────────────────────────────────────────────────
RESET ROLE;

-- ─────────────────────────────────────────────────────────────────────────────
-- SECTION 5: Revocation & Migration Seed Idempotency Test (Privileged Setup)
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_selva_id   UUID := '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10';
  v_is_granted BOOLEAN;
BEGIN
  RAISE NOTICE '[TEST] Testing permission revocation and migration seed idempotency...';

  -- 1. Administrator revokes permission
  UPDATE public.user_permissions
  SET is_granted = FALSE, updated_at = NOW()
  WHERE user_id = v_selva_id AND permission = 'manage_supervisors_globally';

  -- Verify is_granted is now FALSE
  SELECT is_granted INTO v_is_granted
  FROM public.user_permissions
  WHERE user_id = v_selva_id AND permission = 'manage_supervisors_globally';

  IF v_is_granted IS NOT FALSE THEN
    RAISE EXCEPTION 'CHECK 6 SETUP FAILED: Permission could not be set to FALSE.';
  END IF;

  -- 2. Execute the exact migration seed statement
  -- Must NOT overwrite an existing FALSE value with TRUE
  INSERT INTO public.user_permissions (
    user_id,
    permission,
    is_granted
  )
  VALUES (
    v_selva_id,
    'manage_supervisors_globally',
    TRUE
  )
  ON CONFLICT (user_id, permission)
  DO NOTHING;

  -- 3. Assert is_granted remains FALSE (migration re-run idempotency)
  SELECT is_granted INTO v_is_granted
  FROM public.user_permissions
  WHERE user_id = v_selva_id AND permission = 'manage_supervisors_globally';

  IF v_is_granted IS NOT FALSE THEN
    RAISE EXCEPTION 'CHECK 6 FAILED: Migration re-run overwrote revoked permission! is_granted is TRUE instead of FALSE.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 6: Migration seed idempotency verified: revoked permission (is_granted = FALSE) preserved on re-run';
END $$;

-- Switch to authenticated role to verify that revocation immediately removes access
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_selva_id UUID := '4dd95aa4-5795-4e1a-9295-c8ab61f7fd10';
  v_sup_id   UUID := 'a0000000-0000-0000-0000-000000000002';
  v_count    INT;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_selva_id::TEXT, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_selva_id::TEXT, 'role', 'authenticated')::TEXT, true);

  -- Helper function returns FALSE
  IF public.can_manage_supervisors_globally() IS NOT FALSE THEN
    RAISE EXCEPTION 'CHECK 7a FAILED: Expected FALSE from can_manage_supervisors_globally() after revocation.';
  END IF;
  RAISE NOTICE '[PASS] CHECK 7a: Helper function returns FALSE immediately upon permission revocation';

  -- Supervisor profile is no longer visible
  SELECT COUNT(*) INTO v_count FROM public.user_profiles WHERE id = v_sup_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 7b FAILED: Supervisor profile remained visible after permission revocation!';
  END IF;
  RAISE NOTICE '[PASS] CHECK 7b: Supervisor profile is immediately hidden after permission revocation';

  -- Supervisor membership is no longer visible
  SELECT COUNT(*) INTO v_count FROM public.site_memberships WHERE user_id = v_sup_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'CHECK 7c FAILED: Supervisor membership remained visible after permission revocation!';
  END IF;
  RAISE NOTICE '[PASS] CHECK 7c: Supervisor membership is immediately hidden after permission revocation';

  RAISE NOTICE '================================================================================';
  RAISE NOTICE 'ALL INTEGRATION & RLS ASSERTIONS PASSED UNDER AUTHENTICATED ROLE.';
  RAISE NOTICE '================================================================================';
END $$;

RESET ROLE;

-- ─────────────────────────────────────────────────────────────────────────────
-- SECTION 6: Rollback All Test Data
-- ─────────────────────────────────────────────────────────────────────────────
ROLLBACK;
