import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { FarmPondSelects, FilterForm } from "@/components/FilterForm";
import { Metric } from "@/components/Metric";
import { ScopeToggle } from "@/components/ScopeToggle";
import { fmt, requireCompany } from "@/lib/data";
import { resolveReportScope } from "@/lib/doc-ref";
import { fmtDate } from "@/lib/format";
import { cadenaActivo, estadoCuadre } from "@/lib/cuadre";
import { loadCuadre, type CuadreFila } from "@/lib/cuadre-data";
import { prodQuery, type ProdSearch } from "@/lib/produccion-data";
import { CostosTabs } from "../CostosHead";

export const metadata: Metadata = { title: "Cuadre de producción" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ESTADOS = [
  { id: "", label: "Todas" },
  { id: "curso", label: "En curso" },
  { id: "cerradas", label: "Cerradas en el período" },
] as const;

const usd = (n: number | null | undefined, d = 2) => (n == null ? "—" : fmt(n, d));
const signed = (n: number) => `${n < 0 ? "−" : ""}USD ${fmt(Math.abs(n), 2)}`;

/**
 * Cuadre de la producción de camarón con los costos, por corrida: lo cargado = lo llevado a las cosechas + ajustes +
 * saldo en la piscina; el libro contra los diarios; y cada cosecha contra su diario y su ingreso 005 en el ERP.
 */
export default async function CuadrePage({ searchParams }: { searchParams: Promise<ProdSearch> }) {
  const sp = await searchParams;
  const { supabase, membership, connectionId, connectionCode, activeConnection, connections, allConnections } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(sp.ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const p = await loadCuadre(supabase, membership.company_id, sp, scopeInfo.filterConnId);
  const t = p.total;
  const conDif = p.filas.filter((f) => f.diferencias.length > 0);
  const errores = p.filas.reduce((a, f) => a + f.diferencias.filter((d) => d.nivel === "error").length, 0);
  const showFarm = p.manyFarms && !p.farmId;
  // Indirectos (CIF 901–905) ya prorrateados de las camaroneras del filtro; con una piscina elegida no se suman (son de la camaronera).
  const cif = p.libro && !p.pondId
    ? p.libro.filas.filter((f) => (p.farmId ? f.farmId === p.farmId : true)).reduce((a, f) => a + f.indirectos, 0)
    : null;
  const k = cadenaActivo(p.filas, cif ?? 0);
  const linea = (label: string, v: number, sub?: string, bad?: boolean) => (
    <tr><th scope="row">{label}{bad && <> <span className="status rojo">No cuadra</span></>}{sub && <span className="cell-sub">{sub}</span>}</th><td className="num">{fmt(v, 2)}</td></tr>
  );
  const cosechas = p.filas.flatMap((f) => f.cosechas.filter((h) => h.date >= p.desde && h.date <= p.hasta).map((h) => ({ ...h, fila: f })))
    .sort((a, b) => b.date.localeCompare(a.date));
  const ambitoParam = scopeInfo.isConsolidated ? "todos" : undefined;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Cuadre de producción{" "}
            {scopeInfo.isConsolidated
              ? <ConnectionBadge code={allCodes.join(" + ")} tone="all" size="md" />
              : connectionCode
                ? <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />
                : null}
          </h1>
          <p className="page-sub">{scopeInfo.label} · lo cosechado contra lo que costó · del {fmtDate(p.desde)} al {fmtDate(p.hasta)}</p>
        </div>
        {!p.missing && (
          <div className="page-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
            <ScopeToggle
              basePath="/costos/cuadre"
              params={{ camaronera: sp.camaronera, piscina: sp.piscina, estado: sp.estado, desde: sp.desde, hasta: sp.hasta }}
              scope={scopeInfo.scope}
              activeCode={connectionCode ?? "ERP"}
              allCodes={allCodes}
            />
            <a href={`/costos/cuadre/excel?${prodQuery(p, ambitoParam)}`} className="btn btn-ghost btn-sm">Descargar Excel</a>
          </div>
        )}
      </div>
      <CostosTabs active="/costos/cuadre" />

      {scopeInfo.isConsolidated && (
        <div className="scope-banner" role="status">
          <span><b>Vista consolidada ({allCodes.join(" + ")}) · Solo lectura:</b> suma producción, libro, diarios e ingresos ERP de todas las conexiones.</span>
        </div>
      )}

      {p.missing ? (
        <div className="panel empty"><p>Falta ejecutar la migración <code>0051_cuadre_produccion.sql</code> en el editor SQL de Supabase (después de la 0048 a la 0050). Solo lee datos: no cambia nada.</p></div>
      ) : (
        <>
          <FilterForm key={[p.farmId, p.pondId, p.estado, p.desde, p.hasta, ambitoParam ?? ""].join("|")} label="Filtrar el cuadre">
            {ambitoParam === "todos" && <input type="hidden" name="ambito" value="todos" />}
            <FarmPondSelects farms={p.farms} ponds={p.ponds} farmId={p.farmId} pondId={p.pondId} />
            <label>Corridas
              <select name="estado" defaultValue={p.estado}>
                {ESTADOS.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
              </select>
            </label>
            <label>Desde<input type="date" name="desde" defaultValue={p.desde} max={p.today} /></label>
            <label>Hasta<input type="date" name="hasta" defaultValue={p.hasta} max={p.today} /></label>
            {p.filtered && <div className="form-end"><Link href={ambitoParam === "todos" ? "/costos/cuadre?ambito=todos" : "/costos/cuadre"} scroll={false} className="btn btn-ghost">Quitar filtros</Link></div>}
          </FilterForm>

          {p.filas.length > 0 && (errores > 0
            ? <section className="notice rojo stack" role="status"><p><b>{t.conDiferencias} de {t.corridas} {t.corridas === 1 ? "corrida no cuadra" : "corridas no cuadran"}.</b> El detalle de cada diferencia está abajo, en «Qué no cuadra».</p></section>
            : <section className="notice stack" role="status"><p><b>Todo cuadra:</b> lo cargado a las corridas está en sus cosechas, ajustes o en la piscina, y coincide con los diarios y el ERP.{conDif.length > 0 ? " Hay avisos para revisar abajo." : ""}</p></section>)}

          <section className="panel" aria-labelledby="resumen">
            <header className="panel-head"><h2 id="resumen">Resumen</h2><span className="panel-meta">{t.corridas} {t.corridas === 1 ? "corrida" : "corridas"}</span></header>
            <div className="panel-body">
              <dl className="metric-grid metric-grid-4">
                {cif != null
                  ? <Metric label="Costo total" value={`USD ${fmt(t.cargado + cif, 2)}`} sub={`Directos de corridas ${fmt(t.cargado, 2)} + indirectos CIF 901–905 ${fmt(cif, 2)}`} />
                  : <Metric label="Costo directo de las corridas" value={`USD ${fmt(t.cargado, 2)}`} sub="Larva, alimento, insumos y prorrateos a corridas" />}
                <Metric label="Llevado a cosechas" value={`USD ${fmt(t.aCosechas, 2)}`} sub={`${fmt(t.lbValoradas)} lb valoradas`} />
                <Metric label="Mortalidad y cierre" value={`USD ${fmt(t.mortalidad + t.cierre, 2)}`} sub="Ajustes de la corrida" />
                <Metric label="Saldo en piscinas" value={`USD ${fmt(t.saldo, 2)}`} sub="Camarón aún en cultivo" />
                <Metric label="Libras cosechadas" value={`${fmt(t.lb)} lb`} />
                <Metric label="Costo por libra" value={t.costoLb == null ? "—" : `USD ${fmt(t.costoLb, 3)}`} sub="Cosechas valoradas" />
                <Metric label="Libro contra diarios" value={signed(t.saldo - t.diarioSaldo)} bad={Math.abs(t.saldo - t.diarioSaldo) >= 0.5} sub="Debe ser cero" />
                <Metric label="Corridas con diferencias" value={`${t.conDiferencias}`} bad={t.conDiferencias > 0} sub={`de ${t.corridas}`} />
              </dl>
            </div>
            <p className="panel-foot explica">Costo total = costos directos de las corridas + costos indirectos (CIF) prorrateados a los centros 901–905 de la camaronera. Debe cumplirse: costo directo = llevado a cosechas + mortalidad y cierre + saldo en piscinas. Una corrida cerrada queda con saldo cero. Cada cosecha debe tener el mismo valor en su diario y en su ingreso 005 del ERP, y las mismas libras.</p>
          </section>

          <section className="panel" aria-labelledby="cadena">
            <header className="panel-head"><h2 id="cadena">Del activo biológico al inventario de camarón</h2><span className="panel-meta">USD · corridas del filtro</span></header>
            <div className="table-wrap">
              <table className="data">
                <tbody>
                  {linea("Activo biológico cargado (1.2.03.01.001)", k.activo, "Directos (larva, alimento, insumos a la piscina) + indirectos prorrateados a las corridas")}
                  {linea("Pasó a inventario de camarón por las cosechas", k.inventario, "1.1.07.01.001 / 1.1.07.01.002")}
                  {linea("Mortalidad anormal (gasto)", k.mortalidad, "5.1.03.01.001")}
                  {linea("Ajuste de cierre (costo de ventas)", k.cierre, "Costos llegados después de una final ya enviada al ERP")}
                  {linea("Sigue en las piscinas", k.piscinas, "Corridas en curso")}
                  {linea("Diferencia", k.diferencia, "Debe ser cero", Math.abs(k.diferencia) >= 0.5)}
                </tbody>
              </table>
            </div>
            <dl className="metric-grid metric-grid-4 panel-body">
              <Metric label="Inventario por cosechas" value={`USD ${fmt(k.inventario, 2)}`} sub="Costo de las cosechas" />
              <Metric label="Diarios de cosecha" value={`USD ${fmt(k.diarios, 2)}`} sub="Debe a inventario" bad={Math.abs(k.diarioVsInventario) >= 0.5} />
              <Metric label="Ingresos 005 en el ERP" value={`USD ${fmt(k.erp, 2)}`} sub={k.erpPendientes ? `${k.erpPendientes} ${k.erpPendientes === 1 ? "cosecha aún no está" : "cosechas aún no están"} en el ERP` : "Todas en el ERP"} bad={Math.abs(k.erpVsInventario) >= 0.5} />
              <Metric label="CIF en centros 901–905" value={`USD ${fmt(k.cifFuera, 2)}`} sub="Costos indirectos en activo biológico (1.2.03.01.001)" />
            </dl>
            <p className="panel-foot explica">NIC 41 al costo: todo costo directo e indirecto de la corrida entra al activo biológico (Debe 1.2.03.01.001) y la cosecha lo pasa a inventario de camarón. El diario de cada cosecha y su ingreso 005 en el ERP deben tener el mismo valor. Solo la mortalidad anormal y el costo que llega después de una final ya enviada al ERP van a resultados.</p>
          </section>

          {p.libro ? (
            <section className="panel" aria-labelledby="libro">
              <header className="panel-head"><h2 id="libro">Libro de costos por camaronera</h2><span className="panel-meta">Al {fmtDate(p.hasta)} · USD</span></header>
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Camaronera</th>
                      <th scope="col" className="num">Directos en corridas</th>
                      <th scope="col" className="num">Indirectos 901–905</th>
                      {p.libro.total.precriaderos !== 0 && <th scope="col" className="num hide-sm">Pre-criaderos</th>}
                      {p.libro.total.otros !== 0 && <th scope="col" className="num hide-sm">Otros centros</th>}
                      <th scope="col" className="num">Costo total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.libro.filas.map((f) => (
                      <tr key={f.farmId ?? "-"}>
                        <th scope="row">{f.label}</th>
                        <td className="num">{usd(f.corridas)}</td>
                        <td className="num">{usd(f.indirectos)}</td>
                        {p.libro!.total.precriaderos !== 0 && <td className="num hide-sm">{usd(f.precriaderos)}</td>}
                        {p.libro!.total.otros !== 0 && <td className="num hide-sm">{usd(f.otros)}</td>}
                        <td className="num"><b>{usd(f.total)}</b></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Total</th>
                      <td className="num">{usd(p.libro.total.corridas)}</td>
                      <td className="num">{usd(p.libro.total.indirectos)}</td>
                      {p.libro.total.precriaderos !== 0 && <td className="num hide-sm">{usd(p.libro.total.precriaderos)}</td>}
                      {p.libro.total.otros !== 0 && <td className="num hide-sm">{usd(p.libro.total.otros)}</td>}
                      <td className="num"><b>{usd(p.libro.total.total)}</b></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <p className="panel-foot">Costo de cada camaronera = costos directos de sus corridas + costos indirectos ya prorrateados a sus centros 901–905. El total es el mismo libro de costos que muestra Costos.<span className="explica"> Los indirectos se reparten una sola vez, en Costos › Prorrateo; aquí solo se muestran.</span></p>
            </section>
          ) : p.has0052 && (
            <section className="panel" aria-labelledby="fuera">
              <header className="panel-head"><h2 id="fuera">Fuera de las corridas</h2><span className="panel-meta">Toda la empresa · USD {fmt(p.fueraTotal, 2)}</span></header>
              {p.fuera.length === 0 ? (
                <p className="panel-body muted">Todo lo cargado al libro está en las corridas de las piscinas.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th scope="col">Centro de costo</th><th scope="col" className="num">Saldo USD</th></tr></thead>
                    <tbody>
                      {p.fuera.map((f) => (
                        <tr key={f.code}><td><span className="cell-main">{f.code}</span><span className="cell-sub">{f.name}</span></td><td className="num">{fmt(f.saldo, 2)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="panel-foot">Pre-criaderos sin transferir y costos indirectos de la camaronera (centros 901–905). Lo cargado a las corridas más esto es todo el libro de costos. Ejecuta la migración <code>0054_quitar_liquidacion_cif.sql</code> para verlo por camaronera.</p>
            </section>
          )}

          <section className="panel" aria-labelledby="corridas">
            <header className="panel-head"><h2 id="corridas">Por corrida</h2><span className="panel-meta">USD</span></header>
            {p.filas.length === 0 ? (
              <p className="panel-body muted">No hay corridas sembradas con estos filtros.</p>
            ) : (
              <div className="table-wrap">
                <table className="ponds">
                  <thead>
                    <tr>
                      <th scope="col">Piscina</th>
                      <th scope="col" className="num">Lb cosechadas</th>
                      <th scope="col" className="num">Directo</th>
                      <th scope="col" className="num">A cosechas</th>
                      <th scope="col" className="num hide-sm">Mortalidad y cierre</th>
                      <th scope="col" className="num">Saldo</th>
                      <th scope="col" className="num hide-sm">USD/lb</th>
                      <th scope="col">Cuadre</th>
                    </tr>
                  </thead>
                  {p.grupos.map((g) => (
                    <tbody key={g.id}>
                      {p.manyFarms && (
                        <tr className="group-row">
                          <th scope="rowgroup" colSpan={8}>{g.label}<span className="group-sum">{fmt(g.total.lb)} lb · directo USD {fmt(g.total.cargado, 2)} · saldo USD {fmt(g.total.saldo, 2)}{(() => { const ind = p.libro?.filas.find((x) => x.farmId === g.id)?.indirectos; return ind ? ` · indirectos 901–905 USD ${fmt(ind, 2)}` : ""; })()}</span></th>
                        </tr>
                      )}
                      {g.filas.map((f) => <FilaCorrida key={f.id} f={f} />)}
                    </tbody>
                  ))}
                  {p.filas.length > 1 && (
                    <tfoot>
                      <tr>
                        <th scope="row">Total</th>
                        <td className="num">{fmt(t.lb)}</td>
                        <td className="num">{usd(t.cargado)}</td>
                        <td className="num">{usd(t.aCosechas)}</td>
                        <td className="num hide-sm">{usd(t.mortalidad + t.cierre)}</td>
                        <td className="num">{usd(t.saldo)}</td>
                        <td className="num hide-sm">{usd(t.costoLb, 3)}</td>
                        <td>{t.conDiferencias ? `${t.conDiferencias} con diferencias` : "Cuadra"}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
            <p className="panel-foot">Toca una piscina para abrir su corrida.<span className="explica"> Directo: todo lo que el libro de costos tiene en la corrida y sus etapas; los indirectos de la camaronera están en la fila de cada camaronera y en el Libro de costos por camaronera. A cosechas: lo que sacó cada cosecha de 1.2.03.01.001 (el raleo por su % de biomasa, la final el resto). Las cosechas históricas no tienen costo.</span></p>
          </section>

          {conDif.length > 0 && (
            <section className="panel" aria-labelledby="dif">
              <header className="panel-head"><h2 id="dif">Qué no cuadra</h2><span className="panel-meta">{errores} {errores === 1 ? "diferencia" : "diferencias"} · {conDif.reduce((a, f) => a + f.diferencias.length, 0) - errores} avisos</span></header>
              <div className="panel-body">
                {conDif.map((f) => (
                  <details key={f.id} id={`d-${f.id}`} open={conDif.length <= 5}>
                    <summary>{f.pond} · {f.label}{showFarm ? ` · ${p.farmLabel(f.farmId)}` : ""}&nbsp;<span className={`status ${estadoCuadre(f).cls}`}>{estadoCuadre(f).text}</span></summary>
                    <ul className="pending">
                      {f.diferencias.map((d, i) => (
                        <li key={i}>
                          <span><span className={`status ${d.nivel === "error" ? "rojo" : "amarillo"}`}>{d.nivel === "error" ? "Diferencia" : "Aviso"}</span> {d.texto}</span>
                          {d.monto != null && <b className="num">{signed(d.monto)}</b>}
                        </li>
                      ))}
                    </ul>
                    <p className="muted"><Link href={`/ciclos/${f.id}#costo-cosechas`} prefetch={false}>Abrir la corrida</Link> · <Link href="/diarios" prefetch={false}>Diarios</Link> · <Link href="/bodega/erp" prefetch={false}>Bodega › En el ERP</Link></p>
                  </details>
                ))}
              </div>
            </section>
          )}

          <section className="panel" aria-labelledby="cosechas">
            <header className="panel-head"><h2 id="cosechas">Cosechas del período</h2><span className="panel-meta">App, diario y ERP</span></header>
            {cosechas.length === 0 ? (
              <p className="panel-body muted">No hay cosechas con estos filtros.</p>
            ) : (
              <div className="table-wrap">
                <table className="data records">
                  <thead>
                    <tr>
                      <th scope="col">Nº</th>
                      <th scope="col">Fecha</th>
                      <th scope="col">Piscina</th>
                      <th scope="col" className="num">Libras</th>
                      <th scope="col" className="num">Costo</th>
                      <th scope="col" className="num hide-sm">Diario</th>
                      <th scope="col" className="num hide-sm">ERP USD</th>
                      <th scope="col" className="num hide-sm">ERP lb</th>
                      <th scope="col">Cuadre</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cosechas.map((h) => {
                      const errs = h.diferencias.filter((d) => d.nivel === "error").length;
                      const cls = errs ? "rojo" : h.diferencias.length ? (h.legacy ? "neutral" : "amarillo") : "verde";
                      const txt = errs ? (errs === 1 ? "1 diferencia" : `${errs} diferencias`) : h.legacy ? "Histórica" : h.diferencias.length ? "Aviso" : "Cuadra";
                      return (
                        <tr key={h.id}>
                          <td className="doc-num"><Link href={`/ciclos/${h.fila.id}?tab=historial&editar=harvests.${h.id}`} prefetch={false}>{h.doc}</Link></td>
                          <td data-l="Fecha">{fmtDate(h.date)}</td>
                          <td data-l="Piscina">{h.fila.pond}<span className="cell-sub">{h.tipo} · {h.presentacion.toLowerCase()}</span></td>
                          <td className="num" data-l="Libras">{fmt(h.lb)}</td>
                          <td className="num" data-l="Costo">{usd(h.costo)}{h.costoLb != null && <span className="cell-sub">{fmt(h.costoLb, 3)}/lb</span>}</td>
                          <td className="num hide-sm">{usd(h.diario)}</td>
                          <td className="num hide-sm">{h.erpValor != null ? usd(h.erpValor) : <span className="cell-sub">{h.erpTexto}</span>}</td>
                          <td className="num hide-sm">{h.erpLb != null ? fmt(h.erpLb) : "—"}</td>
                          <td data-l="Cuadre"><span className={`status ${cls}`}>{txt}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="panel-foot">El número abre la cosecha en la ficha de su piscina.</p>
          </section>
        </>
      )}
    </>
  );
}

function FilaCorrida({ f }: { f: CuadreFila }) {
  const st = estadoCuadre(f);
  return (
    <tr>
      <th scope="row">
        <Link href={`/ciclos/${f.id}`} prefetch={false} className="row-link">{f.pond}</Link>
        <span className="cell-sub">{f.label} · {f.closedAt ? `cerrada ${fmtDate(f.closedAt)}` : "en curso"}</span>
      </th>
      <td className="num">{fmt(f.lb)}</td>
      <td className="num">{usd(f.cargado)}
        <span className="cell-sub hide-sm">Larva {fmt(f.elementos.larva, 0)} · alim. {fmt(f.elementos.alimento, 0)}</span>
      </td>
      <td className="num">{usd(f.aCosechas)}</td>
      <td className="num hide-sm">{usd(f.mortalidad + f.cierre)}</td>
      <td className="num">{usd(f.saldo)}</td>
      <td className="num hide-sm">{usd(f.costoLb, 3)}</td>
      <td>{f.diferencias.length ? <a href={`#d-${f.id}`} className={`status ${st.cls}`}>{st.text}</a> : <span className={`status ${st.cls}`}>{st.text}</span>}</td>
    </tr>
  );
}
