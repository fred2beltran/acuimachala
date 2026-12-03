// Descargo de alimento desde la bodega: reglas puras (sin red), para el formulario y las pruebas.
// El stock viene del ERP; "comprometido" es lo confirmado en la app que el ERP aún no descontó.

export type IssueStatus = "borrador" | "confirmado" | "contabilizado" | "anulado";
export const STATUS_LABEL: Record<IssueStatus, string> = {
  borrador: "Borrador", confirmado: "Confirmado", contabilizado: "Contabilizado", anulado: "Anulado",
};
/** Clase de .status (los estados llevan siempre texto). */
export const STATUS_TONE: Record<IssueStatus, string> = {
  borrador: "neutral", confirmado: "amarillo", contabilizado: "verde", anulado: "rojo",
};

export type ConsumptionType = "alimentacion" | "reposicion" | "otro";
export const CONSUMPTION_TYPES: [ConsumptionType, string][] = [
  ["alimentacion", "Alimentación diaria"],
  ["reposicion", "Reposición a piscina"],
  ["otro", "Otro"],
];

export type Unit = "saco" | "kg";

/**
 * Unidad del ERP (saeunid.unid_nom_unid) → cómo se pasa a kg para el registro de alimento.
 * "KG", "KILO…" → kg; "SACO 25 KG", "QQ 45,36KG" → ese número de kg; otra (SACO, FUNDA…) → 25 kg.
 * TODO(kg): si el ERP tiene el peso por unidad en otra columna, leerlo de ahí.
 */
export function unitFromErp(name: string | null | undefined): { unit: Unit; kgPerUnit: number; unitName: string } {
  const unitName = (name ?? "").trim() || "UNIDAD";
  const t = unitName.toUpperCase();
  const m = /(\d+(?:[.,]\d+)?)\s*(KG|KILO)/.exec(t);
  if (m) return { unit: "saco", kgPerUnit: Number(m[1].replace(",", ".")), unitName };
  if (/^(KG|KGS|KILO|KILOS|KILOGRAMO|KILOGRAMOS)\.?$/.test(t)) return { unit: "kg", kgPerUnit: 1, unitName };
  return { unit: "saco", kgPerUnit: DEFAULT_KG_PER_BAG, unitName };
}
export const DEFAULT_KG_PER_BAG = 25;

export const issueLabel = (n: number | null | undefined) => (n ? `DA-${String(n).padStart(6, "0")}` : "DA-nuevo");

/** Producto de la bodega: lo del ERP más lo que se ajusta en la app. */
export type StockItem = {
  code: string;
  name: string;
  line?: string | null;
  group?: string | null;
  category?: string | null;
  brand?: string | null;
  /** Stock del ERP (unidad del ERP). null si el ERP no lo dio. */
  erpStock: number | null;
  /** Confirmado en la app y aún no descontado en el ERP. */
  committed: number;
  unit: Unit;
  /** Unidad tal como la nombra el ERP. */
  unitName: string;
  kgPerUnit: number;
  /** Último costo usado en la app (el ERP no lo da en la consulta). */
  unitCost: number | null;
  barcode?: string | null;
};

export const available = (i: Pick<StockItem, "erpStock" | "committed">) => (i.erpStock == null ? null : i.erpStock - i.committed);

export type IssueLine = {
  key: string;
  item_code: string;
  item_name: string;
  unit: Unit;
  unit_name: string;
  kg_per_unit: number;
  cycle_id: string;
  qty: string;
  kg: string;
  unit_cost: string;
};

export type IssueHeader = {
  date: string;
  warehouse_id: string;
  farm_id: string;
  area: string;
  consumption_type: ConsumptionType;
  reference: string;
  notes: string;
};

/** "1.234,5" o "1234.5" → número; vacío o inválido → null. */
export function num(s: string | number | null | undefined): number | null {
  if (s == null) return null;
  if (typeof s === "number") return Number.isFinite(s) ? s : null;
  const t = s.trim().replace(/\s/g, "");
  if (!t) return null;
  // Con coma decimal (es-EC): los puntos son miles.
  const norm = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** kg de la línea: lo escrito, o cantidad × kg por saco. */
export function lineKg(l: Pick<IssueLine, "qty" | "kg" | "unit" | "kg_per_unit">): number | null {
  const kg = num(l.kg);
  if (kg != null) return kg;
  const q = num(l.qty);
  if (q == null) return null;
  return round(l.unit === "kg" ? q : q * l.kg_per_unit, 2);
}

export const lineSubtotal = (l: Pick<IssueLine, "qty" | "unit_cost">) => round((num(l.qty) ?? 0) * (num(l.unit_cost) ?? 0), 2);

export function totals(lines: IssueLine[]) {
  let qty = 0, kg = 0, usd = 0, count = 0;
  for (const l of lines) {
    if (!l.item_code) continue;
    count++;
    qty += num(l.qty) ?? 0;
    kg += lineKg(l) ?? 0;
    usd += lineSubtotal(l);
  }
  return { count, qty: round(qty, 3), kg: round(kg, 2), usd: round(usd, 2) };
}

/** Busca por código, código de barras o nombre. Primero lo exacto, luego lo que empieza igual, luego lo que contiene. */
export function matchItems(items: StockItem[], query: string, limit = 8): StockItem[] {
  const q = fold(query);
  if (!q) return [];
  const scored: [number, StockItem][] = [];
  for (const i of items) {
    const code = fold(i.code), name = fold(i.name), bar = fold(i.barcode ?? "");
    let s = -1;
    if (code === q || (bar && bar === q)) s = 0;
    else if (code.startsWith(q)) s = 1;
    else if (name.startsWith(q)) s = 2;
    else if (q.split(" ").every((w) => name.includes(w) || code.includes(w))) s = 3;
    if (s >= 0) scored.push([s, i]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name, "es")).slice(0, limit).map(([, i]) => i);
}

/** Lo que manda un escáner: código exacto o código de barras exacto. */
export function scanLookup(items: StockItem[], text: string): StockItem | null {
  const q = fold(text);
  if (!q) return null;
  return items.find((i) => fold(i.code) === q || (i.barcode != null && fold(i.barcode) === q)) ?? null;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim().replace(/\s+/g, " ");

/** Línea ya existente con el mismo producto y la misma piscina (se propone sumar la cantidad). */
export function findDuplicate(lines: IssueLine[], item_code: string, cycle_id: string, exceptKey?: string): IssueLine | null {
  if (!item_code || !cycle_id) return null;
  return lines.find((l) => l.key !== exceptKey && l.item_code === item_code && l.cycle_id === cycle_id) ?? null;
}

/** Une dos líneas iguales: suma cantidades y kg (si los hay). */
export function mergeLines(into: IssueLine, from: IssueLine): IssueLine {
  const q = (num(into.qty) ?? 0) + (num(from.qty) ?? 0);
  const k1 = num(into.kg), k2 = num(from.kg);
  return { ...into, qty: q ? String(round(q, 3)) : "", kg: k1 != null || k2 != null ? String(round((k1 ?? lineKg(into) ?? 0) + (k2 ?? lineKg(from) ?? 0), 2)) : "" };
}

export type LineCheck = { errors: string[]; warnings: string[]; field: Partial<Record<"item" | "cycle" | "qty" | "kg" | "unit_cost", string>> };
export type IssueCheck = {
  header: Partial<Record<keyof IssueHeader, string>>;
  lines: Record<string, LineCheck>;
  /** Avisos que no bloquean (stock mínimo, duplicados). */
  warnings: string[];
  /** Problemas que impiden confirmar. */
  blocking: string[];
  totals: ReturnType<typeof totals>;
};

export type CheckOptions = {
  today: string;
  isAdmin: boolean;
  /** Tope en USD para campo (null = sin tope). */
  limitUsd: number | null;
  /** Meses cerrados en Costos, como "2026-11". */
  closedPeriods?: string[];
  /** Corridas abiertas (id). */
  openCycles?: Set<string>;
};

const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const fmtQ = (n: number) => n.toLocaleString("es-EC", { maximumFractionDigits: 3 });

/**
 * Validación en vivo del descargo completo. Lo mismo vuelve a revisar la base al confirmar
 * (confirm_feed_issue), con el stock leído del ERP en ese momento.
 */
export function checkIssue(h: IssueHeader, lines: IssueLine[], items: Map<string, StockItem>, o: CheckOptions): IssueCheck {
  const header: IssueCheck["header"] = {};
  const out: IssueCheck["lines"] = {};
  const warnings: string[] = [];
  const blocking: string[] = [];

  if (!h.warehouse_id) header.warehouse_id = "Elige la bodega";
  if (!h.date) header.date = "Escribe la fecha";
  else if (h.date > addDay(o.today, 1)) header.date = "La fecha no puede ser futura";
  else if (o.closedPeriods?.includes(h.date.slice(0, 7))) header.date = "Ese mes está cerrado en Costos";
  for (const v of Object.values(header)) if (v) blocking.push(v);

  const used = lines.filter((l) => l.item_code);
  if (!used.length) blocking.push("Agrega al menos una línea");

  // Pedido total por producto (las líneas del mismo producto suman contra el mismo stock).
  const asked = new Map<string, number>();
  for (const l of used) asked.set(l.item_code, (asked.get(l.item_code) ?? 0) + (num(l.qty) ?? 0));

  used.forEach((l, idx) => {
    const c: LineCheck = { errors: [], warnings: [], field: {} };
    const it = items.get(l.item_code);
    const q = num(l.qty);
    const kg = lineKg(l);
    const cost = num(l.unit_cost);
    if (!l.cycle_id) c.field.cycle = "Elige la piscina";
    else if (o.openCycles && !o.openCycles.has(l.cycle_id)) c.field.cycle = "La corrida ya está cerrada";
    if (q == null) c.field.qty = "Escribe la cantidad";
    else if (q <= 0) c.field.qty = "La cantidad debe ser mayor que 0";
    if (kg == null || kg <= 0) c.field.kg = c.field.qty ? undefined : "Faltan los kg";
    if (cost == null) c.field.unit_cost = "Escribe el costo unitario";
    else if (cost < 0) c.field.unit_cost = "El costo no puede ser negativo";
    if (!it) c.field.item = "Este producto no está en la bodega elegida";
    else {
      const av = available(it);
      const total = asked.get(l.item_code) ?? 0;
      if (av == null) c.field.item = "El ERP no dio el stock de este producto";
      else if (total > av + 0.0005) c.field.qty = `Stock insuficiente: disponible ${fmtQ(Math.max(av, 0))} ${it.unitName}`;
      // TODO(mínimo): la consulta del ERP no trae stock mínimo; se avisa solo cuando la salida deja la bodega en cero.
      else if (av - total <= 0.0005) c.warnings.push("Deja este producto sin stock en la bodega");
    }
    const dup = findDuplicate(used.slice(0, idx), l.item_code, l.cycle_id);
    if (dup) c.warnings.push("Mismo producto y piscina que otra línea: puedes sumarlas");
    for (const v of Object.values(c.field)) if (v) c.errors.push(v);
    if (c.errors.length) blocking.push(`Línea ${idx + 1} (${l.item_name}): ${c.errors.join(", ")}`);
    for (const w of c.warnings) warnings.push(`Línea ${idx + 1} (${l.item_name}): ${w}`);
    out[l.key] = c;
  });

  const t = totals(lines);
  if (!o.isAdmin && o.limitUsd != null && t.usd > o.limitUsd)
    blocking.push(`Suma USD ${t.usd.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} y supera tu tope de USD ${o.limitUsd.toLocaleString("es-EC", { minimumFractionDigits: 2 })}: guárdalo y pide a la administración que lo confirme`);

  return { header, lines: out, warnings, blocking, totals: t };
}

/**
 * Línea nueva con los datos del producto (costo recordado).
 * TODO(costo): la consulta del ERP no trae costo; se propone el último usado. Tomar el costo promedio
 * del ERP cuando se confirme su columna en saeprbo/saeprod.
 */
export function lineFromItem(it: StockItem, key: string, cycle_id = ""): IssueLine {
  return {
    key, item_code: it.code, item_name: it.name, unit: it.unit, unit_name: it.unitName, kg_per_unit: it.kgPerUnit, cycle_id,
    qty: "", kg: "", unit_cost: it.unitCost != null ? String(it.unitCost) : "",
  };
}

/** Lo que se manda a save_feed_issue. */
export function toPayload(id: string | null, companyId: string, h: IssueHeader, lines: IssueLine[]) {
  return {
    id, company_id: companyId, ...h,
    lines: lines.filter((l) => l.item_code).map((l) => ({
      item_code: l.item_code, item_name: l.item_name, unit: l.unit, unit_name: l.unit_name, kg_per_unit: l.kg_per_unit, cycle_id: l.cycle_id || null,
      qty: num(l.qty), kg: lineKg(l), unit_cost: num(l.unit_cost),
    })),
  };
}
