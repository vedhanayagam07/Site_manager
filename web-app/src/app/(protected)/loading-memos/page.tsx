"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  FileText,
  Download,
  Trash2,
  Search,
  Truck,
  Plus,
  FileSpreadsheet,
} from "lucide-react";
import { downloadCsv } from "@/lib/csv";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { loadingMemoMultiSchema } from "@/lib/validation/schemas";
import {
  buildLoadingMemoSentence,
  formatLoadingMemoSummary,
  type LoadingMemoItem,
} from "@/lib/loading-memo-items";
import { useAuth } from "@/context/auth-context";
import {
  createLoadingMemo,
  deleteLoadingMemo,
  fetchLoadingMemos,
} from "@/lib/data/loading-memos";
import { fetchMaterials } from "@/lib/data/materials";
import { downloadLoadingMemoPdf } from "@/lib/pdf/generators";
import { CameraCapture, type CapturedPhoto } from "@/components/camera-capture";
import {
  MATERIAL_UNITS,
  type LoadingMemoRecord,
  type MaterialRecord,
} from "@/types/database";
import { formatDisplayDate, formatNumber, getErrorMessage, todayIsoDate } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  EmptyState,
  ErrorBanner,
  LoadingTable,
  PageHeader,
} from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";

function formatDdMmYyyy(isoDate: string): string {
  if (!isoDate) return "—";
  const parts = isoDate.split("-");
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return isoDate;
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
}

interface MaterialLineDraft {
  key: string;
  materialId: string;
  customMaterialName: string;
  quantity: string;
  unit: string;
}

function createEmptyMaterialDraft(idx: number): MaterialLineDraft {
  return {
    key: `mat-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    materialId: "",
    customMaterialName: "",
    quantity: "",
    unit: "Bags",
  };
}

export default function LoadingMemosPage() {
  const { isPmOrAdmin, sites, selectedSiteId } = useAuth();
  const toast = useToast();

  const [memos, setMemos] = useState<LoadingMemoRecord[]>([]);
  const [materials, setMaterials] = useState<MaterialRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create form
  const [siteId, setSiteId] = useState<string>(selectedSiteId || sites[0]?.id || "");
  const [date, setDate] = useState(todayIsoDate());
  const [vehicleNumber, setVehicleNumber] = useState("");
  const [itemDrafts, setItemDrafts] = useState<MaterialLineDraft[]>([
    createEmptyMaterialDraft(1),
  ]);
  const [remarks, setRemarks] = useState("");
  const [memoPhoto, setMemoPhoto] = useState<CapturedPhoto | null>(null);
  const [generating, setGenerating] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [memoToDelete, setMemoToDelete] = useState<LoadingMemoRecord | null>(null);
  const [deletingMemo, setDeletingMemo] = useState(false);

  // Keep siteId in sync with active site if not explicitly set
  useEffect(() => {
    if (!siteId && (selectedSiteId || sites[0]?.id)) {
      setSiteId(selectedSiteId || sites[0]?.id || "");
    }
  }, [selectedSiteId, sites, siteId]);

  // History filters
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [memosData, matsData] = await Promise.all([
        fetchLoadingMemos(),
        fetchMaterials(),
      ]);
      setMemos(memosData);
      setMaterials(matsData);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to load loading memos."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const resolvedDraftItems = useMemo<LoadingMemoItem[]>(() => {
    return itemDrafts.map((d) => {
      const cat = materials.find((m) => m.id === d.materialId) ?? null;
      return {
        material_id: cat?.id ?? null,
        material_name: (cat?.name ?? d.customMaterialName).trim(),
        quantity: Number(d.quantity || 0),
        unit: d.unit,
      };
    });
  }, [itemDrafts, materials]);

  const hasAnyPreviewContent = useMemo(
    () =>
      Boolean(vehicleNumber.trim()) ||
      itemDrafts.some(
        (d) =>
          Boolean(d.materialId) ||
          Boolean(d.customMaterialName.trim()) ||
          Boolean(d.quantity)
      ),
    [vehicleNumber, itemDrafts]
  );

  function updateItemDraft(index: number, patch: Partial<MaterialLineDraft>) {
    setItemDrafts((prev) =>
      prev.map((row, idx) => (idx === index ? { ...row, ...patch } : row))
    );
  }

  function addMaterialDraft() {
    setItemDrafts((prev) => [...prev, createEmptyMaterialDraft(prev.length + 1)]);
  }

  function removeMaterialDraft(index: number) {
    setItemDrafts((prev) =>
      prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== index)
    );
  }

  const filteredMemos = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memos.filter((m) => {
      const matchesSearch =
        !q ||
        m.vehicle_number.toLowerCase().includes(q) ||
        m.material_name.toLowerCase().includes(q) ||
        m.generated_by.toLowerCase().includes(q);
      const matchesFrom = !fromDate || m.date >= fromDate;
      const matchesTo = !toDate || m.date <= toDate;
      return matchesSearch && matchesFrom && matchesTo;
    });
  }, [memos, search, fromDate, toDate]);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    const parsed = loadingMemoMultiSchema.safeParse({
      date,
      vehicle_number: vehicleNumber,
      items: resolvedDraftItems,
      remarks,
    });
    if (!parsed.success) {
      const nextErrs: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "items" && typeof issue.path[1] === "number") {
          const itemKey = `item_${issue.path[1]}_${String(issue.path[2] ?? "material_name")}`;
          if (!nextErrs[itemKey]) nextErrs[itemKey] = issue.message;
        } else {
          const key = String(issue.path[0] ?? "_form");
          if (!nextErrs[key]) nextErrs[key] = issue.message;
        }
      }
      setFormErrors(nextErrs);
      return;
    }
    const effectiveSiteId = siteId || selectedSiteId || sites[0]?.id;
    if (!effectiveSiteId) {
      setFormErrors({ site_id: "A construction site must be selected for the loading memo." });
      return;
    }

    setFormErrors({});
    setGenerating(true);
    try {
      const firstItem = parsed.data.items[0];
      const saved = await createLoadingMemo({
        site_id: effectiveSiteId,
        date: parsed.data.date,
        vehicle_number: parsed.data.vehicle_number,
        material_id: firstItem.material_id ?? null,
        material_name: firstItem.material_name,
        quantity: firstItem.quantity,
        unit: firstItem.unit,
        items: parsed.data.items,
        remarks: parsed.data.remarks,
      });

      await downloadLoadingMemoPdf({
        ...saved,
        items: parsed.data.items,
        photoDataUrl: memoPhoto?.dataUrl ?? null,
      });
      toast.success(`Loading memo generated & downloaded for ${saved.vehicle_number}.`);

      setVehicleNumber("");
      setItemDrafts([createEmptyMaterialDraft(1)]);
      setRemarks("");
      setMemoPhoto(null);
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to create loading memo."));
    } finally {
      setGenerating(false);
    }
  }

  async function confirmDeleteMemo() {
    if (!memoToDelete) return;
    setDeletingMemo(true);
    try {
      await deleteLoadingMemo(memoToDelete);
      toast.success("Loading memo deleted.");
      setMemoToDelete(null);
      await load();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to delete loading memo."));
    } finally {
      setDeletingMemo(false);
    }
  }

  function handleExportCsv() {
    downloadCsv(
      `tsr_loading_memos_${new Date().toISOString().slice(0, 10)}.csv`,
      ["Date", "Vehicle Number", "Material", "Quantity", "Unit", "Generated By", "Remarks"],
      filteredMemos.map((m) => [
        m.date,
        m.vehicle_number,
        m.material_name,
        m.quantity,
        m.unit,
        m.generated_by,
        m.remarks ?? "",
      ])
    );
  }

  return (
    <div>
      <PageHeader
        title="Loading Memos"
        description="Generate printable dispatch loading memos and review transit history."
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      {/* Create Form + Live Dispatch Preview */}
      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader>
            <div>
              <CardTitle>Generate Loading Memo</CardTitle>
              <CardDescription>
                Persists to <code>public.loading_memos</code> and downloads official A4 PDF
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleGenerate} className="space-y-4">
              <Select
                label="Construction Site *"
                value={siteId}
                onChange={(e) => setSiteId(e.target.value)}
                error={formErrors.site_id}
              >
                {sites.length === 0 ? (
                  <option value="">No sites available</option>
                ) : (
                  sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.location})
                    </option>
                  ))
                )}
              </Select>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input
                  label="Dispatch Date *"
                  type="date"
                  required
                  error={formErrors.date}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
                <Input
                  label="Vehicle Number *"
                  required
                  error={formErrors.vehicle_number}
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                  placeholder="e.g., TN69AJ1733"
                />
              </div>

              <div className="space-y-3">
                {itemDrafts.map((draft, idx) => (
                  <div
                    key={draft.key}
                    className="rounded-xl border border-[rgba(111,78,55,0.18)] bg-[rgba(242,231,216,0.58)] p-3.5 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase tracking-wide text-[#5D4037]">
                        {itemDrafts.length > 1 ? `Material #${idx + 1}` : "Material Details"}
                      </span>
                      {itemDrafts.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeMaterialDraft(idx)}
                          className="h-7 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove
                        </Button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Select
                        label="Select Material"
                        value={draft.materialId}
                        onChange={(e) => {
                          const id = e.target.value;
                          const found = materials.find((m) => m.id === id);
                          updateItemDraft(idx, {
                            materialId: id,
                            unit: found?.unit || draft.unit,
                          });
                        }}
                      >
                        <option value="">— Custom / Manual Material —</option>
                        {materials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.unit})
                          </option>
                        ))}
                      </Select>

                      {!draft.materialId && (
                        <Input
                          label="Material Name *"
                          required
                          error={formErrors[`item_${idx}_material_name`]}
                          value={draft.customMaterialName}
                          onChange={(e) =>
                            updateItemDraft(idx, { customMaterialName: e.target.value })
                          }
                          placeholder="e.g., Ramco Supergrade Cement"
                        />
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Input
                        label="Quantity *"
                        type="number"
                        step="any"
                        min="0.01"
                        required
                        error={formErrors[`item_${idx}_quantity`]}
                        value={draft.quantity}
                        onChange={(e) =>
                          updateItemDraft(idx, { quantity: e.target.value })
                        }
                        placeholder="e.g., 150"
                      />
                      <Select
                        label="Unit *"
                        value={draft.unit}
                        onChange={(e) => updateItemDraft(idx, { unit: e.target.value })}
                      >
                        {MATERIAL_UNITS.map((u) => (
                          <option key={u} value={u}>
                            {u}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                ))}

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={addMaterialDraft}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Another Material
                </Button>
              </div>

              <Input
                label="Remarks (Optional)"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Delivery instructions or site destination"
              />

              <CameraCapture
                label="Attach Vehicle / Physical Delivery Challan Photo (Optional)"
                description="Snap a photo of the vehicle number plate or paper delivery challan"
                onPhotoCaptured={setMemoPhoto}
                currentPhoto={memoPhoto}
              />

              <Button type="submit" loading={generating} className="w-full sm:w-auto">
                <Plus className="h-4 w-4" />
                Save &amp; Download Memo PDF
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Live Document Preview */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <div>
              <CardTitle className="text-base font-bold text-[#2D1B14]">Document Preview</CardTitle>
              <CardDescription className="text-xs">
                Real-time visual replica of the official A4 dispatch instruction
              </CardDescription>
            </div>
            <Badge variant="neutral" className="font-medium">A4 Format</Badge>
          </CardHeader>
          <CardContent>
            {/* White A4 Document Sheet strictly matching Reference Screenshot */}
            <div className="mx-auto max-w-[620px] rounded-lg border border-slate-300 bg-white p-8 sm:p-12 shadow-sm min-h-[500px]">
              <div>
                {/* 1. Header: Left JFS Logo | Right JFS Typography (Vertically Centered) */}
                <div className="flex items-center justify-between gap-4">
                  <div className="flex h-24 w-36 shrink-0 items-center overflow-hidden rounded-lg">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src="/jfstraders.png"
                      alt="JFS Traders"
                      className="h-full w-full rounded-lg object-contain object-left"
                    />
                  </div>
                  <div className="flex flex-col items-end text-right">
                    <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                      FELSHIA TRADERS
                    </h2>
                    <div className="my-1.5 h-[1px] w-full bg-slate-300" />
                    <p className="text-xs font-normal text-slate-600">
                      since 1996
                    </p>
                    <p className="text-xs font-normal text-slate-700">
                      ph: 967723589
                    </p>
                  </div>
                </div>

                {/* 2. Thin Horizontal Divider below Header */}
                <div className="my-6 border-b border-slate-300" />

                {/* 3. Dispatch Date Aligned Right */}
                <div className="text-right">
                  <span className="text-xs sm:text-sm font-semibold text-slate-900">
                    DATE: {formatDdMmYyyy(date)}
                  </span>
                </div>

                {/* 4. Main Centered Dispatch Instruction Sentence */}
                <div className="my-16 sm:my-24 px-4 text-center">
                  <p className="text-sm sm:text-base leading-relaxed text-slate-900 font-normal">
                    {hasAnyPreviewContent ? (
                      buildLoadingMemoSentence(
                        vehicleNumber,
                        resolvedDraftItems.map((it) => ({
                          ...it,
                          material_name: it.material_name || "Selected Material",
                        }))
                      )
                    ) : (
                      <span className="text-slate-400">
                        Enter dispatch details on the left to generate the loading memo instruction.
                      </span>
                    )}
                  </p>

                  {/* Optional Remarks if supplied */}
                  {remarks.trim() && (
                    <p className="mt-4 text-xs font-normal text-slate-600">
                      Remarks: {remarks.trim()}
                    </p>
                  )}
                </div>

                {/* Optional Attached Photo */}
                {memoPhoto && (
                  <div className="my-6 flex justify-center">
                    <div className="max-w-xs rounded border border-slate-200 p-1.5">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={memoPhoto.dataUrl}
                        alt="Captured Delivery Challan"
                        className="max-h-36 w-auto rounded object-contain"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Memo History */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Dispatch History ({filteredMemos.length})</CardTitle>
            <CardDescription>
              Re-download any past loading memo PDF. Deletion is permitted for Project Managers and Administrators.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            disabled={filteredMemos.length === 0}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Export CSV
          </Button>
        </CardHeader>
        <CardContent>
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#8C6D5A]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search vehicle, material, issuer…"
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

          {loading ? (
            <LoadingTable rows={4} />
          ) : filteredMemos.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No Loading Memos Found"
              description="Generate a loading memo above to record a vehicle dispatch."
            />
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-[rgba(111,78,55,0.15)] bg-[rgba(242,231,216,0.68)] text-xs font-semibold uppercase text-[#5D4037]">
                    <tr>
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Vehicle</th>
                      <th className="px-4 py-3">Material &amp; Qty</th>
                      <th className="px-4 py-3">Generated By</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredMemos.map((memo) => (
                      <tr key={memo.id} className="hover:bg-[#6D28D9]/5 transition-colors">
                        <td className="px-4 py-3 text-xs font-medium text-[#5D4037]">
                          {formatDisplayDate(memo.date)}
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant="navy">
                            <Truck className="h-3 w-3" />
                            {memo.vehicle_number}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#2D1B14]">
                            {formatLoadingMemoSummary(memo)}
                          </div>
                          {memo.remarks && (
                            <p className="text-xs text-[#6F4E37]">{memo.remarks}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#5D4037]">
                          {memo.generated_by}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => downloadLoadingMemoPdf(memo)}
                            >
                              <Download className="h-3.5 w-3.5" />
                              PDF
                            </Button>
                            {isPmOrAdmin && (
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setMemoToDelete(memo)}
                                title="Delete loading memo"
                              >
                                <Trash2 className="h-4 w-4 text-red-600" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="space-y-3 md:hidden">
                {filteredMemos.map((memo) => (
                  <div
                    key={memo.id}
                    className="rounded-xl border border-[rgba(111,78,55,0.16)] bg-[rgba(255,250,242,0.65)] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="navy">
                        <Truck className="h-3 w-3" />
                        {memo.vehicle_number}
                      </Badge>
                      <span className="text-xs text-[#6F4E37]">
                        {formatDisplayDate(memo.date)}
                      </span>
                    </div>
                    <p className="mt-2.5 text-sm font-semibold text-[#2D1B14]">
                      {formatLoadingMemoSummary(memo)}
                    </p>
                    {memo.remarks && (
                      <p className="mt-1 text-xs text-[#6F4E37]">{memo.remarks}</p>
                    )}
                    <div className="mt-3 flex items-center justify-between border-t border-[rgba(111,78,55,0.12)] pt-2.5">
                      <span className="truncate text-[11px] text-[#8C6D5A]">
                        {memo.generated_by}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => downloadLoadingMemoPdf(memo)}
                        >
                          <Download className="h-3.5 w-3.5" />
                          PDF
                        </Button>
                        {isPmOrAdmin && (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => setMemoToDelete(memo)}
                            title="Delete loading memo"
                          >
                            <Trash2 className="h-4 w-4 text-red-600" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(memoToDelete)}
        onClose={() => setMemoToDelete(null)}
        onConfirm={confirmDeleteMemo}
        loading={deletingMemo}
        title="Delete Loading Memo"
        description={`Permanently delete dispatch memo for vehicle "${memoToDelete?.vehicle_number ?? ""}" (${memoToDelete?.material_name ?? ""})?`}
        confirmLabel="Delete Memo"
      />
    </div>
  );
}

