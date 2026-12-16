import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseServer } from "./supabase/server";
import { fetchAll } from "./costos-data";
import type { ErpConnectionSummary } from "./conexiones";
import type { Cycle, CycleData, Expense, Feeding, Harvest, Sampling, WaterReading } from "./kpis";

export type Membership = {
  company_id: string;
  role: "admin" | "campo";
  default_connection_id?: string | null;
  usuario_erp?: string | null;
  nombres?: string | null;
  apellidos?: string | null;
  companies: {
    name: string;
    plan: string;
    pond_limit: number;
    plan_expires_at: string | null;
    oxygen_min: number;
    ph_min: number;
    ph_max: number;
    temp_min: number;
    temp_max: number;
    explain_mode?: boolean | null;
    water_lab?: boolean | null;
    harvest_target_g?: number | string | null;
  };
};

export const COMPANY_COOKIE = "zora_empresa";
export const CONNECTION_COOKIE = "zora_conexion";

/**
 * Resuelve las conexiones autorizadas y la conexión activa de un usuario sin pisar a otros usuarios.
 * Flujo no negociable:
 *   1. Si el usuario tiene una cookie de sesión (`zora_conexion`) válida dentro de sus conexiones autorizadas → usar esa.
 *   2. Si no → usar su conexión por defecto (`memberships.default_connection_id`).
 *   3. Respaldo → conexión por defecto de la empresa (`is_default`) o la primera autorizada.
 */
export function resolveActiveConnection(
  allConnections: ErpConnectionSummary[],
  allowedIds: string[],
  userDefaultId: string | null | undefined,
  cookieConnId: string | null | undefined,
  role: "admin" | "campo",
): { connections: ErpConnectionSummary[]; activeConnection: ErpConnectionSummary | null } {
  if (allConnections.length === 0) return { connections: [], activeConnection: null };

  const companyDefault =
    allConnections.find((c) => c.is_default) ??
    allConnections.find((c) => c.is_active) ??
    allConnections[0];

  const allowedSet = new Set(allowedIds.filter(Boolean));
  let authorized: ErpConnectionSummary[];
  if (allowedSet.size > 0) {
    authorized = allConnections.filter((c) => allowedSet.has(c.id));
  } else if (role === "admin") {
    authorized = allConnections;
  } else {
    const def = allConnections.find((c) => c.id === userDefaultId) ?? companyDefault;
    authorized = def ? [def] : [];
  }

  // Fallback defensivo si los permisos quedaron vacíos pero hay conexiones en la empresa.
  if (authorized.length === 0) {
    const def = allConnections.find((c) => c.id === userDefaultId) ?? companyDefault;
    authorized = def ? [def] : [];
  }

  const picked =
    (cookieConnId ? authorized.find((c) => c.id === cookieConnId) : undefined) ??
    (userDefaultId ? authorized.find((c) => c.id === userDefaultId) : undefined) ??
    authorized.find((c) => c.is_default) ??
    authorized[0] ??
    null;

  const activeId = picked?.id ?? null;
  const connections = authorized.map((c) => ({ ...c, is_active: c.id === activeId }));
  const activeConnection = connections.find((c) => c.is_active) ?? null;
  return { connections, activeConnection };
}

/**
 * Usuario, empresa activa y conexión ERP activa de su sesión.
 * Si pertenece a varias empresas, la activa es la elegida en el menú (cookie `zora_empresa`).
 * La conexión ERP activa se resuelve por usuario (cookie `zora_conexion` → conexión por defecto del usuario),
 * garantizando que los usuarios nunca se pisen entre sí.
 */
export const requireCompany = cache(loadCompany);

// El menú (layout) y la página la piden en la misma carga: con `cache` se consulta una sola vez
// por petición (antes eran dos llamadas a Auth y dos lecturas de memberships por cada pantalla).
async function loadCompany() {
  const supabase = await supabaseServer();
  // getClaims valida la firma del token con las claves públicas del proyecto (ES256, en caché):
  // sin viaje a Supabase Auth en cada pantalla, como hacía getUser. El middleware ya renovó la
  // sesión. Con la clave antigua (simétrica) consulta a Auth igual que getUser.
  const { data: auth } = await supabase.auth.getClaims();
  const sub = auth?.claims?.sub;
  if (!sub) redirect("/login");
  const user = { id: sub, email: typeof auth!.claims.email === "string" ? auth!.claims.email : undefined };
  // Se leen de una vez las preferencias de empresa (0005, 0026, 0031, 0045), perfil del usuario (0040)
  // y su conexión por defecto (0071). Si alguna columna opcional no existe aún, degrada en pasos.
  const selects = [
    "company_id, role, default_connection_id, usuario_erp, nombres, apellidos, companies(name, plan, pond_limit, plan_expires_at, oxygen_min, ph_min, ph_max, temp_min, temp_max, explain_mode, water_lab, harvest_target_g)",
    "company_id, role, usuario_erp, nombres, apellidos, companies(name, plan, pond_limit, plan_expires_at, oxygen_min, ph_min, ph_max, temp_min, temp_max, explain_mode, water_lab, harvest_target_g)",
    "company_id, role, companies(name, plan, pond_limit, plan_expires_at, oxygen_min, ph_min, ph_max, temp_min, temp_max)",
    "company_id, role, companies(name, plan, pond_limit, plan_expires_at)",
  ];
  let selIdx = 0;
  const readMemberships = () =>
    supabase
      .from("memberships")
      .select(selects[selIdx])
      .eq("user_id", user.id)
      .order("created_at");
  let { data, error } = await readMemberships();
  while (error?.code === "42703" && selIdx < selects.length - 1) {
    selIdx += 1;
    ({ data, error } = await readMemberships());
  }
  // Sin empresa: quizá lo invitaron. Acepta invitaciones pendientes y vuelve a leer.
  if (!error && (!data || data.length === 0)) {
    const { data: accepted } = await supabase.rpc("accept_invitations");
    if (accepted && accepted > 0) ({ data, error } = await readMemberships());
  }
  // Un error de permisos no debe confundirse con "no tiene empresa":
  // eso mandaba al usuario de vuelta al alta y creaba empresas repetidas.
  if (error) throw new Error(`No se pudo leer tu empresa: ${error.message}`);
  if (!data || data.length === 0) redirect("/sin-acceso");
  const all = data as unknown as Membership[];
  const cookieStore = await cookies();
  const chosen = cookieStore.get(COMPANY_COOKIE)?.value;
  const membership = all.find((m) => m.company_id === chosen) ?? all[0];

  const cookieConnId = cookieStore.get(CONNECTION_COOKIE)?.value ?? null;
  const [erpRes, allowedRes] = await Promise.all([
    supabase.rpc("erp_connections_summary", { p_company: membership.company_id }),
    supabase
      .from("member_connections")
      .select("connection_id")
      .eq("company_id", membership.company_id)
      .eq("user_id", user.id),
  ]);
  const allConnections = (!erpRes.error && Array.isArray(erpRes.data) ? erpRes.data : []) as ErpConnectionSummary[];
  const allowedIds = !allowedRes.error && Array.isArray(allowedRes.data)
    ? (allowedRes.data as { connection_id: string }[]).map((r) => r.connection_id)
    : [];
  const { connections, activeConnection } = resolveActiveConnection(
    allConnections,
    allowedIds,
    membership.default_connection_id,
    cookieConnId,
    membership.role,
  );
  const connectionId = activeConnection?.id ?? null;
  const connectionCode = activeConnection?.code?.trim().toUpperCase() || null;

  return {
    supabase,
    user,
    membership,
    memberships: all,
    connectionId,
    connectionCode,
    activeConnection,
    connections,
    allConnections,
  };
}

type Db = Awaited<ReturnType<typeof supabaseServer>>;
type RowMeta = {
  id: string;
  cycle_id: string;
  doc_number?: number | null;
  voided_at?: string | null;
  void_reason?: string | null;
} & Record<string, unknown>;
type RawCycleRow = Cycle & {
  id: string;
  company_id: string;
  pond_id: string;
  start_date: string;
  hatchery?: string | null;
  ponds: { name: string; hectares: number | string; farm_id?: string | null; farms?: { code: string; name: string } | null };
} & Record<string, unknown>;
type FeedingRow = Feeding & RowMeta;
type SamplingRow = Sampling & RowMeta;
type HarvestRow = Harvest & RowMeta & {
  doc_number: number | null;
  harvest_type: string | null;
  presentation: string | null;
  cost: number | string | null;
  cost_pct: number | string | null;
  legacy?: boolean;
  emergency?: boolean;
  voided_at: string | null;
};
type ExpenseRow = Expense & RowMeta & { date?: string };
type WaterRow = WaterReading & RowMeta;

export async function loadCycleData(supabase: Db, cycleId: string, opts: { allWater?: boolean; connectionId?: string | null } = {}) {
  const connId = opts.connectionId ?? null;
  const feedQ = supabase.from("feedings").select("*").eq("cycle_id", cycleId);
  const harvQ = supabase.from("harvests").select("*").eq("cycle_id", cycleId);
  const expQ = supabase.from("expenses").select("*").eq("cycle_id", cycleId);
  const [cycle, feedings, samplings, harvests, expenses, water, indirect, transfer, ledger] = await Promise.all([
    // Con la camaronera de la piscina, para la ruta Empresa › Camaronera › Piscina › Corrida › Etapa.
    supabase.from("cycles").select("*, ponds(name, hectares, farm_id, farms(code, name))").eq("id", cycleId).single(),
    (connId ? feedQ.eq("connection_id", connId) : feedQ).order("date", { ascending: false }),
    supabase.from("samplings").select("*").eq("cycle_id", cycleId).order("date", { ascending: false }),
    (connId ? harvQ.eq("connection_id", connId) : harvQ).order("date", { ascending: false }),
    (connId ? expQ.eq("connection_id", connId) : expQ).order("date", { ascending: false }),
    supabase.from("water_readings").select("*").eq("cycle_id", cycleId).order("taken_at", { ascending: false }).limit(opts.allWater ? 10000 : 200),
    // Costos indirectos prorrateados a este ciclo (p_connection = null suma consolidado AZ + PL).
    supabase.rpc("cycles_indirect_cost", { p_cycles: [cycleId], p_connection: connId }),
    // Costo de juveniles recibidos (+) o enviados (−) por transferencias (migración 0034; sin ella, 0).
    supabase.rpc("cycles_transfer_cost", { p_cycles: [cycleId] }),
    // Costo total del libro de costos (p_connection = null suma consolidado AZ + PL).
    supabase.rpc("cycles_ledger_cost", { p_cycles: [cycleId], p_connection: connId }),
  ]);
  if (cycle.error || !cycle.data) return null;
  const rawCycle = cycle.data as unknown as RawCycleRow;
  // En modo segregado, si la larva pertenece a otra conexión, el costo de larva en esta conexión es 0.
  const effectiveCycle: RawCycleRow =
    connId && rawCycle.larvae_connection_id && rawCycle.larvae_connection_id !== connId
      ? { ...rawCycle, larvae_cost: 0 }
      : rawCycle;
  const indVal = !indirect.error && Array.isArray(indirect.data) ? Number((indirect.data as { total: number | string }[])[0]?.total ?? 0) : 0;
  const ledgerRow = !ledger.error && Array.isArray(ledger.data) ? (ledger.data as { total: number | string }[])[0] : undefined;
  return buildCycle(effectiveCycle, {
    feedings: (feedings.data ?? []) as unknown as FeedingRow[],
    samplings: (samplings.data ?? []) as unknown as SamplingRow[],
    harvests: (harvests.data ?? []) as unknown as HarvestRow[],
    expenses: (expenses.data ?? []) as unknown as ExpenseRow[],
    water: (water.data ?? []) as unknown as WaterRow[],
  }, indVal,
  !transfer.error && Array.isArray(transfer.data) ? Number((transfer.data as { total: number | string }[])[0]?.total ?? 0) : 0,
  ledgerRow ? Number(ledgerRow.total ?? 0) : null);
}

export type LoadedCycle = NonNullable<ReturnType<typeof buildCycle>>;

/** Días hacia atrás de agua que lee el Inicio en un solo pedido (luego completa las que falten). */
const WATER_DAYS = 30;
/** Lecturas de agua que usa el Inicio por piscina (última lectura y gráfico de oxígeno). */
const WATER_RECENT = 30;
/** Ciclos por consulta: mantiene la URL corta y cada página bajo el límite de 1000 filas. */
const CHUNK = 25;

/**
 * Igual que loadCycleData pero para muchos ciclos a la vez: unas pocas consultas por tabla
 * (en lotes de ciclos y páginas de 1000 filas) en vez de 7 consultas por ciclo.
 * `water: "recent"` trae las lecturas de agua recientes (lo que usa el Inicio); `"none"`, ninguna.
 */
export async function loadCyclesData(
  supabase: Db,
  cycleIds: string[],
  opts: { water?: "recent" | "none"; connectionId?: string | null } = {},
): Promise<Map<string, LoadedCycle>> {
  const connId = opts.connectionId ?? null;
  const out = new Map<string, LoadedCycle>();
  const ids = [...new Set(cycleIds)];
  if (ids.length === 0) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));

  const byCycle = <T extends RowMeta>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const list = m.get(r.cycle_id);
      if (list) list.push(r);
      else m.set(r.cycle_id, [r]);
    }
    return m;
  };
  // Lee una tabla para todos los ciclos, por lotes en paralelo y paginando cada lote.
  const readAll = async <T extends RowMeta>(table: string, dateCol: string, minDate?: [string, string], filterConn?: string | null) => {
    const parts = await Promise.all(chunks.map((chunk) =>
      fetchAll<T>((a, b) => {
        let base = supabase.from(table).select("*").in("cycle_id", chunk);
        if (filterConn) base = base.eq("connection_id", filterConn);
        const filtered = minDate ? base.gte(minDate[0], minDate[1]) : base;
        return filtered.order(dateCol, { ascending: false }).order("id").range(a, b) as unknown as PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
      }).catch(() => [] as T[]),
    ));
    return byCycle(parts.flat());
  };

  const since = new Date(Date.now() - WATER_DAYS * 86_400_000);
  const [cycleParts, feedings, samplings, harvests, expenses, water, indirect, transfers, ledger] = await Promise.all([
    Promise.all(chunks.map(async (chunk) => (await supabase.from("cycles").select("*, ponds(name, hectares)").in("id", chunk)).data ?? [])),
    readAll<FeedingRow>("feedings", "date", undefined, connId),
    // Muestreos y agua son siempre globales (sin aislamiento por conexión).
    readAll<SamplingRow>("samplings", "date"),
    readAll<HarvestRow>("harvests", "date", undefined, connId),
    readAll<ExpenseRow>("expenses", "date", undefined, connId),
    opts.water === "recent" ? readAll<WaterRow>("water_readings", "taken_at", ["taken_at", since.toISOString()]) : Promise.resolve(new Map<string, WaterRow[]>()),
    loadIndirectCosts(supabase, chunks, connId),
    loadTransferCosts(supabase, chunks),
    loadLedgerCosts(supabase, chunks, connId),
  ]);
  const cycles = cycleParts.flat() as unknown as RawCycleRow[];

  // Agua: si una piscina sembrada antes de la ventana tiene menos de WATER_RECENT lecturas en ella,
  // se completa con sus últimas lecturas (como antes), para que el Inicio muestre lo mismo.
  if (opts.water === "recent") {
    const sinceDay = since.toISOString().slice(0, 10);
    const missing = cycles.filter((c) => (water.get(c.id)?.length ?? 0) < WATER_RECENT && String(c.stocking_date) < sinceDay).map((c) => c.id);
    await Promise.all(missing.map(async (id) => {
      const { data } = await supabase.from("water_readings").select("*").eq("cycle_id", id).order("taken_at", { ascending: false }).limit(200);
      if (data) water.set(id, data as unknown as WaterRow[]);
    }));
  }

  for (const c of cycles) {
    const effectiveCycle: RawCycleRow =
      connId && c.larvae_connection_id && c.larvae_connection_id !== connId
        ? { ...c, larvae_cost: 0 }
        : c;
    const built = buildCycle(effectiveCycle, {
      feedings: feedings.get(c.id) ?? [],
      samplings: samplings.get(c.id) ?? [],
      harvests: harvests.get(c.id) ?? [],
      expenses: expenses.get(c.id) ?? [],
      water: water.get(c.id) ?? [],
    }, indirect.get(c.id) ?? 0, transfers.get(c.id) ?? 0, ledger ? ledger.get(c.id) ?? null : null);
    if (built) out.set(c.id, built);
  }
  return out;
}

/** Costos indirectos de varios ciclos: una consulta por lote; `connectionId = null` devuelve el consolidado (AZ + PL). */
async function loadIndirectCosts(supabase: Db, chunks: string[][], connectionId: string | null = null) {
  const out = new Map<string, number>();
  await Promise.all(chunks.map(async (chunk) => {
    const batch = await supabase.rpc("cycles_indirect_cost", { p_cycles: chunk, p_connection: connectionId });
    if (!batch.error) {
      for (const r of (batch.data ?? []) as { cycle_id: string; total: number | string }[]) out.set(r.cycle_id, Number(r.total ?? 0));
      return;
    }
    await Promise.all(chunk.map(async (id) => {
      const one = await supabase.rpc("cycle_indirect_cost", { p_cycle: id });
      out.set(id, one.error ? 0 : Number(one.data ?? 0));
    }));
  }));
  return out;
}

/** Costo neto de transferencias por ciclo (+ recibido, − enviado), migración 0034; sin ella, 0. */
async function loadTransferCosts(supabase: Db, chunks: string[][]) {
  const out = new Map<string, number>();
  await Promise.all(chunks.map(async (chunk) => {
    const r = await supabase.rpc("cycles_transfer_cost", { p_cycles: chunk });
    if (r.error) return;
    if (!Array.isArray(r.data)) return;
    for (const x of r.data as { cycle_id: string; total: number | string }[]) out.set(x.cycle_id, Number(x.total ?? 0));
  }));
  return out;
}

/** Costo total de cada ciclo según el libro de costos; `connectionId = null` devuelve el consolidado (AZ + PL). */
async function loadLedgerCosts(supabase: Db, chunks: string[][], connectionId: string | null = null) {
  const out = new Map<string, number>();
  const res = await Promise.all(chunks.map((chunk) => supabase.rpc("cycles_ledger_cost", { p_cycles: chunk, p_connection: connectionId })));
  if (res.some((r) => r.error || !Array.isArray(r.data))) return null;
  for (const r of res) for (const x of (r.data ?? []) as { cycle_id: string; total: number | string }[]) out.set(x.cycle_id, Number(x.total ?? 0));
  return out;
}

function buildCycle(
  c: RawCycleRow,
  rows: { feedings: FeedingRow[]; samplings: SamplingRow[]; harvests: HarvestRow[]; expenses: ExpenseRow[]; water: WaterRow[] },
  indirectCost: number,
  transferCost = 0,
  ledgerCost: number | null = null,
) {
  // Todo lo leído (con los anulados, para el historial y el Excel) y lo vigente (para indicadores y gráficos).
  const all = {
    feedings: rows.feedings.map(num),
    samplings: rows.samplings.map(num),
    harvests: rows.harvests.map(num),
    expenses: rows.expenses.map(num),
    water: rows.water.map(num),
  };
  // Los registros anulados (migración 0011) no cuentan en los indicadores.
  const act = {
    feedings: all.feedings.filter(active),
    samplings: all.samplings.filter(active),
    harvests: all.harvests.filter(active),
    expenses: all.expenses.filter(active),
    water: all.water.filter(active),
  };
  const data: CycleData = {
    cycle: c,
    hectares: Number(c.ponds?.hectares),
    feedings: act.feedings,
    samplings: act.samplings,
    harvests: act.harvests,
    expenses: act.expenses,
    indirectCost,
    transferCost,
    ledgerCost,
  };
  return { raw: { cycle: c, ...act, all }, data };
}

const active = (r: { voided_at?: string | null }) => !r.voided_at;

// Postgres devuelve numeric como texto; lo pasamos a número.
const NUMERIC = [
  "kg", "cost", "avg_weight_g", "pounds", "price_per_lb", "amount", "oxygen_mg_l", "ph", "temp_c", "salinity_ppt", "water_exchange_pct",
  "sample_weight_g", "cast_area_m2", "bags", "protein_pct", "secchi_cm", "ammonia_mg_l", "nitrite_mg_l", "alkalinity_mg_l",
  "molting_pct", "full_gut_pct", "quantity",
];
function num<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  for (const k of NUMERIC) if (out[k] != null) out[k] = Number(out[k]);
  return out as T;
}

export const today = () => new Date().toISOString().slice(0, 10);
export const fmt = (n: number | null | undefined, digits = 0) =>
  n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("es-EC", { maximumFractionDigits: digits, minimumFractionDigits: digits });

