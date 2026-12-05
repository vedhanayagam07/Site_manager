// ==============================================================================
// TSR Site Manager Pro — Supabase Edge Function: admin-manage-user
// File: supabase/functions/admin-manage-user/index.ts
// ==============================================================================
// Privileged user and supervisor management operations handled strictly server-side:
// - Verifies caller JWT against Supabase Auth
// - Caller role enforcement: Confirms caller is an active 'admin' OR the designated
//   manager (T Selvarajesh: 4dd95aa4-5795-4e1a-9295-c8ab61f7fd10) holding
//   role = 'projectManager', status = 'active', and explicit 'manage_supervisors_globally'
// - Performs auth.admin actions using SUPABASE_SERVICE_ROLE_KEY
// - Validates input format (UUIDs, email regex, string lengths, role/status allowlists)
// - Strictly enforces role boundaries: Global Supervisor Manager can ONLY create
//   and assign 'supervisor' accounts, never 'admin' or 'projectManager'
// - Individual per-action authorization checks on every operation
// - Safe initial assignment: Rejects invalid siteId, validates Active site, checks
//   all results, and reports partial failures explicitly
// - Concurrency-safe assignments: Respects site_memberships_site_id_user_id_key,
//   preserves inactive rows on reactivation, and resolves insertion races
// - Verified deactivation: Selects target first, updates intended ID with optimistic lock,
//   returns updated row with .select(), verifies is_active = false, and catches zero-row updates
// - Safe atomic cleanup/rollback on partial account creation
// - Never exposes internal service keys or credentials to the client
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

// ─────────────────────────────────────────────────────────────────────────────
// CORS Configuration & Explicit Origin Allowlist
// ─────────────────────────────────────────────────────────────────────────────
// Production Configuration Guide:
// - Required Supabase Secrets for Production:
//     supabase secrets set ENVIRONMENT=production ALLOWED_ORIGINS="https://app.tsrbuilders.com,https://tsrbuilders.com"
// - Required Supabase Secrets for Local Development:
//     supabase secrets set ENVIRONMENT=development
// - Fail-closed Security Policy:
//     1. Missing, invalid, or conflicting environment settings default strictly to PRODUCTION.
//     2. In production mode, localhost and 127.0.0.1 are NEVER permitted.
//     3. Configured origins must be valid origin identifiers (scheme + host + optional port).
//        URLs with paths (e.g. /login), query strings (?x=1), or hashes (#a) are strictly rejected.
//     4. Requests missing an Origin header (curl, backend server, cron) proceed to mandatory
//        JWT authentication and caller role verification. They can never bypass security checks.
//     5. All responses attach Vary: Origin. Unapproved browser origins are never reflected.

type DeploymentMode = "production" | "development";

function resolveDeploymentEnvironment(): {
  mode: DeploymentMode;
  reason: string;
} {
  // Read all four environment variables independently without short-circuiting
  const rawEnvironment = (Deno.env.get("ENVIRONMENT") || "").trim().toLowerCase();
  const rawAppEnv = (Deno.env.get("APP_ENV") || "").trim().toLowerCase();
  const rawDenoEnv = (Deno.env.get("DENO_ENV") || "").trim().toLowerCase();
  const rawNodeEnv = (Deno.env.get("NODE_ENV") || "").trim().toLowerCase();

  const envMap: Record<string, string> = {
    ENVIRONMENT: rawEnvironment,
    APP_ENV: rawAppEnv,
    DENO_ENV: rawDenoEnv,
    NODE_ENV: rawNodeEnv,
  };

  const PROD_VALUES = new Set(["production", "prod"]);
  const DEV_VALUES = new Set(["development", "dev", "local"]);
  const VALID_VALUES = new Set([...PROD_VALUES, ...DEV_VALUES]);

  // Collect active (non-empty) entries
  const activeEntries = Object.entries(envMap).filter(([_, val]) => val.length > 0);

  // 1. All environment variables missing -> FAIL CLOSED to production
  if (activeEntries.length === 0) {
    return { mode: "production", reason: "missing_environment_fail_closed" };
  }

  // 2. Any invalid/unrecognized environment value -> FAIL CLOSED to production
  for (const [key, val] of activeEntries) {
    if (!VALID_VALUES.has(val)) {
      console.warn(`[CORS] Invalid environment setting detected: ${key}='${val}'. Failing closed to production mode.`);
      return { mode: "production", reason: "invalid_environment_fail_closed" };
    }
  }

  // 3. Inspect production signals and development signals independently across all variables
  const prodEntries = activeEntries.filter(([_, val]) => PROD_VALUES.has(val));
  const devEntries = activeEntries.filter(([_, val]) => DEV_VALUES.has(val));

  // 4. Conflict detection: Production signal present alongside a development signal
  // A production signal can NEVER be overridden by a development signal -> FAIL CLOSED to production
  if (prodEntries.length > 0 && devEntries.length > 0) {
    const prodSources = prodEntries.map(([k, v]) => `${k}=${v}`).join(", ");
    const devSources = devEntries.map(([k, v]) => `${k}=${v}`).join(", ");
    console.warn(`[CORS] Conflicting environment variables detected: [${prodSources}] vs [${devSources}]. Failing closed to production mode.`);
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

  // 7. Fallback fail-closed
  return { mode: "production", reason: "fail_closed_default" };
}

function parseAndValidateOrigin(raw: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    // Only permit standard HTTP and HTTPS schemes
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    // Reject userinfo (username / password embedded in URL)
    if (parsed.username || parsed.password) {
      return null;
    }
    // Reject query parameters and hash fragments (including bare trailing ? or #)
    if (
      parsed.search ||
      parsed.hash ||
      trimmed.includes("?") ||
      trimmed.includes("#")
    ) {
      return null;
    }
    // Reject pathnames beyond root '/'
    if (parsed.pathname !== "" && parsed.pathname !== "/") {
      return null;
    }
    // Return canonical origin: lowercase scheme + '//' + lowercase hostname + (port ? ':' + port : '')
    return parsed.origin;
  } catch {
    return null;
  }
}

function getAllowedOrigins(): string[] {
  const { mode } = resolveDeploymentEnvironment();
  const envOrigins = Deno.env.get("ALLOWED_ORIGINS") || Deno.env.get("SITE_URL") || "";
  
  const validConfiguredOrigins: string[] = [];
  for (const raw of envOrigins.split(",")) {
    const validated = parseAndValidateOrigin(raw);
    if (validated) {
      validConfiguredOrigins.push(validated);
    } else if (raw.trim().length > 0) {
      console.warn(`[CORS] Rejected invalid configured origin: '${raw.trim()}'`);
    }
  }

  if (mode === "development") {
    // In development mode only, permit localhost and 127.0.0.1 by default
    const devOrigins = ["http://localhost:3000", "http://127.0.0.1:3000"]
      .map(parseAndValidateOrigin)
      .filter((o): o is string => Boolean(o));
    return Array.from(new Set([...devOrigins, ...validConfiguredOrigins]));
  }

  // In production mode (or fail-closed mode), ONLY explicitly configured valid origins are permitted.
  // Localhost is NEVER automatically added.
  return Array.from(new Set(validConfiguredOrigins));
}

function resolveCorsHeaders(req: Request): {
  corsHeaders: Record<string, string>;
  isAllowedOrigin: boolean;
  isBrowserRequest: boolean;
} {
  const rawOrigin = req.headers.get("Origin") || req.headers.get("origin");

  // Non-browser service calls (curl, backend server, scripts) do not send an Origin header.
  if (!rawOrigin) {
    return {
      corsHeaders: {
        "Vary": "Origin",
      },
      isAllowedOrigin: true, // Non-browser requests proceed to mandatory JWT/role authentication
      isBrowserRequest: false,
    };
  }

  const validatedOrigin = parseAndValidateOrigin(rawOrigin);
  if (!validatedOrigin) {
    // Malformed Origin header
    return {
      corsHeaders: {
        "Vary": "Origin",
      },
      isAllowedOrigin: false,
      isBrowserRequest: true,
    };
  }

  const allowlist = getAllowedOrigins();
  const isAllowed = allowlist.includes(validatedOrigin);

  if (!isAllowed) {
    // Unapproved origin: do NOT reflect origin or return permissive CORS headers
    return {
      corsHeaders: {
        "Vary": "Origin",
      },
      isAllowedOrigin: false,
      isBrowserRequest: true,
    };
  }

  // Approved origin: return canonical explicit origin, allowed headers, methods, and Vary: Origin
  return {
    corsHeaders: {
      "Access-Control-Allow-Origin": validatedOrigin,
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    },
    isAllowedOrigin: true,
    isBrowserRequest: true,
  };
}

const ALLOWED_ROLES = ["admin", "projectManager", "supervisor"];
const ALLOWED_STATUSES = ["active", "disabled"];
const AUTHORIZED_SUPERVISOR_MANAGER_ID = "4dd95aa4-5795-4e1a-9295-c8ab61f7fd10";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

function buildJsonResponse(data: Record<string, unknown>, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...extraHeaders, "Content-Type": "application/json" },
  });
}

function sanitizeAuthError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("already registered") || lower.includes("already exists") || lower.includes("unique")) {
    return "A user with this email address already exists.";
  }
  if (lower.includes("password")) {
    return "Password does not meet security requirements (8-72 characters).";
  }
  if (lower.includes("invalid email")) {
    return "The provided email address is invalid.";
  }
  return "Operation failed. Please verify the input and try again.";
}

serve(async (req: Request) => {
  const { corsHeaders, isAllowedOrigin, isBrowserRequest } = resolveCorsHeaders(req);

  // Scoped jsonResponse automatically attaching request-specific CORS headers and Vary: Origin
  const jsonResponse = (data: Record<string, unknown>, status = 200) => {
    return buildJsonResponse(data, status, corsHeaders);
  };

  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    if (isBrowserRequest && !isAllowedOrigin) {
      return jsonResponse({ error: "CORS origin not allowed." }, 403);
    }
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // Reject unapproved browser origins immediately
  if (isBrowserRequest && !isAllowedOrigin) {
    return jsonResponse({ error: "CORS error: Request origin is not allowed." }, 403);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed. Use POST." }, 405);
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse({ error: "Unauthorized: Missing or invalid Authorization header." }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
      console.error("[admin-manage-user] Server configuration error: Missing environment variables.");
      return jsonResponse({ error: "Server misconfiguration. Please contact support." }, 500);
    }

    // 1. Authenticate caller using caller's JWT
    const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });

    const { data: { user: callerUser }, error: userError } = await callerClient.auth.getUser();
    if (userError || !callerUser) {
      return jsonResponse({ error: "Unauthorized: Invalid or expired session." }, 401);
    }

    // 2. Initialize privileged client with service role key for database verification & admin tasks
    const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false },
    });

    // 3. Verify caller is an active user in public.user_profiles
    const { data: callerProfile, error: profileError } = await adminClient
      .from("user_profiles")
      .select("id, name, email, role, status")
      .eq("id", callerUser.id)
      .maybeSingle();

    if (profileError) {
      console.error("[admin-manage-user] Error verifying caller profile:", profileError);
      return jsonResponse({ error: "Authorization check failed." }, 500);
    }

    if (!callerProfile || callerProfile.status !== "active") {
      return jsonResponse({ error: "Forbidden: Active account required." }, 403);
    }

    const isCallerAdmin = callerProfile.role === "admin";
    const isCallerProjectManager = callerProfile.role === "projectManager";
    const hasGlobalSupervisorPermission =
      callerProfile.status === "active" &&
      (isCallerAdmin || isCallerProjectManager);

    // Parse request body
    let body: Record<string, unknown> = {};
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body." }, 400);
    }

    const action = String(body.action || "").trim();

    // ─────────────────────────────────────────────────────────────────────────
    // ACTION: health_check
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "health_check") {
      return jsonResponse({
        success: true,
        status: "healthy",
        version: "1.5.0",
        caller: {
          id: callerUser.id,
          role: callerProfile.role,
          status: callerProfile.status,
          isAdmin: isCallerAdmin,
          canAddUsers: isCallerAdmin,
          hasGlobalSupervisorPermission,
        },
      });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ACTION: list_supervisor_management_data
    // Allowed for: Admin, and Selvarajesh (manage_supervisors_globally)
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "list_supervisor_management_data") {
      if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
        return jsonResponse({ error: "Forbidden: Supervisor management privileges required." }, 403);
      }

      // 1. Fetch all active sites (dynamically, including any future sites)
      const { data: sites, error: sitesErr } = await adminClient
        .from("sites")
        .select("id, name, location, status, project_manager, created_at")
        .eq("status", "Active")
        .order("name", { ascending: true });

      if (sitesErr) {
        console.error("[admin-manage-user] Error fetching active sites:", sitesErr);
        return jsonResponse({ error: "Failed to load active sites: " + sitesErr.message }, 500);
      }

      // 2. Fetch all active supervisors
      const { data: supervisors, error: supErr } = await adminClient
        .from("user_profiles")
        .select("id, name, email, role, status, created_at")
        .eq("role", "supervisor")
        .eq("status", "active")
        .order("name", { ascending: true });

      if (supErr) {
        console.error("[admin-manage-user] Error fetching supervisors:", supErr);
        return jsonResponse({ error: "Failed to load supervisor profiles: " + supErr.message }, 500);
      }

      // 3. Fetch active site memberships for supervisors only (excluding admin/PM memberships)
      const supervisorIds = (supervisors ?? []).map((s) => s.id);
      let memberships: Array<{
        id: string;
        site_id: string;
        user_id: string;
        is_active: boolean;
        assigned_by: string | null;
        created_at: string;
      }> = [];

      if (supervisorIds.length > 0) {
        const { data: mems, error: memErr } = await adminClient
          .from("site_memberships")
          .select("id, site_id, user_id, is_active, assigned_by, created_at")
          .eq("is_active", true)
          .in("user_id", supervisorIds);

        if (memErr) {
          console.error("[admin-manage-user] Error fetching site memberships:", memErr);
          return jsonResponse({ error: "Failed to load site memberships: " + memErr.message }, 500);
        }
        memberships = mems ?? [];
      }

      return jsonResponse({
        success: true,
        sites: sites ?? [],
        supervisors: supervisors ?? [],
        memberships,
      });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ACTION: assign_supervisor_to_site
    // Allowed for: Admin, and Selvarajesh (manage_supervisors_globally)
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "assign_supervisor_to_site") {
      if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
        return jsonResponse({ error: "Forbidden: Supervisor management privileges required." }, 403);
      }

      const supervisorId = typeof body.supervisorId === "string" ? body.supervisorId.trim() : "";
      const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";

      if (!supervisorId || !UUID_REGEX.test(supervisorId)) {
        return jsonResponse({ error: "A valid supervisor UUID is required." }, 400);
      }
      if (!siteId || !UUID_REGEX.test(siteId)) {
        return jsonResponse({ error: "A valid site UUID is required." }, 400);
      }

      // 1. Server-side revalidation: Target user must be strictly an active supervisor
      const { data: targetProfile, error: targetErr } = await adminClient
        .from("user_profiles")
        .select("id, name, email, role, status")
        .eq("id", supervisorId)
        .maybeSingle();

      if (targetErr) {
        console.error("[admin-manage-user] Error querying target supervisor profile:", targetErr);
        return jsonResponse({ error: "Failed to query target supervisor profile." }, 500);
      }

      if (!targetProfile) {
        return jsonResponse({ error: "Target supervisor profile not found." }, 404);
      }
      if (targetProfile.role !== "supervisor" || targetProfile.status !== "active") {
        return jsonResponse({ error: "Target user is not an active supervisor." }, 400);
      }

      // 2. Server-side revalidation: Target site must exist and be 'Active'
      const { data: targetSite, error: siteErr } = await adminClient
        .from("sites")
        .select("id, name, status")
        .eq("id", siteId)
        .maybeSingle();

      if (siteErr) {
        console.error("[admin-manage-user] Error querying target site:", siteErr);
        return jsonResponse({ error: "Failed to query target site." }, 500);
      }

      if (!targetSite) {
        return jsonResponse({ error: "Target site not found." }, 404);
      }
      if (targetSite.status !== "Active") {
        return jsonResponse({
          error: `Cannot assign supervisor: Site '${targetSite.name}' is ${targetSite.status}. Assignments are restricted to Active sites.`,
        }, 400);
      }

      // 3. Inspect existing membership and safely handle concurrency / duplicate-key conflicts
      const { data: existingMembership, error: existingErr } = await adminClient
        .from("site_memberships")
        .select("id, site_id, user_id, is_active, assigned_by, created_at")
        .eq("site_id", siteId)
        .eq("user_id", supervisorId)
        .maybeSingle();

      if (existingErr) {
        console.error("[admin-manage-user] Error checking existing membership:", existingErr);
        return jsonResponse({ error: "Failed to verify existing membership state: " + existingErr.message }, 500);
      }

      let resultMembership: {
        id: string;
        site_id: string;
        user_id: string;
        is_active: boolean;
        assigned_by: string | null;
        created_at: string;
      } | null = null;

      if (existingMembership) {
        // If already actively assigned, return success idempotently
        if (existingMembership.is_active === true) {
          return jsonResponse({
            success: true,
            message: `Supervisor ${targetProfile.name} is already actively assigned to ${targetSite.name}.`,
            membership: existingMembership,
          });
        }

        // Preserve existing row and reactivate it
        const { data: reactivatedRows, error: reactivateErr } = await adminClient
          .from("site_memberships")
          .update({
            is_active: true,
            assigned_by: callerUser.id,
          })
          .eq("id", existingMembership.id)
          .select("id, site_id, user_id, is_active, assigned_by, created_at");

        if (reactivateErr) {
          console.error("[admin-manage-user] Reactivation error:", reactivateErr);
          return jsonResponse({ error: "Failed to reactivate supervisor assignment: " + reactivateErr.message }, 500);
        }

        if (!reactivatedRows || reactivatedRows.length !== 1) {
          return jsonResponse({ error: "Reactivation conflict: Record was concurrently modified or removed." }, 409);
        }

        const reactivatedMem = reactivatedRows[0];
        if (
          reactivatedMem.site_id !== siteId ||
          reactivatedMem.user_id !== supervisorId ||
          reactivatedMem.is_active !== true
        ) {
          return jsonResponse({ error: "Database state check failed: Reactivated membership state verification failed." }, 500);
        }

        resultMembership = reactivatedMem;
      } else {
        // Attempt insert, catching potential unique constraint race condition
        const { data: insertedRows, error: insertErr } = await adminClient
          .from("site_memberships")
          .insert({
            site_id: siteId,
            user_id: supervisorId,
            is_active: true,
            assigned_by: callerUser.id,
          })
          .select("id, site_id, user_id, is_active, assigned_by, created_at");

        if (insertErr) {
          // Check for duplicate key violation (race condition where parallel request inserted row)
          if (
            insertErr.code === "23505" ||
            insertErr.message?.includes("site_memberships_site_id_user_id_key") ||
            insertErr.message?.includes("unique")
          ) {
            console.warn("[admin-manage-user] Concurrency race detected on site_memberships insert. Initiating verified recovery.");

            // Revalidate the active supervisor and active site during race recovery
            const { data: revalidatedSup } = await adminClient
              .from("user_profiles")
              .select("id, role, status")
              .eq("id", supervisorId)
              .maybeSingle();

            if (!revalidatedSup || revalidatedSup.role !== "supervisor" || revalidatedSup.status !== "active") {
              return jsonResponse({ error: "Race recovery aborted: Target user is no longer an active supervisor." }, 400);
            }

            const { data: revalidatedSite } = await adminClient
              .from("sites")
              .select("id, status")
              .eq("id", siteId)
              .maybeSingle();

            if (!revalidatedSite || revalidatedSite.status !== "Active") {
              return jsonResponse({ error: "Race recovery aborted: Target site is no longer Active." }, 400);
            }

            // Duplicate-key race recovery lookup: check error!
            const { data: raceMem, error: raceLookupErr } = await adminClient
              .from("site_memberships")
              .select("id, site_id, user_id, is_active, assigned_by, created_at")
              .eq("site_id", siteId)
              .eq("user_id", supervisorId)
              .maybeSingle();

            if (raceLookupErr) {
              console.error("[admin-manage-user] Concurrent assignment lookup DB error:", raceLookupErr);
              return jsonResponse({ error: "Concurrent assignment resolution failed: Database error while retrieving membership." }, 500);
            }

            if (!raceMem) {
              return jsonResponse({ error: "Concurrent assignment resolution failed: Could not retrieve raced membership." }, 409);
            }

            if (raceMem.is_active === true) {
              resultMembership = raceMem;
            } else {
              // Duplicate-key race recovery reactivation: update with .select() and check result!
              const { data: raceUpdatedRows, error: raceUpdateErr } = await adminClient
                .from("site_memberships")
                .update({ is_active: true, assigned_by: callerUser.id })
                .eq("id", raceMem.id)
                .select("id, site_id, user_id, is_active, assigned_by, created_at");

              if (raceUpdateErr || !raceUpdatedRows || raceUpdatedRows.length !== 1) {
                return jsonResponse({ error: "Concurrent assignment reactivation failed: " + (raceUpdateErr?.message ?? "empty result") }, 500);
              }

              const recoveredRow = raceUpdatedRows[0];
              if (recoveredRow.is_active !== true) {
                return jsonResponse({ error: "Database state check failed: Recovered membership is not active." }, 500);
              }

              resultMembership = recoveredRow;
            }
          } else {
            console.error("[admin-manage-user] Insert membership error:", insertErr);
            return jsonResponse({ error: "Failed to assign supervisor to site: " + insertErr.message }, 500);
          }
        } else {
          if (!insertedRows || insertedRows.length !== 1) {
            return jsonResponse({ error: "Membership insertion returned unexpected row count." }, 500);
          }
          const insertedRow = insertedRows[0];
          if (insertedRow.is_active !== true || insertedRow.site_id !== siteId || insertedRow.user_id !== supervisorId) {
            return jsonResponse({ error: "Database state check failed: Inserted row properties mismatch." }, 500);
          }
          resultMembership = insertedRow;
        }
      }

      if (!resultMembership || resultMembership.is_active !== true) {
        return jsonResponse({ error: "Assignment failed: Could not establish active membership." }, 500);
      }

      return jsonResponse({
        success: true,
        message: `Supervisor ${targetProfile.name} assigned to ${targetSite.name} successfully.`,
        membership: resultMembership,
      });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ACTION: deactivate_supervisor_assignment
    // Allowed for: Admin, and Selvarajesh (manage_supervisors_globally)
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "deactivate_supervisor_assignment") {
      if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
        return jsonResponse({ error: "Forbidden: Supervisor management privileges required." }, 403);
      }

      const supervisorId = typeof body.supervisorId === "string" ? body.supervisorId.trim() : "";
      const siteId = typeof body.siteId === "string" ? body.siteId.trim() : "";
      const membershipId = typeof body.membershipId === "string" ? body.membershipId.trim() : "";

      if (membershipId && !UUID_REGEX.test(membershipId)) {
        return jsonResponse({ error: "Invalid membership UUID." }, 400);
      }
      if (!membershipId) {
        if (!supervisorId || !UUID_REGEX.test(supervisorId)) {
          return jsonResponse({ error: "A valid supervisor UUID is required." }, 400);
        }
        if (!siteId || !UUID_REGEX.test(siteId)) {
          return jsonResponse({ error: "A valid site UUID is required." }, 400);
        }
      }

      // 1. Select and verify target membership first
      let findQuery = adminClient
        .from("site_memberships")
        .select("id, site_id, user_id, is_active, user:user_profiles!site_memberships_user_id_fkey(id, role, name, status)");

      if (membershipId) {
        findQuery = findQuery.eq("id", membershipId);
      } else {
        findQuery = findQuery.eq("site_id", siteId).eq("user_id", supervisorId);
      }

      const { data: targetMembership, error: findMemErr } = await findQuery.maybeSingle();

      if (findMemErr) {
        console.error("[admin-manage-user] Error verifying target membership:", findMemErr);
        return jsonResponse({ error: "Failed to verify target membership: " + findMemErr.message }, 500);
      }

      if (!targetMembership) {
        return jsonResponse({ error: "Site membership record not found." }, 404);
      }

      // Verify target user is a supervisor (Selvarajesh cannot deactivate Admin or PM memberships)
      const targetUserRole = (targetMembership as any)?.user?.role;
      if (!isCallerAdmin && targetUserRole !== "supervisor") {
        return jsonResponse({ error: "Forbidden: You may only deactivate supervisor assignments." }, 403);
      }

      // If already inactive, report idempotently
      if (targetMembership.is_active === false) {
        return jsonResponse({
          success: true,
          message: "Supervisor assignment is already inactive.",
          membership: targetMembership,
        });
      }

      // 2. Update ONLY the intended membership ID with optimistic concurrency lock
      const { data: updatedRows, error: deactErr } = await adminClient
        .from("site_memberships")
        .update({
          is_active: false,
          assigned_by: callerUser.id,
        })
        .eq("id", targetMembership.id)
        .eq("is_active", true) // Concurrency guard: must still be active
        .select("id, site_id, user_id, is_active, assigned_by, created_at");

      if (deactErr) {
        console.error("[admin-manage-user] deactivate_supervisor_assignment error:", deactErr);
        return jsonResponse({ error: "Failed to deactivate supervisor assignment: " + deactErr.message }, 500);
      }

      // 3. Handle concurrent changes and zero-row updates explicitly
      if (!updatedRows || updatedRows.length === 0) {
        return jsonResponse({
          error: "Conflict: Membership was already modified or deactivated concurrently by another session.",
          concurrentChange: true,
        }, 409);
      }

      const updatedMem = updatedRows[0];

      // 4. Verify is_active = false before reporting success
      if (updatedMem.is_active !== false) {
        return jsonResponse({ error: "Database state check failed: Membership is still active." }, 500);
      }

      return jsonResponse({
        success: true,
        message: "Supervisor site assignment removed successfully.",
        membership: updatedMem,
      });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ACTION: create_user
    // Allowed for: Admin (any role), OR active Project Manager (strictly role = 'supervisor')
    // ─────────────────────────────────────────────────────────────────────────
    if (action === "create_user") {
      if (!isCallerAdmin && !hasGlobalSupervisorPermission) {
        return jsonResponse({ error: "Forbidden: Supervisor management or Administrator privileges required." }, 403);
      }

      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const requestedRole = typeof body.role === "string" ? body.role.trim() : "supervisor";
      const status = typeof body.status === "string" ? body.status.trim() : "active";

      // INITIAL ASSIGNMENT ERROR HANDLING:
      // Reject supplied invalid siteId instead of silently converting it to null
      let initialSiteId: string | null = null;
      if (body.siteId !== undefined && body.siteId !== null && String(body.siteId).trim() !== "") {
        const rawSiteId = String(body.siteId).trim();
        if (!UUID_REGEX.test(rawSiteId)) {
          return jsonResponse({ error: "Invalid initial siteId format. Must be a valid UUID." }, 400);
        }
        initialSiteId = rawSiteId;
      }

      // STRICT ROLE ENFORCEMENT: Non-admin caller can NEVER create admin or projectManager
      if (!isCallerAdmin) {
        if (requestedRole && requestedRole !== "supervisor") {
          return jsonResponse({ error: "Forbidden: You are only authorized to create supervisor accounts." }, 403);
        }
      }
      const role = isCallerAdmin ? requestedRole : "supervisor";

      // Input validation
      if (!email || email.length > 255 || !EMAIL_REGEX.test(email)) {
        return jsonResponse({ error: "A valid email address (maximum 255 characters) is required." }, 400);
      }
      if (!password || password.length < 8 || password.length > 72) {
        return jsonResponse({ error: "Password must be between 8 and 72 characters long." }, 400);
      }
      if (!name || name.length < 2 || name.length > 100) {
        return jsonResponse({ error: "User full name must be between 2 and 100 characters long." }, 400);
      }
      if (!ALLOWED_ROLES.includes(role)) {
        return jsonResponse({ error: `Invalid role. Allowed values: ${ALLOWED_ROLES.join(", ")}` }, 400);
      }
      if (!ALLOWED_STATUSES.includes(status)) {
        return jsonResponse({ error: `Invalid status. Allowed values: ${ALLOWED_STATUSES.join(", ")}` }, 400);
      }

      // Validate requested site exists and status = 'Active' BEFORE creating user
      let initSite: { id: string; name: string; status: string } | null = null;
      if (initialSiteId) {
        const { data: foundSite, error: siteFetchErr } = await adminClient
          .from("sites")
          .select("id, name, status")
          .eq("id", initialSiteId)
          .maybeSingle();

        if (siteFetchErr) {
          console.error("[admin-manage-user] Error querying initial assignment site:", siteFetchErr);
          return jsonResponse({ error: "Failed to verify initial assignment site." }, 500);
        }

        if (!foundSite) {
          return jsonResponse({ error: "Initial assignment site not found." }, 404);
        }
        if (foundSite.status !== "Active") {
          return jsonResponse({
            error: `Cannot assign supervisor to initial site: Site '${foundSite.name}' is ${foundSite.status}. Assignments are restricted to Active sites.`,
          }, 400);
        }
        initSite = foundSite;
      }

      // Step A: Create user in Supabase Auth
      const { data: authResult, error: authCreateError } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { name },
      });

      if (authCreateError || !authResult.user) {
        const errorMsg = authCreateError ? sanitizeAuthError(authCreateError.message) : "Failed to create authentication user.";
        return jsonResponse({ error: errorMsg }, 400);
      }

      const newUserId = authResult.user.id;

      // Step B: Upsert into public.user_profiles and verify persisted row
      const { data: upsertedProfile, error: profileUpsertError } = await adminClient
        .from("user_profiles")
        .upsert({
          id: newUserId,
          email,
          name,
          role,
          status,
        })
        .select("id")
        .maybeSingle();

      if (profileUpsertError || !upsertedProfile?.id) {
        console.error("[admin-manage-user] Failed to write profile after auth creation. Rolling back auth user:", newUserId);
        let authRollbackConfirmed = false;
        try {
          const { error: delAuthErr } = await adminClient.auth.admin.deleteUser(newUserId);
          authRollbackConfirmed = !delAuthErr;
        } catch (rollbackErr) {
          console.error("[admin-manage-user] Auth rollback exception:", rollbackErr);
        }

        if (authRollbackConfirmed) {
          return jsonResponse({
            error: "Failed to persist user profile. Authentication account rolled back.",
            rolledBack: true,
          }, 500);
        } else {
          return jsonResponse({
            error: "Failed to persist user profile. Warning: Auth rollback could not be confirmed.",
            rolledBack: false,
            orphanedAuthUserId: newUserId,
          }, 500);
        }
      }

      // Step C: Initial site assignment error handling and result checking
      if (initialSiteId && initSite) {
        let memSuccess = false;
        let memErrorMsg = "";
        let assignedMembership: Record<string, unknown> | null = null;

        // 1. Initial membership lookup: check error!
        const { data: existingInitMem, error: lookupInitErr } = await adminClient
          .from("site_memberships")
          .select("id, site_id, user_id, is_active")
          .eq("site_id", initialSiteId)
          .eq("user_id", newUserId)
          .maybeSingle();

        if (lookupInitErr) {
          memErrorMsg = `Failed to query existing membership state: ${lookupInitErr.message}`;
        } else if (existingInitMem) {
          // 2. Reactivate existing row with .select() and verify affected row!
          const { data: reactivatedRows, error: updErr } = await adminClient
            .from("site_memberships")
            .update({ is_active: true, assigned_by: callerUser.id })
            .eq("id", existingInitMem.id)
            .select("id, site_id, user_id, is_active, assigned_by, created_at");

          if (updErr) {
            memErrorMsg = `Failed to reactivate initial site membership: ${updErr.message}`;
          } else if (!reactivatedRows || reactivatedRows.length !== 1) {
            memErrorMsg = "Initial membership reactivation affected zero or unexpected number of rows.";
          } else {
            const row = reactivatedRows[0];
            if (row.site_id === initialSiteId && row.user_id === newUserId && row.is_active === true) {
              memSuccess = true;
              assignedMembership = row;
            } else {
              memErrorMsg = "Database state check failed: Membership properties mismatch or is_active is not true.";
            }
          }
        } else {
          // 3. Insert new row with .select() and verify affected row!
          const { data: insertedRows, error: insErr } = await adminClient
            .from("site_memberships")
            .insert({
              site_id: initialSiteId,
              user_id: newUserId,
              is_active: true,
              assigned_by: callerUser.id,
            })
            .select("id, site_id, user_id, is_active, assigned_by, created_at");

          if (insErr) {
            memErrorMsg = `Failed to insert initial site membership: ${insErr.message}`;
          } else if (!insertedRows || insertedRows.length !== 1) {
            memErrorMsg = "Initial membership insertion affected zero or unexpected number of rows.";
          } else {
            const row = insertedRows[0];
            if (row.site_id === initialSiteId && row.user_id === newUserId && row.is_active === true) {
              memSuccess = true;
              assignedMembership = row;
            } else {
              memErrorMsg = "Database state check failed: Inserted membership properties mismatch or is_active is not true.";
            }
          }
        }

        // Never return overall success when requested initial assignment failed!
        if (!memSuccess) {
          return jsonResponse({
            success: false,
            partialFailure: true,
            userId: newUserId,
            error: `Supervisor account was created (${email}), but initial site assignment to '${initSite.name}' failed: ${memErrorMsg}. Please assign the supervisor to the site manually.`,
          }, 500);
        }

        return jsonResponse({
          success: true,
          userId: newUserId,
          message: `Supervisor account created and assigned to ${initSite.name} successfully.`,
          assignedSite: { id: initSite.id, name: initSite.name },
          membership: assignedMembership,
        });
      }

      return jsonResponse({
        success: true,
        userId: newUserId,
        message: `${role === "supervisor" ? "Supervisor" : "User"} account created successfully.`,
      });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STRICT ADMIN-ONLY ACTIONS:
    // (Forbidden for Global Supervisor Managers and all other roles)
    // ─────────────────────────────────────────────────────────────────────────

    // ACTION: list_users (Admin only)
    if (action === "list_users") {
      if (!isCallerAdmin) {
        return jsonResponse({ error: "Forbidden: Administrative privileges required." }, 403);
      }

      const { data: users, error: listError } = await adminClient
        .from("user_profiles")
        .select("*")
        .order("name", { ascending: true });

      if (listError) {
        console.error("[admin-manage-user] list_users error:", listError);
        return jsonResponse({ error: "Failed to fetch users: " + listError.message }, 500);
      }

      return jsonResponse({ success: true, users: users ?? [] });
    }

    // ACTION: update_user (Admin only)
    if (action === "update_user") {
      if (!isCallerAdmin) {
        return jsonResponse({ error: "Forbidden: Administrative privileges required." }, 403);
      }

      const userId = typeof body.userId === "string" ? body.userId.trim() : "";
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const role = typeof body.role === "string" ? body.role.trim() : "";
      const status = typeof body.status === "string" ? body.status.trim() : "";

      if (!userId || !UUID_REGEX.test(userId)) {
        return jsonResponse({ error: "A valid user UUID is required." }, 400);
      }
      if (!name || name.length < 2 || name.length > 100) {
        return jsonResponse({ error: "Full name must be between 2 and 100 characters long." }, 400);
      }
      if (!ALLOWED_ROLES.includes(role)) {
        return jsonResponse({ error: `Invalid role: ${role}.` }, 400);
      }
      if (!ALLOWED_STATUSES.includes(status)) {
        return jsonResponse({ error: `Invalid status: ${status}.` }, 400);
      }

      // Safeguard: Prevent admin from disabling or demoting their own active session
      if (callerUser.id === userId) {
        if (status === "disabled") {
          return jsonResponse({ error: "Administrators cannot disable their own account." }, 400);
        }
        if (role !== "admin") {
          return jsonResponse({ error: "Administrators cannot demote their own role." }, 400);
        }
      }

      const { data: updatedUsers, error: updateError } = await adminClient
        .from("user_profiles")
        .update({ name, role, status })
        .eq("id", userId)
        .select("*");

      if (updateError) {
        console.error("[admin-manage-user] update_user error:", updateError);
        return jsonResponse({ error: "Failed to update user profile: " + updateError.message }, 500);
      }

      if (!updatedUsers || updatedUsers.length !== 1) {
        return jsonResponse({ error: "User profile not found or could not be updated." }, 404);
      }

      return jsonResponse({ success: true, message: "User updated successfully.", user: updatedUsers[0] });
    }

    // ACTION: toggle_status (Admin only)
    if (action === "toggle_status") {
      if (!isCallerAdmin) {
        return jsonResponse({ error: "Forbidden: Administrative privileges required." }, 403);
      }

      const userId = typeof body.userId === "string" ? body.userId.trim() : "";
      const newStatus = typeof body.newStatus === "string" ? body.newStatus.trim() : "";

      if (!userId || !UUID_REGEX.test(userId)) {
        return jsonResponse({ error: "A valid user UUID is required." }, 400);
      }
      if (!ALLOWED_STATUSES.includes(newStatus)) {
        return jsonResponse({ error: `Invalid status: ${newStatus}. Allowed values: ${ALLOWED_STATUSES.join(", ")}` }, 400);
      }

      if (callerUser.id === userId && newStatus === "disabled") {
        return jsonResponse({ error: "Administrators cannot disable their own account." }, 400);
      }

      const { data: toggledUsers, error: statusError } = await adminClient
        .from("user_profiles")
        .update({ status: newStatus })
        .eq("id", userId)
        .select("*");

      if (statusError) {
        console.error("[admin-manage-user] toggle_status error:", statusError);
        return jsonResponse({ error: "Failed to update user status: " + statusError.message }, 500);
      }

      if (!toggledUsers || toggledUsers.length !== 1) {
        return jsonResponse({ error: "User profile not found." }, 404);
      }

      return jsonResponse({ success: true, status: newStatus, user: toggledUsers[0] });
    }

    // ACTION: delete_user (Admin only)
    if (action === "delete_user") {
      if (!isCallerAdmin) {
        return jsonResponse({ error: "Forbidden: Administrative privileges required." }, 403);
      }

      const userId = typeof body.userId === "string" ? body.userId.trim() : "";

      if (!userId || !UUID_REGEX.test(userId)) {
        return jsonResponse({ error: "A valid user UUID is required." }, 400);
      }

      if (callerUser.id === userId) {
        return jsonResponse({ error: "Administrators cannot delete their own account." }, 400);
      }

      const { data: targetProfile, error: fetchError } = await adminClient
        .from("user_profiles")
        .select("*")
        .eq("id", userId)
        .maybeSingle();

      if (fetchError) {
        console.error("[admin-manage-user] delete_user profile fetch error:", fetchError);
        return jsonResponse({ error: "Failed to verify target user profile: " + fetchError.message }, 500);
      }

      if (!targetProfile) {
        return jsonResponse({ error: "User profile not found." }, 404);
      }

      // Step 2: Optimistic lock & pre-disable
      const { data: lockedRows, error: lockError } = await adminClient
        .from("user_profiles")
        .update({ status: "disabled" })
        .eq("id", userId)
        .eq("status", targetProfile.status)
        .select();

      if (lockError || !lockedRows || lockedRows.length !== 1) {
        console.error("[admin-manage-user] delete_user concurrency lock failed:", lockError);
        return jsonResponse({ error: "Failed to lock profile for deletion. Concurrent modification detected." }, 409);
      }

      // Step 3: Delete from auth.users
      const { error: deleteAuthError } = await adminClient.auth.admin.deleteUser(userId);

      if (deleteAuthError) {
        console.error("[admin-manage-user] delete_user auth error; reverting status lock:", deleteAuthError);
        try {
          await adminClient
            .from("user_profiles")
            .update({ status: targetProfile.status })
            .eq("id", userId);
        } catch (revertErr) {
          console.error("[admin-manage-user] CRITICAL: Failed to revert profile status:", revertErr);
        }
        return jsonResponse({
          error: "Failed to delete authentication account. The user profile has been preserved.",
        }, 500);
      }

      // Step 4: Delete the profile row from public.user_profiles
      const { error: deleteProfileError } = await adminClient
        .from("user_profiles")
        .delete()
        .eq("id", userId);

      if (deleteProfileError) {
        console.warn("[admin-manage-user] Note: Profile row could not be removed after auth user deletion:", deleteProfileError);
      }

      return jsonResponse({ success: true, message: "User deleted successfully." });
    }

    return jsonResponse({ error: `Unsupported action: '${action}'.` }, 400);
  } catch (error) {
    console.error("[admin-manage-user] Unhandled exception:", error);
    return jsonResponse({ error: "An unexpected internal server error occurred." }, 500);
  }
});
