import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseServer } from "./supabase/server";
import type { CycleData } from "./kpis";

export type Membership = { company_id: string; role: "admin" | "campo"; companies: { name: string; plan: string; pond_limit: number; plan_expires_at: string | null; oxygen_min: number; ph_min: number; ph_max: number; temp_min: number; temp_max: number } };

export const COMPANY_COOKIE = "zora_empresa";

/**
 * Usuario y empresa activa. Si pertenece a varias empresas (por ejemplo la suya y la demo),
 * la activa es la elegida en el menú (cookie); si no eligió, la primera. Sin empresa, lo manda a crearla.
 */
export async function requireCompany() {
  const supabase = await supabaseServer();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  // Si la migración 0005 (rangos de agua) aún no se ejecutó, esas columnas no existen:
  // se lee sin ellas y se usan los rangos por defecto en vez de bloquear la app.
  let cols = "name, plan, pond_limit, plan_expires_at, oxygen_min, ph_min, ph_max, temp_min, temp_max";
  const readMemberships = () =>
    supabase
      .from("memberships")
      .select(`company_id, role, companies(${cols})`)
      .eq("user_id", auth.user!.id)
      .order("created_at");
  let { data, error } = await readMemberships();
  if (error?.code === "42703") {
    cols = "name, plan, pond_limit, plan_expires_at";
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
  if (!data || data.length === 0) redirect("/empresa/nueva");
  const all = data as unknown as Membership[];
  const chosen = (await cookies()).get(COMPANY_COOKIE)?.value;
  const membership = all.find((m) => m.company_id === chosen) ?? all[0];
  return { supabase, user: auth.user, membership, memberships: all };
}

export async function loadCycleData(supabase: Awaited<ReturnType<typeof supabaseServer>>, cycleId: string, opts: { allWater?: boolean } = {}) {
  const [cycle, feedings, samplings, harvests, expenses, water, indirect] = await Promise.all([
    supabase.from("cycles").select("*, ponds(name, hectares)").eq("id", cycleId).single(),
    supabase.from("feedings").select("*").eq("cycle_id", cycleId).order("date", { ascending: false }),
    supabase.from("samplings").select("*").eq("cycle_id", cycleId).order("date", { ascending: false }),
    supabase.from("harvests").select("*").eq("cycle_id", cycleId).order("date", { ascending: false }),
    supabase.from("expenses").select("*").eq("cycle_id", cycleId).order("date", { ascending: false }),
    supabase.from("water_readings").select("*").eq("cycle_id", cycleId).order("taken_at", { ascending: false }).limit(opts.allWater ? 10000 : 200),
    // Costos indirectos prorrateados a este ciclo (migración 0013; sin ella, 0).
    supabase.rpc("cycle_indirect_cost", { p_cycle: cycleId }),
  ]);
  if (cycle.error || !cycle.data) return null;
  const c = cycle.data;
  // Todo lo leído (con los anulados, para el historial y el Excel) y lo vigente (para indicadores y gráficos).
  const all = {
    feedings: (feedings.data ?? []).map(num),
    samplings: (samplings.data ?? []).map(num),
    harvests: (harvests.data ?? []).map(num),
    expenses: (expenses.data ?? []).map(num),
    water: (water.data ?? []).map(num),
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
    hectares: Number(c.ponds.hectares),
    feedings: act.feedings,
    samplings: act.samplings,
    harvests: act.harvests,
    expenses: act.expenses,
    indirectCost: indirect.error ? 0 : Number(indirect.data ?? 0),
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
function num<T extends Record<string, unknown>>(row: T): any {
  const out: Record<string, unknown> = { ...row };
  for (const k of NUMERIC) if (out[k] != null) out[k] = Number(out[k]);
  return out;
}

export const today = () => new Date().toISOString().slice(0, 10);
export const fmt = (n: number | null | undefined, digits = 0) =>
  n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("es-EC", { maximumFractionDigits: digits, minimumFractionDigits: digits });

