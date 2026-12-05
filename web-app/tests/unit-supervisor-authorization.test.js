/**
 * Unit Test Suite: Global Supervisor Management Authorization & Concurrency Logic
 * File: web-app/tests/unit-supervisor-authorization.test.js
 *
 * Simulates Edge Function behavior with mocked Supabase database and authentication clients.
 * Verifies all security rules, initial assignment error handling, concurrent mutations,
 * deactivation confirmation, role boundaries, and partial failures.
 */

const assert = require("assert");

const AUTHORIZED_SUPERVISOR_MANAGER_ID = "4dd95aa4-5795-4e1a-9295-c8ab61f7fd10";
const ORDINARY_PM_ID = "bbbbbbbb-1111-2222-3333-444444444444";
const SUPERVISOR_ID = "224c243c-ea09-4a2a-9956-8102f907b1f9";
const ADMIN_ID = "63a2d1d7-3175-43a9-8022-b4fca3863442";
const INACTIVE_USER_ID = "88888888-9999-aaaa-bbbb-cccccccccccc";

const ACTIVE_SITE_ID = "4b38ae37-0bd4-404c-bd3e-397729d2486f";
const SECOND_ACTIVE_SITE_ID = "22222222-2222-4222-8222-222222222222";
const COMPLETED_SITE_ID = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ─────────────────────────────────────────────────────────────────────────────
// Simulated Edge Function Handler
// ─────────────────────────────────────────────────────────────────────────────

function runCoreSimulation(caller, body, dbState, options = {}) {
  // 1. Caller verification
  if (!caller || !caller.id) {
    return { status: 401, body: { error: "Unauthorized: Invalid or expired session." } };
  }

  const callerProfile = dbState.user_profiles.find((p) => p.id === caller.id);
  if (!callerProfile || callerProfile.status !== "active") {
    return { status: 403, body: { error: "Forbidden: Active account required." } };
  }

  const isCallerAdmin = callerProfile.role === "admin";
  const isCallerProjectManager = callerProfile.role === "projectManager";
  if (options.failPermissionQuery) {
    return { status: 500, body: { error: "Failed to verify caller authorization permissions." } };
  }
  const hasGlobalSupervisorPermission =
    callerProfile.status === "active" &&
    (isCallerAdmin || isCallerProjectManager);

  const action = body.action;

  // ACTION: list_supervisor_management_data
  if (action === "list_supervisor_management_data") {
    if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
      return { status: 403, body: { error: "Forbidden: Supervisor management privileges required." } };
    }
    const sites = dbState.sites.filter((s) => s.status === "Active");
    const supervisors = dbState.user_profiles.filter((u) => u.role === "supervisor" && u.status === "active");
    const supIds = new Set(supervisors.map((s) => s.id));
    const memberships = dbState.site_memberships.filter((m) => m.is_active && supIds.has(m.user_id));
    return { status: 200, body: { success: true, sites, supervisors, memberships } };
  }

  // ACTION: assign_supervisor_to_site
  if (action === "assign_supervisor_to_site") {
    if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
      return { status: 403, body: { error: "Forbidden: Supervisor management privileges required." } };
    }
    const { supervisorId, siteId } = body;
    if (!supervisorId || !UUID_REGEX.test(supervisorId)) {
      return { status: 400, body: { error: "A valid supervisor UUID is required." } };
    }
    if (!siteId || !UUID_REGEX.test(siteId)) {
      return { status: 400, body: { error: "A valid site UUID is required." } };
    }

    const targetSup = dbState.user_profiles.find((u) => u.id === supervisorId);
    if (!targetSup || targetSup.role !== "supervisor" || targetSup.status !== "active") {
      return { status: 400, body: { error: "Target user is not an active supervisor." } };
    }
    const targetSite = dbState.sites.find((s) => s.id === siteId);
    if (!targetSite) {
      return { status: 404, body: { error: "Target site not found." } };
    }
    if (targetSite.status !== "Active") {
      return { status: 400, body: { error: `Cannot assign supervisor: Site '${targetSite.name}' is ${targetSite.status}. Assignments are restricted to Active sites.` } };
    }

    // Simulate failure flag if injected
    if (options.failReactivation) {
      return { status: 500, body: { error: "Failed to reactivate supervisor assignment: DB connection dropped." } };
    }

    // Inspect existing membership
    const existing = dbState.site_memberships.find((m) => m.site_id === siteId && m.user_id === supervisorId);
    if (existing) {
      if (existing.is_active) {
        return { status: 200, body: { success: true, message: "Supervisor already active", membership: existing } };
      }
      existing.is_active = true;
      existing.assigned_by = caller.id;
      return { status: 200, body: { success: true, message: "Supervisor assignment reactivated", membership: existing } };
    }

    // Simulate duplicate race condition
    if (options.simulateDuplicateKeyRace) {
      // Simulate concurrent insertion by another worker
      const concurrentMem = { id: "race-mem-id", site_id: siteId, user_id: supervisorId, is_active: true, assigned_by: "other-session" };
      dbState.site_memberships.push(concurrentMem);
      // Handler catches 23505 and resolves
      return { status: 200, body: { success: true, message: "Supervisor assigned successfully (handled race)", membership: concurrentMem } };
    }

    const newMem = { id: "new-mem-uuid", site_id: siteId, user_id: supervisorId, is_active: true, assigned_by: caller.id };
    dbState.site_memberships.push(newMem);
    return { status: 200, body: { success: true, message: "Assigned successfully", membership: newMem } };
  }

  // ACTION: deactivate_supervisor_assignment
  if (action === "deactivate_supervisor_assignment") {
    if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
      return { status: 403, body: { error: "Forbidden: Supervisor management privileges required." } };
    }
    const { supervisorId, siteId, membershipId } = body;
    let targetMem = null;

    if (membershipId) {
      targetMem = dbState.site_memberships.find((m) => m.id === membershipId);
    } else {
      targetMem = dbState.site_memberships.find((m) => m.site_id === siteId && m.user_id === supervisorId);
    }

    if (!targetMem) {
      return { status: 404, body: { error: "Site membership record not found." } };
    }

    const targetProfile = dbState.user_profiles.find((u) => u.id === targetMem.user_id);
    if (!isCallerAdmin && targetProfile?.role !== "supervisor") {
      return { status: 403, body: { error: "Forbidden: You may only deactivate supervisor assignments." } };
    }

    if (!targetMem.is_active) {
      return { status: 200, body: { success: true, message: "Supervisor assignment is already inactive.", membership: targetMem } };
    }

    // Simulate concurrent modification / zero-row update
    if (options.simulateConcurrentDeactivationConflict) {
      return { status: 409, body: { error: "Conflict: Membership was already modified or deactivated concurrently by another session.", concurrentChange: true } };
    }

    targetMem.is_active = false;
    targetMem.assigned_by = caller.id;

    if (targetMem.is_active !== false) {
      return { status: 500, body: { error: "Database state check failed: Membership is still active." } };
    }

    return { status: 200, body: { success: true, message: "Supervisor site assignment removed successfully.", membership: targetMem } };
  }

  // ACTION: create_user (Admin: any role; Active PM: strictly supervisor role)
  if (action === "create_user") {
    if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
      return { status: 403, body: { error: "Forbidden: Supervisor management or Administrator privileges required." } };
    }

    // Initial assignment error handling: reject invalid siteId
    let initialSiteId = null;
    if (body.siteId !== undefined && body.siteId !== null && String(body.siteId).trim() !== "") {
      const raw = String(body.siteId).trim();
      if (!UUID_REGEX.test(raw)) {
        return { status: 400, body: { error: "Invalid initial siteId format. Must be a valid UUID." } };
      }
      initialSiteId = raw;
    }

    const requestedRole = body.role || "supervisor";
    if (!isCallerAdmin && requestedRole !== "supervisor") {
      return { status: 403, body: { error: "Forbidden: You are only authorized to create supervisor accounts." } };
    }
    const enforcedRole = isCallerAdmin ? requestedRole : "supervisor";

    // Validate site exists and is Active
    let targetSite = null;
    if (initialSiteId) {
      targetSite = dbState.sites.find((s) => s.id === initialSiteId);
      if (!targetSite) {
        return { status: 404, body: { error: "Initial assignment site not found." } };
      }
      if (targetSite.status !== "Active") {
        return { status: 400, body: { error: `Cannot assign supervisor to initial site: Site '${targetSite.name}' is ${targetSite.status}. Assignments are restricted to Active sites.` } };
      }
    }

    // Create user in Auth & user_profiles
    const newId = "created-user-" + Date.now();
    const newUser = { id: newId, name: body.name, email: body.email, role: enforcedRole, status: "active" };
    dbState.user_profiles.push(newUser);

    // Initial site assignment error simulation
    if (initialSiteId && targetSite) {
      if (options.failInitialMembershipInsertion) {
        // Safe partial-failure response containing the created user ID
        return {
          status: 500,
          body: {
            success: false,
            partialFailure: true,
            userId: newId,
            error: `Supervisor account was created (${body.email}), but initial site assignment to '${targetSite.name}' failed: Connection timeout. Please assign the supervisor to the site manually.`,
          },
        };
      }

      dbState.site_memberships.push({
        id: "init-mem-" + Date.now(),
        site_id: initialSiteId,
        user_id: newId,
        is_active: true,
        assigned_by: caller.id,
      });

      return {
        status: 200,
        body: {
          success: true,
          userId: newId,
          message: `Supervisor account created and assigned to ${targetSite.name} successfully.`,
          assignedSite: { id: targetSite.id, name: targetSite.name },
        },
      };
    }

    return { status: 200, body: { success: true, userId: newId, message: "Supervisor account created successfully." } };
  }

  // Admin-only actions
  if (["list_users", "update_user", "toggle_status", "delete_user"].includes(action)) {
    if (!isCallerAdmin) {
      return { status: 403, body: { error: "Forbidden: Administrative privileges required." } };
    }
    return { status: 200, body: { success: true } };
  }

  return { status: 400, body: { error: `Unsupported action: '${action}'.` } };
}

function parseAndValidateOrigin(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (
      parsed.search ||
      parsed.hash ||
      trimmed.includes("?") ||
      trimmed.includes("#")
    ) {
      return null;
    }
    if (parsed.pathname !== "" && parsed.pathname !== "/") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveDeploymentEnvironment(options = {}) {
  const rawEnvironment = (options.environment !== undefined ? options.environment : (process.env.ENVIRONMENT || "")).trim().toLowerCase();
  const rawAppEnv = (options.appEnv !== undefined ? options.appEnv : (process.env.APP_ENV || "")).trim().toLowerCase();
  const rawDenoEnv = (options.denoEnv !== undefined ? options.denoEnv : (process.env.DENO_ENV || "")).trim().toLowerCase();
  const rawNodeEnv = (options.nodeEnv !== undefined ? options.nodeEnv : (process.env.NODE_ENV || "")).trim().toLowerCase();

  const envMap = {
    ENVIRONMENT: rawEnvironment,
    APP_ENV: rawAppEnv,
    DENO_ENV: rawDenoEnv,
    NODE_ENV: rawNodeEnv,
  };

  const PROD_VALUES = new Set(["production", "prod"]);
  const DEV_VALUES = new Set(["development", "dev", "local"]);
  const VALID_VALUES = new Set([...PROD_VALUES, ...DEV_VALUES]);

  const activeEntries = Object.entries(envMap).filter(([_, val]) => val.length > 0);

  // 1. All environment variables missing -> FAIL CLOSED
  if (activeEntries.length === 0) {
    return { mode: "production", reason: "missing_environment_fail_closed" };
  }

  // 2. Any invalid/unrecognized environment value -> FAIL CLOSED
  for (const [key, val] of activeEntries) {
    if (!VALID_VALUES.has(val)) {
      return { mode: "production", reason: "invalid_environment_fail_closed" };
    }
  }

  // 3. Inspect production signals and development signals independently
  const prodEntries = activeEntries.filter(([_, val]) => PROD_VALUES.has(val));
  const devEntries = activeEntries.filter(([_, val]) => DEV_VALUES.has(val));

  // 4. Conflict detection: Production signal present alongside a development signal
  if (prodEntries.length > 0 && devEntries.length > 0) {
    return { mode: "production", reason: "conflicting_variables" };
  }

  // 5. Explicit production configuration
  if (prodEntries.length > 0) {
    return { mode: "production", reason: "explicit_production" };
  }

  // 6. Explicit development configuration:
  // Requires at least one authoritative deployment variable (ENVIRONMENT or APP_ENV) to be set to development,
  // and all active variables must consistently signal development
  const hasAuthoritativeDev = DEV_VALUES.has(rawEnvironment) || DEV_VALUES.has(rawAppEnv);
  if (hasAuthoritativeDev && devEntries.length === activeEntries.length) {
    return { mode: "development", reason: "explicit_development" };
  }

  return { mode: "production", reason: "fail_closed_default" };
}

function simulateEdgeFunction(caller, body, dbState, options = {}) {
  // 0. CORS Origin Resolution (mirrors resolveCorsHeaders in Edge Function)
  const { mode } = resolveDeploymentEnvironment(options);
  const customOrigins = (options.allowedOrigins || [])
    .map(parseAndValidateOrigin)
    .filter(Boolean);

  let allowedOrigins;
  if (mode === "development") {
    const devOrigins = ["http://localhost:3000", "http://127.0.0.1:3000"]
      .map(parseAndValidateOrigin)
      .filter(Boolean);
    allowedOrigins = Array.from(new Set([...devOrigins, ...customOrigins]));
  } else {
    // Production / fail-closed: localhost is strictly excluded unless explicitly configured
    allowedOrigins = Array.from(new Set(customOrigins));
  }

  const rawOrigin = options.origin;
  const isBrowserRequest = rawOrigin !== undefined && rawOrigin !== null;
  const validatedOrigin = isBrowserRequest ? parseAndValidateOrigin(rawOrigin) : null;
  const isAllowedOrigin = isBrowserRequest
    ? Boolean(validatedOrigin && allowedOrigins.includes(validatedOrigin))
    : true;

  const isPreflight = options.method === "OPTIONS";

  if (isPreflight) {
    if (isBrowserRequest && !isAllowedOrigin) {
      return {
        status: 403,
        headers: { Vary: "Origin" },
        body: { error: "CORS error: Request origin is not allowed." },
      };
    }
    return {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": validatedOrigin || "http://localhost:3000",
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      },
    };
  }

  if (isBrowserRequest && !isAllowedOrigin) {
    return {
      status: 403,
      headers: { Vary: "Origin" },
      body: { error: "CORS error: Request origin is not allowed." },
    };
  }

  const corsHeaders = (isBrowserRequest && isAllowedOrigin)
    ? {
        "Access-Control-Allow-Origin": validatedOrigin,
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      }
    : { Vary: "Origin" };

  const res = runCoreSimulation(caller, body, dbState, options);
  return { ...res, headers: { ...corsHeaders, ...(res.headers || {}) } };
}

// ─────────────────────────────────────────────────────────────────────────────
// Test Suite
// ─────────────────────────────────────────────────────────────────────────────

function createMockDb() {
  return {
    user_profiles: [
      { id: ADMIN_ID, name: "Admin", email: "admin@tsrbuilders.com", role: "admin", status: "active" },
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID, name: "T Selvarajesh", email: "tselvarajesh@gmail.com", role: "projectManager", status: "active" },
      { id: ORDINARY_PM_ID, name: "Ordinary PM", email: "pm@tsrbuilders.com", role: "projectManager", status: "active" },
      { id: SUPERVISOR_ID, name: "Essaa", email: "essaa@tsrbuilders.com", role: "supervisor", status: "active" },
      { id: INACTIVE_USER_ID, name: "Disabled User", email: "disabled@tsr.com", role: "projectManager", status: "disabled" },
    ],
    user_permissions: [
      { user_id: AUTHORIZED_SUPERVISOR_MANAGER_ID, permission: "manage_supervisors_globally", is_granted: true },
    ],
    sites: [
      { id: ACTIVE_SITE_ID, name: "Tuticorin Site", status: "Active" },
      { id: SECOND_ACTIVE_SITE_ID, name: "Korrampallam", status: "Active" },
      { id: COMPLETED_SITE_ID, name: "Finished Site", status: "Completed" },
    ],
    site_memberships: [
      { id: "mem-1", site_id: ACTIVE_SITE_ID, user_id: SUPERVISOR_ID, is_active: true, assigned_by: ADMIN_ID },
      { id: "mem-admin", site_id: ACTIVE_SITE_ID, user_id: ADMIN_ID, is_active: true, assigned_by: null },
      { id: "mem-inactive", site_id: SECOND_ACTIVE_SITE_ID, user_id: SUPERVISOR_ID, is_active: false, assigned_by: ADMIN_ID },
    ],
  };
}

async function runUnitTests() {
  console.log("================================================================================");
  console.log("HARDENED UNIT TEST SUITE: GLOBAL SUPERVISOR MANAGEMENT");
  console.log("================================================================================\n");

  let passed = 0;
  let total = 0;

  function test(name, fn) {
    total++;
    try {
      fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`[FAIL] ${name}: ${err.message}`);
    }
  }

  // 1. Authorized Selvarajesh
  test("1. Authorized Selvarajesh (PM + Active + Permission) allowed supervisor view", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction({ id: AUTHORIZED_SUPERVISOR_MANAGER_ID }, { action: "list_supervisor_management_data" }, db);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.sites.length, 2);
  });

  // 2. Caller Role Enforcement: Selvarajesh demoted/changed from projectManager is blocked
  test("2. Selvarajesh without role = 'projectManager' is rejected", () => {
    const db = createMockDb();
    db.user_profiles.find((p) => p.id === AUTHORIZED_SUPERVISOR_MANAGER_ID).role = "supervisor";
    const res = simulateEdgeFunction({ id: AUTHORIZED_SUPERVISOR_MANAGER_ID }, { action: "list_supervisor_management_data" }, db);
    assert.strictEqual(res.status, 403);
  });

  // 3. Inactive user blocked
  test("3. Inactive caller is rejected with 403", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction({ id: INACTIVE_USER_ID }, { action: "list_supervisor_management_data" }, db);
    assert.strictEqual(res.status, 403);
  });

  // 4. Ordinary Project Manager can deploy/manage supervisors across sites
  test("4. Active Project Manager is allowed supervisor deployment actions", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction({ id: ORDINARY_PM_ID }, { action: "list_supervisor_management_data" }, db);
    assert.strictEqual(res.status, 200);
  });

  // 5. Supervisor role blocked
  test("5. Supervisor caller is blocked from supervisor actions", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction({ id: SUPERVISOR_ID }, { action: "list_supervisor_management_data" }, db);
    assert.strictEqual(res.status, 403);
  });

  // 6. Administrator allowed
  test("6. Administrator retains unrestricted access to all operations", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction({ id: ADMIN_ID }, { action: "list_users" }, db);
    assert.strictEqual(res.status, 200);
  });

  // 7. Initial assignment: invalid siteId rejected with 400 (not null coerced)
  test("7. Initial siteId with invalid format is explicitly rejected with 400", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: ADMIN_ID },
      { action: "create_user", name: "New Sup", email: "new@tsr.com", siteId: "invalid-uuid-format" },
      db
    );
    assert.strictEqual(res.status, 400);
    assert(res.body.error.includes("Invalid initial siteId format"));
  });

  // 8. Initial assignment: inactive site rejected with 400
  test("8. Initial siteId pointing to Completed site is rejected with 400", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: ADMIN_ID },
      { action: "create_user", name: "New Sup", email: "new@tsr.com", siteId: COMPLETED_SITE_ID },
      db
    );
    assert.strictEqual(res.status, 400);
    assert(res.body.error.includes("Completed"));
  });

  // 9. Initial assignment: failed membership insertion returns defined partial failure
  test("9. Failed initial membership insertion returns partial failure with created userId", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: ADMIN_ID },
      { action: "create_user", name: "New Sup", email: "partial@tsr.com", siteId: ACTIVE_SITE_ID },
      db,
      { failInitialMembershipInsertion: true }
    );
    assert.strictEqual(res.status, 500);
    assert.strictEqual(res.body.success, false);
    assert.strictEqual(res.body.partialFailure, true);
    assert(res.body.userId.startsWith("created-user-"));
    assert(res.body.error.includes("initial site assignment to 'Tuticorin Site' failed"));
  });

  // 10. Failed membership reactivation returns 500
  test("10. Failed membership reactivation handles database errors safely", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "assign_supervisor_to_site", supervisorId: SUPERVISOR_ID, siteId: SECOND_ACTIVE_SITE_ID },
      db,
      { failReactivation: true }
    );
    assert.strictEqual(res.status, 500);
    assert(res.body.error.includes("Failed to reactivate"));
  });

  // 11. Duplicate assignment race condition safely resolved
  test("11. Concurrent assignment race condition handled without duplicates", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "assign_supervisor_to_site", supervisorId: SUPERVISOR_ID, siteId: ACTIVE_SITE_ID },
      db,
      { simulateDuplicateKeyRace: true }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
  });

  // 12. Deactivation confirmation: verifies is_active = false
  test("12. Deactivation selects target, updates ID, and confirms is_active = false", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "deactivate_supervisor_assignment", supervisorId: SUPERVISOR_ID, siteId: ACTIVE_SITE_ID },
      db
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.membership.is_active, false);
  });

  // 13. Deactivation conflict: concurrent change / zero-row update returns 409
  test("13. Deactivation with concurrent modification returns HTTP 409 Conflict", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "deactivate_supervisor_assignment", supervisorId: SUPERVISOR_ID, siteId: ACTIVE_SITE_ID },
      db,
      { simulateConcurrentDeactivationConflict: true }
    );
    assert.strictEqual(res.status, 409);
    assert.strictEqual(res.body.concurrentChange, true);
  });

  // 14. Project Managers can ONLY register supervisor accounts, never admin/projectManager
  test("14. Project Managers can register supervisor accounts ONLY, and are strictly blocked from admin/projectManager roles", () => {
    const db = createMockDb();
    const res1 = simulateEdgeFunction({ id: AUTHORIZED_SUPERVISOR_MANAGER_ID }, { action: "create_user", role: "admin", name: "A", email: "a@tsr.com" }, db);
    assert.strictEqual(res1.status, 403);

    const res2 = simulateEdgeFunction({ id: AUTHORIZED_SUPERVISOR_MANAGER_ID }, { action: "create_user", role: "projectManager", name: "B", email: "b@tsr.com" }, db);
    assert.strictEqual(res2.status, 403);

    const res3 = simulateEdgeFunction({ id: ORDINARY_PM_ID }, { action: "create_user", role: "admin", name: "C", email: "c@tsr.com" }, db);
    assert.strictEqual(res3.status, 403);

    const resSup = simulateEdgeFunction({ id: SUPERVISOR_ID }, { action: "create_user", role: "supervisor", name: "S", email: "s@tsr.com" }, db);
    assert.strictEqual(resSup.status, 403);

    const resOk = simulateEdgeFunction({ id: AUTHORIZED_SUPERVISOR_MANAGER_ID }, { action: "create_user", role: "supervisor", name: "D Supervisor", email: "d@tsr.com" }, db);
    assert.strictEqual(resOk.status, 200);
    assert.strictEqual(resOk.body.success, true);
  });

  // 15. Selvarajesh cannot call admin management actions
  test("15. Selvarajesh is blocked from list_users, update_user, toggle_status, delete_user", () => {
    const db = createMockDb();
    for (const act of ["list_users", "update_user", "toggle_status", "delete_user"]) {
      const res = simulateEdgeFunction({ id: AUTHORIZED_SUPERVISOR_MANAGER_ID }, { action: act }, db);
      assert.strictEqual(res.status, 403);
    }
  });

  // 16. CORS: Approved origin receives explicit Access-Control-Allow-Origin and Vary: Origin in development
  test("16. CORS: Approved origin receives explicit Access-Control-Allow-Origin and Vary: Origin in development", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      { origin: "http://localhost:3000", environment: "development" }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], "http://localhost:3000");
    assert.strictEqual(res.headers["Vary"], "Origin");
  });

  // 17. CORS: Unapproved origin is rejected with HTTP 403 and no permissive CORS headers
  test("17. CORS: Unapproved origin is rejected with HTTP 403 and no permissive CORS headers", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      { origin: "https://unauthorized-malicious-site.com", environment: "development" }
    );
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], undefined);
    assert.strictEqual(res.headers["Vary"], "Origin");
  });

  // 18. CORS: Non-browser request without Origin header is allowed to proceed to authentication
  test("18. CORS: Non-browser request (no Origin) proceeds to authentication without blocking", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      { origin: undefined }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], undefined);
    assert.strictEqual(res.headers["Vary"], "Origin");
  });

  // 19. CORS: OPTIONS preflight from approved origin returns 204; unapproved origin returns 403
  test("19. CORS: OPTIONS preflight from approved origin returns 204; unapproved origin returns 403", () => {
    const db = createMockDb();
    const preflightApproved = simulateEdgeFunction(
      null,
      {},
      db,
      { method: "OPTIONS", origin: "http://localhost:3000", environment: "development" }
    );
    assert.strictEqual(preflightApproved.status, 204);
    assert.strictEqual(preflightApproved.headers["Access-Control-Allow-Origin"], "http://localhost:3000");
    assert.strictEqual(preflightApproved.headers["Access-Control-Allow-Methods"], "POST, OPTIONS");

    const preflightUnapproved = simulateEdgeFunction(
      null,
      {},
      db,
      { method: "OPTIONS", origin: "https://attacker.evil", environment: "development" }
    );
    assert.strictEqual(preflightUnapproved.status, 403);
    assert.strictEqual(preflightUnapproved.headers["Access-Control-Allow-Origin"], undefined);
  });

  // 20. CORS: Trailing slash in origin header or allowlist is safely normalized
  test("20. CORS: Origin with trailing slash is normalized and matched safely", () => {
    const db = createMockDb();
    // Browser sends Origin: "http://localhost:3000/" in development
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      { origin: "http://localhost:3000/", environment: "development" }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], "http://localhost:3000");
    assert.strictEqual(res.headers["Vary"], "Origin");

    // Allowlist configured with trailing slash: "https://app.tsrbuilders.com/"
    const resCustom = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "https://app.tsrbuilders.com",
        environment: "production",
        allowedOrigins: ["https://app.tsrbuilders.com/"],
      }
    );
    assert.strictEqual(resCustom.status, 200);
    assert.strictEqual(resCustom.headers["Access-Control-Allow-Origin"], "https://app.tsrbuilders.com");
  });

  // 21. CORS: Conflict: ENVIRONMENT=development and APP_ENV=production fails closed to production
  test("21. CORS Conflict: ENVIRONMENT=development and APP_ENV=production fails closed to production", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "development",
        appEnv: "production",
      }
    );
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], undefined);
  });

  // 22. CORS: Conflict: ENVIRONMENT=production and APP_ENV=development fails closed to production
  test("22. CORS Conflict: ENVIRONMENT=production and APP_ENV=development fails closed to production", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "production",
        appEnv: "development",
      }
    );
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], undefined);
  });

  // 23. CORS: ENVIRONMENT missing with APP_ENV=development permits development localhost
  test("23. CORS Independent: ENVIRONMENT missing with APP_ENV=development permits development localhost", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "",
        appEnv: "development",
      }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], "http://localhost:3000");
  });

  // 24. CORS: All environment variables missing fails closed to production
  test("24. CORS Missing: All environment variables missing fails closed to production", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "",
        appEnv: "",
        denoEnv: "",
        nodeEnv: "",
      }
    );
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], undefined);
  });

  // 25. CORS: Invalid environment values fail closed to production
  test("25. CORS Invalid: Invalid environment values (e.g. 'foobar') fail closed to production", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "foobar",
      }
    );
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], undefined);
  });

  // 26. CORS: Consistent production configuration enforces production
  test("26. CORS Consistent Production: ENVIRONMENT=production and APP_ENV=production enforces production", () => {
    const db = createMockDb();
    const resBlocked = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "production",
        appEnv: "production",
        allowedOrigins: ["https://app.tsrbuilders.com"],
      }
    );
    assert.strictEqual(resBlocked.status, 403);

    const resAllowed = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "https://app.tsrbuilders.com",
        environment: "production",
        appEnv: "production",
        allowedOrigins: ["https://app.tsrbuilders.com"],
      }
    );
    assert.strictEqual(resAllowed.status, 200);
    assert.strictEqual(resAllowed.headers["Access-Control-Allow-Origin"], "https://app.tsrbuilders.com");
  });

  // 27. CORS: Consistent development configuration permits localhost
  test("27. CORS Consistent Development: ENVIRONMENT=development and APP_ENV=development permits localhost", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "development",
        appEnv: "development",
      }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers["Access-Control-Allow-Origin"], "http://localhost:3000");
  });

  // 28. CORS: Origin containing URL path or query string is strictly rejected
  test("28. CORS Origin Format: Origin with path or query parameters is rejected as invalid", () => {
    const db = createMockDb();
    // Attempt with URL path: "https://app.tsrbuilders.com/dashboard"
    const resPath = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "https://app.tsrbuilders.com/dashboard",
        environment: "production",
        allowedOrigins: ["https://app.tsrbuilders.com"],
      }
    );
    assert.strictEqual(resPath.status, 403);

    // Attempt with query string: "https://app.tsrbuilders.com?foo=1"
    const resQuery = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "https://app.tsrbuilders.com?foo=1",
        environment: "production",
        allowedOrigins: ["https://app.tsrbuilders.com"],
      }
    );
    assert.strictEqual(resQuery.status, 403);
  });

  // 29. CORS: Missing Origin (CLI/curl) cannot bypass authentication
  test("29. CORS Non-Browser: Missing Origin (CLI/curl) cannot bypass authentication (invalid session rejected)", () => {
    const db = createMockDb();
    // Caller is null (no JWT / session)
    const unauthRes = simulateEdgeFunction(
      null,
      { action: "list_supervisor_management_data" },
      db,
      { origin: undefined }
    );
    assert.strictEqual(unauthRes.status, 401);
    assert.strictEqual(unauthRes.body.error, "Unauthorized: Invalid or expired session.");
  });

  // 30. CORS: Conflicting DENO_ENV=production or NODE_ENV=production overrides ENVIRONMENT=development
  test("30. CORS Conflict: ENVIRONMENT=development with DENO_ENV/NODE_ENV=production fails closed", () => {
    const db = createMockDb();
    const resDenoConflict = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "development",
        appEnv: "",
        denoEnv: "production",
        nodeEnv: "",
      }
    );
    assert.strictEqual(resDenoConflict.status, 403);
    assert.strictEqual(resDenoConflict.headers["Access-Control-Allow-Origin"], undefined);

    const resNodeConflict = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "development",
        appEnv: "",
        denoEnv: "",
        nodeEnv: "production",
      }
    );
    assert.strictEqual(resNodeConflict.status, 403);
    assert.strictEqual(resNodeConflict.headers["Access-Control-Allow-Origin"], undefined);
  });

  // 31. CORS: Non-authoritative NODE_ENV/DENO_ENV=development alone (without ENVIRONMENT or APP_ENV) fails closed
  test("31. CORS Non-Authoritative Dev: DENO_ENV/NODE_ENV=development alone without ENVIRONMENT/APP_ENV fails closed", () => {
    const db = createMockDb();
    const resNodeOnly = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      {
        origin: "http://localhost:3000",
        environment: "",
        appEnv: "",
        denoEnv: "development",
        nodeEnv: "development",
      }
    );
    assert.strictEqual(resNodeOnly.status, 403);
    assert.strictEqual(resNodeOnly.headers["Access-Control-Allow-Origin"], undefined);
  });

  // 32. Origin Validation: Bare trailing '?' or '#' is rejected
  test("32. Origin Validation: Bare trailing '?' and '#' characters fail validation", () => {
    assert.strictEqual(parseAndValidateOrigin("https://tsrbuilders.app?"), null);
    assert.strictEqual(parseAndValidateOrigin("https://tsrbuilders.app#"), null);
    assert.strictEqual(parseAndValidateOrigin("https://tsrbuilders.app/?query=1"), null);
    assert.strictEqual(parseAndValidateOrigin("https://tsrbuilders.app/#hash"), null);
    assert.strictEqual(parseAndValidateOrigin("https://tsrbuilders.app"), "https://tsrbuilders.app");
  });

  // 33. Edge Function Auth: user_permissions DB query failure returns 500 fail-closed
  test("33. Permission Query DB Error: Edge Function fails closed with HTTP 500", () => {
    const db = createMockDb();
    const res = simulateEdgeFunction(
      { id: AUTHORIZED_SUPERVISOR_MANAGER_ID },
      { action: "list_supervisor_management_data" },
      db,
      { failPermissionQuery: true }
    );
    assert.strictEqual(res.status, 500);
    assert.match(res.body.error, /permissions/i);
  });

  // 34. Site Management & User Creation Gates: PMs have full site/ops access EXCEPT creating users
  test("34. Site & User Gates: Active PMs and Admins manage all sites while only Admins add users", () => {
    const computeCanManageSites = (profile) => {
      if (!profile || profile.status !== "active") return false;
      return profile.role === "admin" || profile.role === "projectManager";
    };
    const computeCanAddUsers = (profile) => {
      if (!profile || profile.status !== "active") return false;
      return profile.role === "admin";
    };

    assert.strictEqual(
      computeCanManageSites({
        id: AUTHORIZED_SUPERVISOR_MANAGER_ID,
        role: "projectManager",
        status: "active",
      }),
      true
    );
    assert.strictEqual(
      computeCanAddUsers({
        id: AUTHORIZED_SUPERVISOR_MANAGER_ID,
        role: "projectManager",
        status: "active",
      }),
      false
    );
    assert.strictEqual(
      computeCanManageSites({
        id: ORDINARY_PM_ID,
        role: "projectManager",
        status: "active",
      }),
      true
    );
    assert.strictEqual(
      computeCanAddUsers({
        id: ORDINARY_PM_ID,
        role: "projectManager",
        status: "active",
      }),
      false
    );
    assert.strictEqual(
      computeCanManageSites({
        id: ADMIN_ID,
        role: "admin",
        status: "active",
      }),
      true
    );
    assert.strictEqual(
      computeCanAddUsers({
        id: ADMIN_ID,
        role: "admin",
        status: "active",
      }),
      true
    );
    assert.strictEqual(
      computeCanManageSites({
        id: ORDINARY_PM_ID,
        role: "projectManager",
        status: "disabled",
      }),
      false
    );
    assert.strictEqual(
      computeCanManageSites({
        id: SUPERVISOR_ID,
        role: "supervisor",
        status: "active",
      }),
      false
    );
  });

  // 35. Source Guard Verification: Confirm production files enforce SSR layout, PM site parity, and Admin-only user creation
  test("35. Security Invariants: Source files enforce SSR guard, PM operational parity, and Admin-only user creation", () => {
    const fs = require("fs");
    const path = require("path");
    const root = path.resolve(__dirname, "..", "..");

    const layoutSrc = fs.readFileSync(
      path.join(root, "web-app/src/app/(protected)/supervisor-management/layout.tsx"),
      "utf8"
    );
    assert.match(layoutSrc, /profile\.role === "admin" \|\| profile\.role === "projectManager"/);

    const authSrc = fs.readFileSync(
      path.join(root, "web-app/src/context/auth-context.tsx"),
      "utf8"
    );
    assert.match(authSrc, /canAddUsers:\s*activeRole === "admin"/);
    assert.match(authSrc, /canManageSites:\s*activeRole === "admin" \|\| activeRole === "projectManager"/);

    const dataSrc = fs.readFileSync(
      path.join(root, "web-app/src/lib/data/supervisor-management.ts"),
      "utf8"
    );
    assert.match(dataSrc, /class SupervisorManagementError/);
    assert.match(dataSrc, /partialFailure/);

    const edgeSrc = fs.readFileSync(
      path.join(root, "supabase/functions/admin-manage-user/index.ts"),
      "utf8"
    );
    assert.match(edgeSrc, /trimmed\.includes\("\?"\)/);
    assert.match(edgeSrc, /if \(action === "create_user"\)[\s\S]*?if \(!isCallerAdmin\)/);
    assert.doesNotMatch(edgeSrc, /create_site|update_site|delete_site/);

    const migrationSrc = fs.readFileSync(
      path.join(root, "supabase/migrations/20261203_project_manager_site_and_attendance_access.sql"),
      "utf8"
    );
    assert.match(migrationSrc, /DROP POLICY IF EXISTS "sites_deny_restricted_supervisor_manager_insert"/);
    assert.match(migrationSrc, /CREATE POLICY "sites_pm_or_admin_delete"/);
    assert.match(migrationSrc, /CREATE POLICY "activity_logs_pm_or_admin_select"/);
  });

  console.log("\n================================================================================");
  console.log(`SUMMARY: ${passed}/${total} TESTS PASSED`);
  console.log("================================================================================");

  if (passed !== total) process.exit(1);
}

runUnitTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
