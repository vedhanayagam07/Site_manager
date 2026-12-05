import { createClient } from "@/lib/supabase/client";
import { logActivity } from "@/lib/data/activity-logs";
import type { WorkerRecord } from "@/types/database";

function isMissingRelationOrRpcError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = String((err as { code?: unknown }).code ?? "");
  const msg = String((err as { message?: unknown }).message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "42883" ||
    code === "PGRST202" ||
    code === "PGRST205" ||
    msg.includes("could not find") ||
    msg.includes("does not exist") ||
    msg.includes("schema cache")
  );
}

export function getWorkerSiteIds(worker: Pick<WorkerRecord, "site_id" | "site_ids">): string[] {
  const base = worker.site_ids && worker.site_ids.length > 0
    ? worker.site_ids
    : worker.site_id
    ? [worker.site_id]
    : [];
  return Array.from(new Set(base.filter(Boolean)));
}

export function formatWorkerSitesLabel(
  worker: Pick<WorkerRecord, "site_names" | "assigned_site" | "site_id">,
  siteNameById?: Map<string, string>
): string {
  if (worker.site_names && worker.site_names.length > 0) {
    return worker.site_names.join(", ");
  }
  if (worker.site_id && siteNameById?.has(worker.site_id)) {
    return siteNameById.get(worker.site_id)!;
  }
  return worker.assigned_site?.trim() || "Unassigned";
}

async function hydrateWorkerSiteAssignments(
  workers: WorkerRecord[]
): Promise<WorkerRecord[]> {
  if (workers.length === 0) return [];
  const supabase = createClient();
  const ids = workers.map((w) => w.id);

  const { data: links, error: linkErr } = await supabase
    .from("worker_site_assignments")
    .select("worker_id, site_id, sites(id, name)")
    .in("worker_id", ids)
    .order("created_at", { ascending: true });

  if (linkErr) {
    // Graceful pre-migration fallback
    if (isMissingRelationOrRpcError(linkErr)) {
      return workers.map((w) => ({
        ...w,
        site_ids: w.site_id ? [w.site_id] : [],
        site_names: w.assigned_site
          ? w.assigned_site.split(",").map((s) => s.trim()).filter(Boolean)
          : [],
      }));
    }
    throw linkErr;
  }

  const byWorker = new Map<string, Array<{ id: string; name: string }>>();
  for (const row of links ?? []) {
    const wid = String((row as { worker_id: string }).worker_id);
    const sid = String((row as { site_id: string }).site_id);
    const joined = (row as { sites?: { name?: string | null } | Array<{ name?: string | null }> | null }).sites;
    const sname = Array.isArray(joined)
      ? joined[0]?.name ?? ""
      : joined?.name ?? "";

    const list = byWorker.get(wid) ?? [];
    if (!list.some((item) => item.id === sid)) {
      list.push({ id: sid, name: sname });
    }
    byWorker.set(wid, list);
  }

  return workers.map((w) => {
    const assigned = byWorker.get(w.id) ?? [];
    if (assigned.length === 0 && w.site_id) {
      assigned.push({
        id: w.site_id,
        name: w.assigned_site?.split(",")[0]?.trim() || "",
      });
    }
    const siteIds = assigned.map((a) => a.id);
    const siteNames = assigned.map((a) => a.name).filter(Boolean);
    return {
      ...w,
      site_ids: siteIds,
      site_names: siteNames,
      assigned_site: siteNames.length > 0 ? siteNames.join(", ") : w.assigned_site,
    };
  });
}

export async function fetchWorkers(siteId?: string): Promise<WorkerRecord[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("workers")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) throw error;
  const hydrated = await hydrateWorkerSiteAssignments((data ?? []) as WorkerRecord[]);
  if (!siteId) return hydrated;

  return hydrated.filter((w) => getWorkerSiteIds(w).includes(siteId));
}

export async function fetchWorkersAvailableForSite(
  siteId: string
): Promise<WorkerRecord[]> {
  const all = await fetchWorkers();
  return all
    .filter((w) => !getWorkerSiteIds(w).includes(siteId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function fetchUnassignedWorkers(): Promise<WorkerRecord[]> {
  const all = await fetchWorkers();
  return all
    .filter((w) => getWorkerSiteIds(w).length === 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function fetchWorkerById(id: string): Promise<WorkerRecord | null> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("workers")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;
  const hydrated = await hydrateWorkerSiteAssignments([data as WorkerRecord]);
  return hydrated[0] ?? null;
}

export async function syncWorkerSites(
  workerId: string,
  siteIds: string[],
  fallbackSiteNames?: string[]
): Promise<{ siteIds: string[]; siteNames: string[]; assignedSite: string | null }> {
  const supabase = createClient();
  const uniqueIds = Array.from(new Set(siteIds.filter(Boolean)));

  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    "sync_worker_site_assignments",
    {
      p_worker_id: workerId,
      p_site_ids: uniqueIds,
    }
  );

  if (!rpcErr && rpcData && typeof rpcData === "object") {
    const res = rpcData as {
      site_ids?: string[];
      site_names?: string[];
      assigned_site?: string | null;
    };
    return {
      siteIds: res.site_ids ?? uniqueIds,
      siteNames: res.site_names ?? fallbackSiteNames ?? [],
      assignedSite: res.assigned_site ?? null,
    };
  }

  if (rpcErr && !isMissingRelationOrRpcError(rpcErr)) {
    throw rpcErr;
  }

  // Fallback for environments before 20261206 migration
  let resolvedNames = fallbackSiteNames ?? [];
  if (uniqueIds.length > 0 && resolvedNames.length === 0) {
    const { data: siteRows } = await supabase
      .from("sites")
      .select("id, name")
      .in("id", uniqueIds);
    const nameMap = new Map((siteRows ?? []).map((s) => [s.id as string, s.name as string]));
    resolvedNames = uniqueIds.map((id) => nameMap.get(id) ?? "").filter(Boolean);
  }

  const assignedText = resolvedNames.length > 0 ? resolvedNames.join(", ") : null;

  const { error: delErr } = await supabase
    .from("worker_site_assignments")
    .delete()
    .eq("worker_id", workerId);

  if (delErr && !isMissingRelationOrRpcError(delErr)) throw delErr;

  if (!delErr && uniqueIds.length > 0) {
    const { error: insErr } = await supabase
      .from("worker_site_assignments")
      .insert(uniqueIds.map((sid) => ({ worker_id: workerId, site_id: sid })));
    if (insErr && !isMissingRelationOrRpcError(insErr)) throw insErr;
  }

  const { data: updRows, error: updErr } = await supabase
    .from("workers")
    .update({
      site_id: uniqueIds[0] ?? null,
      assigned_site: assignedText,
    })
    .eq("id", workerId)
    .select("id");

  if (updErr) throw updErr;
  if (!updRows || updRows.length === 0) {
    throw new Error(
      "Permission denied or worker not accessible. Site assignment was blocked by database policy."
    );
  }

  return {
    siteIds: uniqueIds,
    siteNames: resolvedNames,
    assignedSite: assignedText,
  };
}

export interface WorkerFormPayload {
  name: string;
  phone: string;
  role: string;
  skill: string;
  status: string;
  site_id: string | null;
  assigned_site: string | null;
  site_ids?: string[];
  site_names?: string[];
}

export async function createWorker(payload: WorkerFormPayload): Promise<WorkerRecord> {
  const supabase = createClient();
  const initialIds =
    payload.site_ids && payload.site_ids.length > 0
      ? Array.from(new Set(payload.site_ids.filter(Boolean)))
      : payload.site_id
      ? [payload.site_id]
      : [];

  const { data, error } = await supabase
    .from("workers")
    .insert({
      name: payload.name.trim(),
      phone: payload.phone.trim(),
      role: payload.role,
      skill: payload.skill,
      status: payload.status,
      site_id: initialIds[0] ?? null,
      assigned_site: payload.assigned_site,
    })
    .select()
    .single();

  if (error) throw error;
  const created = data as WorkerRecord;

  if (initialIds.length > 0) {
    await syncWorkerSites(created.id, initialIds, payload.site_names);
  }

  await logActivity({
    action: "Worker Created",
    module: "Workers",
    description: `Created worker: ${payload.name.trim()} (${payload.role})`,
  });

  return (await fetchWorkerById(created.id)) ?? created;
}

export async function updateWorker(
  id: string,
  payload: Partial<WorkerFormPayload>
): Promise<WorkerRecord> {
  const supabase = createClient();
  const updateBody: Record<string, unknown> = {};
  if (payload.name !== undefined) updateBody.name = payload.name.trim();
  if (payload.phone !== undefined) updateBody.phone = payload.phone.trim();
  if (payload.role !== undefined) updateBody.role = payload.role;
  if (payload.skill !== undefined) updateBody.skill = payload.skill;
  if (payload.status !== undefined) updateBody.status = payload.status;

  if (Object.keys(updateBody).length > 0) {
    const { data, error } = await supabase
      .from("workers")
      .update(updateBody)
      .eq("id", id)
      .select("id");

    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error(
        "Permission denied or worker not found. Your account cannot update this worker."
      );
    }
  }

  if (payload.site_ids !== undefined) {
    await syncWorkerSites(id, payload.site_ids, payload.site_names);
  } else if (payload.site_id !== undefined) {
    await syncWorkerSites(
      id,
      payload.site_id ? [payload.site_id] : [],
      payload.assigned_site ? [payload.assigned_site] : []
    );
  }

  const refreshed = await fetchWorkerById(id);
  if (!refreshed) {
    throw new Error("Updated worker could not be retrieved.");
  }

  await logActivity({
    action: "Worker Updated",
    module: "Workers",
    description: `Updated worker: ${refreshed.name}${
      refreshed.assigned_site ? ` (Sites: ${refreshed.assigned_site})` : ""
    }`,
  });

  return refreshed;
}

export async function assignWorkerToSite(
  worker: WorkerRecord,
  siteId: string | null,
  siteName: string | null
): Promise<void> {
  const currentIds = getWorkerSiteIds(worker);
  const currentNames = worker.site_names ?? (worker.assigned_site ? [worker.assigned_site] : []);

  if (siteId) {
    const nextIds = Array.from(new Set([...currentIds, siteId]));
    const nextNames = siteName
      ? Array.from(new Set([...currentNames, siteName]))
      : currentNames;
    await syncWorkerSites(worker.id, nextIds, nextNames);
  } else {
    await syncWorkerSites(worker.id, []);
  }

  await logActivity({
    action: siteId ? "Worker Assigned" : "Worker Unassigned",
    module: "Sites",
    description: siteId
      ? `Assigned ${worker.name} to site ${siteName ?? siteId}`
      : `Unassigned ${worker.name} from all sites`,
  });
}

export async function unassignWorkerFromSite(
  worker: WorkerRecord,
  siteIdToRemove: string,
  siteName?: string | null
): Promise<void> {
  const nextIds = getWorkerSiteIds(worker).filter((id) => id !== siteIdToRemove);
  await syncWorkerSites(worker.id, nextIds);

  await logActivity({
    action: "Worker Unassigned",
    module: "Sites",
    description: `Removed ${worker.name} from site ${siteName ?? siteIdToRemove}`,
  });
}

export async function deleteWorker(id: string, workerName: string): Promise<void> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("workers")
    .delete()
    .eq("id", id)
    .select("id");

  if (error) throw error;
  if (!data || data.length === 0) {
    throw new Error(
      "Permission denied or worker not found. Only authorized Administrators can delete workers."
    );
  }

  await logActivity({
    action: "Worker Deleted",
    module: "Workers",
    description: `Deleted worker: ${workerName}`,
  });
}
