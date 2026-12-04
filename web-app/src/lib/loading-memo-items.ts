export interface LoadingMemoItem {
  material_id?: string | null;
  material_name: string;
  quantity: number;
  unit: string;
}

export function formatMemoQuantity(quantity: number): string {
  const num = Number(quantity);
  if (!Number.isFinite(num)) return "0";
  return Number.isInteger(num) ? String(Math.trunc(num)) : String(num);
}

/**
 * Formats an item list cleanly for PDF / preview copy:
 * - 1 item:  "50 Bags of RAMCO"
 * - 2 items: "50 Bags of RAMCO and 10 Tons of M-Sand"
 * - 3+ items: "50 Bags of RAMCO, 10 Tons of M-Sand and 2 Loads of Blue Metal"
 */
export function formatLoadingMemoItemsPhrase(items: LoadingMemoItem[]): string {
  const valid = items.filter((item) => item.material_name.trim().length > 0);
  if (valid.length === 0) {
    return "0 Bags of Material";
  }
  const parts = valid.map(
    (item) =>
      `${formatMemoQuantity(item.quantity)} ${item.unit.trim() || "Bags"} of ${item.material_name.trim()}`
  );
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export function buildLoadingMemoSentence(
  vehicleNumber: string,
  items: LoadingMemoItem[]
): string {
  const cleanVehicle = vehicleNumber.trim().toUpperCase() || "TN— — — —";
  return `In the vehicle number, ${cleanVehicle}, ${formatLoadingMemoItemsPhrase(items)} to be loaded.`;
}

export function serializeLoadingMemoItems(items: LoadingMemoItem[]): {
  material_id: string | null;
  material_name: string;
  quantity: number;
  unit: string;
  descriptionSummary: string;
} {
  const first = items[0];
  if (!first) {
    return {
      material_id: null,
      material_name: "Material",
      quantity: 0,
      unit: "Bags",
      descriptionSummary: "Material × 0 Bags",
    };
  }

  const firstName = first.material_name.trim();
  const rest = items.slice(1);
  if (rest.length === 0) {
    return {
      material_id: first.material_id ?? null,
      material_name: firstName,
      quantity: first.quantity,
      unit: first.unit,
      descriptionSummary: `${firstName} × ${formatMemoQuantity(first.quantity)} ${first.unit}`,
    };
  }

  const extraParts = rest.map(
    (it) =>
      `${formatMemoQuantity(it.quantity)} ${it.unit.trim() || "Bags"} of ${it.material_name.trim()}`
  );
  const serializedName =
    extraParts.length === 1
      ? `${firstName} and ${extraParts[0]}`
      : `${firstName}, ${extraParts.slice(0, -1).join(", ")} and ${extraParts[extraParts.length - 1]}`;

  return {
    material_id: first.material_id ?? null,
    material_name: serializedName,
    quantity: first.quantity,
    unit: first.unit,
    descriptionSummary: items
      .map(
        (it) =>
          `${it.material_name.trim()} × ${formatMemoQuantity(it.quantity)} ${it.unit}`
      )
      .join(" + "),
  };
}

export function parseLoadingMemoItems(memo: {
  material_id?: string | null;
  material_name: string;
  quantity: number;
  unit: string;
  items?: LoadingMemoItem[] | null;
}): LoadingMemoItem[] {
  if (Array.isArray(memo.items) && memo.items.length > 0) {
    return memo.items;
  }

  const rawName = (memo.material_name ?? "").trim();
  const baseUnit = memo.unit || "Bags";
  const baseQty = Number(memo.quantity ?? 0);

  if (!rawName) {
    return [
      {
        material_id: memo.material_id ?? null,
        material_name: "Material",
        quantity: baseQty,
        unit: baseUnit,
      },
    ];
  }

  const clauseRegex = /(?:,\s*|\s+and\s+)(\d+(?:\.\d+)?)\s+([A-Za-z]+)\s+of\s+/g;
  const matches = Array.from(rawName.matchAll(clauseRegex));
  if (matches.length === 0) {
    return [
      {
        material_id: memo.material_id ?? null,
        material_name: rawName,
        quantity: baseQty,
        unit: baseUnit,
      },
    ];
  }

  const items: LoadingMemoItem[] = [];
  const firstMatchIdx = matches[0].index ?? rawName.length;
  items.push({
    material_id: memo.material_id ?? null,
    material_name: rawName.slice(0, firstMatchIdx).trim(),
    quantity: baseQty,
    unit: baseUnit,
  });

  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const nameStart = (m.index ?? 0) + m[0].length;
    const nameEnd =
      i + 1 < matches.length ? (matches[i + 1].index ?? rawName.length) : rawName.length;
    const name = rawName.slice(nameStart, nameEnd).trim();
    if (name) {
      items.push({
        material_id: null,
        material_name: name,
        quantity: Number(m[1]),
        unit: m[2],
      });
    }
  }

  return items;
}

export function formatLoadingMemoSummary(memo: {
  material_id?: string | null;
  material_name: string;
  quantity: number;
  unit: string;
  items?: LoadingMemoItem[] | null;
}): string {
  const items = parseLoadingMemoItems(memo);
  return items
    .map(
      (it) =>
        `${it.material_name} · ${formatMemoQuantity(it.quantity)} ${it.unit}`
    )
    .join("  +  ");
}
