import { Flash } from "@/components/Flash";
import Link from "next/link";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { rangesOf } from "@/lib/series";
import { LIGHT_LABEL, pondStatus, SAMPLING_MAX_DAYS, WATER_MAX_HOURS, type Light } from "@/lib/pond-status";

const ORDER: Record<Light, number> = { rojo: 0, amarillo: 1, verde: 2 };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const { ok } = await searchParams;
  const { supabase, membership } = await requireCompany();
  const ranges = rangesOf(membership.companies);
  const isAdmin = membership.role === "admin";
  const now = new Date();
  const { data: open } = await supabase.from("cycles").select("id, ponds(name)").eq("company_id", membership.company_id).is("closed_at", null).order("stocking_date");
  const cycles = await Promise.all(
    (open ?? []).map(async (c) => {
      const loaded = await loadCycleData(supabase, c.id);
      if (!loaded) return null;
      const k = computeCycleKpis(loaded.data, today());
      const lastWater = loaded.raw.water[0];
      const alerts = lastWater ? waterAlerts(lastWater, ranges) : [];
      const status = pondStatus({
        alerts,
        lastWaterAt: lastWater?.taken_at ?? null,
        lastSamplingDate: loaded.raw.samplings[0]?.date ?? null,
        stockingDate: loaded.raw.cycle.stocking_date,
        now,
      });
      return { id: c.id, pond: (c.ponds as unknown as { name: string }).name, k, status, hectares: loaded.data.hectares };
    }),
  );
  const rows = cycles
    .filter((x): x is NonNullable<typeof x> => x != null)
    .sort((a, b) => ORDER[a.status.light] - ORDER[b.status.light] || a.pond.localeCompare(b.pond, "es", { numeric: true }));
  const totals = rows.reduce((a, r) => ({ biomass: a.biomass + r.k.biomassLb, feed: a.feed + r.k.feedKg, cost: a.cost + r.k.totalCost, ha: a.ha + r.hectares }), { biomass: 0, feed: 0, cost: 0, ha: 0 });
  const attention = rows.filter((r) => r.status.light !== "verde");

  return (
    <>
      <h1>Inicio</h1>
      <Flash ok={ok} />

      {rows.length === 0 ? (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Empieza en 3 pasos</h2>
          <ol className="steps">
            <li>{isAdmin ? <Link href="/piscinas">Crea tus piscinas</Link> : "Pide al administrador que cree las piscinas"} con su área en hectáreas.</li>
            <li>Registra la <b>siembra</b> de cada piscina (fecha y larvas).</li>
            <li>Cada día, usa <Link href="/campo">Campo</Link> en el celular para anotar alimento, agua y muestreos, con o sin señal.</li>
          </ol>
        </div>
      ) : (
        <>
          {attention.length > 0 && (
            <section className="card attention" aria-labelledby="atencion">
              <h2 id="atencion">Requiere atención ({attention.length})</h2>
              <ul>
                {attention.map((r) => (
                  <li key={r.id}>
                    <Link href={`/ciclos/${r.id}`}>
                      <span className={`status ${r.status.light}`}>{r.status.label}</span>
                      <span><b>{r.pond}</b>: {r.status.reasons.join(" · ")}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="grid">
            <div className="kpi"><span>Piscinas en cultivo</span><b>{rows.length}</b></div>
            <div className="kpi"><span>Hectáreas en producción</span><b>{fmt(totals.ha, 1)} ha</b></div>
            <div className="kpi"><span>Biomasa estimada</span><b>{fmt(totals.biomass)} lb</b></div>
            <div className="kpi"><span>Alimento acumulado</span><b>{fmt(totals.feed)} kg</b></div>
            <div className="kpi"><span>Costo acumulado</span><b>USD {fmt(totals.cost)}</b></div>
          </div>

          <h2>Piscinas en cultivo</h2>
          <p className="legend">
            <span><span className="status rojo">{LIGHT_LABEL.rojo}</span> agua fuera de rango</span>
            <span><span className="status amarillo">{LIGHT_LABEL.amarillo}</span> sin agua en {WATER_MAX_HOURS} h o sin muestreo en {SAMPLING_MAX_DAYS} días</span>
            <span><span className="status verde">{LIGHT_LABEL.verde}</span> todo en orden</span>
          </p>
          <div className="pond-cards">
            {rows.map((r) => (
              <Link key={r.id} href={`/ciclos/${r.id}`} className={`pond-card ${r.status.light}`}>
                <header>
                  <h3>{r.pond}</h3>
                  <span className={`status ${r.status.light}`}>{r.status.label}</span>
                </header>
                <p className="reason">{r.status.reasons[0]}</p>
                <dl>
                  <div><dt>Días de cultivo</dt><dd>{r.k.daysOfCulture}</dd></div>
                  <div><dt>Peso promedio</dt><dd>{fmt(r.k.avgWeightG, 1)} g</dd></div>
                  <div><dt>Supervivencia</dt><dd>{fmt(r.k.survivalPct, 1)} %</dd></div>
                  <div><dt>FCR</dt><dd>{fmt(r.k.fcr, 2)}</dd></div>
                </dl>
              </Link>
            ))}
          </div>

          <details className="card" style={{ marginTop: 16 }}>
            <summary>Ver tabla completa</summary>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Piscina</th><th>Días</th><th>Peso (g)</th><th>Crec. g/sem</th><th>Superv. %</th><th>Biomasa lb</th><th>FCR</th><th>USD/lb</th><th>USD/ha·día</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td><Link href={`/ciclos/${r.id}`}>{r.pond}</Link></td>
                      <td className="num">{r.k.daysOfCulture}</td>
                      <td className="num">{fmt(r.k.avgWeightG, 1)}</td>
                      <td className="num">{fmt(r.k.weeklyGrowthG, 2)}</td>
                      <td className="num">{fmt(r.k.survivalPct, 1)}</td>
                      <td className="num">{fmt(r.k.biomassLb)}</td>
                      <td className="num">{fmt(r.k.fcr, 2)}</td>
                      <td className="num">{fmt(r.k.costPerLb, 2)}</td>
                      <td className="num">{fmt(r.k.costPerHaDay, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}

      <p className="export-links"><a href="/exportar">Descargar Excel de todos los ciclos</a></p>
    </>
  );
}
