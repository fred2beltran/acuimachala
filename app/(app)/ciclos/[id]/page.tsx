import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { LineChart } from "@/components/LineChart";
import { Delta, Metric } from "@/components/Metric";
import { Sparkline } from "@/components/Sparkline";
import { IconField } from "@/components/icons";
import { feedByDay, feedSignals, pctChange, survivalSignals } from "@/lib/dashboard";
import { pondStatus } from "@/lib/pond-status";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { dailyFeed, rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { addRecord, closeCycle, updateStocking } from "../../actions";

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

  const day = today();
  const lastWater = raw.water[0] ?? null;
  const weight = weightSeries(data.samplings);
  const feed14 = feedByDay(data.feedings, day, 14);
  const feed7 = feed14.slice(7).reduce((acc, d) => acc + d.y, 0);
  const feedDelta = pctChange(feed7, feed14.slice(0, 7).reduce((acc, d) => acc + d.y, 0));
  // Mismo semáforo que el Inicio; solo tiene sentido con el ciclo abierto.
  const status = open
    ? pondStatus({
        alerts,
        lastWaterAt: lastWater?.taken_at ?? null,
        lastSamplingDate: raw.samplings[0]?.date ?? null,
        stockingDate: raw.cycle.stocking_date,
        now: new Date(),
        signals: [...survivalSignals(data.samplings, Number(raw.cycle.larvae_stocked)), ...feedSignals(data.feedings, raw.cycle.stocking_date, day)],
      })
    : null;
  const oxygenBad = lastWater?.oxygen_mg_l != null && lastWater.oxygen_mg_l < ranges.oxygenMin;
  const phBad = lastWater?.ph != null && (lastWater.ph < ranges.phMin || lastWater.ph > ranges.phMax);
  const tempBad = lastWater?.temp_c != null && (lastWater.temp_c < ranges.tempMin || lastWater.temp_c > ranges.tempMax);

  return (
    <>
      <p className="crumbs"><Link href="/piscinas">Piscinas</Link> / {raw.cycle.ponds.name}</p>
      <header className="page-head">
        <div>
          <h1 className="title-with-status">
            Piscina {raw.cycle.ponds.name}
            <span className={`status ${status ? status.light : "neutral"}`}>{status ? status.label : "Cerrado"}</span>
          </h1>
          <p className="page-sub">
            Sembrada el {fmtDate(raw.cycle.stocking_date)}
            {!open && <> · cerrada el {fmtDate(raw.cycle.closed_at)}</>} · {k.daysOfCulture} días · {fmt(data.hectares, 2)} ha
          </p>
        </div>
        <div className="page-actions">
          <a href={`/ciclos/${id}/excel`} className="btn btn-ghost btn-sm">Excel</a>
          <Link href={`/ciclos/${id}/reporte`} className="btn btn-ghost btn-sm">Reporte</Link>
          {open && <Link href={`/campo?ciclo=${id}`} prefetch={false} className="btn btn-sm"><IconField size={18} /><span>Registrar<span className="hide-sm"> en campo</span></span></Link>}
        </div>
      </header>

      <nav className="page-tabs" aria-label="Secciones del ciclo">
        {tabs.map((t) => (
          <Link key={t.id} href={href(t.id)} aria-current={tab === t.id ? "page" : undefined} replace scroll={false}>{t.label}</Link>
        ))}
      </nav>

      {!form && <Flash ok={ok} error={error} />}
      {tab !== "registrar" && status && status.light !== "verde" && (
        <section className={`notice ${status.light}`} aria-label="Estado de la piscina">
          <span className={`dot ${status.light}`} aria-hidden="true" />
          <div>
            <b>{status.label}</b>
            <ul>{status.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
        </section>
      )}

      {tab === "resumen" && (
        <>
          <section className="bento bento-4" aria-label="Indicadores del ciclo">
            <article className="tile">
              <p className="tile-label">Biomasa</p>
              <p className="tile-value">{fmt(k.biomassLb)}<span className="unit">lb</span></p>
              <p className="tile-foot">Supervivencia {fmt(k.survivalPct, 1)} %</p>
            </article>
            <article className="tile">
              <div className="tile-row">
                <div>
                  <p className="tile-label">Peso promedio</p>
                  <p className="tile-value">{fmt(k.avgWeightG, 1)}<span className="unit">g</span></p>
                </div>
                <Sparkline values={weight.map((p) => p.y)} width={72} height={32} className="spark-lg hide-sm" />
              </div>
              <p className="tile-foot">{k.weeklyGrowthG == null ? "Falta un segundo muestreo" : `${fmt(k.weeklyGrowthG, 2)} g por semana`}</p>
            </article>
            <article className="tile">
              <p className="tile-label">FCR</p>
              <p className="tile-value">{fmt(k.fcr, 2)}</p>
              <p className="tile-foot">kg de alimento por kg producido</p>
            </article>
            <article className="tile">
              <p className="tile-label">Costo por libra</p>
              <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(k.costPerLb, 2)}</p>
              <p className="tile-foot">Costo acumulado USD {fmt(k.totalCost)}</p>
            </article>
          </section>

          <div className="split">
            <section className="panel" aria-labelledby="produccion">
              <header className="panel-head"><h2 id="produccion">Producción</h2></header>
              <div className="panel-body">
                <dl className="metric-grid">
                  <Metric label="Supervivencia" value={`${fmt(k.survivalPct, 1)} %`} />
                  <Metric label="Población" value={fmt(k.population)} />
                  <Metric label="Crecimiento" value={k.weeklyGrowthG == null ? "—" : `${fmt(k.weeklyGrowthG, 2)} g/sem`} />
                  <Metric label="Alimento total" value={`${fmt(k.feedKg)} kg`} />
                  <Metric label="Alimento 7 días" value={`${fmt(feed7)} kg`} />
                  <Metric label="Cosechado" value={`${fmt(k.harvestedLb)} lb`} />
                </dl>
                <div className="trend">
                  <span className="trend-label">
                    Alimento por día, 14 días{feedDelta != null && <> · <Delta value={feedDelta} /> frente a la semana anterior</>}
                  </span>
                  <Sparkline values={feed14.map((d) => d.y)} width={480} height={48} area className="spark-lg" />
                </div>
              </div>
            </section>

            <section className="panel" aria-labelledby="agua">
              <header className="panel-head">
                <h2 id="agua">Agua</h2>
                {lastWater && <span className="panel-meta">{fmtDateTime(lastWater.taken_at)}</span>}
              </header>
              <div className="panel-body">
                {lastWater ? (
                  <>
                    <dl className="metric-grid metric-grid-3">
                      <Metric label="Oxígeno" value={lastWater.oxygen_mg_l != null ? `${fmt(lastWater.oxygen_mg_l, 1)} mg/L` : "—"} bad={oxygenBad} sub={`mín. ${ranges.oxygenMin}`} />
                      <Metric label="pH" value={fmt(lastWater.ph, 1)} bad={phBad} sub={`${ranges.phMin} a ${ranges.phMax}`} />
                      <Metric label="Temperatura" value={lastWater.temp_c != null ? `${fmt(lastWater.temp_c, 1)} °C` : "—"} bad={tempBad} sub={`${ranges.tempMin} a ${ranges.tempMax} °C`} />
                    </dl>
                    <div className="trend">
                      <span className="trend-label">Oxígeno, últimas lecturas (línea: mínimo {ranges.oxygenMin})</span>
                      <Sparkline values={waterSeries(raw.water.slice(0, 30), "oxygen_mg_l").map((p) => p.y)} width={480} height={48} reference={ranges.oxygenMin} className="spark-lg" />
                    </div>
                  </>
                ) : <p className="muted small">Sin lecturas de agua todavía.{open && <> Regístralas en <Link href={`/campo?ciclo=${id}`} prefetch={false}>Campo</Link>.</>}</p>}
              </div>
            </section>
          </div>

          <section className="panel" aria-labelledby="dinero">
            <header className="panel-head"><h2 id="dinero">Dinero</h2></header>
            <div className="panel-body">
              <dl className="metric-grid metric-grid-4">
                <Metric label="Costo total" value={`USD ${fmt(k.totalCost)}`} />
                <Metric label="Costo por ha y día" value={`USD ${fmt(k.costPerHaDay, 2)}`} />
                <Metric label="Ventas" value={`USD ${fmt(k.revenue)}`} />
                <Metric label="Margen" value={`USD ${fmt(k.margin)}`} bad={k.revenue > 0 && k.margin < 0} />
              </dl>
            </div>
            <p className="panel-foot">Ver todos los registros en <Link href={href("historial")} replace scroll={false}>Historial</Link> o descargar el <a href={`/ciclos/${id}/excel`}>Excel del ciclo</a>.</p>
          </section>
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
          <section className="panel" aria-labelledby="diario">
            <header className="panel-head"><h2 id="diario">Registro diario</h2></header>
            <p className="panel-note">En el muelle o sin señal, usa <Link href={`/campo?ciclo=${id}`} prefetch={false}>Campo</Link>: guarda en el teléfono y envía al volver la conexión.</p>
            <div className="panel-body">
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
          </section>

          {isAdmin && (
            <section className="panel" aria-labelledby="admin-reg">
              <header className="panel-head"><h2 id="admin-reg">Cosechas, gastos y cierre</h2><span className="panel-meta">Solo administradores</span></header>
              <div className="panel-body">
                <details open={isOpen("siembra")}>
                  <summary>Corregir siembra</summary>
                  {formMsg("siembra")}
                  <form action={updateStocking.bind(null, id)} className="inline">
                    <label>Fecha de siembra<input name="stocking_date" type="date" defaultValue={raw.cycle.stocking_date} required /></label>
                    <label>Larvas sembradas<input name="larvae_stocked" type="number" inputMode="numeric" min="1" defaultValue={String(raw.cycle.larvae_stocked)} required /></label>
                    <label>Peso de siembra (g)<input name="stocking_weight_g" type="number" inputMode="decimal" step="0.001" min="0" defaultValue={String(raw.cycle.stocking_weight_g ?? 0)} /></label>
                    <label>Costo de larva (USD)<input name="larvae_cost" type="number" inputMode="decimal" step="0.01" min="0" defaultValue={String(raw.cycle.larvae_cost ?? 0)} /></label>
                    <label>Laboratorio<input name="hatchery" defaultValue={raw.cycle.hatchery ?? ""} /></label>
                    <SubmitButton pending="Guardando…">Guardar cambios</SubmitButton>
                  </form>
                  <p className="muted small-note">El costo de larva en Costos se corrige solo. Si el mes de la siembra ya está cerrado, reábrelo primero en Costos › Cierre y ERP.</p>
                </details>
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
            </section>
          )}
        </>
      )}

      {tab === "historial" && (
        <>
          <History title="Alimentación" count={raw.feedings.length} limit={30}>
            <thead><tr><th scope="col">Fecha</th><th scope="col" className="num">Kg</th><th scope="col">Marca</th><th scope="col" className="num">USD</th></tr></thead>
            <tbody>{raw.feedings.slice(0, 30).map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td className="num">{fmt(Number(r.kg), 1)}</td><td>{r.brand ?? ""}</td><td className="num">{fmt(Number(r.cost), 2)}</td></tr>)}</tbody>
          </History>
          <History title="Calidad de agua" count={raw.water.length} limit={30}>
            <thead><tr><th scope="col">Fecha y hora</th><th scope="col" className="num">OD (mg/L)</th><th scope="col" className="num">pH</th><th scope="col" className="num">°C</th><th scope="col" className="num">Salinidad (ppt)</th></tr></thead>
            <tbody>{raw.water.slice(0, 30).map((r: any) => (
              <tr key={r.id}>
                <td>{fmtDateTime(r.taken_at)}</td>
                <td className={`num${r.oxygen_mg_l != null && r.oxygen_mg_l < ranges.oxygenMin ? " cell-bad" : ""}`}>{r.oxygen_mg_l != null ? fmt(Number(r.oxygen_mg_l), 1) : ""}</td>
                <td className={`num${r.ph != null && (r.ph < ranges.phMin || r.ph > ranges.phMax) ? " cell-bad" : ""}`}>{r.ph != null ? fmt(Number(r.ph), 2) : ""}</td>
                <td className={`num${r.temp_c != null && (r.temp_c < ranges.tempMin || r.temp_c > ranges.tempMax) ? " cell-bad" : ""}`}>{r.temp_c != null ? fmt(Number(r.temp_c), 1) : ""}</td>
                <td className="num">{r.salinity_ppt != null ? fmt(Number(r.salinity_ppt), 1) : ""}</td>
              </tr>
            ))}</tbody>
          </History>
          <History title="Muestreos" count={raw.samplings.length}>
            <thead><tr><th scope="col">Fecha</th><th scope="col" className="num">Peso (g)</th><th scope="col" className="num">Población</th><th scope="col" className="num">Mortalidad</th><th scope="col">Notas</th></tr></thead>
            <tbody>{raw.samplings.map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td className="num">{fmt(Number(r.avg_weight_g), 2)}</td><td className="num">{fmt(r.estimated_population)}</td><td className="num">{fmt(r.mortality_count)}</td><td className="cell-wrap">{r.notes ?? ""}</td></tr>)}</tbody>
          </History>
          <History title="Cosechas" count={raw.harvests.length}>
            <thead><tr><th scope="col">Fecha</th><th scope="col" className="num">Libras</th><th scope="col" className="num">USD/lb</th><th scope="col">Comprador</th></tr></thead>
            <tbody>{raw.harvests.map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td className="num">{fmt(Number(r.pounds))}</td><td className="num">{fmt(Number(r.price_per_lb), 2)}</td><td>{r.buyer ?? ""}</td></tr>)}</tbody>
          </History>
          <History title="Gastos" count={raw.expenses.length}>
            <thead><tr><th scope="col">Fecha</th><th scope="col">Categoría</th><th scope="col" className="num">USD</th><th scope="col">Nota</th></tr></thead>
            <tbody>{raw.expenses.map((r: any) => <tr key={r.id}><td>{fmtDate(r.date)}</td><td>{CATEGORIES[r.category] ?? r.category}</td><td className="num">{fmt(Number(r.amount), 2)}</td><td className="cell-wrap">{r.note ?? ""}</td></tr>)}</tbody>
          </History>
          <p className="muted small">El <a href={`/ciclos/${id}/excel`}>Excel del ciclo</a> trae todos los registros.</p>
        </>
      )}
    </>
  );
}

function History({ title, count, limit, children }: { title: string; count: number; limit?: number; children: React.ReactNode }) {
  return (
    <section className="panel">
      <header className="panel-head">
        <h2>{title}</h2><span className="count">{count}</span>
        {limit != null && count > limit && <span className="panel-meta">Últimos {limit}</span>}
      </header>
      {count === 0
        ? <p className="panel-note">Sin registros todavía.</p>
        : <div className="table-wrap"><table className="data">{children}</table></div>}
    </section>
  );
}
