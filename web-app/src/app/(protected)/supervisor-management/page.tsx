"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Building2,
  Users,
  UserPlus,
  ShieldCheck,
  AlertCircle,
  RefreshCw,
  Plus,
  CheckCircle2,
  Check,
  X,
  ExternalLink,
  Lock,
} from "lucide-react";
import Link from "next/link";
import { useAuth } from "@/context/auth-context";
import { useToast } from "@/components/ui/toast";
import {
  fetchSupervisorManagementData,
  createSupervisorAccount,
  assignSupervisorToSite,
  deactivateSupervisorAssignment,
} from "@/lib/data/supervisor-management";
import type { SiteRecord, UserProfile, SiteMembershipRecord } from "@/types/database";
import { getErrorMessage } from "@/lib/utils";

export default function SupervisorManagementPage() {
  const { user, isAdmin, canAddSupervisors, hasSupervisorManagementPermission } = useAuth();
  const toast = useToast();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [sites, setSites] = useState<SiteRecord[]>([]);
  const [supervisors, setSupervisors] = useState<UserProfile[]>([]);
  const [memberships, setMemberships] = useState<SiteMembershipRecord[]>([]);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);

  // Create form state
  const [createName, setCreateName] = useState("");
  const [createEmail, setCreateEmail] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [createInitialSiteIds, setCreateInitialSiteIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  // Assign form state
  const [assignMode, setAssignMode] = useState<"by_supervisor" | "by_site">("by_supervisor");
  const [assignSupervisorId, setAssignSupervisorId] = useState("");
  const [assignSupervisorIds, setAssignSupervisorIds] = useState<string[]>([]);
  const [assignSiteId, setAssignSiteId] = useState("");
  const [assignSiteIds, setAssignSiteIds] = useState<string[]>([]);
  const [assigning, setAssigning] = useState(false);

  // Deactivate action state
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const data = await fetchSupervisorManagementData();
      setSites(data.sites || []);
      setSupervisors(data.supervisors || []);
      setMemberships(data.memberships || []);
    } catch (err) {
      console.error("[SupervisorManagement] Error loading data:", err);
      setError(getErrorMessage(err, "Failed to load supervisor management directory."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (hasSupervisorManagementPermission) {
      loadData();
    } else {
      setLoading(false);
    }
  }, [hasSupervisorManagementPermission, loadData]);

  // Derived: map siteId -> active supervisors
  const siteSupervisorsMap = useMemo(() => {
    const map = new Map<string, UserProfile[]>();
    const supervisorMap = new Map<string, UserProfile>(supervisors.map((s) => [s.id, s]));

    for (const site of sites) {
      map.set(site.id, []);
    }

    for (const m of memberships) {
      if (m.is_active && map.has(m.site_id)) {
        const sup = supervisorMap.get(m.user_id);
        if (sup) {
          map.get(m.site_id)!.push(sup);
        }
      }
    }
    return map;
  }, [sites, supervisors, memberships]);

  // Derived: map supervisorId -> assigned site names
  const supervisorSitesMap = useMemo(() => {
    const map = new Map<string, string[]>();
    const siteNameMap = new Map<string, string>(sites.map((s) => [s.id, s.name]));

    for (const s of supervisors) {
      map.set(s.id, []);
    }

    for (const m of memberships) {
      if (m.is_active && map.has(m.user_id)) {
        const sName = siteNameMap.get(m.site_id);
        if (sName) {
          map.get(m.user_id)!.push(sName);
        }
      }
    }
    return map;
  }, [supervisors, memberships, sites]);

  function toggleIdInList(list: string[], id: string): string[] {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  }

  function openDeployForSupervisor(supervisorId: string) {
    setAssignMode("by_supervisor");
    setAssignSupervisorId(supervisorId);
    const currentSiteIds = supervisorId
      ? memberships.filter((m) => m.user_id === supervisorId).map((m) => m.site_id)
      : [];
    setAssignSiteIds(Array.from(new Set(currentSiteIds)));
    setShowAssignModal(true);
  }

  function openAssignForSite(siteId: string) {
    setAssignMode("by_site");
    setAssignSiteId(siteId);
    const currentSupIds = siteId
      ? memberships.filter((m) => m.site_id === siteId).map((m) => m.user_id)
      : [];
    setAssignSupervisorIds(Array.from(new Set(currentSupIds)));
    setShowAssignModal(true);
  }

  async function handleCreateSupervisor(e: React.FormEvent) {
    e.preventDefault();
    if (!createName.trim() || !createEmail.trim() || !createPassword) {
      toast.error("Please fill in all required fields.");
      return;
    }
    if (createPassword.length < 8) {
      toast.error("Password must be at least 8 characters long.");
      return;
    }

    setCreating(true);
    try {
      const created = await createSupervisorAccount({
        name: createName,
        email: createEmail,
        password: createPassword,
        initialSiteId: createInitialSiteIds[0] || undefined,
      });

      let extraFailures = 0;
      if (createInitialSiteIds.length > 1) {
        let supId = created.userId;
        if (!supId) {
          const fresh = await fetchSupervisorManagementData().catch(() => null);
          const match = fresh?.supervisors.find(
            (s) => s.email.toLowerCase() === createEmail.trim().toLowerCase()
          );
          supId = match?.id;
        }
        if (supId) {
          for (const extraSiteId of createInitialSiteIds.slice(1)) {
            const targetSite = sites.find((s) => s.id === extraSiteId);
            try {
              await assignSupervisorToSite(
                supId,
                extraSiteId,
                targetSite?.name,
                createName.trim()
              );
            } catch {
              extraFailures += 1;
            }
          }
        } else {
          extraFailures = createInitialSiteIds.length - 1;
        }
      }

      if (extraFailures > 0) {
        toast.error(
          `Supervisor ${createName.trim()} created, but ${extraFailures} additional site assignment(s) failed.`
        );
      } else if (createInitialSiteIds.length > 0) {
        toast.success(
          `Supervisor ${createName.trim()} created and assigned to ${createInitialSiteIds.length} site${createInitialSiteIds.length === 1 ? "" : "s"}!`
        );
      } else {
        toast.success(`Supervisor ${createName.trim()} created successfully!`);
      }
      setShowCreateModal(false);
      setCreateName("");
      setCreateEmail("");
      setCreatePassword("");
      setCreateInitialSiteIds([]);
      await loadData();
    } catch (err) {
      const isPartialFailure = Boolean(
        err &&
          typeof err === "object" &&
          "partialFailure" in err &&
          (err as { partialFailure?: unknown }).partialFailure === true
      );
      const partialUserId =
        err &&
        typeof err === "object" &&
        "userId" in err &&
        typeof (err as { userId?: unknown }).userId === "string"
          ? (err as { userId: string }).userId
          : undefined;

      if (isPartialFailure) {
        const baseMessage =
          err instanceof Error && err.message
            ? err.message
            : "Supervisor account was partially created.";
        const detailedMessage =
          partialUserId && !baseMessage.includes(partialUserId)
            ? `${baseMessage} (User ID: ${partialUserId})`
            : baseMessage;
        toast.error(detailedMessage);
        setShowCreateModal(false);
        setCreateName("");
        setCreateEmail("");
        setCreatePassword("");
        setCreateInitialSiteIds([]);
        await loadData();
      } else {
        toast.error(getErrorMessage(err, "Failed to create supervisor account."));
      }
    } finally {
      setCreating(false);
    }
  }

  async function handleAssignSupervisor(e: React.FormEvent) {
    e.preventDefault();
    if (assignMode === "by_supervisor") {
      if (!assignSupervisorId) {
        toast.error("Please select an active supervisor.");
        return;
      }
      setAssigning(true);
      try {
        const targetSup = supervisors.find((s) => s.id === assignSupervisorId);
        const prevSiteIds = Array.from(
          new Set(
            memberships
              .filter((m) => m.user_id === assignSupervisorId)
              .map((m) => m.site_id)
          )
        );
        const toAdd = assignSiteIds.filter((id) => !prevSiteIds.includes(id));
        const toRemove = prevSiteIds.filter((id) => !assignSiteIds.includes(id));
        let failures = 0;

        for (const siteId of toAdd) {
          const targetSite = sites.find((s) => s.id === siteId);
          try {
            await assignSupervisorToSite(
              assignSupervisorId,
              siteId,
              targetSite?.name,
              targetSup?.name
            );
          } catch {
            failures += 1;
          }
        }

        for (const siteId of toRemove) {
          const targetSite = sites.find((s) => s.id === siteId);
          try {
            await deactivateSupervisorAssignment(
              assignSupervisorId,
              siteId,
              targetSite?.name,
              targetSup?.name
            );
          } catch {
            failures += 1;
          }
        }

        if (failures > 0) {
          toast.error(`${failures} site assignment update(s) failed.`);
        } else {
          toast.success(
            `Updated site assignments for ${targetSup?.name || "Supervisor"} (${assignSiteIds.length} active site${assignSiteIds.length === 1 ? "" : "s"}).`
          );
        }
        setShowAssignModal(false);
        setAssignSupervisorId("");
        setAssignSupervisorIds([]);
        setAssignSiteId("");
        setAssignSiteIds([]);
        await loadData();
      } catch (err) {
        toast.error(getErrorMessage(err, "Failed to update supervisor assignments."));
      } finally {
        setAssigning(false);
      }
      return;
    }

    if (!assignSiteId) {
      toast.error("Please select a construction site.");
      return;
    }

    setAssigning(true);
    try {
      const targetSite = sites.find((s) => s.id === assignSiteId);
      const prevSupIds = Array.from(
        new Set(
          memberships
            .filter((m) => m.site_id === assignSiteId)
            .map((m) => m.user_id)
        )
      );
      const toAdd = assignSupervisorIds.filter((id) => !prevSupIds.includes(id));
      const toRemove = prevSupIds.filter((id) => !assignSupervisorIds.includes(id));
      let failures = 0;

      for (const supId of toAdd) {
        const targetSup = supervisors.find((s) => s.id === supId);
        try {
          await assignSupervisorToSite(
            supId,
            assignSiteId,
            targetSite?.name,
            targetSup?.name
          );
        } catch {
          failures += 1;
        }
      }

      for (const supId of toRemove) {
        const targetSup = supervisors.find((s) => s.id === supId);
        try {
          await deactivateSupervisorAssignment(
            supId,
            assignSiteId,
            targetSite?.name,
            targetSup?.name
          );
        } catch {
          failures += 1;
        }
      }

      if (failures > 0) {
        toast.error(`${failures} supervisor assignment update(s) failed.`);
      } else {
        toast.success(
          `Updated supervisor deployments for ${targetSite?.name || "Site"} (${assignSupervisorIds.length} deployed).`
        );
      }
      setShowAssignModal(false);
      setAssignSupervisorId("");
      setAssignSupervisorIds([]);
      setAssignSiteId("");
      setAssignSiteIds([]);
      await loadData();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to update site supervisors."));
    } finally {
      setAssigning(false);
    }
  }

  async function handleDeactivate(supervisorId: string, siteId: string) {
    const targetSite = sites.find((s) => s.id === siteId);
    const targetSup = supervisors.find((s) => s.id === supervisorId);
    const confirmMsg = `Are you sure you want to remove ${targetSup?.name || "this supervisor"} from ${targetSite?.name || "this site"}?`;
    if (!window.confirm(confirmMsg)) return;

    setDeactivatingId(`${supervisorId}_${siteId}`);
    try {
      await deactivateSupervisorAssignment(
        supervisorId,
        siteId,
        targetSite?.name,
        targetSup?.name
      );
      toast.success("Assignment deactivated successfully.");
      await loadData();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to deactivate assignment."));
    } finally {
      setDeactivatingId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#6F4E37]/20 border-t-[#6D28D9]" />
          <p className="text-xs text-[#5D4037]">Loading Global Supervisor Hub…</p>
        </div>
      </div>
    );
  }

  // Permission Access Denied Gate
  if (!hasSupervisorManagementPermission) {
    return (
      <div className="mx-auto max-w-2xl py-16 px-4 text-center">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[rgba(229,107,114,0.12)] border border-[rgba(229,107,114,0.25)] text-[#E56B72]">
          <Lock className="h-7 w-7" />
        </div>
        <h1 className="text-xl font-bold text-[#2D1B14]">Access Restricted</h1>
        <p className="mt-2 text-sm text-[#5D4037]">
          Global Supervisor Management requires active Enterprise Administrator or Project Manager credentials.
        </p>
        <p className="mt-1 text-xs text-[#8C6D5A]">
          Your account ({user?.email || "Current User"}) is not authorized for global supervisor administration.
        </p>
        <div className="mt-6">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white shadow-md shadow-[#6D28D9]/25 hover:from-[#5B21B6] hover:to-[#6D28D9] transition-colors"
          >
            Return to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-12">
      {/* 1. Header & Identity */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#2D1B14]">
              Global Supervisor Hub
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-[rgba(57,185,128,0.28)] bg-[rgba(57,185,128,0.12)] px-2.5 py-0.5 text-xs font-semibold text-[#39B980]">
              <ShieldCheck className="h-3.5 w-3.5" />
              {isAdmin ? "Enterprise Admin" : "Project Manager"}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#5D4037]">
            {canAddSupervisors
              ? "Register supervisor accounts and deploy supervisors across all active construction sites."
              : "Deploy and manage active field supervisors across all active construction sites."}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              setRefreshing(true);
              loadData();
            }}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.75)] backdrop-blur-md px-3 py-2 text-xs font-medium text-[#2D1B14] hover:bg-[#F3E8D8] transition-all disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#6F4E37] ${refreshing ? "animate-spin" : ""}`} />
            Sync
          </button>

          {canAddSupervisors && (
            <button
              type="button"
              onClick={() => {
                setCreateInitialSiteIds([]);
                setShowCreateModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] px-3.5 py-2 text-xs font-semibold text-white shadow-md shadow-[#6D28D9]/25 hover:from-[#5B21B6] hover:to-[#6D28D9] transition-all"
            >
              <UserPlus className="h-4 w-4" />
              Register Supervisor
            </button>
          )}
          <button
            type="button"
            onClick={() => openDeployForSupervisor(supervisors[0]?.id ?? "")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.82)] px-3.5 py-2 text-xs font-semibold text-[#5B21B6] hover:bg-[#6D28D9] hover:text-white hover:border-transparent transition-all"
          >
            <Plus className="h-4 w-4" />
            Deploy to Sites
          </button>
        </div>
      </div>

      {/* Error alert if load failed */}
      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-600/25 bg-red-50/90 p-4 text-xs text-[#7F1D1D]">
          <AlertCircle className="h-5 w-5 shrink-0 text-[#E56B72]" />
          <div className="flex-1">
            <p className="font-semibold text-[#E56B72]">Failed to synchronize supervisor directory</p>
            <p className="mt-0.5 text-[#991B1B]">{error}</p>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="rounded-lg bg-[rgba(229,107,114,0.2)] px-2.5 py-1 text-xs font-medium text-[#E56B72] hover:bg-[rgba(229,107,114,0.3)]"
          >
            Retry
          </button>
        </div>
      )}

      {/* 2. Metrics Bar */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,252,247,0.72)] backdrop-blur-xl p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#6F4E37]">Active Sites</span>
            <Building2 className="h-4 w-4 text-[#6D28D9]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#2D1B14]">{sites.length}</p>
          <p className="mt-1 text-[11px] text-[#8C6D5A]">Automatically dynamically tracked</p>
        </div>

        <div className="rounded-2xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,252,247,0.72)] backdrop-blur-xl p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#6F4E37]">Active Supervisors</span>
            <Users className="h-4 w-4 text-[#39B980]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#2D1B14]">{supervisors.length}</p>
          <p className="mt-1 text-[11px] text-[#8C6D5A]">Registered supervisor accounts</p>
        </div>

        <div className="rounded-2xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,252,247,0.72)] backdrop-blur-xl p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#6F4E37]">Active Site Deployments</span>
            <CheckCircle2 className="h-4 w-4 text-[#E5AD55]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-[#2D1B14]">{memberships.length}</p>
          <p className="mt-1 text-[11px] text-[#8C6D5A]">Active site_memberships links</p>
        </div>
      </div>

      {/* 3. Section: Active Construction Sites & Their Supervisors */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#2D1B14]">
              Active Sites &amp; Assigned Supervisors
            </h2>
            <p className="text-xs text-[#5D4037]">
              Every active site is displayed automatically. Assign supervisors or remove site assignments as needed.
            </p>
          </div>
        </div>

        {sites.length === 0 ? (
          <div className="rounded-2xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,251,245,0.72)] p-8 text-center text-xs text-[#6F4E37]">
            No active construction sites found.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {sites.map((site) => {
              const assignedSups = siteSupervisorsMap.get(site.id) || [];
              return (
                <div
                  key={site.id}
                  className="flex flex-col justify-between rounded-2xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,252,247,0.74)] backdrop-blur-xl p-5 shadow-xs transition-all hover:border-[rgba(109,40,217,0.32)]"
                >
                  <div>
                    {/* Site Header */}
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold text-[#2D1B14]">{site.name}</h3>
                          <span className="inline-flex items-center rounded-full border border-emerald-600/25 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                            Active
                          </span>
                        </div>
                        <p className="text-xs text-[#5D4037]">
                          Location: {site.location || "Not specified"} &bull; PM: {site.project_manager || "Unassigned"}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => openAssignForSite(site.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.82)] px-2.5 py-1 text-xs font-medium text-[#5B21B6] hover:bg-[#6D28D9] hover:text-white hover:border-transparent transition-all"
                      >
                        <Plus className="h-3 w-3" />
                        Assign
                      </button>
                    </div>

                    {/* Assigned Supervisors List */}
                    <div className="mt-4 border-t border-[rgba(111,78,55,0.12)] pt-3.5">
                      <p className="text-[11px] font-medium text-[#8C6D5A] uppercase tracking-wider">
                        Deployed Supervisors ({assignedSups.length})
                      </p>

                      {assignedSups.length === 0 ? (
                        <p className="mt-2 text-xs italic text-[#8C6D5A]">
                          No supervisors currently assigned to this site.
                        </p>
                      ) : (
                        <div className="mt-2.5 space-y-2">
                          {assignedSups.map((sup) => {
                            const isDeactThis = deactivatingId === `${sup.id}_${site.id}`;
                            return (
                              <div
                                key={sup.id}
                                className="flex items-center justify-between rounded-xl border border-[rgba(111,78,55,0.14)] bg-[rgba(247,237,223,0.72)] px-3 py-2 text-xs"
                              >
                                <div>
                                  <p className="font-medium text-[#2D1B14]">{sup.name}</p>
                                  <p className="text-[11px] text-[#6F4E37]">{sup.email}</p>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => handleDeactivate(sup.id, site.id)}
                                  disabled={isDeactThis}
                                  className="rounded-lg border border-[rgba(229,107,114,0.30)] bg-[rgba(229,107,114,0.12)] px-2 py-1 text-[11px] font-medium text-[#E56B72] hover:bg-[rgba(229,107,114,0.22)] transition-colors disabled:opacity-50"
                                >
                                  {isDeactThis ? "Removing…" : "Remove"}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[rgba(111,78,55,0.12)] flex items-center justify-between text-[11px] text-[#8C6D5A]">
                    <span>Site ID: {site.id.slice(0, 8)}…</span>
                    <Link
                      href={`/sites/${site.id}`}
                      className="inline-flex items-center gap-1 text-[#6D28D9] hover:underline"
                    >
                      View Site Details <ExternalLink className="h-3 w-3" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Section: All Active Supervisors Directory */}
      <div className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-[#2D1B14]">
            Supervisors Directory &amp; Assignments
          </h2>
          <p className="text-xs text-[#5D4037]">
            All registered supervisors and their current active site deployments across the company.
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,252,247,0.74)] backdrop-blur-xl shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[rgba(111,78,55,0.15)] bg-[rgba(242,231,216,0.68)] text-[#5D4037]">
                  <th className="py-3 px-4 font-semibold uppercase tracking-wider">Supervisor Name</th>
                  <th className="py-3 px-4 font-semibold uppercase tracking-wider">Email Address</th>
                  <th className="py-3 px-4 font-semibold uppercase tracking-wider">Status</th>
                  <th className="py-3 px-4 font-semibold uppercase tracking-wider">Current Site Deployments</th>
                  <th className="py-3 px-4 text-right font-semibold uppercase tracking-wider">Quick Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(111,78,55,0.10)] text-[#2D1B14]">
                {supervisors.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[#8C6D5A]">
                      No active supervisors registered.
                    </td>
                  </tr>
                ) : (
                  supervisors.map((sup) => {
                    const assignedSiteNames = supervisorSitesMap.get(sup.id) || [];
                    return (
                      <tr key={sup.id} className="hover:bg-[#F3E8D8]/45 transition-colors">
                        <td className="py-3.5 px-4 font-medium">{sup.name}</td>
                        <td className="py-3.5 px-4 text-[#6F4E37]">{sup.email}</td>
                        <td className="py-3.5 px-4">
                          <span className="inline-flex items-center rounded-full border border-emerald-600/25 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                            Active
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          {assignedSiteNames.length === 0 ? (
                            <span className="rounded bg-[#6F4E37]/12 px-2 py-0.5 text-[11px] text-[#5D4037]">
                              Unassigned
                            </span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {assignedSiteNames.map((name, idx) => (
                                <span
                                  key={idx}
                                  className="inline-flex items-center gap-1 rounded bg-[#6D28D9]/12 border border-[#6D28D9]/25 px-2 py-0.5 text-[11px] text-[#5B21B6]"
                                >
                                  {name}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => openDeployForSupervisor(sup.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.82)] px-2.5 py-1 text-xs font-medium text-[#5B21B6] hover:bg-[#6D28D9] hover:text-white hover:border-transparent transition-all"
                          >
                            <Plus className="h-3 w-3" />
                            Manage Sites
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* 5. Modal: Register New Supervisor (Admin & Project Manager; strictly role='supervisor') */}
      {canAddSupervisors && showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-[rgba(111,78,55,0.22)] bg-[linear-gradient(155deg,rgba(255,252,247,0.96),rgba(247,237,223,0.92))] backdrop-blur-2xl p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-[rgba(190,205,225,0.12)]">
              <div className="flex items-center gap-2">
                <UserPlus className="h-5 w-5 text-[#6D28D9]" />
                <h3 className="text-base font-semibold text-[#2D1B14]">Register New Supervisor</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg p-1 text-[#8C6D5A] hover:bg-[#6D28D9]/10 hover:text-[#5B21B6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSupervisor} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#5D4037]">Full Name *</label>
                <input
                  type="text"
                  required
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="e.g. Ramesh Kumar"
                  className="mt-1 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.85)] px-3.5 py-2 text-xs text-[#2D1B14] placeholder-[#8C6D5A] focus:border-[#6D28D9] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5D4037]">Email Address *</label>
                <input
                  type="email"
                  required
                  value={createEmail}
                  onChange={(e) => setCreateEmail(e.target.value)}
                  placeholder="supervisor@tsrbuilders.com"
                  className="mt-1 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.85)] px-3.5 py-2 text-xs text-[#2D1B14] placeholder-[#8C6D5A] focus:border-[#6D28D9] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5D4037]">Temporary Password (min 8 chars) *</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={createPassword}
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.85)] px-3.5 py-2 text-xs text-[#2D1B14] placeholder-[#8C6D5A] focus:border-[#6D28D9] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5D4037]">Role</label>
                <input
                  type="text"
                  disabled
                  value="Supervisor (Fixed)"
                  className="mt-1 w-full rounded-xl border border-[rgba(111,78,55,0.18)] bg-[#EDE0CE]/70 px-3.5 py-2 text-xs text-[#6F4E37] cursor-not-allowed"
                />
                <p className="mt-1 text-[11px] text-[#8C6D5A]">
                  Your global permission strictly authorizes supervisor account provisioning.
                </p>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-[#5D4037]">
                    Initial Active Site Assignments (Multi-Site Optional)
                  </label>
                  {sites.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setCreateInitialSiteIds(
                          createInitialSiteIds.length === sites.length
                            ? []
                            : sites.map((s) => s.id)
                        )
                      }
                      className="text-[11px] font-semibold text-[#6D28D9] hover:underline"
                    >
                      {createInitialSiteIds.length === sites.length
                        ? "Clear all"
                        : "Select all"}
                    </button>
                  )}
                </div>
                {sites.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.7)] px-3 py-2.5 text-[11px] italic text-[#8C6D5A]">
                    No active sites available yet. Supervisor can be assigned to sites once sites are created.
                  </p>
                ) : (
                  <div className="max-h-40 overflow-y-auto grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {sites.map((s) => {
                      const checked = createInitialSiteIds.includes(s.id);
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() =>
                            setCreateInitialSiteIds((prev) =>
                              toggleIdInList(prev, s.id)
                            )
                          }
                          className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all ${
                            checked
                              ? "border-[#6D28D9] bg-[#6D28D9]/10 text-[#5B21B6] font-semibold"
                              : "border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.85)] text-[#2D1B14] hover:bg-[#F3E8D8]/60"
                          }`}
                        >
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                              checked
                                ? "border-[#6D28D9] bg-[#6D28D9] text-white"
                                : "border-[#8C6D5A]/50 bg-white"
                            }`}
                          >
                            {checked && <Check className="h-3 w-3" />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{s.name}</span>
                            <span className="block truncate text-[10px] font-normal text-[#8C6D5A]">
                              {s.location || "Active"}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5 pt-3 border-t border-[rgba(190,205,225,0.12)]">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  disabled={creating}
                  className="rounded-xl border border-[rgba(111,78,55,0.20)] bg-transparent px-4 py-2 text-xs font-medium text-[#5D4037] hover:bg-[#F3E8D8] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white shadow-md shadow-[#6D28D9]/25 hover:from-[#5B21B6] hover:to-[#6D28D9] transition-all disabled:opacity-50"
                >
                  {creating ? "Provisioning…" : "Create Supervisor"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. Modal: Assign Supervisor to Site */}
      {showAssignModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-[rgba(111,78,55,0.22)] bg-[linear-gradient(155deg,rgba(255,252,247,0.96),rgba(247,237,223,0.92))] backdrop-blur-2xl p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-[rgba(190,205,225,0.12)]">
              <div className="flex items-center gap-2">
                <Building2 className="h-5 w-5 text-[#39B980]" />
                <h3 className="text-base font-semibold text-[#2D1B14]">
                  {assignMode === "by_supervisor"
                    ? "Manage Supervisor Site Assignments"
                    : "Assign Supervisors to Site"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAssignModal(false)}
                className="rounded-lg p-1 text-[#8C6D5A] hover:bg-[#6D28D9]/10 hover:text-[#5B21B6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleAssignSupervisor} className="mt-4 space-y-4">
              {assignMode === "by_supervisor" ? (
                <>
                  <div>
                    <label className="block text-xs font-medium text-[#5D4037]">
                      Select Active Supervisor *
                    </label>
                    <select
                      required
                      value={assignSupervisorId}
                      onChange={(e) => {
                        const supId = e.target.value;
                        setAssignSupervisorId(supId);
                        const current = supId
                          ? memberships
                              .filter((m) => m.user_id === supId)
                              .map((m) => m.site_id)
                          : [];
                        setAssignSiteIds(Array.from(new Set(current)));
                      }}
                      className="mt-1 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.85)] px-3.5 py-2 text-xs text-[#2D1B14] focus:border-[#6D28D9] focus:outline-none"
                    >
                      <option value="">— Select Supervisor —</option>
                      {supervisors.map((sup) => (
                        <option key={sup.id} value={sup.id}>
                          {sup.name} ({sup.email})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-medium text-[#5D4037]">
                        Active Sites (Select one or more)
                      </label>
                      {sites.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setAssignSiteIds(
                              assignSiteIds.length === sites.length
                                ? []
                                : sites.map((s) => s.id)
                            )
                          }
                          className="text-[11px] font-semibold text-[#6D28D9] hover:underline"
                        >
                          {assignSiteIds.length === sites.length
                            ? "Clear all"
                            : "Select all"}
                        </button>
                      )}
                    </div>
                    {sites.length === 0 ? (
                      <p className="text-[11px] italic text-[#8C6D5A]">
                        No active construction sites available.
                      </p>
                    ) : (
                      <div className="max-h-52 overflow-y-auto grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {sites.map((s) => {
                          const checked = assignSiteIds.includes(s.id);
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() =>
                                setAssignSiteIds((prev) =>
                                  toggleIdInList(prev, s.id)
                                )
                              }
                              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all ${
                                checked
                                  ? "border-[#6D28D9] bg-[#6D28D9]/10 text-[#5B21B6] font-semibold"
                                  : "border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.85)] text-[#2D1B14] hover:bg-[#F3E8D8]/60"
                              }`}
                            >
                              <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                  checked
                                    ? "border-[#6D28D9] bg-[#6D28D9] text-white"
                                    : "border-[#8C6D5A]/50 bg-white"
                                }`}
                              >
                                {checked && <Check className="h-3 w-3" />}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate">{s.name}</span>
                                <span className="block truncate text-[10px] font-normal text-[#8C6D5A]">
                                  {s.location || "Active"}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-medium text-[#5D4037]">
                      Select Active Site *
                    </label>
                    <select
                      required
                      value={assignSiteId}
                      onChange={(e) => {
                        const sid = e.target.value;
                        setAssignSiteId(sid);
                        const current = sid
                          ? memberships
                              .filter((m) => m.site_id === sid)
                              .map((m) => m.user_id)
                          : [];
                        setAssignSupervisorIds(Array.from(new Set(current)));
                      }}
                      className="mt-1 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.85)] px-3.5 py-2 text-xs text-[#2D1B14] focus:border-[#6D28D9] focus:outline-none"
                    >
                      <option value="">— Select Active Site —</option>
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.location || "Active"})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[#5D4037]">
                      Active Supervisors (Select one or more)
                    </label>
                    {supervisors.length === 0 ? (
                      <p className="text-[11px] italic text-[#8C6D5A]">
                        No active supervisors registered yet.
                      </p>
                    ) : (
                      <div className="max-h-52 overflow-y-auto grid grid-cols-1 gap-1.5">
                        {supervisors.map((sup) => {
                          const checked = assignSupervisorIds.includes(sup.id);
                          return (
                            <button
                              key={sup.id}
                              type="button"
                              onClick={() =>
                                setAssignSupervisorIds((prev) =>
                                  toggleIdInList(prev, sup.id)
                                )
                              }
                              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all ${
                                checked
                                  ? "border-[#6D28D9] bg-[#6D28D9]/10 text-[#5B21B6] font-semibold"
                                  : "border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.85)] text-[#2D1B14] hover:bg-[#F3E8D8]/60"
                              }`}
                            >
                              <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                  checked
                                    ? "border-[#6D28D9] bg-[#6D28D9] text-white"
                                    : "border-[#8C6D5A]/50 bg-white"
                                }`}
                              >
                                {checked && <Check className="h-3 w-3" />}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate">{sup.name}</span>
                                <span className="block truncate text-[10px] font-normal text-[#8C6D5A]">
                                  {sup.email}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}

              <div className="rounded-xl border border-[rgba(111,78,55,0.16)] bg-[rgba(242,231,216,0.58)] p-3 text-[11px] text-[#5D4037]">
                <p>
                  Saving updates active links in <code className="font-semibold text-[#6D28D9]">site_memberships</code> so supervisors can work across one or multiple active sites simultaneously.
                </p>
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5 pt-3 border-t border-[rgba(190,205,225,0.12)]">
                <button
                  type="button"
                  onClick={() => setShowAssignModal(false)}
                  disabled={assigning}
                  className="rounded-xl border border-[rgba(111,78,55,0.20)] bg-transparent px-4 py-2 text-xs font-medium text-[#5D4037] hover:bg-[#F3E8D8] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={assigning}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white shadow-md shadow-[#6D28D9]/25 hover:from-[#5B21B6] hover:to-[#6D28D9] transition-all disabled:opacity-50"
                >
                  {assigning ? "Saving…" : "Save Assignments"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
