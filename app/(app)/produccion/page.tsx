import type { Metadata } from "next";
import Link from "next/link";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { FarmPondSelects, FilterForm } from "@/components/FilterForm";
import { IndicatorInfo } from "@/components/IndicatorInfo";
import { Metric } from "@/components/Metric";
import { ScopeToggle } from "@/components/ScopeToggle";
import { fmt, requireCompany } from "@/lib/data";
import { formatHarvestRef, resolveReportScope } from "@/lib/doc-ref";
import { fmtDate } from "@/lib/format";
import type { IndicadorKey } from "@/lib/indicadores";
import { GRAMS_PER_LB } from "@/lib/kpis";
import { loadProduccion, prodQuery, type ProdSearch } from "@/lib/produccion-data";
import type { ProdTotales } from "@/lib/produccion";

export const metadata: Metadata = { title: "Producción" };
export const dynamic = "force-dynamic";

const ESTADOS = [
  { id: "", label: "Todas" },
  { id: "curso", label: "En curso" },
  { id: "cerradas", label: "Cerradas en el período" },
] as const;

const lb = (n: number | null | undefined) => (n == null ? "—" : `${fmt(n)} lb`);
const g = (n: number | null | undefined, d = 1) => (n == null ? "—" : `${fmt(n, d)} g`);
const pctTxt = (n: number | null | undefined) => (n == null ? "—" : `${fmt(n, 1)} %`);
const usd = (n: number | null | undefined, d = 2) => (n == null ? "—" : `USD ${fmt(n, d)}`);
const talla = (w: number | null | undefined) => (w ? fmt(GRAMS_PER_LB / w, 0) : "—");

/** Encabezado de columna con el «+» del indicador. */
function Th({ children, k, num = true, cls = "" }: { children: React.ReactNode; k?: IndicadorKey; num?: boolean; cls?: string }) {
  return <th scope="col" className={[num ? "num" : "", cls].filter(Boolean).join(" ") || undefined}>{children}{k && <IndicatorInfo k={k} scope="prod" />}</th>;
}

/**
 * Producción: lo cosechado por camaronera y piscina, y los índices de control de cada corrida
 * (supervivencia, FCR, peso, crecimiento, lb/ha, lb/ha/día, días de cultivo y, para la administración, costo por libra).
 */
export default async function ProduccionPage({ searchParams }: { searchParams: Promise<ProdSearch> }) {
  const sp = await searchParams;
  const { supabase, membership, connectionId, connectionCode, activeConnection, connections, allConnections } = await requireCompany();
  const isAdmin = membership.role === "admin";
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(sp.ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const ambitoParam = scopeInfo.isConsolidated ? "todos" : undefined;
  const connCodeById = new Map(allConnections.map((c) => [c.id, c.code ?? c.name]));
  const p = await loadProduccion(supabase, membership.company_id, sp, scopeInfo.filterConnId);
  const r = p.resumen;
  const showFarmCol = p.manyFarms && !p.farmId;

  const idxCells = (t: ProdTotales) => (
    <>
      <td className="num hide-sm">{t.days == null ? "—" : fmt(t.days)}</td>
      <td className="num">{pctTxt(t.survivalPct)}</td>
      <td className="num">{fmt(t.avgWeightG, 1)}</td>
      <td className="num hide-sm">{fmt(t.weeklyGrowthG, 2)}</td>
      <td className="num">{fmt(t.fcr, 2)}</td>
      <td className="num">{fmt(t.harvestedLb)}</td>
      <td className="num">{fmt(t.lbHa)}</td>
      <td className="num hide-sm">{fmt(t.lbHaDia, 1)}</td>
      {isAdmin && <td className="num hide-sm">{fmt(t.costPerLb, 3)}</td>}
    </>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Producción{" "}
            {scopeInfo.isConsolidated
              ? <ConnectionBadge code={allCodes.join(" + ")} tone="all" size="md" />
              : connectionCode
                ? <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />
                : null}
          </h1>
          <p className="page-sub">{scopeInfo.label} · Del {fmtDate(p.desde)} al {fmtDate(p.hasta)} · {p.corridas.length} {p.corridas.length === 1 ? "corrida" : "corridas"} · {fmt(r.total)} lb cosechadas</p>
        </div>
        <div className="page-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
          <ScopeToggle
            basePath="/produccion"
            params={{ camaronera: sp.camaronera, piscina: sp.piscina, estado: sp.estado, desde: sp.desde, hasta: sp.hasta }}
            scope={scopeInfo.scope}
            activeCode={connectionCode ?? "ERP"}
            allCodes={allCodes}
          />
          <a href={`/produccion/excel?${prodQuery(p, ambitoParam)}`} className="btn btn-ghost btn-sm">Descargar Excel</a>
        </div>
      </div>

      {scopeInfo.isConsolidated && (
        <div className="scope-banner" role="status">
          <span><b>Vista consolidada ({allCodes.join(" + ")}) · Solo lectura:</b> suma libras, alimento y costos de todas las conexiones.</span>
        </div>
      )}

      <FilterForm key={[p.farmId, p.pondId, p.estado, p.desde, p.hasta, ambitoParam ?? ""].join("|")} label="Filtrar la producción">
        {ambitoParam && <input type="hidden" name="ambito" value={ambitoParam} />}
        <FarmPondSelects farms={p.farms} ponds={p.ponds} farmId={p.farmId} pondId={p.pondId} />
        <label>Corridas
          <select name="estado" defaultValue={p.estado}>
            {ESTADOS.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </label>
        <label>Desde<input type="date" name="desde" defaultValue={p.desde} max={p.today} /></label>
        <label>Hasta<input type="date" name="hasta" defaultValue={p.hasta} max={p.today} /></label>
        {p.filtered && <div className="form-end"><Link href={ambitoParam ? "/produccion?ambito=todos" : "/produccion"} scroll={false} className="btn btn-ghost">Quitar filtros</Link></div>}
      </FilterForm>

      <section className="panel" aria-labelledby="cosechado">
        <header className="panel-head"><h2 id="cosechado">Lo cosechado</h2><span className="panel-meta">{r.cosechas} {r.cosechas === 1 ? "cosecha" : "cosechas"} en el período</span></header>
        <div className="panel-body">
          <dl className="metric-grid metric-grid-4">
            <Metric info="producido" label="Libras cosechadas" value={lb(r.total)} />
            <Metric label="Entero" value={lb(r.entero)} sub={r.total > 0 ? `${fmt((r.entero / r.total) * 100, 1)} %` : undefined} />
            <Metric label="Cola" value={lb(r.cola)} sub={r.total > 0 ? `${fmt((r.cola / r.total) * 100, 1)} %` : undefined} />
            <Metric info="pesoCosecha" label="Peso promedio" value={g(r.avgWeightG)} sub={r.talla ? `Talla ${fmt(r.talla, 0)} por lb` : undefined} />
            <Metric label="Raleos" value={lb(r.raleo)} sub={`${r.raleos} ${r.raleos === 1 ? "raleo" : "raleos"}`} />
            <Metric label="Cosechas finales" value={lb(r.final)} sub={`${r.finales} ${r.finales === 1 ? "final" : "finales"}`} />
            <Metric label="En pie hoy" value={lb(p.enCurso.producedLb - p.enCurso.harvestedLb)} sub={`${p.enCurso.corridas} en curso · ${fmt(p.enCurso.hectares, 1)} ha`} />
            {isAdmin && <Metric info="costoLbCosecha" label="Costo por libra cosechada" value={usd(r.costPerLb, 3)} sub={r.valuedLb > 0 ? `USD ${fmt(r.cost)} en ${fmt(r.valuedLb)} lb` : "Sin cosechas valoradas"} />}
          </dl>
        </div>
      </section>

      <section className="panel" aria-labelledby="indices">
        <header className="panel-head"><h2 id="indices">Índices de las corridas cerradas</h2><span className="panel-meta">{p.cerradas.corridas} cerradas en el período</span></header>
        {p.cerradas.corridas === 0 ? (
          <p className="panel-body muted">Ninguna corrida se cerró en el período. Amplía las fechas o mira las corridas en curso abajo.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <Th num={false}>Camaronera</Th>
                  <Th>Corridas</Th>
                  <Th k="diasCultivo" cls="hide-sm">Días</Th>
                  <Th k="supervivencia">Superv.</Th>
                  <Th k="pesoCosecha">Peso g</Th>
                  <Th k="crecimientoCorrida" cls="hide-sm">g/sem</Th>
                  <Th k="fcr">FCR</Th>
                  <Th k="cosechado">Lb</Th>
                  <Th k="rendimiento">Lb/ha</Th>
                  <Th k="lbHaDia" cls="hide-sm">Lb/ha/día</Th>
                  {isAdmin && <Th k="costoLb" cls="hide-sm">USD/lb</Th>}
                </tr>
              </thead>
              <tbody>
                {p.grupos.filter((gr) => gr.cerradas.corridas > 0).map((gr) => (
                  <tr key={gr.id}>
                    <th scope="row">{gr.label}<span className="cell-sub">{fmt(gr.cerradas.hectares, 1)} ha cosechadas</span></th>
                    <td className="num">{gr.cerradas.corridas}</td>
                    {idxCells(gr.cerradas)}
                  </tr>
                ))}
              </tbody>
              {p.grupos.filter((gr) => gr.cerradas.corridas > 0).length > 1 && (
                <tfoot>
                  <tr>
                    <th scope="row">Total</th>
                    <td className="num">{p.cerradas.corridas}</td>
                    {idxCells(p.cerradas)}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        <p className="panel-foot explica">Supervivencia, FCR, peso y lb/ha se ponderan por corrida (no es un promedio de promedios). Toca el «+» de cada columna para ver cómo se calcula.</p>
      </section>

      <section className="panel" aria-labelledby="corridas">
        <header className="panel-head"><h2 id="corridas">Corridas por piscina</h2><span className="panel-meta">{p.enCurso.corridas} en curso · {p.cerradas.corridas} cerradas</span></header>
        {p.corridas.length === 0 ? (
          <p className="panel-body muted">No hay corridas sembradas con estos filtros.</p>
        ) : (
          <div className="table-wrap">
            <table className="ponds">
              <thead>
                <tr>
                  <Th num={false}>Piscina</Th>
                  <Th num={false} cls="hide-sm">Estado</Th>
                  <Th k="diasCultivo">Días</Th>
                  <Th k="densidad" cls="hide-sm">Larvas/m²</Th>
                  <Th k="supervivencia">Superv.</Th>
                  <Th k="peso">Peso g</Th>
                  <Th k="crecimientoCorrida" cls="hide-sm">g/sem</Th>
                  <Th k="fcr">FCR</Th>
                  <Th k="cosechado">Cosechado lb</Th>
                  <Th k="biomasa" cls="hide-sm">En pie lb</Th>
                  <Th k="rendimiento" cls="hide-sm">Lb/ha</Th>
                  <Th k="lbHaDia" cls="hide-sm">Lb/ha/día</Th>
                  {isAdmin && <Th k="costoLb" cls="hide-sm">USD/lb</Th>}
                </tr>
              </thead>
              {p.grupos.map((gr) => (
                <tbody key={gr.id}>
                  {p.manyFarms && (
                    <tr className="group-row">
                      <th scope="rowgroup" colSpan={isAdmin ? 13 : 12}>{gr.label}<span className="group-sum">{gr.corridas.length} {gr.corridas.length === 1 ? "corrida" : "corridas"} · {fmt(gr.corridas.reduce((a, c) => a + c.harvestedLb, 0))} lb cosechadas</span></th>
                    </tr>
                  )}
                  {gr.corridas.map((c) => (
                    <tr key={c.id}>
                      <th scope="row">
                        <Link href={`/ciclos/${c.id}`} className="row-link">{c.pond}</Link>
                        <span className="cell-sub">{c.label} · {fmt(c.hectares, 2)} ha</span>
                      </th>
                      <td className="hide-sm">{c.closedAt
                        ? <span className="status neutral">Cerrada {fmtDate(c.closedAt)}</span>
                        : <span className="status verde">En curso</span>}</td>
                      <td className="num">{c.days}</td>
                      <td className="num hide-sm">{fmt(c.densityPerM2, 1)}</td>
                      <td className="num">{c.survivalPct == null ? <span className="muted">sin conteo</span> : `${fmt(c.survivalPct, 1)} %`}</td>
                      <td className="num">{fmt(c.avgWeightG, 1)}</td>
                      <td className="num hide-sm">{fmt(c.weeklyGrowthG, 2)}</td>
                      <td className="num">{fmt(c.fcr, 2)}</td>
                      <td className="num">{fmt(c.harvestedLb)}
                        {c.lbCola > 0 && <span className="cell-sub">{fmt(c.lbEntero)} ent. · {fmt(c.lbCola)} cola</span>}
                        {c.raleos > 0 && <span className="cell-sub">{c.raleos} {c.raleos === 1 ? "raleo" : "raleos"}{c.finales ? " + final" : ""}</span>}
                      </td>
                      <td className="num hide-sm">{c.closedAt ? "—" : fmt(c.biomassLb)}</td>
                      <td className="num hide-sm">{fmt(c.lbHa)}</td>
                      <td className="num hide-sm">{fmt(c.lbHaDia, 1)}</td>
                      {isAdmin && <td className="num hide-sm">{fmt(c.costPerLb, 3)}</td>}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
        <p className="panel-foot">Toca una piscina para abrir su corrida.<span className="explica"> Corridas en curso: peso y crecimiento del último muestreo, y lb/ha con lo que hay en pie más lo cosechado. Cerradas: lo cosechado. Los pre-criaderos no aparecen: su producción pasa a las piscinas por transferencia.</span></p>
      </section>

      <section className="panel" aria-labelledby="cosechas">
        <header className="panel-head"><h2 id="cosechas">Cosechas del período</h2><span className="panel-meta">{r.cosechas} · {fmt(r.total)} lb</span></header>
        {p.cosechas.length === 0 ? (
          <p className="panel-body muted">No hay cosechas con estos filtros.</p>
        ) : (
          <div className="table-wrap">
            <table className="data records">
              <thead>
                <tr>
                  <th scope="col">Nº</th>
                  <th scope="col">Fecha</th>
                  <th scope="col">Piscina</th>
                  <th scope="col">Tipo</th>
                  <th scope="col" className="num">Libras</th>
                  <th scope="col" className="num hide-sm">Peso g</th>
                  <th scope="col" className="num hide-sm">Talla</th>
                  {isAdmin && <th scope="col" className="num hide-sm">USD/lb</th>}
                </tr>
              </thead>
              <tbody>
                {p.cosechas.map((h) => (
                  <tr key={h.id}>
                    <td className="doc-num">
                      <Link href={`/ciclos/${h.cycleId}?tab=historial&editar=harvests.${h.id}`}>{h.doc ? formatHarvestRef(h.doc, h.docPrefix) : "Ver"}</Link>
                      {scopeInfo.isConsolidated && h.connectionId && (
                        <> <ConnectionBadge code={connCodeById.get(h.connectionId)} connections={allConnections} connectionId={h.connectionId} /></>
                      )}
                    </td>
                    <td data-l="Fecha">{fmtDate(h.date)}</td>
                    <td data-l="Piscina">{h.pond}{showFarmCol && <span className="cell-sub">{p.farmLabel(h.farmId)}</span>}</td>
                    <td data-l="Tipo">{h.harvest_type === "final" ? "Final" : "Raleo"} · {h.presentation === "cola" ? "cola" : "entero"}</td>
                    <td className="num" data-l="Libras">{fmt(Number(h.pounds))}</td>
                    <td className="num hide-sm">{fmt(h.avg_weight_g, 1)}</td>
                    <td className="num hide-sm">{talla(h.avg_weight_g)}</td>
                    {isAdmin && <td className="num hide-sm">{h.cost == null ? "—" : fmt(Number(h.cost) / Number(h.pounds), 3)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="panel-foot">El número abre la cosecha en la ficha de su piscina.</p>
      </section>
    </>
  );
}
