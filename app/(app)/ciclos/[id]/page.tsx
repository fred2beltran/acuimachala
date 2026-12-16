import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Flash } from "@/components/Flash";
import { ScopeToggle } from "@/components/ScopeToggle";
import { SubmitButton } from "@/components/SubmitButton";
import { LineChart } from "@/components/LineChart";
import { IndicatorInfo } from "@/components/IndicatorInfo";
import { Delta, Metric } from "@/components/Metric";
import { Sparkline } from "@/components/Sparkline";
import { IconField } from "@/components/icons";
import { RecordForm } from "@/components/RecordFields";
import { CycleSteps, type Step } from "@/components/CycleSteps";
import { loadCostOptions } from "@/lib/costos-registro";
import { Historial } from "./Historial";
import type { RecordContext, RecordKind } from "@/lib/registro";
import { feedByDay, feedSignals, pctChange, survivalSignals } from "@/lib/dashboard";
import { pondStatus } from "@/lib/pond-status";
import { computeCycleKpis, waterAlerts } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { resolveReportScope } from "@/lib/doc-ref";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { dailyFeed, rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { addRecord, checkHarvestErpAction, closeCycle, registerMortality, sendHarvestErpAction, updateStocking, voidAdjustment, voidCycle } from "../../actions";
import { harvestErpState, invSettings, type HarvestErpRow } from "@/lib/descargos-erp";
import { daysBetween } from "@/lib/kpis";
import { Ruta } from "@/components/Ruta";
import { ejemplosCiclo } from "@/lib/ejemplos";
import { camaroneraLabel, corridaLabel, etapaActual } from "@/lib/estructura";
import { transferLabel } from "@/lib/transferencias";

export const metadata: Metadata = { title: "Ciclo" };

const TABS = [
  { id: "resumen", label: "Resumen" },
  // Solo administración y con el ciclo abierto: el registro diario va en Registrar (funciona sin señal).
  { id: "registrar", label: "Cosechar" },
  { id: "graficos", label: "Gráficos" },
  { id: "historial", label: "Historial" },
] as const;
type Tab = (typeof TABS)[number]["id"];

type Search = { error?: string; ok?: string; tab?: string; form?: string; editar?: string; ambito?: string };

export default async function CyclePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const { id } = await params;
  const { error, ok, tab: tabParam, form, editar, ambito } = await searchParams;
  const { supabase, user, membership: active, memberships, connectionId, connectionCode, activeConnection, connections, allConnections } = await requireCompany();
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const ambitoParam = scopeInfo.isConsolidated ? "todos" : undefined;
  const loaded = await loadCycleData(supabase, id, { connectionId: scopeInfo.filterConnId });
  if (!loaded) notFound();
  const { raw, data } = loaded;
  // Rol y rangos de la empresa dueña de este ciclo (puede no ser la activa del menú).
  const membership = memberships.find((m) => m.company_id === raw.cycle.company_id) ?? active;
  // Corrida iniciada y aún sin sembrar: paso 1, preparación (migración 0033).
  // Dónde está esta corrida en la estructura: Empresa › Camaronera › Piscina › Corrida › Etapa.
  const pondFarm = raw.cycle.ponds?.farms as { code: string; name: string } | null | undefined;
  const rutaBase = [
    { valor: membership.companies.name },
    { valor: camaroneraLabel(pondFarm), href: raw.cycle.ponds?.farm_id ? `/piscinas?cam=${raw.cycle.ponds.farm_id}` : undefined },
    { valor: raw.cycle.ponds?.name, href: raw.cycle.ponds?.farm_id ? `/piscinas?cam=${raw.cycle.ponds.farm_id}` : "/piscinas" },
    { valor: corridaLabel(raw.cycle.start_date ?? raw.cycle.stocking_date) },
  ];
  if (!raw.cycle.stocking_date) {
    return <PrepView id={id} cycle={raw.cycle} hectares={data.hectares} isAdmin={membership.role === "admin"} ok={ok} error={error}
      ruta={[...rutaBase, { valor: etapaActual({ sown: false }).label }]} />;
  }
  const k = computeCycleKpis(data, today());
  const isAdmin = membership.role === "admin";
  const open = raw.cycle.closed_at == null;
  const act = (kind: Parameters<typeof addRecord>[0]) => addRecord.bind(null, kind, id);
  const ranges = rangesOf(membership.companies);
  const alerts = raw.water[0] ? waterAlerts(raw.water[0], ranges) : [];
  // Lo que ayuda a validar un registro nuevo (fechas, población, crecimiento).
  // Último grameo (un muestreo solo de población no trae peso).
  const lastWeighed = raw.samplings.find((s: { avg_weight_g: unknown }) => s.avg_weight_g != null);
  const recordCtx: RecordContext = {
    stockingDate: raw.cycle.stocking_date,
    larvaeStocked: Number(raw.cycle.larvae_stocked),
    hectares: data.hectares,
    lastWeightG: lastWeighed ? Number(lastWeighed.avg_weight_g) : null,
    lastSamplingDate: lastWeighed?.date ?? null,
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
  const needCosts = isAdmin && tabParam === "historial" && editar?.startsWith("expenses.");
  // Código de la corrida en la estructura de costos (solo administración).
  const corridaCode = isAdmin ? ((await supabase.from("cost_centers").select("path").eq("cycle_id", id).maybeSingle()).data as { path: string } | null)?.path : null;
  // Transferencias de juveniles (migración 0034): de qué pre-criadero vino el costo de la etapa 20, o a qué piscinas fue.
  type TrLine = { id: string; origin_cycle_id: string; dest_cycle_id: string; juveniles: number; pounds: number | string | null; share_pct: number | string; cost: number | string;
    bio_transfers: { id: string; doc_number: number; date: string; status: string }; origin: { ponds: { name: string } | null } | null; dest: { ponds: { name: string } | null } | null };
  const trRes = await supabase.from("bio_transfer_lines")
    .select("id, origin_cycle_id, dest_cycle_id, juveniles, pounds, share_pct, cost, bio_transfers!inner(id, doc_number, date, status), origin:cycles!bio_transfer_lines_origin_cycle_id_fkey(ponds(name)), dest:cycles!bio_transfer_lines_dest_cycle_id_fkey(ponds(name))")
    .or(`origin_cycle_id.eq.${id},dest_cycle_id.eq.${id}`).eq("bio_transfers.status", "confirmada");
  const trLines = (trRes.error ? [] : (trRes.data ?? [])) as unknown as TrLine[];
  const received = trLines.some((l) => l.dest_cycle_id === id);
  const costOptions = needCosts ? await loadCostOptions(supabase, raw.cycle.company_id, today(), id) : undefined;
  // Costo de las cosechas y ajustes de la corrida (migración 0048; sin ella, nada).
  type Ajuste = { id: string; kind: "mortalidad" | "cierre"; doc_number: number | null; date: string; animals: number | null; population: number | null;
    pct: number | string | null; amount: number | string; reason: string | null; status: string; void_reason: string | null };
  const ajQ = supabase.from("corrida_ajustes").select("*").eq("cycle_id", id);
  const ajustes = isAdmin
    ? (((await (scopeInfo.filterConnId ? ajQ.eq("connection_id", scopeInfo.filterConnId) : ajQ).order("date")).data ?? []) as Ajuste[])
    : [];
  type CostedHarvest = { id: string; date: string; doc_number: number | null; doc_prefix?: string | null; harvest_type: string | null; presentation: string | null; pounds: number | string;
    cost: number | string | null; cost_pct: number | string | null; legacy?: boolean; emergency?: boolean; voided_at: string | null };
  const costed = isAdmin
    ? ((raw.harvests ?? []) as CostedHarvest[]).filter((h) => !h.voided_at && h.legacy === false).sort((a, b) => a.date.localeCompare(b.date))
    : [];
  // Ingreso de producción en el ERP de cada cosecha (migración 0049). Cada cosecha dice siempre si llegó y, si no, por qué.
  const allHarvestIds = isAdmin ? ((raw.all?.harvests ?? []) as { id: string }[]).map((h) => h.id) : [];
  const erpQ = supabase.from("erp_inventory_sync").select("harvest_id, status, message, erp_tran, erp_num_sec, erp_num_comp, erp_voided_at").in("harvest_id", allHarvestIds);
  const erpRes = allHarvestIds.length
    ? await (scopeInfo.filterConnId ? erpQ.eq("connection_id", scopeInfo.filterConnId) : erpQ)
    : null;
  const erpBy = new Map(((erpRes && !erpRes.error ? erpRes.data : []) as HarvestErpRow[]).map((r) => [r.harvest_id, r]));
  const erpSettings = isAdmin && costed.length ? await invSettings(supabase, raw.cycle.company_id, connectionId) : null;
  // Para el historial: cosechas en el ERP (no se corrigen, se anulan) y anuladas también allá (no se reactivan).
  const erpHarvests: Record<string, "en_erp" | "anulada_erp"> = {};
  for (const r of erpBy.values()) {
    if (r.erp_voided_at) erpHarvests[r.harvest_id] = "anulada_erp";
    else if (r.status === "enviado" || r.status === "existia") erpHarvests[r.harvest_id] = "en_erp";
  }
  const avisos = isAdmin && open && tabParam === "registrar"
    ? ((await supabase.rpc("cosecha_avisos", { cyid: id, d: today() })).data as { prorrateos_pendientes?: number; saldo_cif?: number } | null)
    : null;

  const tabs = TABS.filter((t) => t.id !== "registrar" || (open && isAdmin && !scopeInfo.isConsolidated));
  const tab: Tab = tabs.some((t) => t.id === tabParam) ? (tabParam as Tab) : "resumen";
  const href = (t: Tab) => {
    const qs = new URLSearchParams();
    if (t !== "resumen") qs.set("tab", t);
    if (ambitoParam) qs.set("ambito", ambitoParam);
    const s = qs.toString();
    return s ? `/ciclos/${id}?${s}` : `/ciclos/${id}`;
  };
  // El aviso de un formulario va junto a ese formulario; los demás, arriba.
  const formMsg = (name: string) => (form === name ? <Flash ok={ok} error={error} /> : null);
  const isOpen = (name: string, byDefault = false) => form === name || (!form && byDefault);

  // Paso del ciclo: engorde hasta la primera cosecha; con cosecha, toca cerrar.
  const step: Step = !open ? 5 : k.harvestedLb > 0 ? 4 : 3;
  const nextStep =
    step === 3 ? { text: "Cada día: alimento con un descargo de bodega y lectura de agua. Cada semana: un muestreo.", href: `/registrar?accion=agua&ciclo=${id}`, cta: "Registrar agua" }
    : step === 4 ? (isAdmin
        ? { text: "Cuando salga la última cosecha, cierra el ciclo.", href: `${href("registrar")}&form=cierre`, cta: "Cosecha y cierre" }
        : { text: "La administración registra las cosechas y cierra el ciclo." })
    : isAdmin ? { text: "Para empezar otro, inicia la próxima corrida de la piscina con su preparación.", href: `/corridas?nueva=1&piscina=${raw.cycle.pond_id}`, cta: "Iniciar corrida" }
    : { text: "Para empezar otro, la administración inicia la próxima corrida de la piscina." };

  const day = today();
  const lastWater = raw.water[0] ?? null;
  const weight = weightSeries(data.samplings);
  const feed14 = feedByDay(data.feedings, day, 14);
  const feed7 = feed14.slice(7).reduce((acc, d) => acc + d.y, 0);
  const feedPrev7 = feed14.slice(0, 7).reduce((acc, d) => acc + d.y, 0);
  const feedDelta = pctChange(feed7, feedPrev7);
  // Ejemplos del «+» con los números de esta piscina.
  const ej = ejemplosCiclo(data, k, { feed7, feedPrev7, lastWater, ranges });
  // Mismo semáforo que el Inicio; solo tiene sentido con el ciclo abierto.
  const status = open
    ? pondStatus({
        alerts,
        lastWaterAt: lastWater?.taken_at ?? null,
        lastSamplingDate: lastWeighed?.date ?? null,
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
      <Ruta niveles={[...rutaBase, { valor: etapaActual({ sown: true, harvested: k.harvestedLb > 0, closed: !open }).label }]} />
      <header className="page-head">
        <div>
          <h1 className="title-with-status">
            Piscina {raw.cycle.ponds.name}
            {scopeInfo.isConsolidated
              ? <ConnectionBadge code={allCodes.join(" + ")} tone="all" size="md" />
              : connectionCode
                ? <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />
                : null}
            <span className={`status ${status ? status.light : "neutral"}`}>{status ? status.label : "Cerrado"}</span>
          </h1>
          <p className="page-sub">
            {scopeInfo.label} ·{" "}
            {raw.cycle.origin_stocking_date
              ? <>Sembrada el {fmtDate(raw.cycle.origin_stocking_date)} en pre-cría · en esta piscina desde el {fmtDate(raw.cycle.stocking_date)}</>
              : <>Sembrada el {fmtDate(raw.cycle.stocking_date)}</>}
            {!open && <> · cerrada el {fmtDate(raw.cycle.closed_at)}</>} · {k.daysOfCulture} días · {fmt(data.hectares, 2)} ha
          </p>
        </div>
        <div className="page-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
          <ScopeToggle
            basePath={`/ciclos/${id}`}
            params={{ tab: tab !== "resumen" ? tab : undefined }}
            scope={scopeInfo.scope}
            activeCode={connectionCode ?? "ERP"}
            allCodes={allCodes}
          />
          <a href={`/ciclos/${id}/excel${ambitoParam ? "?ambito=todos" : ""}`} className="btn btn-ghost btn-sm">Excel</a>
          <Link href={`/ciclos/${id}/reporte${ambitoParam ? "?ambito=todos" : ""}`} className="btn btn-ghost btn-sm">Reporte</Link>
          {open && !scopeInfo.isConsolidated && <Link href={`/registrar?accion=agua&ciclo=${id}`} prefetch={false} className="btn btn-sm"><IconField size={18} /><span>Registrar</span></Link>}
        </div>
      </header>
      {scopeInfo.isConsolidated && (
        <div className="scope-banner" role="status">
          <span><b>Vista consolidada ({allCodes.join(" + ")}) · Solo lectura:</b> suma costos, alimento y cosechas de ambas conexiones en esta corrida.</span>
        </div>
      )}

      <CycleSteps current={step} next={nextStep} />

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
              <p className="tile-label">Biomasa<IndicatorInfo k="biomasa" scope="t" ejemplo={ej.biomasa} /></p>
              <p className="tile-value">{fmt(k.biomassLb)}<span className="unit">lb</span></p>
              <p className="tile-foot">{k.populationSource === "siembra" ? "Con lo sembrado: falta un conteo de población" : `Supervivencia ${survivalText}`}</p>
            </article>
            <article className="tile">
              <div className="tile-row">
                <div>
                  <p className="tile-label">Peso promedio<IndicatorInfo k="peso" scope="t" ejemplo={ej.peso} /></p>
                  <p className="tile-value">{fmt(k.avgWeightG, 1)}<span className="unit">g</span></p>
                </div>
                <Sparkline values={weight.map((p) => p.y)} width={72} height={32} className="spark-lg hide-sm" />
              </div>
              <p className="tile-foot">{k.weeklyGrowthG == null ? "Falta un segundo muestreo" : `${fmt(k.weeklyGrowthG, 2)} g por semana`}</p>
            </article>
            <article className="tile">
              <p className="tile-label">FCR<IndicatorInfo k="fcr" scope="t" ejemplo={ej.fcr} /></p>
              <p className="tile-value">{fmt(k.fcr, 2)}</p>
              <p className="tile-foot">{k.populationSource === "siembra" && k.fcr != null ? "Estimado con lo sembrado (mínimo posible)" : "Conversión: kg de alimento por kg ganado"}</p>
            </article>
            <article className="tile">
              <p className="tile-label">Alimento total<IndicatorInfo k="alimento" scope="t" ejemplo={ej.alimento} /></p>
              <p className="tile-value">{fmt(k.feedKg)}<span className="unit">kg</span></p>
              <p className="tile-foot">{fmt(feed7)} kg en los últimos 7 días</p>
            </article>
          </section>

          <div className="split">
            <section className="panel" aria-labelledby="produccion">
              <header className="panel-head"><h2 id="produccion">Producción</h2></header>
              <div className="panel-body">
                <dl className="metric-grid">
                  <Metric ej={ej} info="supervivencia" label="Supervivencia" value={survivalText} sub={k.populationSource === "conteo" ? "último conteo con atarraya" : k.populationSource === "cosecha" ? "animales cosechados" : "registra un muestreo de población"} />
                  <Metric ej={ej} info="poblacion" label={k.populationSource === "cosecha" ? "Animales cosechados" : "Población"} value={fmt(k.population)} sub={k.populationSource === "siembra" ? "sembrados, sin conteo" : undefined} />
                  <Metric ej={ej} info="densidad" label="Densidad de siembra" value={k.densityPerM2 == null ? "—" : `${fmt(k.densityPerM2, 1)} /m²`} />
                  <Metric ej={ej} info="crecimiento" label="Crecimiento" value={k.weeklyGrowthG == null ? "—" : `${fmt(k.weeklyGrowthG, 2)} g/sem`} />
                  <Metric ej={ej} info="alimento" label="Alimento total" value={`${fmt(k.feedKg)} kg`} />
                  <Metric ej={ej} info="alimento7" label="Alimento 7 días" value={`${fmt(feed7)} kg`} />
                  <Metric ej={ej} info="cosechado" label="Cosechado" value={`${fmt(k.harvestedLb)} lb`} />
                  <Metric ej={ej} info="rendimiento" label="Rendimiento" value={k.yieldLbHa == null ? "—" : `${fmt(k.yieldLbHa)} lb/ha`} sub={open ? "en pie + cosechado" : undefined} />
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
                      <Metric ej={ej} info="oxigeno" label="Oxígeno" value={lastWater.oxygen_mg_l != null ? `${fmt(lastWater.oxygen_mg_l, 1)} mg/L` : "—"} bad={oxygenBad} sub={`mín. ${ranges.oxygenMin}`} />
                      <Metric ej={ej} info="ph" label="pH" value={fmt(lastWater.ph, 1)} bad={phBad} sub={`${ranges.phMin} a ${ranges.phMax}`} />
                      <Metric ej={ej} info="temperatura" label="Temperatura" value={lastWater.temp_c != null ? `${fmt(lastWater.temp_c, 1)} °C` : "—"} bad={tempBad} sub={`${ranges.tempMin} a ${ranges.tempMax} °C`} />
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

          {trLines.length > 0 && (
          <section className="panel" aria-labelledby="juveniles">
            <header className="panel-head"><h2 id="juveniles">{received ? "Origen de los juveniles" : "Transferido a"}</h2></header>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{received ? "Pre-criadero" : "Piscina"}</th><th scope="col">Transferencia</th>
                    <th scope="col" className="num">Juveniles</th><th scope="col" className="num hide-sm">Libras</th><th scope="col" className="num hide-sm">% de la salida</th>
                    {isAdmin && <th scope="col" className="num">USD</th>}
                  </tr>
                </thead>
                <tbody>
                  {trLines.map((l) => {
                    const other = received ? l.origin_cycle_id : l.dest_cycle_id;
                    const name = (received ? l.origin : l.dest)?.ponds?.name ?? "—";
                    return (
                      <tr key={l.id}>
                        <th scope="row"><Link href={`/ciclos/${other}`} className="row-link">{name}</Link></th>
                        <td>{isAdmin ? <Link href={`/transferencias?ver=${l.bio_transfers.id}`}>{transferLabel(l.bio_transfers.doc_number)}</Link> : transferLabel(l.bio_transfers.doc_number)}<span className="cell-sub">{fmtDate(l.bio_transfers.date)}</span></td>
                        <td className="num">{fmt(Number(l.juveniles))}</td>
                        <td className="num hide-sm">{l.pounds == null ? "—" : fmt(Number(l.pounds), 2)}</td>
                        <td className="num hide-sm">{fmt(Number(l.share_pct), 2)}</td>
                        {isAdmin && <td className="num">{fmt(Number(l.cost), 2)}</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {isAdmin && <p className="panel-foot">{received
              ? <>Costo heredado de pre-cría en la etapa 20 Siembra / recepción: USD {fmt(trLines.reduce((a, l) => a + Number(l.cost), 0), 2)}.</>
              : open
                ? <>USD {fmt(trLines.reduce((a, l) => a + Number(l.cost), 0), 2)} ya pasaron a las piscinas por la etapa 40 Transferencia; el resto sigue en el pre-criadero.</>
                : <>El costo del lote (USD {fmt(trLines.reduce((a, l) => a + Number(l.cost), 0), 2)}) pasó a las piscinas por la etapa 40 Transferencia; el pre-criadero queda en 0.</>}</p>}
          </section>
          )}

          {isAdmin && (
          <section className="panel" aria-labelledby="dinero">
            <header className="panel-head"><h2 id="dinero">Dinero</h2><span className="panel-meta">Se calcula solo con siembra, bodega y cosechas</span></header>
            <div className="panel-body">
              <dl className="metric-grid metric-grid-4">
                <Metric ej={ej} info="costoTotal" label="Costo total" value={`USD ${fmt(k.totalCost)}`} />
                <Metric ej={ej} info="costoLb" label="Costo por libra" value={`USD ${fmt(k.costPerLb, 2)}`} />
                <Metric ej={ej} info="costoHaDia" label="Costo por ha y día" value={`USD ${fmt(k.costPerHaDay, 2)}`} />
                <Metric ej={ej} info="ventas" label="Ventas" value={`USD ${fmt(k.revenue)}`} />
                <Metric ej={ej} info="margen" label="Margen" value={`USD ${fmt(k.margin)}`} bad={k.revenue > 0 && k.margin < 0} />
              </dl>
            </div>
            {(data.indirectCost ?? 0) !== 0 && <p className="panel-foot">Incluye USD {fmt(data.indirectCost, 2)} prorrateados de descargos sin centro de costo.</p>}
            {corridaCode && <p className="panel-foot">Código de la corrida <b>{corridaCode}</b>: sus costos van a las etapas {corridaCode}.10 a .90.</p>}
            <p className="panel-foot">Ver todos los registros en <Link href={href("historial")} replace scroll={false}>Historial</Link> o descargar el <a href={`/ciclos/${id}/excel`}>Excel del ciclo</a>.</p>
          </section>
          )}

          {isAdmin && (costed.length > 0 || ajustes.some((a) => a.status === "activo")) && (
          <section className="panel" aria-labelledby="costo-cosechas">
            <header className="panel-head"><h2 id="costo-cosechas">Costo de las cosechas</h2><span className="panel-meta">Sale de 1.2.03.01.001 por etapa</span></header>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th scope="col">Documento</th><th scope="col">Qué</th><th scope="col" className="num hide-sm">Libras</th><th scope="col" className="num">USD</th><th scope="col" className="num hide-sm">USD por lb</th><th scope="col"><span className="sr-only">Acciones</span></th></tr>
                </thead>
                <tbody>
                  {costed.map((h) => (
                    <tr key={h.id}>
                      <td>{h.doc_number ? `COS-${String(h.doc_number).padStart(6, "0")}` : "COS"}<span className="cell-sub">{fmtDate(h.date)}</span>
                        {(() => {
                          const e = harvestErpState(erpBy.get(h.id), h, erpSettings);
                          return (
                            <span className="cell-sub">
                              <span className={`status ${e.cls}`}>{e.text}</span>
                              {e.detail && <span className="cell-sub">{e.detail}</span>}
                              <span className="cell-sub"><Link href="/bodega/erp">Ver en Bodega › En el ERP</Link></span>
                            </span>
                          );
                        })()}</td>
                      <td>{h.harvest_type === "raleo" ? `Raleo · ${fmt(Number(h.cost_pct ?? 0) * 100, 2)} % de la biomasa` : "Cosecha final · todo el saldo"}
                        <span className="cell-sub">{h.presentation === "cola" ? "Cola" : "Entero"}{h.emergency ? " · emergencia" : ""}</span></td>
                      <td className="num hide-sm">{fmt(Number(h.pounds))}</td>
                      <td className="num">{h.cost == null ? "—" : fmt(Number(h.cost), 2)}</td>
                      <td className="num hide-sm">{h.cost == null || !Number(h.pounds) ? "—" : fmt(Number(h.cost) / Number(h.pounds), 3)}</td>
                      <td className="row-actions">
                        {(() => {
                          const e = harvestErpState(erpBy.get(h.id), h, erpSettings);
                          return (
                            <>
                              {e.canSend && (
                                <form action={sendHarvestErpAction.bind(null, id)}>
                                  <input type="hidden" name="id" value={h.id} />
                                  <SubmitButton className="btn btn-sm" pending="Enviando…" confirm="¿Grabar esta cosecha en el ERP como ingreso de producción?">Enviar al ERP</SubmitButton>
                                </form>
                              )}
                              {e.canCheck && (
                                <form action={checkHarvestErpAction.bind(null, id)}>
                                  <input type="hidden" name="id" value={h.id} />
                                  <SubmitButton className="btn btn-ghost btn-sm" pending="Consultando…">Estado en el ERP</SubmitButton>
                                </form>
                              )}
                            </>
                          );
                        })()}
                        <Link href={`/ciclos/${id}?tab=historial&editar=harvests.${h.id}`} scroll={false} className="btn btn-ghost btn-sm">Anular</Link></td>
                    </tr>
                  ))}
                  {ajustes.filter((a) => a.status === "activo").map((a) => (
                    <tr key={a.id}>
                      <td>{a.kind === "mortalidad" ? "MOR" : "CIE"}-{String(a.doc_number ?? 0).padStart(6, "0")}<span className="cell-sub">{fmtDate(a.date)}</span></td>
                      <td>{a.kind === "mortalidad" ? `Mortalidad anormal · ${fmt(Number(a.pct ?? 0) * 100, 2)} % de la población` : "Ajuste de cierre · costo llegado después"}
                        {a.reason && <span className="cell-sub">{a.reason}</span>}</td>
                      <td className="num hide-sm">—</td>
                      <td className="num">{fmt(Number(a.amount), 2)}</td>
                      <td className="num hide-sm">—</td>
                      <td></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details className="panel-foot">
              <summary>+ Cómo se calcula</summary>
              <p className="muted small">El raleo se lleva el saldo de cada etapa (.10 Preparación, .20 Siembra, .30 Engorde) por el % de la biomasa que sale
                (libras ÷ población × peso) y todo lo cargado a .40 Cosecha hasta ese día. La cosecha final se lleva todo lo que queda, así la mortalidad
                normal la absorbe el camarón cosechado. La mortalidad anormal (NIC 2) va a gasto en 5.1.03.01.001 con el centro .90. Lo que llegue después
                de la final se ajusta al cerrar la corrida, con el centro .50. Cada documento tiene su diario en Diarios contables.</p>
              <p className="muted small">Cada cosecha entra al ERP como ingreso de producción (005) a la bodega de productos terminados, con sus libras y
                este costo. Ya en el ERP, su costo queda fijo y la cosecha no se cambia; para anularla, la app la anula primero allá.</p>
            </details>
          </section>
          )}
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
          {isAdmin && (
            <section className="panel" aria-labelledby="admin-reg">
              <header className="panel-head"><h2 id="admin-reg">Cosecha y cierre</h2><span className="panel-meta">Solo administradores</span></header>
              <div className="panel-body">
                <details open={isOpen("harvests", true)}>
                  <summary>Cosecha</summary>
                  {formMsg("harvests")}
                  {avisos && ((avisos.prorrateos_pendientes ?? 0) > 0 || (avisos.saldo_cif ?? 0) !== 0) && (
                    <p className="small-note"><b>Antes de la cosecha final</b> revisa los prorrateos de la camaronera:
                      {(avisos.prorrateos_pendientes ?? 0) > 0 && <> {avisos.prorrateos_pendientes} líneas de descargo esperan prorrateo.</>}
                      {(avisos.saldo_cif ?? 0) !== 0 && <> Hay USD {fmt(avisos.saldo_cif ?? 0, 2)} en indirectos 901–905.</>}
                      {" "}<Link href="/costos/prorrateo">Ir a Prorrateo</Link>. Si ya está bien así, registra la cosecha igual.</p>
                  )}
                  <RecordForm kind="harvests" ctx={recordCtx} action={act("harvests")} />
                </details>
                <details open={isOpen("mortalidad")}>
                  <summary>Mortalidad anormal</summary>
                  {formMsg("mortalidad")}
                  <p className="muted small-note">Solo para pérdidas fuera de lo normal (enfermedad, fuga, cosecha de emergencia). La parte del costo de esos
                    animales sale de la corrida a gasto (5.1.03.01.001). La mortalidad normal no se registra aquí: la absorbe la cosecha.</p>
                  <form action={registerMortality.bind(null, id)} className="inline">
                    <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
                    <label>Animales perdidos<input name="animals" inputMode="numeric" pattern="[0-9.]+" required placeholder="Ej. 50000" /></label>
                    <label>Motivo<input name="reason" required placeholder="Ej. mancha blanca" /></label>
                    <SubmitButton pending="Guardando…" confirm="¿Registrar la mortalidad anormal? Genera su diario contable.">Registrar</SubmitButton>
                  </form>
                  {ajustes.filter((a) => a.kind === "mortalidad").map((a) => (
                    <form key={a.id} action={voidAdjustment.bind(null, id)} className="inline">
                      <input type="hidden" name="id" value={a.id} />
                      <span>MOR-{String(a.doc_number ?? 0).padStart(6, "0")} · {fmtDate(a.date)} · {fmt(Number(a.animals ?? 0))} animales · USD {fmt(Number(a.amount), 2)}
                        {a.status === "anulado" ? ` · anulada (${a.void_reason ?? ""})` : ""}</span>
                      {a.status === "activo" && <>
                        <label>Motivo de anulación<input name="void_reason" required /></label>
                        <SubmitButton pending="Anulando…" confirm="¿Anular esta mortalidad? Su diario queda anulado.">Anular</SubmitButton>
                      </>}
                    </form>
                  ))}
                </details>
                <details open={isOpen("cierre")}>
                  <summary>Cerrar ciclo</summary>
                  {formMsg("cierre")}
                  <form action={closeCycle.bind(null, id)} className="inline">
                    <label>Fecha de cierre<input name="closed_at" type="date" defaultValue={today()} required /></label>
                    <SubmitButton pending="Cerrando…" confirm={`¿Cerrar el ciclo de ${raw.cycle.ponds.name}? Ya no se podrán agregar registros.`}>Cerrar ciclo</SubmitButton>
                  </form>
                </details>
                <details open={isOpen("siembra")}>
                  <summary>Corregir siembra</summary>
                  {formMsg("siembra")}
                  <form action={updateStocking.bind(null, id)} className="inline">
                    <label>Fecha de siembra<input name="stocking_date" type="date" defaultValue={raw.cycle.stocking_date} required /></label>
                    <label>Larvas sembradas<input name="larvae_stocked" type="number" inputMode="numeric" min="1" defaultValue={String(raw.cycle.larvae_stocked)} required /></label>
                    <label>Peso de siembra (g)<input name="stocking_weight_g" type="number" inputMode="decimal" step="0.001" min="0" defaultValue={String(raw.cycle.stocking_weight_g ?? 0)} /></label>
                    <label>Laboratorio<input name="hatchery" defaultValue={raw.cycle.hatchery ?? ""} /></label>
                    <SubmitButton pending="Guardando…">Guardar cambios</SubmitButton>
                  </form>
                  <p className="muted small-note">El costo de la larva sale de la siembra con larva del ERP y no se cambia a mano.</p>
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
            erpHarvests={erpHarvests}
          />
          <p className="muted small">El <a href={`/ciclos/${id}/excel`}>Excel del ciclo</a> trae todos los registros, con su número y estado.</p>
        </>
      )}
    </>
  );
}

/** Corrida en preparación: todavía no hay siembra ni registro diario. */
async function PrepView({ id, cycle, hectares, isAdmin, ok, error, ruta }: {
  id: string; cycle: { pond_id: string; start_date: string; closed_at: string | null; ponds: { name: string } }; hectares: number; isAdmin: boolean; ok?: string; error?: string;
  ruta: { valor: string | null | undefined; href?: string }[];
}) {
  const { supabase } = await requireCompany();
  const { data: center } = isAdmin ? await supabase.from("cost_centers").select("path, name").eq("cycle_id", id).maybeSingle() : { data: null };
  const days = Math.max(0, daysBetween(cycle.start_date, today()));
  const next = isAdmin
    ? { text: "Carga los insumos de la preparación con un descargo de bodega. Cuando la piscina esté lista, registra la siembra.", href: `/piscinas/siembra?piscina=${cycle.pond_id}`, cta: "Sembrar" }
    : { text: "Los insumos de la preparación se cargan con un descargo de bodega. La administración registra la siembra." };
  return (
    <>
      <Ruta niveles={ruta} />
      <header className="page-head">
        <div>
          <h1 className="title-with-status">Piscina {cycle.ponds.name}<span className="status neutral">Preparación</span></h1>
          <p className="page-sub">Corrida iniciada el {fmtDate(cycle.start_date)} · {days} días · {fmt(hectares, 2)} ha</p>
        </div>
        <div className="page-actions">
          <Link href="/bodega/descargo/nuevo" className="btn btn-ghost btn-sm">Descargo de bodega</Link>
        </div>
      </header>
      <Flash ok={ok} error={error} />
      <CycleSteps current={1} next={next} />
      {isAdmin && (
        <section className="panel">
          <header className="panel-head"><h2>Detalles para administración</h2></header>
          {center && <p>Código de la corrida <b>{center.path}</b> · {center.name}. Sus etapas son {center.path}.10 Preparación a {center.path}.90 Ajustes autorizados.</p>}
          <p className="muted small-note">La fecha de inicio no se puede cambiar. Si la corrida se inició por error y no tiene costos ni registros, puedes anularla: se borran la corrida y sus códigos de centro de costo.</p>
          <form action={voidCycle.bind(null, id)}>
            <SubmitButton className="btn btn-ghost btn-sm" pending="Anulando…" confirm="¿Anular esta corrida? Se borran la corrida y sus códigos de centro de costo.">Anular corrida</SubmitButton>
          </form>
        </section>
      )}
    </>
  );
}
