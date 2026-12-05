"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  MapPin,
  UserCog,
  UserPlus,
  UserMinus,
  ClipboardCheck,
  CheckCircle2,
  Trash2,
  Pencil,
  Undo2,
  Lock,
  UserCheck,
  Save,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import {
  deleteSite,
  fetchSiteById,
  toggleSiteCompletion,
  updateSite,
  type SiteFormPayload,
} from "@/lib/data/sites";
import {
  assignWorkerToSite,
  fetchWorkers,
  fetchWorkersAvailableForSite,
  formatWorkerSitesLabel,
  unassignWorkerFromSite,
} from "@/lib/data/workers";
import {
  fetchAttendanceRange,
  fetchSupervisorAttendance,
  fetchSupervisorsForSite,
  saveSupervisorAttendance,
  upsertSiteAttendance,
  type SupervisorSiteCandidate,
} from "@/lib/data/attendance";
import {
  assignSupervisorToSite,
  createSupervisorAccount,
  deactivateSupervisorAssignment,
} from "@/lib/data/supervisor-management";
import {
  SITE_STATUSES,
  SUPERVISOR_ATTENDANCE_STATUSES,
  type AttendanceStatus,
  type SiteAttendanceRecord,
  type SiteRecord,
  type SupervisorAttendanceStatus,
  type WorkerRecord,
} from "@/types/database";
import { formatDisplayDate, getErrorMessage, todayIsoDate } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge, Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { siteFormSchema, extractFieldErrors } from "@/lib/validation/schemas";
import {
  EmptyState,
  ErrorBanner,
  LoadingTable,
} from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";

type SiteTab = "workers" | "mark" | "history" | "weekly";

export default function SiteDetailPage() {
  const params = useParams();
  const router = useRouter();
  const siteId = String(params.id ?? "");
  const { user, isPmOrAdmin, canAddSupervisors, canManageSites, refreshSites } = useAuth();
  const toast = useToast();

  const [site, setSite] = useState<SiteRecord | null>(null);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [siteSupervisors, setSiteSupervisors] = useState<SupervisorSiteCandidate[]>([]);
  const [history, setHistory] = useState<SiteAttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<SiteTab>("workers");

  // Assign worker modal
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [unassignedWorkers, setUnassignedWorkers] = useState<WorkerRecord[]>([]);
  const [loadingUnassigned, setLoadingUnassigned] = useState(false);

  // Assign / Register Supervisor modal
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [supModalMode, setSupModalMode] = useState<"assign" | "create">("assign");
  const [busySupervisorId, setBusySupervisorId] = useState<string | null>(null);
  const [newSupName, setNewSupName] = useState("");
  const [newSupEmail, setNewSupEmail] = useState("");
  const [newSupPassword, setNewSupPassword] = useState("");
  const [creatingSup, setCreatingSup] = useState(false);

  // Supervisor daily attendance draft
  const [supAttDraft, setSupAttDraft] = useState<
    Record<string, { status: SupervisorAttendanceStatus; remarks: string }>
  >({});
  const [savingSupAtt, setSavingSupAtt] = useState(false);
  const [showAllSupervisorsForAtt, setShowAllSupervisorsForAtt] = useState(true);

  // Edit site modal
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState<SiteFormPayload>({
    name: "",
    location: "",
    project_manager: "",
    status: "Active",
    progress: 0,
  });
  const [savingSite, setSavingSite] = useState(false);
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingSite, setDeletingSite] = useState(false);

  // Quick Mark Attendance state
  const [attendanceMap, setAttendanceMap] = useState<Record<string, AttendanceStatus>>({});
  const [savingAttendance, setSavingAttendance] = useState(false);

  const loadAll = useCallback(async () => {
    if (!siteId) return;
    setLoading(true);
    setError(null);
    try {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      const startIso = thirtyDaysAgo.toISOString().slice(0, 10);

      const today = todayIsoDate();

      const [siteData, workersData, historyData, supCandRes, supAttRes] = await Promise.all([
        fetchSiteById(siteId),
        fetchWorkers(siteId),
        fetchAttendanceRange(startIso, undefined, { siteId }),
        isPmOrAdmin
          ? fetchSupervisorsForSite(siteId).catch(() => ({ tableReady: true, supervisors: [] }))
          : Promise.resolve({ tableReady: true, supervisors: [] as SupervisorSiteCandidate[] }),
        isPmOrAdmin
          ? fetchSupervisorAttendance(today).catch(() => ({ tableReady: true, records: [] }))
          : Promise.resolve({ tableReady: true, records: [] }),
      ]);

      setSite(siteData);
      setWorkers(workersData);
      setHistory(historyData);
      setSiteSupervisors(supCandRes.supervisors);

      const initialMap: Record<string, AttendanceStatus> = {};
      for (const w of workersData) {
        initialMap[w.id] = "Present";
      }
      setAttendanceMap(initialMap);

      const initialSupDraft: Record<string, { status: SupervisorAttendanceStatus; remarks: string }> = {};
      for (const sup of supCandRes.supervisors) {
        const existing = supAttRes.records.find((r) => r.supervisor_id === sup.id);
        initialSupDraft[sup.id] = {
          status: existing?.status ?? "Present",
          remarks: existing?.remarks ?? "",
        };
      }
      setSupAttDraft(initialSupDraft);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to load site details."));
    } finally {
      setLoading(false);
    }
  }, [isPmOrAdmin, siteId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const assignedSupervisors = useMemo(
    () => siteSupervisors.filter((s) => s.isAssignedToSite),
    [siteSupervisors]
  );
  const unassignedSupervisors = useMemo(
    () => siteSupervisors.filter((s) => !s.isAssignedToSite),
    [siteSupervisors]
  );

  const weeklySummary = useMemo(() => {
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    const cutoff = weekAgo.toISOString().slice(0, 10);
    const counts = new Map<string, { name: string; present: number; halfDay: number; absent: number }>();

    for (const r of history) {
      if (r.attendance_date < cutoff) continue;
      const key = r.worker_id;
      const entry = counts.get(key) ?? {
        name: r.workers?.name ?? "Unknown Worker",
        present: 0,
        halfDay: 0,
        absent: 0,
      };
      if (r.status === "Present") entry.present += 1;
      else if (r.status === "Half Day") entry.halfDay += 1;
      else entry.absent += 1;
      counts.set(key, entry);
    }

    return Array.from(counts.values()).sort((a, b) => b.present - a.present);
  }, [history]);

  async function openSupervisorModal() {
    setSupModalMode("assign");
    setSupModalOpen(true);
    try {
      const res = await fetchSupervisorsForSite(siteId);
      setSiteSupervisors(res.supervisors);
    } catch (err) {
      toast.error(getErrorMessage(err, "Could not load supervisor directory."));
    }
  }

  async function handleAssignSupervisor(sup: SupervisorSiteCandidate) {
    if (!site) return;
    setBusySupervisorId(sup.id);
    try {
      await assignSupervisorToSite(sup.id, site.id, site.name, sup.name);
      toast.success(`Assigned supervisor ${sup.name} to ${site.name}.`);
      setSupModalOpen(false);
      await loadAll();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to assign supervisor."));
    } finally {
      setBusySupervisorId(null);
    }
  }

  async function handleRemoveSupervisor(sup: SupervisorSiteCandidate) {
    if (!site) return;
    setBusySupervisorId(sup.id);
    try {
      await deactivateSupervisorAssignment(sup.id, site.id, site.name, sup.name);
      toast.success(`Removed supervisor ${sup.name} from ${site.name}.`);
      await loadAll();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to remove supervisor."));
    } finally {
      setBusySupervisorId(null);
    }
  }

  async function handleCreateAndAssignSupervisor(e: React.FormEvent) {
    e.preventDefault();
    if (!site || !canAddSupervisors) return;
    setCreatingSup(true);
    try {
      await createSupervisorAccount({
        name: newSupName.trim(),
        email: newSupEmail.trim(),
        password: newSupPassword,
        initialSiteId: site.id,
      });
      toast.success(`Created & assigned supervisor ${newSupName.trim()} to ${site.name}.`);
      setNewSupName("");
      setNewSupEmail("");
      setNewSupPassword("");
      setSupModalOpen(false);
      await loadAll();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to register supervisor."));
    } finally {
      setCreatingSup(false);
    }
  }

  async function handleSaveSupervisorAttendance() {
    if (!site || !isPmOrAdmin) return;
    const baseList = showAllSupervisorsForAtt ? siteSupervisors : assignedSupervisors;
    const eligible = baseList.filter((s) => s.id !== user?.id);
    if (eligible.length === 0) {
      toast.info("No eligible active supervisors to mark.");
      return;
    }
    const today = todayIsoDate();
    setSavingSupAtt(true);
    try {
      await saveSupervisorAttendance(
        eligible.map((s) => ({
          supervisorId: s.id,
          supervisorName: s.name,
          siteId: site.id,
          siteName: site.name,
          dateStr: today,
          status: supAttDraft[s.id]?.status ?? "Present",
          remarks: supAttDraft[s.id]?.remarks ?? "",
        }))
      );
      toast.success(`Saved today's attendance for ${eligible.length} supervisor(s).`);
      await loadAll();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to save supervisor attendance."));
    } finally {
      setSavingSupAtt(false);
    }
  }

  async function openAssignModal() {
    setAssignModalOpen(true);
    setLoadingUnassigned(true);
    try {
      const list = await fetchWorkersAvailableForSite(siteId);
      setUnassignedWorkers(list);
    } catch (err) {
      toast.error(getErrorMessage(err, "Could not fetch available workers."));
    } finally {
      setLoadingUnassigned(false);
    }
  }

  async function handleAssign(worker: WorkerRecord) {
    if (!site) return;
    try {
      await assignWorkerToSite(worker, site.id, site.name);
      toast.success(`Assigned ${worker.name} to ${site.name}.`);
      setAssignModalOpen(false);
      await loadAll();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to assign worker."));
    }
  }

  async function handleUnassign(worker: WorkerRecord) {
    if (!site) return;
    try {
      await unassignWorkerFromSite(worker, site.id, site.name);
      toast.success(`Removed ${worker.name} from ${site.name}.`);
      await loadAll();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to unassign worker."));
    }
  }

  async function handleToggleComplete() {
    if (!site) return;
    try {
      const updated = await toggleSiteCompletion(site);
      setSite(updated);
      await refreshSites();
      toast.success(
        updated.status === "Completed"
          ? "Site marked as Completed."
          : "Site reopened as Active."
      );
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to update site status."));
    }
  }

  async function handleDeleteSite() {
    if (!site) return;
    setDeletingSite(true);
    try {
      await deleteSite(site.id, site.name);
      toast.success("Site deleted.");
      setDeleteDialogOpen(false);
      await refreshSites();
      router.replace("/sites");
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to delete site."));
    } finally {
      setDeletingSite(false);
    }
  }

  function openEdit() {
    if (!site) return;
    setEditErrors({});
    setEditForm({
      name: site.name,
      location: site.location ?? "",
      project_manager: site.project_manager ?? "",
      status: site.status || "Active",
      progress: Number(site.progress ?? 0),
    });
    setEditOpen(true);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!site) return;
    const parsed = siteFormSchema.safeParse(editForm);
    if (!parsed.success) {
      setEditErrors(extractFieldErrors(parsed.error));
      return;
    }
    setEditErrors({});
    setSavingSite(true);
    try {
      const updated = await updateSite(site.id, parsed.data);
      setSite(updated);
      setEditOpen(false);
      await refreshSites();
      toast.success("Site updated.");
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to update site."));
    } finally {
      setSavingSite(false);
    }
  }

  async function handleSaveAttendance() {
    if (!site || workers.length === 0) return;
    const today = todayIsoDate();

    // Enforce business rule: Supervisor attendance is managed by Project Manager / Admin
    const permittedWorkers = workers.filter(
      (w) => isPmOrAdmin || (w.role ?? "").toLowerCase() !== "supervisor"
    );

    if (permittedWorkers.length === 0) {
      toast.error("No workers eligible for marking by your role.");
      return;
    }

    setSavingAttendance(true);
    try {
      await upsertSiteAttendance(
        permittedWorkers.map((w) => ({
          worker_id: w.id,
          site_id: site.id,
          attendance_date: today,
          status: attendanceMap[w.id] ?? "Present",
        })),
        site.name,
        today
      );
      toast.success("Attendance saved for today.");
      await loadAll();
      setActiveTab("history");
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to save attendance."));
    } finally {
      setSavingAttendance(false);
    }
  }

  if (loading) {
    return <LoadingTable rows={6} />;
  }

  if (!site) {
    return (
      <div>
        <Link
          href="/sites"
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-[#5D4037] hover:text-[#2D1B14]"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Sites
        </Link>
        {error && <ErrorBanner message={error} onRetry={loadAll} />}
        <EmptyState
          icon={Building2}
          title="Site Not Found"
          description="This site does not exist or you do not have permission to view it."
        />
      </div>
    );
  }

  const progress = Number(site.progress ?? 0);
  const isCompleted = site.status === "Completed";

  return (
    <div>
      <Link
        href="/sites"
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#6F4E37] hover:text-[#2D1B14]"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Construction Sites
      </Link>

      {error && <ErrorBanner message={error} onRetry={loadAll} />}

      {/* Site Header Summary Card */}
      <Card className="mb-6">
        <CardContent className="p-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#6D28D9]/12 border border-[#6D28D9]/25 text-[#6D28D9]">
                <Building2 className="h-6 w-6" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-xl font-bold text-[#2D1B14]">{site.name}</h1>
                  <StatusBadge status={site.status} />
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-4 text-xs text-[#6F4E37]">
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" />
                    {site.location || "No location specified"}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <UserCog className="h-3.5 w-3.5" />
                    Manager: {site.project_manager || "Unassigned"}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isPmOrAdmin && (
                <>
                  <Button variant="outline" size="sm" onClick={openSupervisorModal}>
                    <UserCheck className="h-3.5 w-3.5" />
                    Assign Supervisor
                  </Button>
                  <Button variant="outline" size="sm" onClick={openAssignModal}>
                    <UserPlus className="h-3.5 w-3.5" />
                    Assign Worker
                  </Button>
                </>
              )}
              {canManageSites && (
                <>
                  <Button variant="outline" size="sm" onClick={openEdit}>
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleToggleComplete}
                  >
                    {isCompleted ? (
                      <>
                        <Undo2 className="h-3.5 w-3.5" />
                        Mark Active
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        Mark Complete
                      </>
                    )}
                  </Button>
                </>
              )}
              {isPmOrAdmin && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setDeleteDialogOpen(true)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </Button>
              )}
            </div>
          </div>

          <div className="mt-5 border-t border-[rgba(111,78,55,0.12)] pt-4">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-[#6F4E37]">Site Progress</span>
              <span className="font-bold text-[#2D1B14]">{progress}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#6F4E37]/15">
              <div
                className={`h-full rounded-full ${isCompleted ? "bg-emerald-600" : "bg-gradient-to-r from-[#6D28D9] to-[#8B5CF6]"}`}
                style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Tabs */}
      <div className="mb-5 flex flex-wrap gap-1.5 border-b border-[rgba(111,78,55,0.16)] pb-3">
        {(
          [
            { id: "workers", label: `Team (${assignedSupervisors.length + workers.length})` },
            { id: "mark", label: "Mark Attendance Today" },
            { id: "history", label: `Attendance History (${history.length})` },
            { id: "weekly", label: "Weekly Summary" },
          ] as Array<{ id: SiteTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === tab.id
                ? "bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] text-white shadow-xs"
                : "bg-[rgba(255,252,247,0.72)] text-[#5D4037] border border-[rgba(111,78,55,0.20)] hover:bg-[#F3E8D8]"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: Assigned Supervisors & Workers */}
      {activeTab === "workers" && (
        <div className="space-y-6">
          {isPmOrAdmin && (
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Site Supervisors ({assignedSupervisors.length})</CardTitle>
                </div>
                <Button size="sm" variant="outline" onClick={openSupervisorModal}>
                  <UserCheck className="h-3.5 w-3.5" />
                  Assign Supervisor
                </Button>
              </CardHeader>
              <CardContent className="p-0">
                {assignedSupervisors.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#8C6D5A]">
                    No supervisors assigned to this site yet.{" "}
                    <button
                      type="button"
                      onClick={openSupervisorModal}
                      className="font-semibold text-[#6D28D9] underline cursor-pointer"
                    >
                      Assign Supervisor
                    </button>{" "}
                    to track daily personal attendance for this site.
                  </div>
                ) : (
                  <div className="divide-y divide-[rgba(111,78,55,0.12)]">
                    {assignedSupervisors.map((sup) => (
                      <div
                        key={sup.id}
                        className="flex items-center justify-between gap-3 px-5 py-3.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-[#2D1B14]">
                            {sup.name}
                          </p>
                          <p className="truncate text-xs text-[#6F4E37]">{sup.email}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant="blue">Supervisor</Badge>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busySupervisorId === sup.id}
                            onClick={() => handleRemoveSupervisor(sup)}
                            title="Remove supervisor from site"
                          >
                            <UserMinus className="h-4 w-4 text-red-600" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Assigned Workers ({workers.length})</CardTitle>
              {isPmOrAdmin && (
                <Button size="sm" variant="outline" onClick={openAssignModal}>
                  <UserPlus className="h-3.5 w-3.5" />
                  Assign Worker
                </Button>
              )}
            </CardHeader>
          <CardContent className="p-0">
            {workers.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#8C6D5A]">
                No permanent workers are assigned to this site yet. For temporary
                daily labourers, use the{" "}
                <Link href="/attendance" className="font-semibold text-[#6D28D9] underline">
                  Category Headcount
                </Link>{" "}
                tab in Attendance.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {workers.map((w) => (
                  <div
                    key={w.id}
                    className="flex items-center justify-between gap-3 px-5 py-3.5"
                  >
                    <Link
                      href={`/workers/${w.id}`}
                      className="min-w-0 flex-1 hover:text-[#6D28D9]"
                    >
                      <p className="truncate text-sm font-semibold text-[#2D1B14]">
                        {w.name}
                      </p>
                      <p className="text-xs text-[#6F4E37]">
                        {w.role || "Worker"}
                        {w.phone ? ` · ${w.phone}` : ""}
                      </p>
                    </Link>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={w.status} />
                      {isPmOrAdmin && (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleUnassign(w)}
                          title="Unassign from site"
                        >
                          <UserMinus className="h-4 w-4 text-red-600" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        </div>
      )}

      {/* Tab 2: Quick Mark Attendance */}
      {activeTab === "mark" && (
        <div className="space-y-6">
          {isPmOrAdmin && (
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Site Supervisors Attendance — {formatDisplayDate(todayIsoDate())}</CardTitle>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAllSupervisorsForAtt((prev) => !prev)}
                    className="rounded-lg border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.75)] px-2.5 py-1.5 text-[11px] font-semibold text-[#5D4037] hover:bg-[#F3E8D8] cursor-pointer"
                  >
                    {showAllSupervisorsForAtt
                      ? "Showing All Active Supervisors"
                      : "Assigned Only"}
                  </button>
                  <Button size="sm" variant="outline" onClick={openSupervisorModal}>
                    <UserCheck className="h-3.5 w-3.5" />
                    Assign Supervisor
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {(showAllSupervisorsForAtt ? siteSupervisors : assignedSupervisors).length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[rgba(111,78,55,0.24)] bg-[rgba(255,250,242,0.55)] p-5 text-center text-xs text-[#6F4E37]">
                    No active supervisors available yet.{" "}
                    <button
                      type="button"
                      onClick={openSupervisorModal}
                      className="font-semibold text-[#6D28D9] underline cursor-pointer"
                    >
                      Add or Assign a Supervisor
                    </button>{" "}
                    to mark their daily attendance here.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {(showAllSupervisorsForAtt ? siteSupervisors : assignedSupervisors).map((sup) => {
                      const isSelf = sup.id === user?.id;
                      const current = supAttDraft[sup.id]?.status ?? "Present";
                      const remarks = supAttDraft[sup.id]?.remarks ?? "";

                      return (
                        <div
                          key={sup.id}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,250,242,0.62)] p-3.5 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="truncate text-sm font-semibold text-[#2D1B14]">
                                {sup.name}
                              </p>
                              {sup.isAssignedToSite ? (
                                <Badge variant="blue">Assigned Supervisor</Badge>
                              ) : (
                                <Badge variant="warning">Any Site (Daily)</Badge>
                              )}
                            </div>
                            <p className="truncate text-xs text-[#6F4E37]">{sup.email}</p>
                          </div>

                          {isSelf ? (
                            <div className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-700 border border-amber-200">
                              <Lock className="h-3.5 w-3.5" />
                              Self-marking prohibited
                            </div>
                          ) : (
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                              <div className="flex flex-wrap gap-1.5">
                                {SUPERVISOR_ATTENDANCE_STATUSES.map((st) => {
                                  const active = current === st;
                                  const activeCls =
                                    st === "Present"
                                      ? "bg-emerald-600 text-white border-emerald-600"
                                      : st === "Half Day"
                                      ? "bg-amber-500 text-white border-amber-500"
                                      : st === "Absent"
                                      ? "bg-red-600 text-white border-red-600"
                                      : "bg-purple-600 text-white border-purple-600";
                                  return (
                                    <button
                                      key={st}
                                      type="button"
                                      onClick={() =>
                                        setSupAttDraft((prev) => ({
                                          ...prev,
                                          [sup.id]: {
                                            status: st,
                                            remarks: prev[sup.id]?.remarks ?? "",
                                          },
                                        }))
                                      }
                                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                                        active
                                          ? activeCls
                                          : "border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.72)] text-[#5D4037] hover:bg-[#F3E8D8]"
                                      }`}
                                    >
                                      {st}
                                    </button>
                                  );
                                })}
                              </div>
                              <input
                                type="text"
                                placeholder="Remarks (optional)"
                                value={remarks}
                                onChange={(e) =>
                                  setSupAttDraft((prev) => ({
                                    ...prev,
                                    [sup.id]: {
                                      status: prev[sup.id]?.status ?? "Present",
                                      remarks: e.target.value,
                                    },
                                  }))
                                }
                                className="h-8 rounded-lg border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.85)] px-2.5 text-xs text-[#2D1B14] placeholder:text-[#8C6D5A] focus:border-[#6D28D9] focus:outline-none"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {(showAllSupervisorsForAtt ? siteSupervisors : assignedSupervisors).some(
                      (s) => s.id !== user?.id
                    ) && (
                      <div className="pt-2">
                        <Button
                          onClick={handleSaveSupervisorAttendance}
                          loading={savingSupAtt}
                          className="w-full sm:w-auto"
                        >
                          <Save className="h-4 w-4" />
                          Save Supervisor Attendance
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Permanent Site Workers — {formatDisplayDate(todayIsoDate())}</CardTitle>
              </div>
              <Link href="/attendance">
                <Button size="sm" variant="outline">
                  Category Headcount Mode
                </Button>
              </Link>
            </CardHeader>
          <CardContent>
            {workers.length === 0 ? (
              <EmptyState
                icon={ClipboardCheck}
                title="No Assigned Workers"
                description="Assign permanent workers to this site or switch to Daily Workforce Category Counts in the Attendance module."
              />
            ) : (
              <div className="space-y-3">
                {workers.map((w) => {
                  const isSupWorker = (w.role ?? "").toLowerCase() === "supervisor";
                  const lockedForRole = isSupWorker && !isPmOrAdmin;
                  const current = attendanceMap[w.id] ?? "Present";

                  return (
                    <div
                      key={w.id}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,250,242,0.58)] p-3.5 sm:flex-row sm:items-center"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-semibold text-[#2D1B14]">
                            {w.name}
                          </p>
                          {isSupWorker && <Badge variant="blue">Supervisor</Badge>}
                        </div>
                        <p className="text-xs text-[#6F4E37]">{w.role || "Worker"}</p>
                      </div>

                      {lockedForRole ? (
                        <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#6F4E37]/10 px-3 py-1.5 text-xs text-[#5D4037]">
                          <Lock className="h-3.5 w-3.5" />
                          Managed by Project Manager
                        </div>
                      ) : (
                        <div className="flex gap-1.5">
                          {(["Present", "Half Day", "Absent"] as AttendanceStatus[]).map(
                            (st) => {
                              const active = current === st;
                              const activeCls =
                                st === "Present"
                                  ? "bg-emerald-600 text-white border-emerald-600"
                                  : st === "Half Day"
                                  ? "bg-amber-500 text-white border-amber-500"
                                  : "bg-red-600 text-white border-red-600";
                              return (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() =>
                                    setAttendanceMap((prev) => ({ ...prev, [w.id]: st }))
                                  }
                                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                                    active
                                      ? activeCls
                                      : "border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.72)] text-[#5D4037] hover:bg-[#F3E8D8]"
                                  }`}
                                >
                                  {st}
                                </button>
                              );
                            }
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                <div className="pt-3">
                  <Button
                    onClick={handleSaveAttendance}
                    loading={savingAttendance}
                    className="w-full sm:w-auto"
                  >
                    <ClipboardCheck className="h-4 w-4" />
                    Save Today&apos;s Attendance
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
        </div>
      )}

      {/* Tab 3: History */}
      {activeTab === "history" && (
        <Card>
          <CardHeader>
            <CardTitle>Last 30 Days Attendance History</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {history.length === 0 ? (
              <p className="p-8 text-center text-xs text-[#8C6D5A]">
                No attendance records found for this site in the past 30 days.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-[rgba(111,78,55,0.15)] bg-[rgba(242,231,216,0.68)] text-xs font-semibold uppercase text-[#5D4037]">
                    <tr>
                      <th className="px-5 py-3">Date</th>
                      <th className="px-5 py-3">Worker</th>
                      <th className="px-5 py-3">Role</th>
                      <th className="px-5 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {history.map((r) => (
                      <tr key={r.id} className="hover:bg-[#6D28D9]/5">
                        <td className="px-5 py-3 text-xs font-medium text-[#5D4037]">
                          {formatDisplayDate(r.attendance_date)}
                        </td>
                        <td className="px-5 py-3 font-medium text-[#2D1B14]">
                          {r.workers?.name ?? "Unknown"}
                        </td>
                        <td className="px-5 py-3 text-xs text-[#6F4E37]">
                          {r.workers?.role ?? "—"}
                        </td>
                        <td className="px-5 py-3">
                          <StatusBadge status={r.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Tab 4: Weekly Summary */}
      {activeTab === "weekly" && (
        <Card>
          <CardHeader>
            <CardTitle>Last 7 Days Attendance Summary</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {weeklySummary.length === 0 ? (
              <p className="p-8 text-center text-xs text-[#8C6D5A]">
                No attendance logged in the last 7 days.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {weeklySummary.map((row) => (
                  <div
                    key={row.name}
                    className="flex items-center justify-between px-5 py-3.5"
                  >
                    <div>
                      <p className="text-sm font-semibold text-[#2D1B14]">{row.name}</p>
                      <p className="text-xs text-[#6F4E37]">
                        Present: {row.present} · Half Day: {row.halfDay} · Absent:{" "}
                        {row.absent}
                      </p>
                    </div>
                    <Badge variant="success">{row.present} Present Days</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Assign / Register Supervisor Modal */}
      <Modal
        open={supModalOpen}
        onClose={() => setSupModalOpen(false)}
        title={`Manage Supervisors — ${site.name}`}
        description={
          canAddSupervisors
            ? "Assign an existing supervisor or create a new supervisor account directly for this site."
            : "Select an active supervisor to deploy to this site."
        }
      >
        {canAddSupervisors && (
          <div className="mb-4 flex gap-2 border-b border-[rgba(111,78,55,0.14)] pb-3">
            <button
              type="button"
              onClick={() => setSupModalMode("assign")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                supModalMode === "assign"
                  ? "bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] text-white"
                  : "border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.75)] text-[#5D4037]"
              }`}
            >
              Assign Existing ({unassignedSupervisors.length})
            </button>
            <button
              type="button"
              onClick={() => setSupModalMode("create")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                supModalMode === "create"
                  ? "bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] text-white"
                  : "border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.75)] text-[#5D4037]"
              }`}
            >
              + Create &amp; Assign New
            </button>
          </div>
        )}

        {supModalMode === "create" && canAddSupervisors ? (
          <form onSubmit={handleCreateAndAssignSupervisor} className="space-y-3.5">
            <Input
              label="Full Name *"
              required
              placeholder="e.g. Ramesh Kumar"
              value={newSupName}
              onChange={(e) => setNewSupName(e.target.value)}
            />
            <Input
              label="Email Address *"
              type="email"
              required
              placeholder="supervisor@tsrbuilders.com"
              value={newSupEmail}
              onChange={(e) => setNewSupEmail(e.target.value)}
            />
            <Input
              label="Temporary Password (min 8 chars) *"
              type="password"
              required
              minLength={8}
              placeholder="••••••••"
              value={newSupPassword}
              onChange={(e) => setNewSupPassword(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setSupModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={creatingSup}>
                Create &amp; Assign Supervisor
              </Button>
            </div>
          </form>
        ) : unassignedSupervisors.length === 0 ? (
          <div className="space-y-3 py-4 text-center text-xs text-[#6F4E37]">
            <p>
              No unassigned active supervisor login accounts are available.
            </p>
            {canAddSupervisors ? (
              <Button size="sm" onClick={() => setSupModalMode("create")}>
                Create &amp; Assign New Supervisor
              </Button>
            ) : (
              <p className="text-[11px] text-[#8C6D5A]">
                Ask an Administrator to register a supervisor login account, or add a field supervisor in{" "}
                <Link href="/workers" className="font-semibold text-[#6D28D9] underline">
                  Workers
                </Link>
                .
              </p>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[rgba(111,78,55,0.12)] max-h-80 overflow-y-auto">
            {unassignedSupervisors.map((sup) => (
              <div
                key={sup.id}
                className="flex items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#2D1B14]">
                    {sup.name}
                  </p>
                  <p className="truncate text-xs text-[#6F4E37]">{sup.email}</p>
                </div>
                <Button
                  size="sm"
                  loading={busySupervisorId === sup.id}
                  onClick={() => handleAssignSupervisor(sup)}
                >
                  Assign
                </Button>
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* Assign Worker Modal */}
      <Modal
        open={assignModalOpen}
        onClose={() => setAssignModalOpen(false)}
        title="Assign Worker to Site"
        description={`Select any worker or field supervisor to assign to ${site.name} (supports multiple sites).`}
      >
        {loadingUnassigned ? (
          <p className="py-6 text-center text-xs text-[#8C6D5A]">Loading workers…</p>
        ) : unassignedWorkers.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#8C6D5A]">
            All registered workers are already assigned to this site. Add a worker in the Workers section first.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {unassignedWorkers.map((w) => {
              const currentSitesLabel = formatWorkerSitesLabel(w);
              return (
                <div
                  key={w.id}
                  className="flex items-center justify-between gap-3 py-3"
                >
                  <div>
                    <p className="text-sm font-semibold text-[#2D1B14]">{w.name}</p>
                    <p className="text-xs text-[#6F4E37]">
                      {w.role || "Worker"} {w.phone ? `· ${w.phone}` : ""}
                      {currentSitesLabel !== "Unassigned" ? ` · Currently: ${currentSitesLabel}` : ""}
                    </p>
                  </div>
                  <Button size="sm" onClick={() => handleAssign(w)}>
                    Assign
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Edit Site Modal */}
      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit Site"
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <Input
            label="Site Name *"
            required
            error={editErrors.name}
            value={editForm.name}
            onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
          />
          <Input
            label="Location"
            error={editErrors.location}
            value={editForm.location}
            onChange={(e) =>
              setEditForm({ ...editForm, location: e.target.value })
            }
          />
          <Input
            label="Project Manager"
            error={editErrors.project_manager}
            value={editForm.project_manager}
            onChange={(e) =>
              setEditForm({ ...editForm, project_manager: e.target.value })
            }
          />
          <div className="grid grid-cols-2 gap-4">
            <Select
              label="Status"
              value={editForm.status}
              onChange={(e) =>
                setEditForm({ ...editForm, status: e.target.value })
              }
            >
              {SITE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
            <Input
              label="Progress (%)"
              type="number"
              min={0}
              max={100}
              error={editErrors.progress}
              value={editForm.progress}
              onChange={(e) =>
                setEditForm({
                  ...editForm,
                  progress: Number(e.target.value) || 0,
                })
              }
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={savingSite}>
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        onConfirm={handleDeleteSite}
        loading={deletingSite}
        title="Delete Construction Site"
        description={`Are you sure you want to permanently delete "${site.name}"? Associated workers and attendance records will remain unlinked.`}
        confirmLabel="Delete Site"
      />
    </div>
  );
}

