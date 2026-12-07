// Control de costos: árbol de centros, asientos para el ERP y exportación.
// Funciones puras (sin base de datos) para poder probarlas. La migración 0007 guarda
// el libro de costos y hace el prorrateo; aquí se suman ramas y se arman los asientos.

export type CenterKind = "agrupador" | "productivo" | "servicio" | "administrativo" | "comun" | "preparacion" | "etapa";

export type Center = {
  id: string;
  parent_id: string | null;
  code: string;
  path: string;
  depth: number;
  name: string;
  kind: CenterKind;
  pond_id?: string | null;
  cycle_id?: string | null;
  farm_id?: string | null;
  hectares?: number | string | null;
  erp_code?: string | null;
  valid_to?: string | null;
};
export type CenterSum = { cost_center_id: string; period_amount: number | string; total_amount: number | string };
export type Element = { id: string; code: string; name: string; behavior: "directo" | "indirecto" | "gasto_periodo"; sort_order?: number };
export type Movement = { id: string; cost_center_id: string; cost_element_id: string; date: string; amount: number | string; source_type: string; phase_code?: string | null };
export type Phase = { code: string; name: string };
export type Mapping = { cost_element_id: string; center_kind: Exclude<CenterKind, "agrupador"> | null; debit_account: string | null; credit_account: string | null };

export const KIND_LABEL: Record<CenterKind, string> = {
  agrupador: "Agrupador",
  productivo: "Productivo",
  servicio: "Servicio",
  administrativo: "Administrativo",
  comun: "Común",
  preparacion: "Preparación antes de sembrar",
  etapa: "Etapa de la corrida",
};

export const BASIS_LABEL: Record<string, string> = {
  hectareas: "Hectáreas",
  hectareas_dia: "Hectáreas-día",
  dias: "Días de corrida",
  kg_alimento: "Kg de alimento",
  muestreos: "Número de muestreos",
  fijo: "Porcentajes fijos",
};

export const SOURCE_LABEL: Record<string, string> = {
  feeding: "Alimentación",
  stocking: "Siembra",
  expense: "Costo registrado",
  manual: "Registro manual",
  allocation: "Prorrateo",
  traspaso: "Traspaso de preparación",
  insumo: "Insumo de bodega",
  transferencia: "Transferencia de juveniles",
};

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "2026-09-17" → "2026-09-01". */
export const periodOf = (date: string) => `${date.slice(0, 7)}-01`;

/** Último día del mes de un período: "2026-02-01" → "2026-02-28". */
export function periodEnd(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${period.slice(0, 7)}-${String(last).padStart(2, "0")}`;
}

/** "2026-09-01" → "septiembre 2026". */
export const periodLabel = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/** Los últimos n meses hasta el de `today`, del más reciente al más antiguo. */
export function recentPeriods(today: string, n = 12): string[] {
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}-${String(m).padStart(2, "0")}-01`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

/** Período válido de la dirección (?periodo=2026-09) o el del día. */
export function parsePeriod(v: string | undefined, today: string): string {
  return v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? `${v}-01` : periodOf(today);
}

const n = (v: number | string | null | undefined) => (v == null || v === "" ? 0 : Number(v));
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export type TreeRow = {
  center: Center;
  leaf: boolean;
  /** Costo registrado en el propio centro. */
  own: { period: number; total: number };
  /** Costo del centro más todos sus descendientes. */
  rolled: { period: number; total: number };
};

/** Compara paths en orden natural por segmento (P2 antes de P10). */
export function comparePaths(a: string, b: string): number {
  const as = a.split(".");
  const bs = b.split(".");
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    const c = as[i].localeCompare(bs[i], "es", { numeric: true });
    if (c !== 0) return c;
  }
  return as.length - bs.length;
}

/** Árbol en orden de lectura con sumas propias y acumuladas por rama. */
export function rollupTree(centers: Center[], sums: CenterSum[]): TreeRow[] {
  const byId = new Map(centers.map((c) => [c.id, c]));
  const rows = new Map<string, TreeRow>(
    centers.map((c) => [c.id, { center: c, leaf: true, own: { period: 0, total: 0 }, rolled: { period: 0, total: 0 } }]),
  );
  for (const c of centers) if (c.parent_id && rows.has(c.parent_id)) rows.get(c.parent_id)!.leaf = false;
  for (const s of sums) {
    const row = rows.get(s.cost_center_id);
    if (!row) continue;
    const p = n(s.period_amount);
    const t = n(s.total_amount);
    row.own.period += p;
    row.own.total += t;
    // Sube por los padres (con tope por si hubiera un ciclo en los datos).
    let cur: Center | undefined = row.center;
    for (let guard = 0; cur && guard < 64; guard++) {
      const r = rows.get(cur.id)!;
      r.rolled.period += p;
      r.rolled.total += t;
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
  }
  for (const r of rows.values()) {
    r.own = { period: round2(r.own.period), total: round2(r.own.total) };
    r.rolled = { period: round2(r.rolled.period), total: round2(r.rolled.total) };
  }
  return [...rows.values()].sort((a, b) => comparePaths(a.center.path, b.center.path));
}

/** Centros que aceptan movimientos: hojas que no son agrupadores. */
export const postableCenters = (rows: TreeRow[]) => rows.filter((r) => r.leaf && r.center.kind !== "agrupador").map((r) => r.center);

/** Mapeo de cuentas de un elemento: primero el del tipo de centro, si no el general. */
export function accountFor(mappings: Mapping[], elementId: string, kind: CenterKind): Mapping | undefined {
  const own = mappings.filter((m) => m.cost_element_id === elementId);
  return own.find((m) => m.center_kind === kind) ?? own.find((m) => m.center_kind == null);
}

export type JournalKind = "costos" | "prorrateo";

export type JournalLine = {
  line_no: number;
  date: string;
  account_code: string | null;
  cost_center_code: string;
  debit: number;
  credit: number;
  description: string;
  source_movement_ids: string[];
};

/**
 * Centro de costo para el ERP: su código del ERP (o su path si no tiene). En una corrida con
 * código del ERP se agrega la fase, como en el plan del ERP: 1.12.001.2601 + 30 → 1.12.001.2601.30.
 */
export function centerCode(c: Pick<Center, "erp_code" | "path" | "cycle_id">, phase?: string | null): string {
  if (c.cycle_id && c.erp_code && phase) return `${c.erp_code}.${phase}`;
  return c.erp_code || c.path;
}

/** Movimientos de cada lote: los internos (prorrateo y traspasos) van aparte de los consumos. */
export const INTERNAL_SOURCES = new Set(["allocation", "traspaso", "transferencia"]);
export const movementsFor = <T extends Pick<Movement, "source_type">>(kind: JournalKind, all: T[]) =>
  all.filter((m) => (kind === "prorrateo") === INTERNAL_SOURCES.has(m.source_type));

/**
 * Asiento del período, resumido por cuenta, centro de costo y elemento.
 * - Cada movimiento va al debe (o al haber si es negativo) de la cuenta del centro
 *   (debit_account del mapeo: activo biológico en proceso, cuenta puente del servicio o gasto).
 * - Los consumos (alimento, larva, gastos, registros manuales) llevan su contrapartida en
 *   credit_account (inventario, cuentas por pagar, nómina, depreciación acumulada).
 * - Prorrateos y traspasos no la necesitan: la salida del centro origen y las entradas en
 *   los destinos ya suman cero.
 * Una cuenta sin mapear queda en null: el lote no se aprueba hasta completarla.
 */
export function buildJournalLines(input: {
  kind: JournalKind;
  period: string;
  movements: Movement[];
  centers: Center[];
  elements: Element[];
  mappings: Mapping[];
}): JournalLine[] {
  const date = periodEnd(input.period);
  const centers = new Map(input.centers.map((c) => [c.id, c]));
  const elements = new Map(input.elements.map((e) => [e.id, e]));
  type Acc = { account: string | null; center: string; description: string; amount: number; ids: string[]; order: string };
  const acc = new Map<string, Acc>();
  const add = (account: string | null, center: string, description: string, amount: number, id: string, order: string) => {
    const key = `${account ?? ""}|${center}|${description}`;
    const cur = acc.get(key) ?? { account, center, description, amount: 0, ids: [], order };
    cur.amount += amount;
    cur.ids.push(id);
    acc.set(key, cur);
  };
  for (const m of movementsFor(input.kind, input.movements)) {
    const c = centers.get(m.cost_center_id);
    const e = elements.get(m.cost_element_id);
    if (!c || !e) continue;
    const amount = n(m.amount);
    if (amount === 0) continue;
    const map = accountFor(input.mappings, e.id, c.kind);
    const center = centerCode(c, m.phase_code);
    const order = `${String(e.sort_order ?? 100).padStart(4, "0")}|${e.code}`;
    add(map?.debit_account || null, center, input.kind === "prorrateo" ? `${e.name} · prorrateo` : e.name, amount, m.id, order + "|1");
    if (input.kind === "costos") add(map?.credit_account || null, center, `${e.name} · contrapartida`, -amount, m.id, order + "|2");
  }
  const lines = [...acc.values()]
    .map((a) => ({ ...a, amount: round2(a.amount) }))
    .filter((a) => a.amount !== 0)
    .sort((a, b) => a.order.localeCompare(b.order) || comparePaths(a.center, b.center) || (b.amount - a.amount));
  return lines.map((a, i) => ({
    line_no: i + 1,
    date,
    account_code: a.account,
    cost_center_code: a.center,
    debit: a.amount > 0 ? a.amount : 0,
    credit: a.amount < 0 ? -a.amount : 0,
    description: `${a.description} · ${periodLabel(input.period)}`,
    source_movement_ids: a.ids,
  }));
}

export function journalTotals(lines: Pick<JournalLine, "debit" | "credit" | "account_code">[]) {
  const debit = round2(lines.reduce((s, l) => s + n(l.debit), 0));
  const credit = round2(lines.reduce((s, l) => s + n(l.credit), 0));
  return { debit, credit, balanced: debit === credit, missingAccounts: lines.filter((l) => !l.account_code).length };
}

/** Cifra de CSV con punto decimal y dos decimales (formato neutro para cualquier ERP). */
const csvNum = (v: number | string) => n(v).toFixed(2);
const csvCell = (v: string) => (/[",\n\r;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Lote en CSV (RFC 4180, UTF-8 con BOM para que Excel respete las tildes). */
export function journalCsv(lines: Pick<JournalLine, "line_no" | "date" | "account_code" | "cost_center_code" | "debit" | "credit" | "description">[]): string {
  const head = ["linea", "fecha", "cuenta", "centro_costo", "debe", "haber", "glosa"];
  const body = lines.map((l) =>
    [String(l.line_no), l.date, l.account_code ?? "", l.cost_center_code, csvNum(l.debit), csvNum(l.credit), l.description ?? ""].map(csvCell).join(","),
  );
  return "\uFEFF" + [head.join(","), ...body].join("\r\n") + "\r\n";
}

// Estructura de centros de costos del ERP ------------------------------------------------
// Formato de la empresa: 1 > 1.12 (camaronera) > 1.12.001 (piscina) > 1.12.001.2601 (corrida)
// > 1.12.001.2601.10 (fase), y 1.12.901 … 1.12.905 (administración y servicios).

export type ErpFarm = {
  code: string;
  name: string;
  services: { code: string; name: string; kind: "administrativo" | "servicio" }[];
  ponds: { code: string; name: string; number: number; hectares: number | null }[];
};
export type ErpStructure = { root: string | null; rootName: string | null; farms: ErpFarm[]; phases: Phase[]; skipped: number };

/** "CAM 12. PISCINA 01. PREPARACION" → "Preparacion"; "CAMARONERA 12" → "Camaronera 12". */
export function erpLabel(name: string): string {
  const last = name.split(/\.\s+/).pop()!.trim();
  return last.charAt(0).toUpperCase() + last.slice(1).toLowerCase();
}

/** Lee las filas [código, nombre] del Excel de centros de costos del ERP. */
export function parseErpStructure(rows: unknown[][]): ErpStructure {
  const out: ErpStructure = { root: null, rootName: null, farms: [], phases: [], skipped: 0 };
  const farms = new Map<string, ErpFarm>();
  const phases = new Map<string, string>();
  for (const [rawCode, rawName, rawHa] of rows) {
    const code = String(rawCode ?? "").trim();
    const name = String(rawName ?? "").trim();
    if (!/^\d+(\.\d+)*$/.test(code) || !name) { out.skipped++; continue; }
    const parts = code.split(".");
    if (parts.length === 1) { out.root ??= code; out.rootName ??= erpLabel(name); continue; }
    const farmCode = parts.slice(0, 2).join(".");
    if (!farms.has(farmCode)) farms.set(farmCode, { code: farmCode, name: "", services: [], ponds: [] });
    const farm = farms.get(farmCode)!;
    if (parts.length === 2) farm.name = erpLabel(name);
    else if (parts.length === 3 && parts[2].startsWith("9")) {
      farm.services.push({ code, name: erpLabel(name), kind: parts[2] === "901" ? "administrativo" : "servicio" });
    } else if (parts.length === 3) {
      const ha = Number(String(rawHa ?? "").replace(",", "."));
      farm.ponds.push({ code, name: erpLabel(name), number: Number(parts[2]), hectares: ha > 0 ? ha : null });
    }
    else if (parts.length === 5 && !phases.has(parts[4])) phases.set(parts[4], erpLabel(name));
  }
  out.farms = [...farms.values()].map((f) => ({ ...f, name: f.name || `Camaronera ${f.code.split(".")[1]}` }));
  out.phases = [...phases.entries()].map(([code, name]) => ({ code, name })).sort((a, b) => a.code.localeCompare(b.code, "es", { numeric: true }));
  return out;
}

/** Rol de un centro en los 5 niveles: empresa, camaronera, piscina, corrida o etapa. */
export function centerRole(c: Pick<Center, "parent_id" | "farm_id" | "pond_id" | "cycle_id" | "kind">): string {
  if (!c.parent_id) return "Empresa";
  if (c.farm_id) return "Camaronera";
  if (c.cycle_id) return "Corrida";
  if (c.kind === "etapa") return "Etapa";
  if (c.pond_id && c.kind === "productivo") return "Piscina";
  return KIND_LABEL[c.kind];
}

/** Nombre de la piscina en la app a partir de su número en el ERP: 1 → "P01". */
export const pondNameFor = (n: number) => `P${String(n).padStart(2, "0")}`;
/** Número de una piscina por los dígitos al final de su nombre ("P7" → 7), como en la base. */
export const pondNumber = (name: string) => Number(/(\d+)\D*$/.exec(name)?.[1] ?? NaN);
