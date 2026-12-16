// Lecturas de Supabase para Registrar (servidor).
import type { supabaseServer } from "./supabase/server";
import { addDays, dayIn, pendingCounts, type Accion, type FeedDay } from "./acciones";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

export type ActionCycle = {
  id: string;
  pond: string;
  stocking_date: string;
  /** Fecha de inicio de la corrida (migración 0033). */
  start_date?: string | null;
  larvae_stocked?: number;
  hectares?: number;
  last_weight_g?: number | null;
  last_sampling_date?: string | null;
  farm_id: string | null;
  has_harvest: boolean;
  /** Cosechas vigentes de la corrida (sin anuladas), en orden de fecha: para avisar la cosecha final. */
  harvests?: HarvestBrief[];
  /** Última lectura de agua (referencia en la carga masiva). */
  last_water?: { taken_at: string; oxygen_mg_l: number | null } | null;
  /** Alimento de los últimos 8 días (incluye hoy), para "ayer", el promedio y "Copiar de ayer". */
  feeds: FeedDay[];
};
export type HarvestBrief = { doc_number: number | null; date: string; harvest_type: string | null; pounds: number };
export type FarmOption = { id: string; label: string };

type RawActionCycle = {
  id: string;
  pond_id: string;
  stocking_date: string;
  start_date?: string | null;
  larvae_stocked: number | string;
  ponds: { name: string; hectares: number | string } | null;
};
type RawFeedRow = {
  cycle_id: string;
  date: string;
  kg: number | string;
  bags?: number | string | null;
  rations?: number | string | null;
  voided_at?: string | null;
};
type RawPondFarm = { id: string; farm_id: string | null };
type RawSamplingRow = { cycle_id: string; date: string; avg_weight_g: number | string | null };
type RawWaterRow = { cycle_id: string; taken_at: string; oxygen_mg_l: number | string | null };
type RawHarvestRow = {
  cycle_id: string;
  doc_number?: number | null;
  date: string;
  harvest_type?: string | null;
  pounds: number | string;
  voided_at?: string | null;
};
type CycleIdRow = { cycle_id: string };

const naturalPond = (a: { pond: string }, b: { pond: string }) => a.pond.localeCompare(b.pond, "es", { numeric: true });

/** Corridas abiertas con lo que hace falta para registrar y validar por acción. Alimento/cosechas se filtran por conexión; muestreos/agua son globales. */
export async function loadActionData(db: Db, companyId: string, connectionId?: string | null) {
  const today = dayIn();
  const [cyclesRes, farmsRes] = await Promise.all([
    // Corridas sembradas: la que está en preparación (sin siembra) no lleva registro diario.
    db.from("cycles").select("*, ponds(name, hectares)").eq("company_id", companyId).is("closed_at", null).not("stocking_date", "is", null),
    db.from("farms").select("id, code, name").eq("company_id", companyId).order("code"),
  ]);
  const raw = (cyclesRes.data ?? []) as unknown as RawActionCycle[];
  const ids = raw.map((c) => c.id);
  const pondIds = raw.map((c) => c.pond_id);
  const since = addDays(today, -8);
  // Sin la migración 0009 no hay camaroneras; sin la 0011, el alimento no tiene sacos ni raciones.
  const readFeeds = (cols: string) => {
    const q = db.from("feedings").select(cols).in("cycle_id", ids).gte("date", since);
    return (connectionId ? q.eq("connection_id", connectionId) : q).limit(5000);
  };
  const harvestsQ = db.from("harvests").select("cycle_id, doc_number, date, harvest_type, pounds, voided_at").in("cycle_id", ids);
  const [pondFarm, samplings, feedsFull, harvests, water] = ids.length
    ? await Promise.all([
        db.from("ponds").select("id, farm_id").in("id", pondIds),
        db.from("samplings").select("cycle_id, date, avg_weight_g").in("cycle_id", ids).order("date", { ascending: false }).limit(2000),
        readFeeds("cycle_id, date, kg, bags, rations, voided_at"),
        (connectionId ? harvestsQ.eq("connection_id", connectionId) : harvestsQ).order("date"),
        db.from("water_readings").select("cycle_id, taken_at, oxygen_mg_l").in("cycle_id", ids).gte("taken_at", `${addDays(today, -14)}T00:00:00-05:00`).order("taken_at", { ascending: false }).limit(3000),
      ])
    : [null, null, null, null, null];
  let feedRows = (feedsFull?.data ?? []) as unknown as RawFeedRow[];
  if (feedsFull?.error) feedRows = ((await readFeeds("cycle_id, date, kg")).data ?? []) as unknown as RawFeedRow[];
  feedRows = feedRows.filter((f) => !f.voided_at);

  const farmOf = new Map<string, string | null>(
    pondFarm?.error ? [] : ((pondFarm?.data ?? []) as unknown as RawPondFarm[]).map((p) => [p.id, p.farm_id ?? null]),
  );
  const lastSampling = new Map<string, { date: string; avg_weight_g: number }>();
  // Último grameo: los muestreos solo de población (sin peso) no cuentan.
  for (const s of (samplings?.data ?? []) as unknown as RawSamplingRow[]) {
    if (s.avg_weight_g != null && !lastSampling.has(s.cycle_id)) {
      lastSampling.set(s.cycle_id, { date: s.date, avg_weight_g: Number(s.avg_weight_g) });
    }
  }
  const lastWater = new Map<string, { taken_at: string; oxygen_mg_l: number | null }>();
  for (const w of (water?.data ?? []) as unknown as RawWaterRow[])
    if (!lastWater.has(w.cycle_id)) lastWater.set(w.cycle_id, { taken_at: w.taken_at, oxygen_mg_l: w.oxygen_mg_l == null ? null : Number(w.oxygen_mg_l) });
  // Sin las columnas de 0011/0048 la lectura falla: queda sin detalle (sin aviso de cosecha final).
  const harvestRows = (harvests?.error ? [] : harvests?.data ?? []) as unknown as RawHarvestRow[];
  const harvested = new Set(harvestRows.map((h) => h.cycle_id));
  const harvestsOf = new Map<string, HarvestBrief[]>();
  for (const h of harvestRows) {
    if (h.voided_at) continue;
    const list = harvestsOf.get(h.cycle_id) ?? [];
    list.push({ doc_number: h.doc_number ?? null, date: h.date, harvest_type: h.harvest_type ?? null, pounds: Number(h.pounds) });
    harvestsOf.set(h.cycle_id, list);
  }
  const feedsOf = new Map<string, FeedDay[]>();
  for (const f of feedRows) {
    const list = feedsOf.get(f.cycle_id) ?? [];
    list.push({ date: f.date, kg: Number(f.kg), bags: f.bags == null ? null : Number(f.bags), rations: f.rations == null ? null : Number(f.rations) });
    feedsOf.set(f.cycle_id, list);
  }

  const cycles: ActionCycle[] = raw.map((c) => ({
    id: c.id,
    pond: c.ponds?.name ?? "Piscina",
    stocking_date: c.stocking_date,
    start_date: c.start_date ?? null,
    larvae_stocked: Number(c.larvae_stocked),
    hectares: Number(c.ponds?.hectares) || undefined,
    last_weight_g: lastSampling.has(c.id) ? Number(lastSampling.get(c.id)!.avg_weight_g) : null,
    last_sampling_date: lastSampling.get(c.id)?.date ?? null,
    farm_id: farmOf.get(c.pond_id) ?? null,
    has_harvest: harvested.has(c.id),
    harvests: harvestsOf.get(c.id) ?? [],
    last_water: lastWater.get(c.id) ?? null,
    feeds: feedsOf.get(c.id) ?? [],
  }));
  const farmRows = (farmsRes.error ? [] : farmsRes.data ?? []) as { id: string; code: string; name: string }[];
  const order = new Map(farmRows.map((f, i) => [f.id, i]));
  cycles.sort((a, b) => (order.get(a.farm_id ?? "") ?? 999) - (order.get(b.farm_id ?? "") ?? 999) || naturalPond(a, b));
  // Solo las camaroneras que tienen piscinas en cultivo.
  const used = new Set(cycles.map((c) => c.farm_id));
  const farms: FarmOption[] = farmRows.filter((f) => used.has(f.id)).map((f) => ({ id: f.id, label: f.name || f.code }));
  return { cycles, farms, today };
}

/** Piscinas sin registro de hoy (alimento, agua) o de la semana (muestreo), para el menú. */
export async function loadPendingCounts(db: Db, companyId: string, today = dayIn()): Promise<Partial<Record<Accion, number>> | null> {
  // Ruta rápida (migración 0069): 1 sola RPC en vez de 4 consultas en cascada, excluyendo anulados.
  const rpcRes = await db.rpc("pending_action_counts", { cid: companyId, d: today });
  if (!rpcRes.error) {
    const row = (Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data) as
      | { total_cycles?: number | string; alimento?: number | string; agua?: number | string; muestreos?: number | string }
      | null
      | undefined;
    if (!row || Number(row.total_cycles ?? 0) === 0) return null;
    return {
      alimento: Number(row.alimento ?? 0),
      agua: Number(row.agua ?? 0),
      muestreos: Number(row.muestreos ?? 0),
    };
  }
  // Respaldo para entornos sin la migración 0069: excluye también registros anulados (voided_at).
  const { data: cycles, error } = await db.from("cycles").select("id, stocking_date").eq("company_id", companyId).is("closed_at", null).not("stocking_date", "is", null);
  if (error || !cycles?.length) return null;
  const ids = cycles.map((c) => c.id as string);
  // Medianoche de Ecuador (UTC−5) para las lecturas de agua, que guardan fecha y hora.
  const [feeds, water, samples] = await Promise.all([
    db.from("feedings").select("cycle_id").in("cycle_id", ids).eq("date", today).is("voided_at", null),
    db.from("water_readings").select("cycle_id").in("cycle_id", ids).gte("taken_at", `${today}T00:00:00-05:00`).is("voided_at", null),
    // El pendiente semanal es el grameo: un conteo de población sin peso no lo cumple.
    db.from("samplings").select("cycle_id").in("cycle_id", ids).gte("date", addDays(today, -6)).not("avg_weight_g", "is", null).is("voided_at", null),
  ]);
  const col = (r: { data: CycleIdRow[] | null }) => (r.data ?? []).map((x) => x.cycle_id);
  return pendingCounts(cycles as { id: string; stocking_date: string }[], { feedToday: col(feeds), waterToday: col(water), sampledWeek: col(samples) }, today);
}
