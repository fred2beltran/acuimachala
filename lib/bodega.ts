// Descargo de bodega (alimento e insumos): reglas puras (sin red), para el formulario y las pruebas.
// Productos, stock disponible, unidad y costo vienen del ERP tal cual; la app no los convierte ni los ajusta.

export type IssueStatus = "borrador" | "confirmado" | "contabilizado" | "anulado";
export const STATUS_LABEL: Record<IssueStatus, string> = {
  borrador: "Borrador", confirmado: "Grabado", contabilizado: "Contabilizado", anulado: "Anulado",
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

/** "kg" si la unidad del ERP es kilogramos; "saco" para cualquier otra unidad del ERP. */
export type Unit = "saco" | "kg";

/**
 * Unidad del ERP (saeunid.unid_nom_unid), sin convertir nada: la cantidad va en esa unidad.
 * Si la unidad es kilogramos, los kg del registro de alimento son la cantidad; si no, se escriben.
 */
export function unitFromErp(name: string | null | undefined): { unit: Unit; unitName: string } {
  const unitName = (name ?? "").trim() || "UNIDAD";
  const kg = /^(KG|KGS|KILO|KILOS|KILOGRAMO|KILOGRAMOS)\.?$/.test(unitName.toUpperCase());
  return { unit: kg ? "kg" : "saco", unitName };
}

/** Etapa por defecto del alimento: 30 Engorde. */
export const DEFAULT_PHASE = "30";

/**
 * Etapa (centro de costo) de una línea del descargo (regla de Freddy, migración 0033): el alimento va solo a
 * 30 Engorde; un insumo va a 10 Preparación mientras la piscina no esté sembrada y, sembrada, a 10 o 30.
 */
export function lineStage(kind: "alimento" | "insumo" | undefined, sown: boolean, chosen: string, received = false, precria = false): "10" | "20" | "30" | "40" {
  if (kind !== "insumo") return "30";
  if (!sown) return "10";
  // Piscina que recibió juveniles de pre-cría: la logística de la transferencia va a 20 (migración 0034).
  if (received && chosen === "20") return "20";
  // Insumos de pesca (hielo, metabisulfito, gavetas) a 40 Cosecha de una piscina (migración 0048).
  if (!precria && chosen === "40") return "40";
  return chosen === "10" ? "10" : "30";
}

export const issueLabel = (n: number | null | undefined, prefix?: string | null) => {
  const pre = (prefix ?? "").trim().toUpperCase();
  if (!n) return pre ? `${pre}-DA-nuevo` : "DA-nuevo";
  const base = `DA-${String(n).padStart(6, "0")}`;
  return pre ? `${pre}-${base}` : base;
};

/** Producto de la bodega, tal como lo da el ERP (la app no lo cambia). */
export type StockItem = {
  code: string;
  name: string;
  line?: string | null;
  group?: string | null;
  category?: string | null;
  brand?: string | null;
  /** Stock disponible del ERP (prbo_dis_prod), en la unidad del ERP. null si el ERP no lo dio. */
  erpStock: number | null;
  unit: Unit;
  /** Unidad tal como la nombra el ERP. */
  unitName: string;
  /** Costo promedio actual del ERP (prbo_uco_prod). */
  unitCost: number | null;
  barcode?: string | null;
};

/**
 * Qué es la línea: "alimento" crea el registro de alimento de la piscina (pide kg);
 * "insumo" (cal, probiótico, fertilizante, combustible…) solo carga su costo a la etapa de la corrida.
 */
export type LineKind = "alimento" | "insumo";
export const KIND_LABEL: Record<LineKind, string> = { alimento: "Alimento", insumo: "Insumo" };

/** Alimento si la línea, grupo, categoría o nombre del ERP dice balanceado o alimento; si no, insumo. */
export function kindOf(it: Pick<StockItem, "name" | "line" | "group" | "category">): LineKind {
  const text = [it.line, it.group, it.category, it.name].filter(Boolean).join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
  return /BALANCEAD|ALIMENT/.test(text) ? "alimento" : "insumo";
}

/** Disponible = stock del ERP, tal cual. */
export const available = (i: Pick<StockItem, "erpStock">) => i.erpStock;

export type IssueLine = {
  key: string;
  item_code: string;
  item_name: string;
  unit: Unit;
  unit_name: string;
  cycle_id: string;
  /** Etapa de la corrida (centro de costo): 10 Preparación, 30 Engorde… */
  phase_code: string;
  qty: string;
  kg: string;
  unit_cost: string;
  /** Sin valor = alimento (descargos guardados antes de 0029). */
  kind?: LineKind;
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

/** kg de la línea para el registro de alimento: la cantidad si la unidad del ERP es kg; si no, lo escrito. */
export function lineKg(l: Pick<IssueLine, "qty" | "kg" | "unit" | "kind">): number | null {
  if (l.kind === "insumo") return null;
  if (l.unit === "kg") return num(l.qty);
  return num(l.kg);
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

/** Une dos líneas iguales: suma cantidades y, si la unidad no es kg, los kg escritos. */
export function mergeLines(into: IssueLine, from: IssueLine): IssueLine {
  const q = (num(into.qty) ?? 0) + (num(from.qty) ?? 0);
  const k1 = num(into.kg), k2 = num(from.kg);
  const kg = into.kind === "insumo" || into.unit === "kg" || (k1 == null && k2 == null) ? "" : String(round((k1 ?? 0) + (k2 ?? 0), 2));
  return { ...into, qty: q ? String(round(q, 3)) : "", kg };
}

export type LineCheck = { errors: string[]; warnings: string[]; field: Partial<Record<"item" | "cycle" | "qty" | "kg" | "unit_cost", string>> };
export type IssueCheck = {
  header: Partial<Record<keyof IssueHeader, string>>;
  lines: Record<string, LineCheck>;
  /** Avisos que no bloquean (bodega en cero, duplicados). */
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
  /** Corridas iniciadas y aún sin sembrar (en preparación): no reciben alimento. */
  unsownCycles?: Set<string>;
  /** Camaronera de cada corrida (id → farm_id), para revisar que la piscina sea de la camaronera elegida. */
  cycleFarm?: Map<string, string | null>;
  /** Nombre de cada camaronera (id → nombre), para el aviso de descargo con varias camaroneras. */
  farmName?: Map<string, string>;
  /** Productos con «Prorratea» en Cuentas contables: pueden ir sin piscina (sin centro de costo). */
  prorratea?: Set<string>;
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
    const noCenter = !l.cycle_id && !!o.prorratea?.has(l.item_code);
    if (noCenter) { /* Prorratea: va sin piscina ni centro de costo. */ }
    else if (!l.cycle_id) c.field.cycle = "Elige la piscina";
    else if (o.openCycles && !o.openCycles.has(l.cycle_id)) c.field.cycle = "La corrida ya está cerrada";
    else if (h.farm_id && o.cycleFarm && o.cycleFarm.get(l.cycle_id) !== h.farm_id) c.field.cycle = "La piscina no es de la camaronera elegida";
    else if (l.kind !== "insumo" && o.unsownCycles?.has(l.cycle_id)) c.field.cycle = "La piscina aún no está sembrada: el alimento va solo a Engorde";
    if (q == null) c.field.qty = "Escribe la cantidad";
    else if (q <= 0) c.field.qty = "La cantidad debe ser mayor que 0";
    if (!noCenter && l.kind !== "insumo" && l.unit !== "kg" && (kg == null || kg <= 0)) c.field.kg = `Escribe los kg de ${l.unit_name}`;
    if (cost == null) c.field.unit_cost = it && it.unitCost == null ? "El ERP no dio el costo: escríbelo" : "Escribe el costo unitario";
    else if (cost < 0) c.field.unit_cost = "El costo no puede ser negativo";
    if (!it) c.field.item = "Este producto no está en la bodega elegida";
    else {
      const av = available(it);
      const total = asked.get(l.item_code) ?? 0;
      if (av == null) c.field.item = "El ERP no dio el stock de este producto";
      else if (total > av + 0.0005) c.field.qty = `Stock insuficiente: disponible ${fmtQ(Math.max(av, 0))} ${it.unitName} en el ERP`;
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

  // Piscinas de varias camaroneras en un mismo descargo: P01 se repite entre camaroneras.
  if (o.cycleFarm) {
    const fs = [...new Set(used.filter((l) => l.cycle_id && o.cycleFarm!.has(l.cycle_id)).map((l) => o.cycleFarm!.get(l.cycle_id) ?? ""))];
    if (fs.length > 1)
      warnings.push(`El descargo tiene piscinas de ${fs.length} camaroneras (${fs.map((f) => o.farmName?.get(f) ?? (f ? "?" : "sin camaronera")).join(", ")}): revisa que cada línea sea de la camaronera correcta`);
  }

  const t = totals(lines);
  if (!o.isAdmin && o.limitUsd != null && t.usd > o.limitUsd)
    blocking.push(`Suma USD ${t.usd.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} y supera tu tope de USD ${o.limitUsd.toLocaleString("es-EC", { minimumFractionDigits: 2 })}: guárdalo y pide a la administración que lo grabe`);

  return { header, lines: out, warnings, blocking, totals: t };
}

/** Línea nueva con los datos del producto del ERP: unidad y costo promedio actual. */
export function lineFromItem(it: StockItem, key: string, cycle_id = ""): IssueLine {
  return {
    key, item_code: it.code, item_name: it.name, unit: it.unit, unit_name: it.unitName, cycle_id, phase_code: DEFAULT_PHASE,
    qty: "", kg: "", unit_cost: it.unitCost != null ? String(it.unitCost) : "", kind: kindOf(it),
  };
}

/** Lo que se manda a save_feed_issue. clientId: id propio de un descargo hecho sin señal (reenviarlo no lo duplica). */
export function toPayload(
  id: string | null,
  companyId: string,
  h: IssueHeader,
  lines: IssueLine[],
  clientId?: string | null,
  connectionId?: string | null,
) {
  return {
    id,
    company_id: companyId,
    ...(connectionId ? { connection_id: connectionId } : {}),
    ...h,
    client_id: id ? null : clientId ?? null,
    lines: lines.filter((l) => l.item_code).map((l) => ({
      item_code: l.item_code, item_name: l.item_name, unit: l.unit, unit_name: l.unit_name, kg_per_unit: 1, cycle_id: l.cycle_id || null, phase_code: l.phase_code || DEFAULT_PHASE,
      qty: num(l.qty), kg: lineKg(l), unit_cost: num(l.unit_cost), kind: l.kind ?? "alimento",
    })),
  };
}

/** Un descargo grabado sin señal, guardado en el teléfono hasta que vuelva la conexión. */
export type QueuedIssue = {
  clientId: string;
  id: string | null;
  connectionId?: string | null;
  header: IssueHeader;
  lines: IssueLine[];
  at: string;
  error?: string;
};
export const issueQueueKey = (companyId: string, userId: string, connectionId?: string | null) =>
  connectionId ? `acui.descargo.cola.${companyId}.${connectionId}.${userId}` : `acui.descargo.cola.${companyId}.${userId}`;
export const stockCacheKey = (companyId: string, warehouseId: string, connectionId?: string | null) =>
  connectionId ? `acui.descargo.stock.${companyId}.${connectionId}.${warehouseId}` : `acui.descargo.stock.${companyId}.${warehouseId}`;
/** Evento que avisa que cambió la cola de descargos del teléfono. */
export const ISSUE_QUEUE_EVENT = "acui-cola-descargos";

/** Falla de red (sin señal o sin respuesta del servidor), distinta de un rechazo con motivo. */
/**
 * Falla de red de verdad (sin señal o la petición no llegó), distinta de un error del servidor.
 * Solo esto deja el descargo en el teléfono; cualquier otro error se muestra con su motivo.
 */
export const isOfflineError = (e: unknown, online = typeof navigator === "undefined" ? true : navigator.onLine) =>
  online === false || (e instanceof TypeError && /fetch|network|load failed|internet/i.test(e.message)) || /Failed to fetch|NetworkError|Load failed/i.test(String(e));

export type QueueResult = { ok: true; doc_number: number } | { ok: false; message: string; id?: string; doc_number?: number };

/**
 * Envía los descargos del teléfono en orden. Cada uno se graba solo si el saldo del ERP alcanza
 * (lo revisa el servidor al llegar). Sin señal se detiene y conserva el resto; si el ERP o la base lo
 * rechazan, el descargo queda como borrador en la app con el motivo.
 */
export async function syncIssueQueue(items: QueuedIssue[], send: (q: QueuedIssue) => Promise<QueueResult>) {
  const done: { q: QueuedIssue; r: QueueResult }[] = [];
  for (let i = 0; i < items.length; i++) {
    let r: QueueResult;
    // Sin señal: se reintenta luego, sin marcar error. Otro error del servidor vuelve con su motivo.
    try { r = await send(items[i]); } catch (e) {
      if (isOfflineError(e)) return { done, remaining: items.slice(i), offline: true };
      r = { ok: false, message: `El servidor no respondió bien: ${e instanceof Error ? e.message : String(e)}` };
    }
    done.push({ q: items[i], r: r! });
  }
  return { done, remaining: [] as QueuedIssue[], offline: false };
}

// ── Varias piscinas en un paso ─────────────────────────────────────────────

/** kg por unidad que dice el nombre de la unidad del ERP ("SACO 25 KG" → 25); null si no lo dice. */
export function kgPerUnitFromName(unitName: string | null | undefined): number | null {
  const m = /(\d+(?:[.,]\d+)?)\s*(KG|KILO)/i.exec(unitName ?? "");
  const n = m ? num(m[1]) : null;
  return n != null && n > 0 ? n : null;
}

/**
 * Reparte un total según pesos (1 para partes iguales, hectáreas para por área).
 * Si el total es entero reparte enteros (sacos); si no, centésimas. La suma es siempre el total.
 */
export function splitTotal(total: number, weights: number[]): number[] {
  if (!weights.length || !(total > 0)) return weights.map(() => 0);
  const pos = weights.map((x) => (x > 0 ? x : 0));
  const ws = pos.some((x) => x > 0) ? pos : weights.map(() => 1);
  const sum = ws.reduce((a, b) => a + b, 0);
  const step = Number.isInteger(total) ? 1 : 0.01;
  const units = Math.round(total / step);
  const exact = ws.map((x) => (units * x) / sum);
  const base = exact.map((x) => Math.floor(x + 1e-9));
  let left = units - base.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - base[i], i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left <= 0) break; base[i]++; left--; }
  return base.map((u) => round(u * step, 2));
}

/** Una línea por piscina elegida, con la cantidad y, si la unidad no es kg, los kg por unidad. */
export function linesForPonds(it: StockItem, picks: { cycle_id: string; qty: number }[], kgPerUnit: number | null, newKey: () => string): IssueLine[] {
  return picks.filter((p) => p.cycle_id && p.qty > 0).map((p) => {
    const l = lineFromItem(it, newKey(), p.cycle_id);
    const kg = l.kind !== "insumo" && l.unit !== "kg" && kgPerUnit ? String(round(p.qty * kgPerUnit, 2)) : "";
    return { ...l, qty: String(round(p.qty, 3)), kg };
  });
}

/**
 * Repite un descargo anterior: mismas piscinas, productos y cantidades, con el costo de hoy.
 * Quita las líneas de corridas cerradas o de productos que ya no están en la bodega.
 */
export function repeatLines(prev: IssueLine[], items: Map<string, StockItem>, openCycles: Set<string>, newKey: () => string) {
  const lines: IssueLine[] = [];
  let dropped = 0;
  for (const l of prev) {
    const it = items.get(l.item_code);
    if (!it || !openCycles.has(l.cycle_id)) { dropped++; continue; }
    lines.push({ ...l, key: newKey(), unit: it.unit, unit_name: it.unitName, unit_cost: it.unitCost != null ? String(it.unitCost) : l.unit_cost, kind: l.kind ?? kindOf(it) });
  }
  return { lines, dropped };
}

export type IssueListRow = {
  id: string;
  kind?: "descargo" | "siembra";
  doc_number: number;
  doc_label?: string;
  href?: string;
  erp_num_sec: string | null;
  date: string;
  status: IssueStatus;
  total: number;
  qty: number;
  reference: string | null;
  warehouse_id: string | null;
  warehouse_name: string;
  requester: string;
};

export type IssueReportFilter = {
  status: IssueStatus | "todos";
  warehouseId: string;
  requester: string;
  from: string;
  to: string;
  query: string;
};

export type IssueSortKey = "erp_num_sec" | "doc_number" | "date" | "warehouse" | "requester" | "qty" | "total" | "status";
export type SortDir = "asc" | "desc";

/** Filtra y ordena los descargos para el reporte dinámico de Bodega. */
export function filterAndSortIssues(
  rows: IssueListRow[],
  filter: IssueReportFilter,
  sortKey: IssueSortKey = "doc_number",
  sortDir: SortDir = "desc",
): IssueListRow[] {
  const q = fold(filter.query);
  const out = rows.filter((r) => {
    if (filter.status !== "todos" && r.status !== filter.status) return false;
    if (filter.warehouseId && r.warehouse_id !== filter.warehouseId) return false;
    if (filter.requester && r.requester !== filter.requester) return false;
    if (filter.from && r.date < filter.from) return false;
    if (filter.to && r.date > filter.to) return false;
    if (q) {
      const lbl = r.doc_label ?? issueLabel(r.doc_number);
      const kindWord = r.kind === "siembra" ? "siembra" : "descargo";
      const hay = fold(`${r.erp_num_sec ?? ""} ${lbl} ${kindWord} ${r.warehouse_name} ${r.requester} ${r.reference ?? ""} ${STATUS_LABEL[r.status]}`);
      if (!q.split(" ").every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const dir = sortDir === "asc" ? 1 : -1;
  return out.sort((a, b) => {
    let c = 0;
    if (sortKey === "erp_num_sec") c = (a.erp_num_sec ?? "").localeCompare(b.erp_num_sec ?? "", "es", { numeric: true }) || a.doc_number - b.doc_number;
    else if (sortKey === "doc_number") c = a.doc_number - b.doc_number || (a.doc_label ?? "").localeCompare(b.doc_label ?? "", "es");
    else if (sortKey === "date") c = a.date.localeCompare(b.date) || (a.erp_num_sec ?? "").localeCompare(b.erp_num_sec ?? "", "es", { numeric: true }) || a.doc_number - b.doc_number;
    else if (sortKey === "warehouse") c = a.warehouse_name.localeCompare(b.warehouse_name, "es") || a.doc_number - b.doc_number;
    else if (sortKey === "requester") c = a.requester.localeCompare(b.requester, "es") || a.doc_number - b.doc_number;
    else if (sortKey === "qty") c = a.qty - b.qty || a.doc_number - b.doc_number;
    else if (sortKey === "total") c = a.total - b.total || a.doc_number - b.doc_number;
    else if (sortKey === "status") c = STATUS_LABEL[a.status].localeCompare(STATUS_LABEL[b.status], "es") || a.doc_number - b.doc_number;
    return c * dir;
  });
}

/** Totales en USD y cantidad de los descargos visibles. En "todos", excluye los anulados del total vigente. */
export function summarizeIssues(rows: IssueListRow[], statusFilter: IssueStatus | "todos") {
  let usd = 0;
  let qty = 0;
  let voidedCount = 0;
  let voidedUsd = 0;
  const includeVoided = statusFilter === "anulado";
  for (const r of rows) {
    if (r.status === "anulado") {
      voidedCount++;
      voidedUsd += Number(r.total) || 0;
      if (!includeVoided) continue;
    }
    usd += Number(r.total) || 0;
    qty += Number(r.qty) || 0;
  }
  return {
    count: rows.length,
    activeCount: rows.length - voidedCount,
    voidedCount,
    usd: round(usd, 2),
    qty: round(qty, 3),
    voidedUsd: round(voidedUsd, 2),
  };
}
