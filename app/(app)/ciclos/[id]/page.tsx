import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { LineChart } from "@/components/LineChart";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { dailyFeed, rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { addRecord, closeCycle } from "../../actions";

export const metadata: Metadata = { title: "Ciclo" };

const CATEGORIES: Record<string, string> = { energia: "Energía", insumos: "Insumos", mano_obra: "Mano de obra", combustible: "Combustible", otros: "Otros" };
const TABS = [
  { id: "resumen", label: "Resumen" },
  { id: "registrar", label: "Registrar" },
  { id: "graficos", label: "Gráficos" },
  { id: "historial", label: "Historial" },
] as const;
type Tab = (typeof TABS)[number]["id"];

type Search = { error?: string; ok?: string; tab?: string; form?: string };

export default async function CyclePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const { id } = await params;
  const { error, ok, tab: tabParam, form } = await searchParams;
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

  const tabs = TABS.filter((t) => t.id !== "registrar" || open);
  const tab: Tab = tabs.some((t) => t.id === tabParam) ? (tabParam as Tab) : "resumen";
  const href = (t: Tab) => `/ciclos/${id}${t === "resumen" ? "" : `?tab=${t}`}`;
  // El aviso de un formulario va junto a ese formulario; los demás, arriba.
  const formMsg = (name: string) => (form === name ? <Flash ok={ok} error={error} /> : null);
  const isOpen = (name: string, byDefault = false) => form === name || (!form && byDefault);

  return (
    <>
      <p className="crumbs"><Link href="/piscinas">Piscinas</Link> / {raw.cycle.ponds.name}</p>
      <h1>
        Piscina {raw.cycle.ponds.name}
        <span className={`status ${open ? "verde" : "neutral"}`} style={{ marginLeft: 10, verticalAlign: "middle" }}>{open ? "En cultivo" : "Cerrado"}</span>
      </h1>
      <p className="muted" style={{ marginTop: -10 }}>
        Sembrada el {fmtDate(raw.cycle.stocking_date)}
        {!open && <> · cerrada el {fmtDate(raw.cycle.closed_at)}</>} · {k.daysOfCulture} días de cultivo · {fmt(data.hectares, 2)} ha
      </p>

      <nav className="page-tabs" aria-label="Secciones del ciclo">
        {tabs.map((t) => (
          <Link key={t.id} href={href(t.id)} aria-current={tab === t.id ? "page" : undefined} replace scroll={false}>{t.label}</Link>
        ))}
      </nav>

      {!form && <Flash ok={ok} error={error} />}
      {tab !== "registrar" && alerts.map((a) => <p key={a.field} className="alert">{a.message}</p>)}

      {tab === "resumen" && (
        <>
          <h2>Producción</h2>
          <div className="grid">
            <div className="kpi"><span>Peso promedio</span><b>{fmt(k.avgWeightG, 1)}<small>g</small></b></div>
            <div className="kpi"><span>Crecimiento semanal</span><b>{fmt(k.weeklyGrowthG, 2)}<small>g/sem</small></b></div>
            <div className="kpi"><span>Supervivencia</span><b>{fmt(k.survivalPct, 1)}<small>%</small></b></div>
            <div className="kpi"><span>Biomasa</span><b>{fmt(k.biomassLb)}<small>lb</small></b></div>
            <div className="kpi"><span>Alimento acumulado</span><b>{fmt(k.feedKg)}<small>kg</small></b></div>
            <div className="kpi"><span>FCR (conversión)</span><b>{fmt(k.fcr, 2)}</b></div>
            <div className="kpi"><span>Cosechado</span><b>{fmt(k.harvestedLb)}<small>lb</small></b></div>
          </div>
          <h2>Dinero</h2>
          <div className="grid">
            <div className="kpi"><span>Costo total</span><b><small>USD</small> {fmt(k.totalCost)}</b></div>
            <div className="kpi"><span>Costo por libra</span><b><small>USD</small> {fmt(k.costPerLb, 2)}</b></div>
            <div className="kpi"><span>Costo por ha y día</span><b><small>USD</small> {fmt(k.costPerHaDay, 2)}</b></div>
            <div className="kpi"><span>Margen</span><b><small>USD</small> {fmt(k.margin)}</b></div>
          </div>
          <p className="export-links">
            <a href={`/ciclos/${id}/excel`}>Descargar Excel</a>
            <Link href={`/ciclos/${id}/reporte`}>Reporte para imprimir o PDF</Link>
          </p>
        </>
      )}

      {tab === "graficos" && (
        <div className="charts">
          <LineChart title="Peso promedio" unit="g" points={weightSeries(data.samplings)} />
          <LineChart title="Alimento por día" unit="kg" points={dailyFeed(data.feedings)} digits={0} />
          <LineChart title="Oxígeno disuelto" unit="mg/L" points={waterSeries(raw.water, "oxygen_mg_l")} thresholds={[{ value: ranges.oxygenMin, label: `mín. ${ranges.oxygenMin}` }]} band={{ from: ranges.oxygenMin }} />
          <LineChart title="Temperatura" unit="°C" points={waterSeries(raw.water, "temp_c")} thresholds={[{ value: ranges.tempMin, label: `mín. ${ranges.tempMin}` }, { value: ranges.tempMax, label: `máx. ${ranges.tempMax}` }]} band={{ from: ranges.tempMin, to: ranges.tempMax }} />
        </div>
      )}

      {tab === "registrar" && open && (
        <>
          <p className="muted">En el muelle o sin señal, usa <Link href="/campo">Campo</Link>: guarda en el teléfono y envía al volver la conexión.</p>
          <div className="card">
            <details open={isOpen("feedings", true)}>
              <summary>Alimentación</summary>
              {formMsg("feedings")}
              <form action={act("feedings")} className="inline">
                <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                <label>Kg<input name="kg" type="number" inputMode="decimal" step="0.01" min="0" required /></label>
                <label>Marca<input name="brand" /></label>
                <label>Costo (USD)<input name="cost" type="number" inputMode="decimal" step="0.01" min="0" /></label>
                <SubmitButton>Guardar</SubmitButton>
              </form>
            </details>
            <details open={isOpen("water_readings")}>
              <summary>Calidad de agua</summary>
              {formMsg("water_readings")}
              <form action={act("water_readings")} className="inline">
                <label>Fecha y hora<input name="taken_at" type="datetime-local" /></label>
                <label>Oxígeno (mg/L)<input name="oxygen_mg_l" type="number" inputMode="decimal" step="0.01" /></label>
                <label>pH<input name="ph" type="number" inputMode="decimal" step="0.01" /></label>
                <label>Temperatura (°C)<input name="temp_c" type="number" inputMode="decimal" step="0.1" /></label>
                <label>Salinidad (ppt)<input name="salinity_ppt" type="number" inputMode="decimal" step="0.1" /></label>
                <label>Recambio (%)<input name="water_exchange_pct" type="number" inputMode="decimal" step="0.1" /></label>
                <SubmitButton>Guardar</SubmitButton>
              </form>
            </details>
            <details open={isOpen("samplings")}>
              <summary>Muestreo</summary>
              {formMsg("samplings")}
              <form action={act("samplings")} className="inline">
                <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                <label>Peso promedio (g)<input name="avg_weight_g" type="number" inputMode="decimal" step="0.001" min="0.001" required /></label>
                <label>Población estimada<input name="estimated_population" type="number" inputMode="numeric" min="0" /></label>
                <label>Mortalidad observada<input name="mortality_count" type="number" inputMode="numeric" min="0" /></label>
                <label>Observaciones<input name="notes" /></label>
                <SubmitButton>Guardar</SubmitButton>
              </form>
            </details>
          </div>

          {isAdmin && (
            <>
              <h2>Cosechas, gastos y cierre</h2>
              <div className="card">
                <details open={isOpen("harvests")}>
                  <summary>Cosecha</summary>
                  {formMsg("harvests")}
                  <form action={act("harvests")} className="inline">
                    <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                    <label>Libras<input name="pounds" type="number" inputMode="decimal" step="0.01" min="0.01" required /></label>
                    <label>Talla / peso (g)<input name="avg_weight_g" type="number" inputMode="decimal" step="0.01" /></label>
                    <label>Precio por lb (USD)<input name="price_per_lb" type="number" inputMode="decimal" step="0.01" min="0" /></label>
                    <label>Comprador<input name="buyer" /></label>
                    <SubmitButton>Guardar</SubmitButton>
                  </form>
                </details>
                <details open={isOpen("expenses")}>
                  <summary>Gasto</summary>
                  {formMsg("expenses")}
                  <form action={act("expenses")} className="inline">
                    <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                    <label>Categoría<select name="category">{Object.entries(CATEGORIES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
                    <label>Monto (USD)<input name="amount" type="number" inputMode="decimal" step="0.01" min="0" required /></label>
                    <label>Nota<input name="note" /></label>
                    <SubmitButton>Guardar</SubmitButton>
                  </form>
                </details>
                <details open={isOpen("cierre")}>
                  <summary>Cerrar ciclo</summary>
                  {formMsg("cierre")}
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

      {tab === "historial" && (
        <div className="card table-wrap">
          <h3>Alimentación</h3>
          <History empty={raw.feedings.length === 0}>
            <table><thead><tr><th>Fecha</th><th className="num">Kg</th><th>Marca</th><th className="num">USD</th></tr></thead>
              <tbody>{raw.feedings.slice(0, 30).map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td className="num">{fmt(Number(r.kg), 1)}</td><td>{r.brand ?? ""}</td><td className="num">{fmt(Number(r.cost), 2)}</td></tr>)}</tbody></table>
          </History>
          <h3>Calidad de agua</h3>
          <History empty={raw.water.length === 0}>
            <table><thead><tr><th>Fecha y hora</th><th className="num">OD (mg/L)</th><th className="num">pH</th><th className="num">°C</th><th className="num">Salinidad (ppt)</th></tr></thead>
              <tbody>{raw.water.slice(0, 30).map((r: any) => <tr key={r.id}><td>{fmtDateTime(r.taken_at)}</td><td className="num">{r.oxygen_mg_l ?? ""}</td><td className="num">{r.ph ?? ""}</td><td className="num">{r.temp_c ?? ""}</td><td className="num">{r.salinity_ppt ?? ""}</td></tr>)}</tbody></table>
          </History>
          <h3>Muestreos</h3>
          <History empty={raw.samplings.length === 0}>
            <table><thead><tr><th>Fecha</th><th className="num">Peso (g)</th><th className="num">Población</th><th className="num">Mortalidad</th><th>Notas</th></tr></thead>
              <tbody>{raw.samplings.map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td className="num">{fmt(Number(r.avg_weight_g), 2)}</td><td className="num">{fmt(r.estimated_population)}</td><td className="num">{fmt(r.mortality_count)}</td><td>{r.notes ?? ""}</td></tr>)}</tbody></table>
          </History>
          <h3>Cosechas</h3>
          <History empty={raw.harvests.length === 0}>
            <table><thead><tr><th>Fecha</th><th className="num">Libras</th><th className="num">USD/lb</th><th>Comprador</th></tr></thead>
              <tbody>{raw.harvests.map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td className="num">{fmt(Number(r.pounds))}</td><td className="num">{fmt(Number(r.price_per_lb), 2)}</td><td>{r.buyer ?? ""}</td></tr>)}</tbody></table>
          </History>
          <h3>Gastos</h3>
          <History empty={raw.expenses.length === 0}>
            <table><thead><tr><th>Fecha</th><th>Categoría</th><th className="num">USD</th><th>Nota</th></tr></thead>
              <tbody>{raw.expenses.map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td>{CATEGORIES[r.category] ?? r.category}</td><td className="num">{fmt(Number(r.amount), 2)}</td><td>{r.note ?? ""}</td></tr>)}</tbody></table>
          </History>
          <p className="muted small">Se muestran los últimos 30 registros de alimentación y agua. El Excel trae todo.</p>
        </div>
      )}
    </>
  );
}

function History({ empty, children }: { empty: boolean; children: React.ReactNode }) {
  return empty ? <p className="muted small">Sin registros todavía.</p> : <>{children}</>;
}
