import type { Metadata } from "next";
import { DashboardView, type PondRow } from "@/components/dashboard/DashboardView";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { loadCycleData, requireCompany, today } from "@/lib/data";
import { feedSignals, survivalSignals } from "@/lib/dashboard";
import { rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { pondStatus, type Light } from "@/lib/pond-status";

export const metadata: Metadata = { title: "Inicio" };

// Datos del Inicio: carga los ciclos abiertos y calcula estado e indicadores de cada piscina.
const ORDER: Record<Light, number> = { rojo: 0, amarillo: 1, verde: 2 };

type Search = { ok?: string; estado?: string; piscina?: string };

export default async function Dashboard({ searchParams }: { searchParams: Promise<Search> }) {
  const { ok, estado, piscina } = await searchParams;
  const { supabase, membership } = await requireCompany();
  const ranges = rangesOf(membership.companies);
  const isAdmin = membership.role === "admin";
  const now = new Date();
  const day = today();

  const { data: open } = await supabase.from("cycles").select("id, ponds(name)").eq("company_id", membership.company_id).is("closed_at", null).order("stocking_date");
  const cycles = await Promise.all(
    (open ?? []).map(async (c): Promise<PondRow | null> => {
      const loaded = await loadCycleData(supabase, c.id);
      if (!loaded) return null;
      const { raw, data } = loaded;
      const k = computeCycleKpis(data, day);
      const lastWater = raw.water[0] ?? null;
      const alerts = lastWater ? waterAlerts(lastWater, ranges) : [];
      const signals = [...survivalSignals(data.samplings, Number(raw.cycle.larvae_stocked)), ...feedSignals(data.feedings, raw.cycle.stocking_date, day)];
      const status = pondStatus({ alerts, lastWaterAt: lastWater?.taken_at ?? null, lastSamplingDate: raw.samplings[0]?.date ?? null, stockingDate: raw.cycle.stocking_date, now, signals });
      return {
        id: c.id,
        pond: (c.ponds as unknown as { name: string }).name,
        stocking: raw.cycle.stocking_date as string,
        k, status, hectares: data.hectares, lastWater,
        weight: weightSeries(data.samplings),
        oxygen: waterSeries(raw.water.slice(0, 30), "oxygen_mg_l"),
        feedings: data.feedings.map((f) => ({ date: f.date, kg: f.kg })),
      };
    }),
  );
  const rows = cycles
    .filter((x): x is PondRow => x != null)
    .sort((a, b) => ORDER[a.status.light] - ORDER[b.status.light] || a.pond.localeCompare(b.pond, "es", { numeric: true }));

  return <DashboardView company={membership.companies.name} day={day} rows={rows} ranges={ranges} isAdmin={isAdmin} ok={ok} estado={estado} piscina={piscina} />;
}
