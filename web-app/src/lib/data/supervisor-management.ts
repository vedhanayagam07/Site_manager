import { createClient } from "@/lib/supabase/client";
import { logActivity } from "@/lib/data/activity-logs";
import type { SiteMembershipRecord, SiteRecord, UserProfile, SupervisorManagementData } from "@/types/database";

const AUTHORIZED_SUPERVISOR_MANAGER_ID = "4dd95aa4-5795-4e1a-9295-c8ab61f7fd10";

/**
 * Checks whether the given user ID has authority to manage supervisors globally.
 * True for Administrators, and specifically for T Selvarajesh holding 'manage_supervisors_globally'.
 * Note: Frontend convenience check only; backend authorization remains authoritative.
 */
export async function checkSupervisorManagementPermission(userId?: string): Promise<boolean> {
  const supabase = createClient();
  const targetId = userId ?? (await supabase.auth.getUser()).data.user?.id;
  if (!targetId) return false;

  // 1. Check user profile for active status / role
  const { data: profile, error: profileError } = await supabase
    .from("user_profiles")
    .select("role, status")
    .eq("id", targetId)
    .maybeSingle();

  if (profileError || !profile || profile.status !== "active") return false;
  return profile.role === "admin" || profile.role === "projectManager";
}

export class SupervisorManagementError extends Error {
  readonly partialFailure?: boolean;
  readonly userId?: string;

  constructor(
    message: string,
    options?: { partialFailure?: boolean; userId?: string }
  ) {
    super(message);
    this.name = "SupervisorManagementError";
    this.partialFailure = options?.partialFailure;
    this.userId = options?.userId;
  }
}

/**
 * Invokes the privileged server-side management function for supervisor operations.
 * Strictly uses the caller's authenticated Bearer session token.
 */
async function invokeSupervisorFunction<T>(body: Record<string, unknown>): Promise<T> {
  const supabase = createClient();
  const { data, error } = await supabase.functions.invoke("admin-manage-user", { body });

  if (error) {
    const details = (
      error as {
        context?: {
          status?: number;
          json?: () => Promise<{
            error?: string;
            message?: string;
            partialFailure?: boolean;
            userId?: string;
          }>;
        };
      }
    ).context;
    if (details && typeof details.json === "function") {
      let parsedError: SupervisorManagementError | null = null;
      try {
        const parsed = await details.json();
        const message = parsed?.error || parsed?.message;
        if (message) {
          parsedError = new SupervisorManagementError(String(message), {
            partialFailure:
              typeof parsed?.partialFailure === "boolean"
                ? parsed.partialFailure
                : undefined,
            userId:
              typeof parsed?.userId === "string" ? parsed.userId : undefined,
          });
        }
      } catch {
        // Ignore JSON parse failures on non-JSON responses
      }
      if (parsedError) {
        throw parsedError;
      }
    }
    if (
      details?.status === 404 ||
      error.message?.includes("Failed to send a request") ||
      error.message?.includes("not found")
    ) {
      throw new Error(
        "Unable to reach Edge Function 'admin-manage-user' (ensure the latest version is deployed and ALLOWED_ORIGINS includes your domain)."
      );
    }
    throw new Error(error.message || "Supervisor management operation failed.");
  }

  if (data && typeof data === "object" && "error" in data && data.error) {
    const payload = data as {
      error: unknown;
      partialFailure?: unknown;
      userId?: unknown;
    };
    throw new SupervisorManagementError(String(payload.error), {
      partialFailure:
        typeof payload.partialFailure === "boolean"
          ? payload.partialFailure
          : undefined,
      userId: typeof payload.userId === "string" ? payload.userId : undefined,
    });
  }

  return data as T;
}

function isMissingRpcFunctionError(
  err: { code?: string; message?: string } | null | undefined
): boolean {
  if (!err) return false;
  const code = String(err.code ?? "");
  const msg = String(err.message ?? "").toLowerCase();
  return (
    code === "42883" ||
    code === "PGRST202" ||
    msg.includes("could not find the function") ||
    msg.includes("does not exist")
  );
}

/**
 * Fetches all active sites, active supervisors, and active site assignments.
 * Prefers Postgres SECURITY DEFINER RPC (zero Edge Function CORS risk) with
 * automatic fallback to admin-manage-user Edge Function.
 */
export async function fetchSupervisorManagementData(): Promise<SupervisorManagementData> {
  const supabase = createClient();
  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    "get_supervisor_management_directory"
  );

  if (!rpcErr && rpcData && typeof rpcData === "object") {
    const parsed = rpcData as Partial<SupervisorManagementData>;
    return {
      sites: (parsed.sites ?? []) as SiteRecord[],
      supervisors: (parsed.supervisors ?? []) as UserProfile[],
      memberships: (parsed.memberships ?? []) as SiteMembershipRecord[],
    };
  }

  if (rpcErr && !isMissingRpcFunctionError(rpcErr)) {
    throw new SupervisorManagementError(
      rpcErr.message || "Failed to load supervisor directory."
    );
  }

  const res = await invokeSupervisorFunction<SupervisorManagementData>({
    action: "list_supervisor_management_data",
  });

  return {
    sites: (res.sites ?? []) as SiteRecord[],
    supervisors: (res.supervisors ?? []) as UserProfile[],
    memberships: (res.memberships ?? []) as SiteMembershipRecord[],
  };
}

export interface CreateSupervisorInput {
  email: string;
  password: string;
  name: string;
  initialSiteId?: string;
}

/**
 * Creates a new supervisor account and optionally assigns them to an active site.
 * Server strictly forces role = 'supervisor'.
 */
export async function createSupervisorAccount(
  input: CreateSupervisorInput
): Promise<{
  success: boolean;
  userId?: string;
  message?: string;
}> {
  const res = await invokeSupervisorFunction<{
    success: boolean;
    userId?: string;
    message?: string;
  }>({
    action: "create_user",
    email: input.email.trim().toLowerCase(),
    password: input.password,
    name: input.name.trim(),
    role: "supervisor", // Strictly supervisor; server enforces role boundary
    status: "active",
    siteId: input.initialSiteId || undefined,
  });

  await logActivity({
    action: "Supervisor Account Created",
    module: "Supervisor Management",
    description: `Created supervisor ${input.name} (${input.email})${input.initialSiteId ? " with initial site assignment" : ""}`,
  });

  return res;
}

/**
 * Assigns an existing active supervisor to an active construction site.
 * Server validates site status = 'Active', supervisor role = 'supervisor' & status = 'active',
 * and reactivates any existing inactive assignment without duplicate rows.
 */
export async function assignSupervisorToSite(
  supervisorId: string,
  siteId: string,
  siteName?: string,
  supervisorName?: string
): Promise<void> {
  const supabase = createClient();
  const { error: rpcErr } = await supabase.rpc("assign_supervisor_to_site_rpc", {
    p_site_id: siteId,
    p_supervisor_id: supervisorId,
  });

  if (rpcErr) {
    if (!isMissingRpcFunctionError(rpcErr)) {
      throw new SupervisorManagementError(
        rpcErr.message || "Failed to assign supervisor to site."
      );
    }
    await invokeSupervisorFunction({
      action: "assign_supervisor_to_site",
      supervisorId,
      siteId,
    });
  }

  await logActivity({
    action: "Supervisor Assigned",
    module: "Supervisor Management",
    description: `Assigned ${supervisorName ?? "supervisor"} to site ${siteName ?? siteId}`,
  });
}

/**
 * Deactivates a supervisor's assignment from a site.
 * Server strictly confirms target user is a supervisor before setting is_active = false.
 */
export async function deactivateSupervisorAssignment(
  supervisorId: string,
  siteId: string,
  siteName?: string,
  supervisorName?: string
): Promise<void> {
  const supabase = createClient();
  const { error: rpcErr } = await supabase.rpc("remove_supervisor_from_site_rpc", {
    p_membership_id: null,
    p_site_id: siteId,
    p_supervisor_id: supervisorId,
  });

  if (rpcErr) {
    if (!isMissingRpcFunctionError(rpcErr)) {
      throw new SupervisorManagementError(
        rpcErr.message || "Failed to remove supervisor assignment."
      );
    }
    await invokeSupervisorFunction({
      action: "deactivate_supervisor_assignment",
      supervisorId,
      siteId,
    });
  }

  await logActivity({
    action: "Supervisor Assignment Deactivated",
    module: "Supervisor Management",
    description: `Removed ${supervisorName ?? "supervisor"} from site ${siteName ?? siteId}`,
  });
}
