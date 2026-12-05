"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ShieldCheck,
  Users,
  Activity,
  Building2,
  MapPin,
  UserPlus,
  Pencil,
  Power,
  Trash2,
  Lock,
  FileDown,
  Search,
  RefreshCw,
  AlertTriangle,
  Check,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import {
  adminCreateUser,
  adminDeleteUser,
  adminToggleUserStatus,
  adminUpdateUser,
  checkAdminFunctionHealth,
  fetchAllUserProfiles,
} from "@/lib/data/admin";
import { deleteSite, fetchSites } from "@/lib/data/sites";
import {
  assignSupervisorToSite,
  deactivateSupervisorAssignment,
  fetchSupervisorManagementData,
} from "@/lib/data/supervisor-management";
import { fetchActivityLogs } from "@/lib/data/activity-logs";
import { exportActivityLogPdf } from "@/lib/pdf/generators";
import { createClient } from "@/lib/supabase/client";
import type {
  AccountStatus,
  ActivityLogRecord,
  AppRole,
  SiteMembershipRecord,
  SiteRecord,
  UserProfile,
} from "@/types/database";
import {
  formatDisplayDateTime,
  formatRoleLabel,
  getErrorMessage,
  todayIsoDate,
} from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  adminCreateUserSchema,
  adminUpdateUserSchema,
  extractFieldErrors,
} from "@/lib/validation/schemas";
import {
  EmptyState,
  ErrorBanner,
  LoadingTable,
  PageHeader,
} from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";

type AdminTab = "users" | "sites" | "logs";

const LOG_MODULES = [
  "All",
  "Attendance",
  "Materials",
  "Workers",
  "Sites",
  "Loading Memo",
  "Reports",
  "Admin",
  "Auth",
];

export default function AdminPage() {
  const { user, isAdmin, selectedSiteId, setSelectedSiteId, refreshSites } = useAuth();
  const toast = useToast();

  const [tab, setTab] = useState<AdminTab>("users");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [stats, setStats] = useState({
    totalUsers: 0,
    activeUsers: 0,
    activeSites: 0,
    materials: 0,
    todayAttendance: 0,
  });

  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [adminSites, setAdminSites] = useState<SiteRecord[]>([]);
  const [memberships, setMemberships] = useState<SiteMembershipRecord[]>([]);
  const [siteSearch, setSiteSearch] = useState("");
  const [siteToDelete, setSiteToDelete] = useState<SiteRecord | null>(null);
  const [deletingSite, setDeletingSite] = useState(false);
  const [logs, setLogs] = useState<ActivityLogRecord[]>([]);

  // Log filters
  const [logSearch, setLogSearch] = useState("");
  const [logModule, setLogModule] = useState("All");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  // Add / Edit User Modal
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [formName, setFormName] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formRole, setFormRole] = useState<AppRole>("supervisor");
  const [formStatus, setFormStatus] = useState<AccountStatus>("active");
  const [formSiteIds, setFormSiteIds] = useState<string[]>([]);
  const [savingUser, setSavingUser] = useState(false);
  const [userErrors, setUserErrors] = useState<Record<string, string>>({});
  const [userToDelete, setUserToDelete] = useState<UserProfile | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);
  const [functionReady, setFunctionReady] = useState(true);

  const loadDashboard = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const supabase = createClient();
      const today = todayIsoDate();

      const [
        usersList,
        sitesList,
        materialsRes,
        todayAttRes,
        logsList,
        healthRes,
        supDir,
      ] = await Promise.all([
        fetchAllUserProfiles(),
        fetchSites(),
        supabase.from("materials").select("id", { count: "exact", head: true }),
        supabase
          .from("site_attendance")
          .select("id", { count: "exact", head: true })
          .eq("attendance_date", today),
        fetchActivityLogs({
          moduleFilter: logModule,
          searchQuery: logSearch,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          limit: 100,
        }),
        checkAdminFunctionHealth(),
        fetchSupervisorManagementData().catch(() => null),
      ]);

      setProfiles(usersList);
      setAdminSites(sitesList);
      setMemberships(supDir?.memberships ?? []);
      setLogs(logsList);
      setFunctionReady(healthRes.ready);
      setStats({
        totalUsers: usersList.length,
        activeUsers: usersList.filter((u) => u.status === "active").length,
        activeSites: sitesList.filter(
          (s) => (s.status ?? "").toLowerCase() === "active"
        ).length,
        materials: materialsRes.count ?? 0,
        todayAttendance: todayAttRes.count ?? 0,
      });
    } catch (err) {
      setError(getErrorMessage(err, "Failed to load admin console."));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, logModule, logSearch, fromDate, toDate]);

  useEffect(() => {
    if (isAdmin) loadDashboard();
  }, [isAdmin, loadDashboard]);

  const activeAdminSites = useMemo(
    () => adminSites.filter((s) => (s.status ?? "").toLowerCase() === "active"),
    [adminSites]
  );

  const siteNameById = useMemo(
    () => new Map(adminSites.map((s) => [s.id, s.name])),
    [adminSites]
  );

  const supSitesMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const m of memberships) {
      if (m.is_active === false) continue;
      const list = map.get(m.user_id) ?? [];
      if (!list.includes(m.site_id)) list.push(m.site_id);
      map.set(m.user_id, list);
    }
    return map;
  }, [memberships]);

  const filteredLogs = useMemo(() => logs, [logs]);
  const filteredSites = useMemo(() => {
    const q = siteSearch.trim().toLowerCase();
    if (!q) return adminSites;
    return adminSites.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.location ?? "").toLowerCase().includes(q) ||
        (s.project_manager ?? "").toLowerCase().includes(q)
    );
  }, [adminSites, siteSearch]);

  if (!isAdmin) {
    return (
      <div className="py-12">
        <EmptyState
          icon={Lock}
          title="Administrator Access Required"
          description="This panel is restricted to active Administrators. User management and audit logs are protected by server-side RLS policies and Edge Function authorization."
        />
      </div>
    );
  }

  function openCreateUser() {
    setEditingUser(null);
    setUserErrors({});
    setFormName("");
    setFormEmail("");
    setFormPassword("");
    setFormRole("supervisor");
    setFormStatus("active");
    setFormSiteIds([]);
    setUserModalOpen(true);
  }

  function openEditUser(target: UserProfile) {
    setEditingUser(target);
    setUserErrors({});
    setFormName(target.name);
    setFormEmail(target.email);
    setFormPassword("");
    setFormRole(target.role);
    setFormStatus(target.status);
    setFormSiteIds(
      target.role === "supervisor" ? [...(supSitesMap.get(target.id) ?? [])] : []
    );
    setUserModalOpen(true);
  }

  function toggleFormSite(siteId: string) {
    setFormSiteIds((prev) =>
      prev.includes(siteId) ? prev.filter((id) => id !== siteId) : [...prev, siteId]
    );
  }

  async function syncSupervisorSites(
    supervisorId: string,
    supervisorName: string,
    prevSiteIds: string[],
    nextSiteIds: string[]
  ): Promise<number> {
    const toAdd = nextSiteIds.filter((id) => !prevSiteIds.includes(id));
    const toRemove = prevSiteIds.filter((id) => !nextSiteIds.includes(id));
    let failures = 0;

    for (const siteId of toAdd) {
      try {
        await assignSupervisorToSite(
          supervisorId,
          siteId,
          siteNameById.get(siteId),
          supervisorName
        );
      } catch {
        failures += 1;
      }
    }

    for (const siteId of toRemove) {
      try {
        await deactivateSupervisorAssignment(
          supervisorId,
          siteId,
          siteNameById.get(siteId),
          supervisorName
        );
      } catch {
        failures += 1;
      }
    }

    return failures;
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    if (editingUser) {
      const parsed = adminUpdateUserSchema.safeParse({
        name: formName,
        role: formRole,
        status: formStatus,
      });
      if (!parsed.success) {
        setUserErrors(extractFieldErrors(parsed.error));
        return;
      }
      setUserErrors({});
      setSavingUser(true);
      try {
        await adminUpdateUser({
          userId: editingUser.id,
          name: parsed.data.name,
          role: parsed.data.role,
          status: parsed.data.status,
        });
        let assignFailures = 0;
        if (parsed.data.role === "supervisor" && parsed.data.status === "active") {
          const prevSites =
            editingUser.role === "supervisor"
              ? (supSitesMap.get(editingUser.id) ?? [])
              : [];
          assignFailures = await syncSupervisorSites(
            editingUser.id,
            parsed.data.name,
            prevSites,
            formSiteIds
          );
        }
        if (assignFailures > 0) {
          toast.error(
            `User profile updated, but ${assignFailures} site assignment(s) could not be saved.`
          );
        } else {
          toast.success("User profile updated.");
        }
        setUserModalOpen(false);
        await loadDashboard();
      } catch (err) {
        toast.error(getErrorMessage(err, "User management action failed."));
      } finally {
        setSavingUser(false);
      }
      return;
    }

    const parsed = adminCreateUserSchema.safeParse({
      name: formName,
      email: formEmail,
      password: formPassword,
      role: formRole,
      status: formStatus,
    });
    if (!parsed.success) {
      setUserErrors(extractFieldErrors(parsed.error));
      return;
    }
    setUserErrors({});
    setSavingUser(true);
    try {
      const desiredSiteIds =
        parsed.data.role === "supervisor" && parsed.data.status === "active"
          ? formSiteIds
          : [];
      const created = await adminCreateUser({
        ...parsed.data,
        siteId: desiredSiteIds[0],
      });

      let extraFailures = 0;
      if (desiredSiteIds.length > 1) {
        let newUserId = created.userId;
        if (!newUserId) {
          const freshProfiles = await fetchAllUserProfiles().catch(() => []);
          const matched = freshProfiles.find(
            (pr) => pr.email.toLowerCase() === parsed.data.email.trim().toLowerCase()
          );
          newUserId = matched?.id;
        }
        if (newUserId) {
          extraFailures = await syncSupervisorSites(
            newUserId,
            parsed.data.name,
            [desiredSiteIds[0]],
            desiredSiteIds
          );
        } else {
          extraFailures = desiredSiteIds.length - 1;
        }
      }

      if (extraFailures > 0) {
        toast.error(
          `Created ${parsed.data.name}, but ${extraFailures} additional site assignment(s) failed.`
        );
      } else if (desiredSiteIds.length > 0) {
        toast.success(
          `Supervisor ${parsed.data.name} created and assigned to ${desiredSiteIds.length} site${desiredSiteIds.length === 1 ? "" : "s"}.`
        );
      } else {
        toast.success("User account created successfully.");
      }
      setUserModalOpen(false);
      await loadDashboard();
    } catch (err) {
      toast.error(getErrorMessage(err, "User management action failed."));
    } finally {
      setSavingUser(false);
    }
  }

  async function handleToggleStatus(target: UserProfile) {
    const nextStatus: AccountStatus =
      target.status === "active" ? "disabled" : "active";
    if (target.id === user?.id && nextStatus === "disabled") {
      toast.error("Administrators cannot disable their own active account.");
      return;
    }
    try {
      await adminToggleUserStatus(target, nextStatus);
      toast.success(
        `${target.name || target.email} ${nextStatus === "active" ? "enabled" : "disabled"}.`
      );
      await loadDashboard();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to change account status."));
    }
  }

  async function confirmDeleteUser() {
    if (!userToDelete) return;
    if (userToDelete.id === user?.id) {
      toast.error("Administrators cannot delete their own account.");
      setUserToDelete(null);
      return;
    }
    setDeletingUser(true);
    try {
      await adminDeleteUser(userToDelete);
      toast.success("User deleted successfully.");
      setUserToDelete(null);
      await loadDashboard();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to delete user."));
    } finally {
      setDeletingUser(false);
    }
  }

  async function confirmDeleteSite() {
    if (!siteToDelete) return;
    setDeletingSite(true);
    try {
      await deleteSite(siteToDelete.id, siteToDelete.name);
      if (selectedSiteId === siteToDelete.id) {
        setSelectedSiteId("");
      }
      toast.success(`Site "${siteToDelete.name}" removed.`);
      setSiteToDelete(null);
      await Promise.all([loadDashboard(), refreshSites()]);
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to remove site."));
    } finally {
      setDeletingSite(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Administration & Audit Control"
        description="Manage staff accounts via the server-verified admin-manage-user Edge Function and inspect immutable audit logs."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={loadDashboard} loading={loading}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            <Button size="sm" onClick={openCreateUser}>
              <UserPlus className="h-4 w-4" />
              Add User
            </Button>
          </>
        }
      />

      {error && <ErrorBanner message={error} onRetry={loadDashboard} />}

      {/* Admin Stats */}
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label="Total Users"
          value={stats.totalUsers}
          subtitle={`${stats.activeUsers} active accounts`}
          icon={Users}
          tone="blue"
        />
        <StatCard
          label="Active Sites"
          value={stats.activeSites}
          subtitle="Operational projects"
          icon={ShieldCheck}
          tone="emerald"
        />
        <StatCard
          label="Catalog Items"
          value={stats.materials}
          subtitle="Tracked materials"
          icon={Activity}
          tone="slate"
        />
        <StatCard
          label="Today's Attendance"
          value={stats.todayAttendance}
          subtitle="Logged staff entries"
          icon={Activity}
          tone="amber"
        />
      </div>

      {/* Tabs */}
      <div className="mb-5 flex flex-wrap gap-2 border-b border-[rgba(111,78,55,0.16)] pb-3">
        <button
          type="button"
          onClick={() => setTab("users")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
            tab === "users"
              ? "bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] text-white shadow-xs"
              : "border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.72)] text-[#5D4037] hover:bg-[#F3E8D8]"
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          User Management ({profiles.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("sites")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
            tab === "sites"
              ? "bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] text-white shadow-xs"
              : "border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.72)] text-[#5D4037] hover:bg-[#F3E8D8]"
          }`}
        >
          <Building2 className="h-3.5 w-3.5" />
          Sites ({adminSites.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("logs")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
            tab === "logs"
              ? "bg-gradient-to-r from-[#6D28D9] to-[#7C3AED] text-white shadow-xs"
              : "border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.72)] text-[#5D4037] hover:bg-[#F3E8D8]"
          }`}
        >
          <Activity className="h-3.5 w-3.5" />
          Activity Audit Log ({filteredLogs.length})
        </button>
      </div>

      {/* Backend Function Deployment Alert */}
      {!functionReady && (
        <div className="mb-5 rounded-2xl border border-[#B45309]/25 bg-amber-500/12 p-4 text-xs text-[#2D1B14] backdrop-blur-md">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#E5AD55]" />
            <div className="space-y-1">
              <p className="font-bold text-[#E5AD55]">
                Edge Function Deployment Required: <code>admin-manage-user</code>
              </p>
              <p className="text-[#5D4037] leading-relaxed">
                User creation, role updates, and account deletions are executed securely server-side via Supabase Edge Function.
                The function is not currently deployed to project <code>yrgsgjiqijccunisqzqz</code>.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-[#6F4E37]">Deploy with Supabase CLI:</span>
                <code className="rounded-lg bg-[#2D1B14]/10 px-2.5 py-1 font-mono text-[11px] text-[#5B21B6] border border-[#6F4E37]/15 select-all">
                  supabase functions deploy admin-manage-user --project-ref yrgsgjiqijccunisqzqz
                </code>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: User Management */}
      {tab === "users" && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Staff Accounts &amp; Roles</CardTitle>
              <CardDescription>
                All mutations execute server-side through{" "}
                <code>admin-manage-user</code>. Direct client writes to{" "}
                <code>user_profiles</code> are blocked by PostgreSQL grants.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {loading ? (
              <div className="p-5">
                <LoadingTable rows={4} />
              </div>
            ) : profiles.length === 0 ? (
              <p className="p-8 text-center text-xs text-[#8C6D5A]">
                No user profiles found.
              </p>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[rgba(111,78,55,0.15)] bg-[rgba(242,231,216,0.68)] text-xs font-semibold uppercase text-[#5D4037]">
                      <tr>
                        <th className="px-5 py-3">User</th>
                        <th className="px-5 py-3">Role</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {profiles.map((p) => {
                        const isSelf = p.id === user?.id;
                        const assignedNames =
                          p.role === "supervisor"
                            ? (supSitesMap.get(p.id) ?? [])
                                .map((sid) => siteNameById.get(sid))
                                .filter((name): name is string => Boolean(name))
                            : [];
                        return (
                          <tr key={p.id} className="hover:bg-[#6D28D9]/5">
                            <td className="px-5 py-3.5">
                              <div className="font-semibold text-[#2D1B14]">
                                {p.name || "Unnamed User"}{" "}
                                {isSelf && (
                                  <Badge variant="neutral" className="ml-1">
                                    You
                                  </Badge>
                                )}
                              </div>
                              <div className="text-xs text-[#6F4E37]">{p.email}</div>
                              {p.role === "supervisor" && (
                                <div className="mt-1.5 flex flex-wrap gap-1">
                                  {assignedNames.length === 0 ? (
                                    <span className="text-[11px] italic text-[#8C6D5A]">
                                      No sites assigned yet
                                    </span>
                                  ) : (
                                    assignedNames.map((sname) => (
                                      <span
                                        key={sname}
                                        className="inline-flex items-center rounded-md border border-[#6D28D9]/20 bg-[#6D28D9]/8 px-2 py-0.5 text-[10.5px] font-medium text-[#5B21B6]"
                                      >
                                        {sname}
                                      </span>
                                    ))
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-5 py-3.5">
                              <Badge variant={p.role === "admin" ? "navy" : "blue"}>
                                {formatRoleLabel(p.role)}
                              </Badge>
                            </td>
                            <td className="px-5 py-3.5">
                              <StatusBadge status={p.status} />
                            </td>
                            <td className="px-5 py-3.5 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => openEditUser(p)}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                  Edit
                                </Button>
                                {!isSelf && (
                                  <>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleToggleStatus(p)}
                                    >
                                      <Power className="h-3.5 w-3.5" />
                                      {p.status === "active" ? "Disable" : "Enable"}
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      onClick={() => setUserToDelete(p)}
                                      title="Delete user"
                                    >
                                      <Trash2 className="h-4 w-4 text-red-600" />
                                    </Button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="divide-y divide-slate-100 md:hidden">
                  {profiles.map((p) => {
                    const isSelf = p.id === user?.id;
                    const assignedNames =
                      p.role === "supervisor"
                        ? (supSitesMap.get(p.id) ?? [])
                            .map((sid) => siteNameById.get(sid))
                            .filter((name): name is string => Boolean(name))
                        : [];
                    return (
                      <div key={p.id} className="p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-[#2D1B14]">
                              {p.name || "Unnamed User"}{" "}
                              {isSelf && (
                                <Badge variant="neutral" className="ml-1">
                                  You
                                </Badge>
                              )}
                            </p>
                            <p className="truncate text-xs text-[#6F4E37]">
                              {p.email}
                            </p>
                            {p.role === "supervisor" && (
                              <p className="mt-1 text-[11px] font-medium text-[#5B21B6]">
                                {assignedNames.length > 0
                                  ? `Sites: ${assignedNames.join(", ")}`
                                  : "No sites assigned yet"}
                              </p>
                            )}
                          </div>
                          <StatusBadge status={p.status} />
                        </div>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                          <Badge variant={p.role === "admin" ? "navy" : "blue"}>
                            {formatRoleLabel(p.role)}
                          </Badge>
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openEditUser(p)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit
                            </Button>
                            {!isSelf && (
                              <>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleToggleStatus(p)}
                                >
                                  <Power className="h-3.5 w-3.5" />
                                  {p.status === "active" ? "Disable" : "Enable"}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => setUserToDelete(p)}
                                  title="Delete user"
                                >
                                  <Trash2 className="h-4 w-4 text-red-600" />
                                </Button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 2: Sites Management */}
      {tab === "sites" && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Construction Sites Control</CardTitle>
              <CardDescription>
                Inspect active and completed project sites and remove obsolete sites safely.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <div className="mb-4 relative max-w-md">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#8C6D5A]" />
              <input
                type="text"
                value={siteSearch}
                onChange={(e) => setSiteSearch(e.target.value)}
                placeholder="Search site name, location, or manager…"
                className="h-10 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.78)] backdrop-blur-sm pr-3 pl-9 text-sm text-[#2D1B14] placeholder:text-[#8C6D5A] focus:border-[#6D28D9] focus:bg-[rgba(255,253,249,0.96)] focus:outline-none"
              />
            </div>
            {filteredSites.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#8C6D5A]">
                No construction sites found.
              </p>
            ) : (
              <div className="divide-y divide-[rgba(111,78,55,0.12)] rounded-xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,250,242,0.55)]">
                {filteredSites.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-[#2D1B14]">{s.name}</p>
                        <StatusBadge status={s.status} />
                      </div>
                      <p className="flex items-center gap-1.5 text-xs text-[#6F4E37]">
                        <MapPin className="h-3.5 w-3.5 shrink-0" />
                        <span>{s.location || "No location"}</span>
                        <span>·</span>
                        <span>Manager: {s.project_manager || "Unassigned"}</span>
                      </p>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => setSiteToDelete(s)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove Site
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 3: Activity Audit Log */}
      {tab === "logs" && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Immutable Activity Audit Log</CardTitle>
              <CardDescription>
                Tamper-evident log — client UPDATE and DELETE are permanently disabled
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => exportActivityLogPdf(filteredLogs)}
              disabled={filteredLogs.length === 0}
            >
              <FileDown className="h-3.5 w-3.5" />
              Export PDF
            </Button>
          </CardHeader>
          <CardContent>
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#8C6D5A]" />
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Search action, user, description…"
                  className="h-10 w-full rounded-xl border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.78)] backdrop-blur-sm pr-3 pl-9 text-sm text-[#2D1B14] placeholder:text-[#8C6D5A] focus:border-[#6D28D9] focus:bg-[rgba(255,253,249,0.96)] focus:outline-none"
                />
              </div>
              <Input
                type="date"
                aria-label="From date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
              <Input
                type="date"
                aria-label="To date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>

            <div className="mb-4 flex flex-wrap gap-1.5">
              {LOG_MODULES.map((mod) => (
                <button
                  key={mod}
                  type="button"
                  onClick={() => setLogModule(mod)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    logModule === mod
                      ? "bg-[#6D28D9] text-white"
                      : "border border-[rgba(111,78,55,0.20)] bg-[rgba(255,252,247,0.72)] text-[#5D4037] hover:bg-[#F3E8D8]"
                  }`}
                >
                  {mod}
                </button>
              ))}
            </div>

            {filteredLogs.length === 0 ? (
              <p className="py-10 text-center text-xs text-[#8C6D5A]">
                No audit log entries match the selected filters.
              </p>
            ) : (
              <div className="divide-y divide-[rgba(111,78,55,0.12)] rounded-xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,250,242,0.55)]">
                {filteredLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col justify-between gap-2 px-4 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="blue">{log.module}</Badge>
                        <span className="text-sm font-semibold text-[#2D1B14]">
                          {log.action}
                        </span>
                      </div>
                      {log.description && (
                        <p className="mt-1 text-xs text-[#5D4037]">
                          {log.description}
                        </p>
                      )}
                      <p className="mt-0.5 text-[11px] text-[#8C6D5A]">
                        {log.user_name || "Unknown"}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-[#8C6D5A]">
                      {formatDisplayDateTime(log.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Create / Edit User Modal */}
      <Modal
        open={userModalOpen}
        onClose={() => setUserModalOpen(false)}
        title={editingUser ? "Edit User Account" : "Create Staff Account"}
        description="Executed securely on the server via admin-manage-user."
      >
        <form onSubmit={handleSaveUser} className="space-y-4">
          <Input
            label="Full Name *"
            required
            error={userErrors.name}
            value={formName}
            onChange={(e) => setFormName(e.target.value)}
            placeholder="e.g., Karthik Raja"
          />
          {!editingUser && (
            <>
              <Input
                label="Email Address *"
                type="email"
                required
                error={userErrors.email}
                value={formEmail}
                onChange={(e) => setFormEmail(e.target.value)}
                placeholder="name@tsrbuilders.com"
              />
              <Input
                label="Initial Password (min 8 chars) *"
                type="password"
                required
                minLength={8}
                error={userErrors.password}
                value={formPassword}
                onChange={(e) => setFormPassword(e.target.value)}
                placeholder="Minimum 8 characters"
              />
            </>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Select
              label="Role *"
              value={formRole}
              onChange={(e) => setFormRole(e.target.value as AppRole)}
            >
              <option value="supervisor">Site Supervisor</option>
              <option value="projectManager">Project Manager</option>
              <option value="admin">Administrator</option>
            </Select>
            <Select
              label="Account Status *"
              value={formStatus}
              onChange={(e) => setFormStatus(e.target.value as AccountStatus)}
            >
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </Select>
          </div>
          {formRole === "supervisor" && (
            <div className="rounded-xl border border-[rgba(111,78,55,0.18)] bg-[rgba(255,250,242,0.75)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#2D1B14]">
                  Assign to Active Sites (Optional — Select one or more)
                </span>
                {formStatus === "active" && activeAdminSites.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setFormSiteIds(
                        formSiteIds.length === activeAdminSites.length
                          ? []
                          : activeAdminSites.map((s) => s.id)
                      )
                    }
                    className="text-[11px] font-semibold text-[#6D28D9] hover:underline cursor-pointer"
                  >
                    {formSiteIds.length === activeAdminSites.length
                      ? "Clear all"
                      : "Select all"}
                  </button>
                )}
              </div>
              <p className="text-[11px] text-[#6F4E37]">
                Supervisor accounts automatically appear in Supervisor Hub and Daily Supervisor Attendance.
              </p>
              {formStatus !== "active" ? (
                <p className="text-[11px] italic text-[#B45309]">
                  Set Account Status to Active to assign active construction sites.
                </p>
              ) : activeAdminSites.length === 0 ? (
                <p className="text-[11px] italic text-[#8C6D5A]">
                  No active sites exist yet. Create a site first or deploy later from Supervisor Hub.
                </p>
              ) : (
                <div className="max-h-44 overflow-y-auto grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {activeAdminSites.map((site) => {
                    const checked = formSiteIds.includes(site.id);
                    return (
                      <button
                        key={site.id}
                        type="button"
                        onClick={() => toggleFormSite(site.id)}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-all cursor-pointer ${
                          checked
                            ? "border-[#6D28D9] bg-[#6D28D9]/10 text-[#5B21B6] font-semibold"
                            : "border-[rgba(111,78,55,0.18)] bg-white/75 text-[#2D1B14] hover:bg-[#F3E8D8]/60"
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
                          <span className="block truncate">{site.name}</span>
                          {site.location && (
                            <span className="block truncate text-[10px] font-normal text-[#8C6D5A]">
                              {site.location}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setUserModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={savingUser}>
              {editingUser ? "Update User" : "Create User"}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(userToDelete)}
        onClose={() => setUserToDelete(null)}
        onConfirm={confirmDeleteUser}
        loading={deletingUser}
        title="Permanently Delete User"
        description={`Delete ${userToDelete?.name || userToDelete?.email || "this user"}? This permanently removes both their Supabase Auth login account and user_profiles record via the admin-manage-user Edge Function.`}
        confirmLabel="Delete User"
      />

      <ConfirmDialog
        open={Boolean(siteToDelete)}
        onClose={() => setSiteToDelete(null)}
        onConfirm={confirmDeleteSite}
        loading={deletingSite}
        title="Remove Construction Site"
        description={`Remove "${siteToDelete?.name ?? "this site"}"? Associated site attendance, progress history, and memberships for this site will be removed cleanly.`}
        confirmLabel="Remove Site"
      />
    </div>
  );
}

