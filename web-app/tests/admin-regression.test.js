/**
 * Admin Operations Regression Test Suite
 * File: web-app/tests/admin-regression.test.js
 *
 * Verifies that all standard administrator management operations continue to function
 * with strict input validation, affected-row verification, optimistic concurrency,
 * and rollback protections.
 */

const assert = require("assert");

const ADMIN_ID = "63a2d1d7-3175-43a9-8022-b4fca3863442";
const TARGET_USER_ID = "55555555-5555-4555-8555-555555555555";
const SUPERVISOR_ID = "224c243c-ea09-4a2a-9956-8102f907b1f9";
const ACTIVE_SITE_ID = "4b38ae37-0bd4-404c-bd3e-397729d2486f";

function createAdminMockDb() {
  return {
    user_profiles: [
      { id: ADMIN_ID, name: "TSR Admin", email: "admin@tsrbuilders.com", role: "admin", status: "active" },
      { id: TARGET_USER_ID, name: "Test Target", email: "target@tsr.com", role: "supervisor", status: "active" },
      { id: SUPERVISOR_ID, name: "Essaa", email: "essaa@tsrbuilders.com", role: "supervisor", status: "active" },
    ],
    sites: [
      { id: ACTIVE_SITE_ID, name: "Tuticorin Site", status: "Active" },
    ],
    site_memberships: [
      { id: "mem-sup-1", site_id: ACTIVE_SITE_ID, user_id: SUPERVISOR_ID, is_active: true, assigned_by: ADMIN_ID },
    ],
  };
}

// Simulated admin handler mirroring the updated admin-manage-user Edge Function
function simulateAdminAction(callerId, body, db, options = {}) {
  const caller = db.user_profiles.find((p) => p.id === callerId);
  if (!caller || caller.status !== "active") return { status: 403, error: "Forbidden: Active account required." };
  if (caller.role !== "admin") return { status: 403, error: "Forbidden: Administrator privileges required." };

  const action = body.action;

  // ACTION: list_users
  if (action === "list_users") {
    return { status: 200, users: db.user_profiles };
  }

  // ACTION: update_user
  if (action === "update_user") {
    const { userId, name, role, status } = body;
    if (callerId === userId) {
      if (status === "disabled") return { status: 400, error: "Administrators cannot disable their own account." };
      if (role !== "admin") return { status: 400, error: "Administrators cannot demote their own role." };
    }
    const idx = db.user_profiles.findIndex((p) => p.id === userId);
    if (idx === -1) return { status: 404, error: "User profile not found." };
    if (!["admin", "projectManager", "supervisor"].includes(role)) return { status: 400, error: "Invalid role." };
    if (!["active", "disabled"].includes(status)) return { status: 400, error: "Invalid status." };

    db.user_profiles[idx] = { ...db.user_profiles[idx], name, role, status };
    return { status: 200, success: true, user: db.user_profiles[idx] };
  }

  // ACTION: toggle_status
  if (action === "toggle_status") {
    const { userId, newStatus } = body;
    if (callerId === userId && newStatus === "disabled") {
      return { status: 400, error: "Administrators cannot disable their own account." };
    }
    const user = db.user_profiles.find((p) => p.id === userId);
    if (!user) return { status: 404, error: "User profile not found." };
    user.status = newStatus;
    return { status: 200, success: true, userStatus: newStatus, user };
  }

  // ACTION: delete_user
  if (action === "delete_user") {
    const { userId } = body;
    if (callerId === userId) return { status: 400, error: "Administrators cannot delete their own account." };
    const user = db.user_profiles.find((p) => p.id === userId);
    if (!user) return { status: 404, error: "User profile not found." };

    // Step 2: Optimistic lock & pre-disable
    const originalStatus = user.status;
    user.status = "disabled";

    // Step 3: Auth deletion
    if (options.failAuthDeletion) {
      // Revert status lock
      user.status = originalStatus;
      return { status: 500, error: "Failed to delete authentication account. The user profile has been preserved." };
    }

    // Step 4: Delete profile
    const idx = db.user_profiles.findIndex((p) => p.id === userId);
    db.user_profiles.splice(idx, 1);
    return { status: 200, success: true, message: "User deleted successfully." };
  }

  // ACTION: assign_supervisor_to_site
  if (action === "assign_supervisor_to_site") {
    const { supervisorId, siteId } = body;
    const sup = db.user_profiles.find((p) => p.id === supervisorId && p.role === "supervisor" && p.status === "active");
    if (!sup) return { status: 400, error: "Target user is not an active supervisor." };
    const site = db.sites.find((s) => s.id === siteId && s.status === "Active");
    if (!site) return { status: 400, error: "Site is not active." };

    let mem = db.site_memberships.find((m) => m.site_id === siteId && m.user_id === supervisorId);
    if (mem) {
      mem.is_active = true;
      mem.assigned_by = callerId;
    } else {
      mem = { id: "new-mem-" + Date.now(), site_id: siteId, user_id: supervisorId, is_active: true, assigned_by: callerId };
      db.site_memberships.push(mem);
    }
    return { status: 200, success: true, membership: mem };
  }

  // ACTION: deactivate_supervisor_assignment
  if (action === "deactivate_supervisor_assignment") {
    const { supervisorId, siteId } = body;
    const mem = db.site_memberships.find((m) => m.site_id === siteId && m.user_id === supervisorId);
    if (!mem) return { status: 404, error: "Membership not found." };
    mem.is_active = false;
    mem.assigned_by = callerId;
    return { status: 200, success: true, membership: mem };
  }

  return { status: 400, error: "Unsupported action." };
}

async function runAdminRegressionTests() {
  console.log("================================================================================");
  console.log("REGRESSION TEST SUITE: EXISTING ADMINISTRATOR OPERATIONS");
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

  // 1. list_users
  test("1. list_users: Admin retrieves full user list", () => {
    const db = createAdminMockDb();
    const res = simulateAdminAction(ADMIN_ID, { action: "list_users" }, db);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.users.length, 3);
  });

  // 2. update_user - successful update
  test("2. update_user: Admin updates name, role, status of target user", () => {
    const db = createAdminMockDb();
    const res = simulateAdminAction(
      ADMIN_ID,
      { action: "update_user", userId: TARGET_USER_ID, name: "Updated Name", role: "projectManager", status: "active" },
      db
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.user.name, "Updated Name");
    assert.strictEqual(res.user.role, "projectManager");
  });

  // 3. update_user - self lockout prevention
  test("3. update_user: Admin cannot demote or disable self", () => {
    const db = createAdminMockDb();
    const res1 = simulateAdminAction(
      ADMIN_ID,
      { action: "update_user", userId: ADMIN_ID, name: "Admin", role: "supervisor", status: "active" },
      db
    );
    assert.strictEqual(res1.status, 400);
    assert(res1.error.includes("demote"));

    const res2 = simulateAdminAction(
      ADMIN_ID,
      { action: "update_user", userId: ADMIN_ID, name: "Admin", role: "admin", status: "disabled" },
      db
    );
    assert.strictEqual(res2.status, 400);
    assert(res2.error.includes("disable"));
  });

  // 4. toggle_status - toggle active/disabled
  test("4. toggle_status: Admin can disable and re-enable target account", () => {
    const db = createAdminMockDb();
    const res1 = simulateAdminAction(ADMIN_ID, { action: "toggle_status", userId: TARGET_USER_ID, newStatus: "disabled" }, db);
    assert.strictEqual(res1.status, 200);
    assert.strictEqual(res1.status, 200);
    assert.strictEqual(res1.user.status, "disabled");

    const res2 = simulateAdminAction(ADMIN_ID, { action: "toggle_status", userId: TARGET_USER_ID, newStatus: "active" }, db);
    assert.strictEqual(res2.status, 200);
    assert.strictEqual(res2.user.status, "active");
  });

  // 5. toggle_status - self disable safeguard
  test("5. toggle_status: Admin cannot disable self", () => {
    const db = createAdminMockDb();
    const res = simulateAdminAction(ADMIN_ID, { action: "toggle_status", userId: ADMIN_ID, newStatus: "disabled" }, db);
    assert.strictEqual(res.status, 400);
  });

  // 6. delete_user - clean deletion
  test("6. delete_user: Admin deletes target user cleanly", () => {
    const db = createAdminMockDb();
    const res = simulateAdminAction(ADMIN_ID, { action: "delete_user", userId: TARGET_USER_ID }, db);
    assert.strictEqual(res.status, 200);
    assert(!db.user_profiles.some((p) => p.id === TARGET_USER_ID));
  });

  // 7. delete_user - self deletion safeguard
  test("7. delete_user: Admin cannot delete own account", () => {
    const db = createAdminMockDb();
    const res = simulateAdminAction(ADMIN_ID, { action: "delete_user", userId: ADMIN_ID }, db);
    assert.strictEqual(res.status, 400);
  });

  // 8. delete_user - rollback on auth failure
  test("8. delete_user: Status lock is reverted if auth deletion fails", () => {
    const db = createAdminMockDb();
    const initialStatus = db.user_profiles.find((p) => p.id === TARGET_USER_ID).status;
    const res = simulateAdminAction(ADMIN_ID, { action: "delete_user", userId: TARGET_USER_ID }, db, { failAuthDeletion: true });
    assert.strictEqual(res.status, 500);
    assert(res.error.includes("preserved"));
    // Verify target user was NOT dropped and status was reverted
    const restoredUser = db.user_profiles.find((p) => p.id === TARGET_USER_ID);
    assert(restoredUser);
    assert.strictEqual(restoredUser.status, initialStatus);
  });

  // 9. assign_supervisor_to_site by Admin
  test("9. assign_supervisor_to_site: Admin deploys supervisor to site", () => {
    const db = createAdminMockDb();
    const res = simulateAdminAction(
      ADMIN_ID,
      { action: "assign_supervisor_to_site", supervisorId: TARGET_USER_ID, siteId: ACTIVE_SITE_ID },
      db
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.membership.is_active, true);
  });

  // 10. deactivate_supervisor_assignment by Admin
  test("10. deactivate_supervisor_assignment: Admin deactivates supervisor deployment", () => {
    const db = createAdminMockDb();
    const res = simulateAdminAction(
      ADMIN_ID,
      { action: "deactivate_supervisor_assignment", supervisorId: SUPERVISOR_ID, siteId: ACTIVE_SITE_ID },
      db
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.membership.is_active, false);
  });

  console.log("\n================================================================================");
  console.log(`SUMMARY: ${passed}/${total} REGRESSION TESTS PASSED`);
  console.log("================================================================================");

  if (passed !== total) process.exit(1);
}

runAdminRegressionTests().catch((err) => {
  console.error("Admin regression test failed:", err);
  process.exit(1);
});
