import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import Link from "next/link";
import { notFound } from "next/navigation";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { dailyFeed, rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { LineChart } from "@/components/LineChart";
import { addRecord, closeCycle } from "../../actions";

const CATEGORIES: Record<string, string> = { energia: "Energía", insumos: "Insumos", mano_obra: "Mano de obra", combustible: "Combustible", otros: "Otros" };

export default async function CyclePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { id } = await params;
  const { error, ok } = await searchParams;
  const { supabase, membership: active, memberships } = await requireCompany();
  const loaded = await loadCycleData(supabase, id);
  if (!loaded) notFound();
  const { raw, data } = loaded;
  // Rol y rangos de la empresa dueña de este ciclo (puede no ser la activa del menú).
  const membership = memberships.find((m) => m.company_id === raw.cycle.company_id) ?? active;
  const k = computeCycleKpis(data, today());
  const isAdmin = membership.role === "admin";
  const open = raw.cycle.closed_at == null;
  const act = (kind: Parameters<typeof addRecord>[0]) => addRecord.bind(null, kind, id);
  const ranges = rangesOf(membership.companies);
  const alerts = raw.water[0] ? waterAlerts(raw.water[0], ranges) : [];

  return (
    <>
      <h1>
        {raw.cycle.ponds.name} · sembrado {raw.cycle.stocking_date}
        {!open && <span className="muted"> · cerrado {raw.cycle.closed_at}</span>}
      </h1>
      <p className="export-links">
        <a href={`/ciclos/${id}/excel`}>Descargar Excel</a>
        <Link href={`/ciclos/${id}/reporte`}>Reporte para imprimir o PDF</Link>
      </p>
      <Flash ok={ok} error={error} />
      {alerts.map((a) => <p key={a.field} className="alert">{a.message}</p>)}

      <div className="grid">
        <div className="kpi"><span>Días de cultivo</span><b>{k.daysOfCulture}</b></div>
        <div className="kpi"><span>Peso promedio (g)</span><b>{fmt(k.avgWeightG, 1)}</b></div>
        <div className="kpi"><span>Crecimiento (g/semana)</span><b>{fmt(k.weeklyGrowthG, 2)}</b></div>
        <div className="kpi"><span>Supervivencia</span><b>{fmt(k.survivalPct, 1)} %</b></div>
        <div className="kpi"><span>Biomasa (lb)</span><b>{fmt(k.biomassLb)}</b></div>
        <div className="kpi"><span>Alimento (kg)</span><b>{fmt(k.feedKg)}</b></div>
        <div className="kpi"><span>FCR</span><b>{fmt(k.fcr, 2)}</b></div>
        <div className="kpi"><span>Costo total (USD)</span><b>{fmt(k.totalCost)}</b></div>
        <div className="kpi"><span>Costo por libra</span><b>{fmt(k.costPerLb, 2)}</b></div>
        <div className="kpi"><span>Costo por ha·día</span><b>{fmt(k.costPerHaDay, 2)}</b></div>
        <div className="kpi"><span>Cosechado (lb)</span><b>{fmt(k.harvestedLb)}</b></div>
        <div className="kpi"><span>Margen (USD)</span><b>{fmt(k.margin)}</b></div>
      </div>

      <h2>Tendencias</h2>
      <div className="charts">
        <LineChart title="Peso promedio" unit="g" points={weightSeries(data.samplings)} />
        <LineChart title="Alimento por día" unit="kg" points={dailyFeed(data.feedings)} digits={0} />
        <LineChart title="Oxígeno disuelto" unit="mg/L" points={waterSeries(raw.water, "oxygen_mg_l")} thresholds={[{ value: ranges.oxygenMin, label: `mín. ${ranges.oxygenMin}` }]} />
        <LineChart title="Temperatura" unit="°C" points={waterSeries(raw.water, "temp_c")} thresholds={[{ value: ranges.tempMin, label: `mín. ${ranges.tempMin}` }, { value: ranges.tempMax, label: `máx. ${ranges.tempMax}` }]} />
      </div>

      {open && (
        <>
          <h2>Registro diario</h2>
          <div className="card">
            <details open>
              <summary>Alimentación</summary>
              <form action={act("feedings")} className="inline">
                <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                <label>Kg<input name="kg" type="number" step="0.01" min="0" required /></label>
                <label>Marca<input name="brand" /></label>
                <label>Costo (USD)<input name="cost" type="number" step="0.01" min="0" /></label>
                <SubmitButton>Guardar</SubmitButton>
              </form>
            </details>
            <details>
              <summary>Calidad de agua</summary>
              <form action={act("water_readings")} className="inline">
                <label>Fecha y hora<input name="taken_at" type="datetime-local" /></label>
                <label>Oxígeno (mg/L)<input name="oxygen_mg_l" type="number" step="0.01" /></label>
                <label>pH<input name="ph" type="number" step="0.01" /></label>
                <label>Temperatura (°C)<input name="temp_c" type="number" step="0.1" /></label>
                <label>Salinidad (ppt)<input name="salinity_ppt" type="number" step="0.1" /></label>
                <label>Recambio (%)<input name="water_exchange_pct" type="number" step="0.1" /></label>
                <SubmitButton>Guardar</SubmitButton>
              </form>
            </details>
            <details>
              <summary>Muestreo</summary>
              <form action={act("samplings")} className="inline">
                <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                <label>Peso promedio (g)<input name="avg_weight_g" type="number" step="0.001" min="0.001" required /></label>
                <label>Población estimada<input name="estimated_population" type="number" min="0" /></label>
                <label>Mortalidad observada<input name="mortality_count" type="number" min="0" /></label>
                <label>Observaciones<input name="notes" /></label>
                <SubmitButton>Guardar</SubmitButton>
              </form>
            </details>
          </div>

          {isAdmin && (
            <>
              <h2>Cosechas, gastos y cierre</h2>
              <div className="card">
                <details>
                  <summary>Cosecha</summary>
                  <form action={act("harvests")} className="inline">
                    <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                    <label>Libras<input name="pounds" type="number" step="0.01" min="0.01" required /></label>
                    <label>Talla / peso (g)<input name="avg_weight_g" type="number" step="0.01" /></label>
                    <label>Precio por lb (USD)<input name="price_per_lb" type="number" step="0.01" min="0" /></label>
                    <label>Comprador<input name="buyer" /></label>
                    <SubmitButton>Guardar</SubmitButton>
                  </form>
                </details>
                <details>
                  <summary>Gasto</summary>
                  <form action={act("expenses")} className="inline">
                    <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                    <label>Categoría<select name="category">{Object.entries(CATEGORIES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
                    <label>Monto (USD)<input name="amount" type="number" step="0.01" min="0" required /></label>
                    <label>Nota<input name="note" /></label>
                    <SubmitButton>Guardar</SubmitButton>
                  </form>
                </details>
                <details>
                  <summary>Cerrar ciclo</summary>
                  <form action={closeCycle.bind(null, id)} className="inline">
                    <label>Fecha de cierre<input name="closed_at" type="date" defaultValue={today()} required /></label>
                    <SubmitButton pending="Cerrando…" confirm={`¿Cerrar el ciclo de ${raw.cycle.ponds.name}? Ya no se podrán agregar registros.`}>Cerrar ciclo</SubmitButton>
                  </form>
                </details>
              </div>
            </>
          )}
        </>
      )}

      <h2>Historial</h2>
      <div className="card table-wrap">
        <h3>Alimentación</h3>
        <table><thead><tr><th>Fecha</th><th>Kg</th><th>Marca</th><th>USD</th></tr></thead>
          <tbody>{raw.feedings.slice(0, 15).map((r: any) => <tr key={r.id}><td>{r.date}</td><td>{fmt(Number(r.kg), 1)}</td><td>{r.brand ?? ""}</td><td>{fmt(Number(r.cost), 2)}</td></tr>)}</tbody></table>
        <h3>Calidad de agua</h3>
        <table><thead><tr><th>Fecha</th><th>OD</th><th>pH</th><th>°C</th><th>Salinidad</th></tr></thead>
          <tbody>{raw.water.slice(0, 15).map((r: any) => <tr key={r.id}><td>{new Date(r.taken_at).toLocaleString("es-EC")}</td><td>{r.oxygen_mg_l ?? ""}</td><td>{r.ph ?? ""}</td><td>{r.temp_c ?? ""}</td><td>{r.salinity_ppt ?? ""}</td></tr>)}</tbody></table>
        <h3>Muestreos</h3>
        <table><thead><tr><th>Fecha</th><th>Peso (g)</th><th>Población</th><th>Mortalidad</th><th>Notas</th></tr></thead>
          <tbody>{raw.samplings.map((r: any) => <tr key={r.id}><td>{r.date}</td><td>{r.avg_weight_g}</td><td>{fmt(r.estimated_population)}</td><td>{r.mortality_count}</td><td>{r.notes ?? ""}</td></tr>)}</tbody></table>
        <h3>Cosechas</h3>
        <table><thead><tr><th>Fecha</th><th>Libras</th><th>USD/lb</th><th>Comprador</th></tr></thead>
          <tbody>{raw.harvests.map((r: any) => <tr key={r.id}><td>{r.date}</td><td>{fmt(Number(r.pounds))}</td><td>{fmt(Number(r.price_per_lb), 2)}</td><td>{r.buyer ?? ""}</td></tr>)}</tbody></table>
        <h3>Gastos</h3>
        <table><thead><tr><th>Fecha</th><th>Categoría</th><th>USD</th><th>Nota</th></tr></thead>
          <tbody>{raw.expenses.map((r: any) => <tr key={r.id}><td>{r.date}</td><td>{CATEGORIES[r.category] ?? r.category}</td><td>{fmt(Number(r.amount), 2)}</td><td>{r.note ?? ""}</td></tr>)}</tbody></table>
      </div>
    </>
  );
}
