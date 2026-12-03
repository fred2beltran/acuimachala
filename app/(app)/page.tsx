import type { Metadata } from "next";
import { DashboardView, type PondRow } from "@/components/dashboard/DashboardView";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { loadCycleData, requireCompany } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import { feedSignals, survivalSignals } from "@/lib/dashboard";
import { bestReference, companyReference, growthPoints, weekStart, type Run } from "@/lib/crecimiento";
import { rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { pondStatus, type Light } from "@/lib/pond-status";

export const metadata: Metadata = { title: "Inicio" };
export const dynamic = "force-dynamic";

// Datos del Inicio: carga los ciclos abiertos y calcula estado e indicadores de cada piscina.
const ORDER: Record<Light, number> = { rojo: 0, amarillo: 1, verde: 2 };

type Search = { ok?: string; estado?: string; ver?: string; camaronera?: string; piscina?: string };
type Farm = { id: string; code: string; name: string };

export default async function Dashboard({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase, membership } = await requireCompany();
  const cid = membership.company_id;
  const ranges = rangesOf(membership.companies);
  const isAdmin = membership.role === "admin";
  const now = new Date();
  const day = dayIn(now);

  const [openRes, farmsRes, pondsRes, closedRes, refRes] = await Promise.all([
    supabase.from("cycles").select("id, pond_id, ponds(name)").eq("company_id", cid).is("closed_at", null).order("stocking_date"),
    supabase.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    supabase.from("ponds").select("id, farm_id").eq("company_id", cid),
    // Corridas cerradas, para la curva de referencia (la mejor anterior).
    supabase.from("cycles").select("id, pond_id, stocking_date, closed_at, ponds(name)").eq("company_id", cid).not("closed_at", "is", null).order("closed_at", { ascending: false }).limit(60),
    // Curva propia de la empresa (migración 0014); si no hay, se usa la mejor corrida anterior.
    supabase.from("growth_reference").select("day, weight_g").eq("company_id", cid).order("day"),
  ]);
  const ownRef = companyReference(refRes.error ? [] : (refRes.data ?? []).map((x: any) => ({ d: Number(x.day), w: Number(x.weight_g) })));
  // Sin la migración 0009 no hay camaroneras: no se muestra ese filtro.
  const farmRows = (farmsRes.error ? [] : farmsRes.data ?? []) as Farm[];
  const farmOfPond = new Map<string, string | null>(pondsRes.error ? [] : (pondsRes.data ?? []).map((p: any) => [p.id, p.farm_id ?? null]));
  const open = (openRes.data ?? []) as unknown as { id: string; pond_id: string; ponds: { name: string } | null }[];

  const cycles = await Promise.all(
    open.map(async (c): Promise<PondRow | null> => {
      const loaded = await loadCycleData(supabase, c.id);
      if (!loaded) return null;
      const { raw, data } = loaded;
      const k = computeCycleKpis(data, day);
      const lastWater = raw.water[0] ?? null;
      const alerts = lastWater ? waterAlerts(lastWater, ranges) : [];
      const signals = [...survivalSignals(data.samplings, Number(raw.cycle.larvae_stocked)), ...feedSignals(data.feedings, raw.cycle.stocking_date, day)];
      const status = pondStatus({ alerts, lastWaterAt: lastWater?.taken_at ?? null, lastSamplingDate: raw.samplings[0]?.date ?? null, stockingDate: raw.cycle.stocking_date, now, signals });
      const stocking = raw.cycle.stocking_date as string;
      return {
        id: c.id,
        pondId: c.pond_id,
        farmId: farmOfPond.get(c.pond_id) ?? null,
        pond: c.ponds?.name ?? "Piscina",
        stocking,
        k, status, hectares: data.hectares, lastWater,
        weight: weightSeries(data.samplings),
        growth: growthPoints(stocking, data.samplings),
        oxygen: waterSeries(raw.water.slice(0, 30), "oxygen_mg_l"),
        feedings: data.feedings.map((f) => ({ date: f.date, kg: f.kg })),
        today: {
          stocking,
          fedToday: data.feedings.some((f) => f.date === day),
          waterToday: !!lastWater && dayIn(new Date(lastWater.taken_at)) === day,
          sampledWeek: data.samplings.some((s) => s.date >= weekStart(day)),
        },
        reference: null,
      };
    }),
  );
  const rows = cycles
    .filter((x): x is PondRow => x != null)
    .sort((a, b) => ORDER[a.status.light] - ORDER[b.status.light] || a.pond.localeCompare(b.pond, "es", { numeric: true }));

  // Curva de referencia: la cargada en Ajustes o, si no hay, la mejor corrida anterior de la
  // piscina y, si no tiene, la mejor de la finca.
  const closed = (closedRes.error ? [] : closedRes.data ?? []) as unknown as { id: string; pond_id: string; stocking_date: string; closed_at: string; ponds: { name: string } | null }[];
  if (ownRef) {
    for (const r of rows) r.reference = ownRef;
  } else if (closed.length && rows.length) {
    const samp = await supabase.from("samplings").select("cycle_id, date, avg_weight_g, voided_at").in("cycle_id", closed.map((c) => c.id)).limit(5000);
    const list = ((samp.error ? (await supabase.from("samplings").select("cycle_id, date, avg_weight_g").in("cycle_id", closed.map((c) => c.id)).limit(5000)).data : samp.data) ?? []) as any[];
    const byCycle = new Map<string, { date: string; avg_weight_g: number }[]>();
    for (const s of list) {
      if (s.voided_at) continue;
      const arr = byCycle.get(s.cycle_id) ?? [];
      arr.push({ date: s.date, avg_weight_g: Number(s.avg_weight_g) });
      byCycle.set(s.cycle_id, arr);
    }
    const runs: Run[] = closed.map((c) => ({ cycleId: c.id, pondId: c.pond_id, pond: c.ponds?.name ?? "Piscina", stocking: c.stocking_date, closedAt: c.closed_at, samplings: byCycle.get(c.id) ?? [] }));
    for (const r of rows) r.reference = bestReference(runs, r.pondId);
  }

  // Solo las camaroneras con piscinas en cultivo.
  const used = new Set(rows.map((r) => r.farmId));
  const farms = farmRows.filter((f) => used.has(f.id)).map((f) => ({ id: f.id, label: `${f.code} ${f.name}` }));

  return (
    <DashboardView
      company={membership.companies.name} day={day} rows={rows} farms={farms} ranges={ranges} isAdmin={isAdmin}
      ok={sp.ok} estado={sp.estado} ver={sp.ver} camaronera={sp.camaronera} piscina={sp.piscina}
    />
  );
}
