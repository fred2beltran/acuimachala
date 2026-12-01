import Link from "next/link";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { rangesOf } from "@/lib/series";

export default async function Dashboard() {
  const { supabase, membership } = await requireCompany();
  const ranges = rangesOf(membership.companies);
  const { data: open } = await supabase.from("cycles").select("id, ponds(name)").eq("company_id", membership.company_id).is("closed_at", null).order("stocking_date");
  const cycles = await Promise.all(
    (open ?? []).map(async (c) => {
      const loaded = await loadCycleData(supabase, c.id);
      if (!loaded) return null;
      const k = computeCycleKpis(loaded.data, today());
      const lastWater = loaded.raw.water[0];
      return { id: c.id, pond: (c.ponds as unknown as { name: string }).name, k, alerts: lastWater ? waterAlerts(lastWater, ranges) : [], hectares: loaded.data.hectares };
    }),
  );
  const rows = cycles.filter((x): x is NonNullable<typeof x> => x != null);
  const totals = rows.reduce((a, r) => ({ biomass: a.biomass + r.k.biomassLb, feed: a.feed + r.k.feedKg, cost: a.cost + r.k.totalCost, ha: a.ha + r.hectares }), { biomass: 0, feed: 0, cost: 0, ha: 0 });

  return (
    <>
      <h1>Dashboard</h1>
      <p className="export-links"><a href="/exportar">Descargar Excel de todos los ciclos</a></p>
      <div className="grid">
        <div className="kpi"><span>Ciclos activos</span><b>{rows.length}</b></div>
        <div className="kpi"><span>Hectáreas en producción</span><b>{fmt(totals.ha, 1)}</b></div>
        <div className="kpi"><span>Biomasa estimada (lb)</span><b>{fmt(totals.biomass)}</b></div>
        <div className="kpi"><span>Alimento acumulado (kg)</span><b>{fmt(totals.feed)}</b></div>
        <div className="kpi"><span>Costo acumulado (USD)</span><b>{fmt(totals.cost)}</b></div>
      </div>

      {rows.flatMap((r) => r.alerts.map((a) => <p key={r.id + a.field} className="alert">{r.pond}: {a.message}</p>))}

      <h2>Piscinas en cultivo</h2>
      {rows.length === 0 ? (
        <p className="muted">No hay ciclos abiertos. <Link href="/piscinas">Empieza una siembra</Link>.</p>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Piscina</th><th>Días</th><th>Peso (g)</th><th>Crec. g/sem</th><th>Superv. %</th><th>Biomasa lb</th><th>FCR</th><th>USD/lb</th><th>USD/ha·día</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/ciclos/${r.id}`}>{r.pond}</Link></td>
                  <td>{r.k.daysOfCulture}</td>
                  <td>{fmt(r.k.avgWeightG, 1)}</td>
                  <td>{fmt(r.k.weeklyGrowthG, 2)}</td>
                  <td>{fmt(r.k.survivalPct, 1)}</td>
                  <td>{fmt(r.k.biomassLb)}</td>
                  <td>{fmt(r.k.fcr, 2)}</td>
                  <td>{fmt(r.k.costPerLb, 2)}</td>
                  <td>{fmt(r.k.costPerHaDay, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
