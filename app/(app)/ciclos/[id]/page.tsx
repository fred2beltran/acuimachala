import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { LineChart } from "@/components/LineChart";
import { Delta, Metric } from "@/components/Metric";
import { Sparkline } from "@/components/Sparkline";
import { IconField } from "@/components/icons";
import { RecordForm } from "@/components/RecordFields";
import { CostForm } from "@/components/CostForm";
import { loadCostOptions } from "@/lib/costos-registro";
import { saveCost } from "../../costos/registros/actions";
import { Historial } from "./Historial";
import type { RecordContext, RecordKind } from "@/lib/registro";
import { feedByDay, feedSignals, pctChange, survivalSignals } from "@/lib/dashboard";
import { pondStatus } from "@/lib/pond-status";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { dailyFeed, rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { addRecord, closeCycle, updateStocking } from "../../actions";

export const metadata: Metadata = { title: "Ciclo" };

const TABS = [
  { id: "resumen", label: "Resumen" },
  { id: "registrar", label: "Registrar" },
  { id: "graficos", label: "Gráficos" },
  { id: "historial", label: "Historial" },
] as const;
type Tab = (typeof TABS)[number]["id"];

type Search = { error?: string; ok?: string; tab?: string; form?: string; editar?: string };

export default async function CyclePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const { id } = await params;
  const { error, ok, tab: tabParam, form, editar } = await searchParams;
  const { supabase, user, membership: active, memberships } = await requireCompany();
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
  // Lo que ayuda a validar un registro nuevo (fechas, población, crecimiento).
  const recordCtx: RecordContext = {
    stockingDate: raw.cycle.stocking_date,
    larvaeStocked: Number(raw.cycle.larvae_stocked),
    hectares: data.hectares,
    lastWeightG: raw.samplings[0] ? Number(raw.samplings[0].avg_weight_g) : null,
    lastSamplingDate: raw.samplings[0]?.date ?? null,
    ranges,
  };
  const survivalText = k.survivalPct == null ? "sin conteo" : `${fmt(k.survivalPct, 1)} %`;
  // Cosechas y costos los ve y registra la administración.
  const historyKinds: RecordKind[] = isAdmin ? ["feedings", "water_readings", "samplings", "harvests", "expenses"] : ["feedings", "water_readings", "samplings", "harvests"];
  // Cambios del registro abierto en el panel (tabla de la migración 0011; sin ella, nada).
  const editId = editar?.split(".")[1];
  const recordHistory = editId
    ? ((await supabase.from("record_history").select("*").eq("record_id", editId).order("changed_at", { ascending: false }).limit(50)).data ?? [])
    : [];

  // Listas del formulario de costos (categorías, proveedores, ciclos): solo donde se usan.
  const needCosts = isAdmin && ((tabParam === "registrar" && open) || (tabParam === "historial" && editar?.startsWith("expenses.")));
  const costOptions = needCosts ? await loadCostOptions(supabase, raw.cycle.company_id, today(), id) : undefined;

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
          {open && <Link href={`/registrar?accion=alimento&ciclo=${id}`} prefetch={false} className="btn btn-sm"><IconField size={18} /><span>Registrar</span></Link>}
        </div>
      </header>

      <nav className="page-tabs" aria-label="Secciones del ciclo">
        {tabs.map((t) => (
          <Link key={t.id} href={href(t.id)} aria-current={tab === t.id ? "page" : undefined} replace scroll={false}>{t.label}</Link>
        ))}
      </nav>

      {!form && !editar && <Flash ok={ok} error={error} />}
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
              <p className="tile-foot">{k.populationSource === "siembra" ? "Con lo sembrado: falta un conteo de población" : `Supervivencia ${survivalText}`}</p>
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
              <p className="tile-foot">{k.populationSource === "siembra" && k.fcr != null ? "Estimado con lo sembrado (mínimo posible)" : "Conversión: kg de alimento por kg ganado"}</p>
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
                  <Metric label="Supervivencia" value={survivalText} sub={k.populationSource === "conteo" ? "último conteo con atarraya" : k.populationSource === "cosecha" ? "animales cosechados" : "registra un muestreo de población"} />
                  <Metric label={k.populationSource === "cosecha" ? "Animales cosechados" : "Población"} value={fmt(k.population)} sub={k.populationSource === "siembra" ? "sembrados, sin conteo" : undefined} />
                  <Metric label="Densidad de siembra" value={k.densityPerM2 == null ? "—" : `${fmt(k.densityPerM2, 1)} /m²`} />
                  <Metric label="Crecimiento" value={k.weeklyGrowthG == null ? "—" : `${fmt(k.weeklyGrowthG, 2)} g/sem`} />
                  <Metric label="Alimento total" value={`${fmt(k.feedKg)} kg`} />
                  <Metric label="Alimento 7 días" value={`${fmt(feed7)} kg`} />
                  <Metric label="Cosechado" value={`${fmt(k.harvestedLb)} lb`} />
                  <Metric label="Rendimiento" value={k.yieldLbHa == null ? "—" : `${fmt(k.yieldLbHa)} lb/ha`} sub={open ? "en pie + cosechado" : undefined} />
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
                ) : <p className="muted small">Sin lecturas de agua todavía.{open && <> Regístralas en <Link href={`/registrar?accion=agua&ciclo=${id}`} prefetch={false}>Registrar › Agua</Link>.</>}</p>}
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
            {(data.indirectCost ?? 0) !== 0 && <p className="panel-foot">Incluye USD {fmt(data.indirectCost, 2)} de costos de todos los ciclos activos (prorrateo).</p>}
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
            <p className="panel-note">En el muelle o sin señal, usa <Link href={`/registrar?accion=alimento&ciclo=${id}`} prefetch={false}>Registrar</Link>: guarda en el teléfono y envía al volver la conexión.</p>
            <div className="panel-body">
            <details open={isOpen("feedings", true)}>
              <summary>Alimentación</summary>
              {formMsg("feedings")}
              <RecordForm kind="feedings" ctx={recordCtx} action={act("feedings")} />
            </details>
            <details open={isOpen("water_readings")}>
              <summary>Calidad de agua</summary>
              {formMsg("water_readings")}
              <RecordForm kind="water_readings" ctx={recordCtx} action={act("water_readings")} />
            </details>
            <details open={isOpen("samplings")}>
              <summary>Muestreo (grameo y población)</summary>
              {formMsg("samplings")}
              <RecordForm kind="samplings" ctx={recordCtx} action={act("samplings")} />
            </details>
            </div>
          </section>

          {isAdmin && (
            <section className="panel" aria-labelledby="admin-reg">
              <header className="panel-head"><h2 id="admin-reg">Cosechas, costos y cierre</h2><span className="panel-meta">Solo administradores</span></header>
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
                  <RecordForm kind="harvests" ctx={recordCtx} action={act("harvests")} />
                </details>
                <details open={isOpen("expenses")}>
                  <summary>Costo</summary>
                  {formMsg("expenses")}
                  {costOptions && (
                    <CostForm
                      action={saveCost}
                      companyId={raw.cycle.company_id}
                      options={costOptions}
                      cycleId={id}
                      ctx={recordCtx}
                      back={`/ciclos/${id}?tab=registrar&form=expenses`}
                      retry={`/ciclos/${id}?tab=registrar&form=expenses`}
                    />
                  )}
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
          <Historial
            cycleId={id}
            all={raw.all}
            kinds={historyKinds}
            ranges={ranges}
            ctx={recordCtx}
            isAdmin={isAdmin}
            userId={user.id}
            cycleOpen={open}
            editing={editar}
            history={recordHistory}
            ok={editar ? ok : undefined}
            error={editar ? error : undefined}
            costOptions={costOptions}
            companyId={raw.cycle.company_id}
          />
          <p className="muted small">El <a href={`/ciclos/${id}/excel`}>Excel del ciclo</a> trae todos los registros, con su número y estado.</p>
        </>
      )}
    </>
  );
}
