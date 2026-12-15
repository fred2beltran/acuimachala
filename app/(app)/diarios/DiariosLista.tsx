"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { fmtDate } from "@/lib/format";
import { ColResizer, useColumnWidths } from "@/components/ColumnResize";
import { coincide, ESTADO_CLS, type Fila, type ListaEstado } from "@/lib/diarios-lista";

const money = (v: number) => v.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
type Vista = "diario" | "movimiento";
type Orden = { by: "fecha" | "valor" | "doc"; dir: 1 | -1 };
type Filtros = { vista: Vista; estado: ListaEstado | "todos"; tipo: string; q: string; orden: Orden };
const INICIAL: Filtros = { vista: "diario", estado: "todos", tipo: "todos", q: "", orden: { by: "fecha", dir: -1 } };
const GUARDA = "diarios-filtros";
type Col = "fecha" | "diario" | "asiento" | "valor" | "estado";
/** Anchos de fábrica (px); el Diario (null) se queda con lo que sobra. */
const ANCHOS: Record<Col, number | null> = { fecha: 112, diario: null, asiento: 160, valor: 124, estado: 160 };
const ETIQUETA: Record<Col, string> = { fecha: "Fecha", diario: "Diario", asiento: "Asiento ERP", valor: "Valor USD", estado: "Estado" };

/**
 * Listado de los diarios del mes (Freddy, 2026-12-15: pantalla más limpia y fácil de usar): resumen que filtra,
 * buscador, tipo de movimiento, vista por diario o por movimiento y orden por columna. Cada fila abre su detalle
 * en el panel lateral (?ver=). Los filtros se guardan en la pestaña, así siguen igual después de enviar o anular.
 */
export function DiariosLista({ filas, base, activa, erpOn, acciones }: {
  filas: Fila[]; base: string; activa?: string; erpOn: boolean; acciones?: React.ReactNode;
}) {
  const [f, setF] = useState<Filtros>(INICIAL);
  const cols = useColumnWidths<Col>("diarios-columnas", ANCHOS);
  useEffect(() => {
    try { const g = sessionStorage.getItem(GUARDA); if (g) setF({ ...INICIAL, ...JSON.parse(g) }); } catch { /* sin almacenamiento */ }
  }, []);
  const set = (p: Partial<Filtros>) => setF((cur) => {
    const n = { ...cur, ...p };
    try { sessionStorage.setItem(GUARDA, JSON.stringify(n)); } catch { /* sin almacenamiento */ }
    return n;
  });

  const enVista = useMemo(() => filas.filter((x) => x.vista === "ambas" || x.vista === f.vista), [filas, f.vista]);
  const cuenta = (e: ListaEstado) => enVista.filter((x) => x.estado === e).length;
  const vivos = enVista.filter((x) => x.estado !== "anulado");
  const total = vivos.reduce((t, x) => t + x.valor, 0);
  const tipos = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of enVista) m.set(x.tipo, (m.get(x.tipo) ?? 0) + 1);
    return [...m];
  }, [enVista]);

  const lista = useMemo(() => {
    const r = enVista.filter((x) => (f.estado === "todos" || x.estado === f.estado) && (f.tipo === "todos" || x.tipo === f.tipo) && coincide(x, f.q));
    const { by, dir } = f.orden;
    return r.sort((a, b) => dir * (by === "valor" ? a.valor - b.valor : by === "doc" ? a.doc.localeCompare(b.doc, "es", { numeric: true }) : a.fecha.localeCompare(b.fecha) || a.doc.localeCompare(b.doc, "es", { numeric: true })));
  }, [enVista, f]);
  const sumaLista = lista.filter((x) => x.estado !== "anulado").reduce((t, x) => t + x.valor, 0);
  const filtrado = f.estado !== "todos" || f.tipo !== "todos" || f.q.trim() !== "";
  const nombre = f.vista === "diario" ? ["diario", "diarios"] : ["movimiento", "movimientos"];
  const n = (k: number) => `${k} ${k === 1 ? nombre[0] : nombre[1]}`;

  const ordenar = (by: Orden["by"]) => set({ orden: { by, dir: f.orden.by === by ? (f.orden.dir === 1 ? -1 : 1) : by === "doc" ? 1 : -1 } });
  const resizer = (c: Col) => (
    <ColResizer label={ETIQUETA[c]} width={cols.widths[c]} onChange={(w) => cols.set(c, w)} onReset={() => cols.set(c, ANCHOS[c])} min={c === "diario" ? 160 : 64} />
  );
  const ancho = (c: Col) => (cols.widths[c] ? { width: cols.widths[c]! } : undefined);
  const th = (c: Col, by: Orden["by"] | null, cls = "") => (
    <th scope="col" className={cls} style={ancho(c)} aria-sort={by && f.orden.by === by ? (f.orden.dir === 1 ? "ascending" : "descending") : by ? "none" : undefined}>
      {by ? (
        <button type="button" className="th-sort" onClick={() => ordenar(by)}>
          {ETIQUETA[c]}<span aria-hidden="true">{f.orden.by === by ? (f.orden.dir === 1 ? " ↑" : " ↓") : ""}</span>
        </button>
      ) : ETIQUETA[c]}
      {resizer(c)}
    </th>
  );
  const tile = (estado: ListaEstado | "todos", label: string, value: string, foot: string, extra = "") => (
    <button type="button" className={`tile tile-btn${extra}`} aria-pressed={f.estado === estado} onClick={() => set({ estado: f.estado === estado ? "todos" : estado })}>
      <span className="tile-label">{label}</span>
      <span className="tile-value">{value}</span>
      <span className="tile-foot">{foot}</span>
    </button>
  );

  return (
    <>
      <div className="bento bento-4" role="group" aria-label="Resumen del mes: pulsa para filtrar">
        {tile("todos", f.vista === "diario" ? "Diarios del mes" : "Movimientos del mes", String(vivos.length), `USD ${money(total)}${cuenta("anulado") ? ` · ${cuenta("anulado")} anulado${cuenta("anulado") === 1 ? "" : "s"}` : ""}`)}
        {tile("pendiente", erpOn ? "Por enviar al ERP" : "Por exportar", String(cuenta("pendiente")), cuenta("pendiente") ? "Listos para enviar" : "Nada pendiente")}
        {tile("erp", erpOn ? "En el ERP" : "Exportados", String(cuenta("erp")), vivos.length ? `${Math.round((cuenta("erp") / vivos.length) * 100)} % del mes` : "—")}
        {tile("revisar", "Por revisar", String(cuenta("revisar")), cuenta("revisar") ? "Faltan cuentas o hay diferencias" : "Todo en orden", cuenta("revisar") ? " tile-alert" : "")}
      </div>

      <section className="panel" aria-labelledby="lista-diarios">
        <header className="panel-head lista-head">
          <h2 id="lista-diarios">{f.vista === "diario" ? "Diarios" : "Movimientos"}</h2>
          <span className="count">{lista.length}</span>
          <div className="seg seg-inline" role="group" aria-label="Ver por">
            <button type="button" aria-pressed={f.vista === "diario"} onClick={() => set({ vista: "diario", tipo: "todos" })}>Diarios</button>
            <button type="button" aria-pressed={f.vista === "movimiento"} onClick={() => set({ vista: "movimiento", tipo: "todos" })}>Movimientos</button>
          </div>
          {acciones && <div className="lista-acciones">{acciones}</div>}
        </header>
        <div className="lista-filtros">
          <input type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Buscar documento, piscina o asiento" aria-label="Buscar diarios" />
          {cols.changed && <button type="button" className="btn-link lista-anchos" onClick={cols.reset}>Restablecer columnas</button>}
          {tipos.length > 1 && (
            <div className="chips" role="group" aria-label="Tipo de movimiento">
              <button type="button" aria-pressed={f.tipo === "todos"} onClick={() => set({ tipo: "todos" })}>Todos</button>
              {tipos.map(([t, k]) => (
                <button key={t} type="button" aria-pressed={f.tipo === t} onClick={() => set({ tipo: f.tipo === t ? "todos" : t })}>{t} <span className="count">{k}</span></button>
              ))}
            </div>
          )}
        </div>

        {lista.length === 0 ? (
          <div className="panel-body empty">
            <p>{enVista.length ? "Ningún diario coincide con el filtro." : "No hay movimientos en este mes."}</p>
            {filtrado && <button type="button" className="btn btn-ghost" onClick={() => set({ estado: "todos", tipo: "todos", q: "" })}>Quitar filtros</button>}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data lista-diarios tabla-ajustable">
              <thead>
                <tr>
                  {th("fecha", "fecha", "hide-sm")}
                  {th("diario", "doc")}
                  {th("asiento", null, "hide-sm")}
                  {th("valor", "valor", "num hide-sm")}
                  {th("estado", null, "hide-sm")}
                  <th scope="col" className="col-ir"><span className="sr-only">Abrir</span></th>
                </tr>
              </thead>
              <tbody>
                {lista.map((x) => (
                  <tr key={x.key} aria-current={activa === x.key || undefined} className={x.estado === "anulado" ? "is-void" : undefined}>
                    <td className="hide-sm">{fmtDate(x.fecha)}</td>
                    <td>
                      <Link className="row-link cell-main" href={`${base}&ver=${x.key}`} prefetch={false} scroll={false} title={x.doc}>{x.doc}</Link>
                      <span className="cell-sub" title={`${x.tipo} · ${x.detalle}`}><span className="tipo-tag">{x.tipo}</span> {x.detalle}</span>
                      <span className="cell-sub show-sm">{fmtDate(x.fecha)}{x.asiento ? ` · ${x.asiento}` : ""}</span>
                      <span className="show-sm lista-sm"><span className={`status ${ESTADO_CLS[x.estado]}`}>{x.estadoTexto}</span><b className="num">USD {money(x.valor)}</b></span>
                      {x.motivo && <span className="cell-sub cell-alert">{x.motivo}</span>}
                    </td>
                    <td className="hide-sm">
                      {x.asiento ? <><span className="cell-main mono" title={x.asiento}>{x.asiento}</span>{x.asientoNota && <span className="cell-sub">{x.asientoNota}</span>}</> : <span className="muted">{x.asientoNota ?? "—"}</span>}
                    </td>
                    <td className="num hide-sm">{money(x.valor)}</td>
                    <td className="hide-sm"><span className={`status ${ESTADO_CLS[x.estado]}`} title={x.estadoTexto}>{x.estadoTexto}</span></td>
                    <td className="col-ir" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m9 6 6 6-6 6" /></svg>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={3} className="hide-sm">{n(lista.length)}{filtrado ? " con el filtro" : ""}</th>
                  <th scope="row" className="show-sm-cell">{n(lista.length)} · USD {money(sumaLista)}</th>
                  <td className="num hide-sm"><b>{money(sumaLista)}</b></td>
                  <td colSpan={2} className="hide-sm">{filtrado ? <button type="button" className="btn-link" onClick={() => set({ estado: "todos", tipo: "todos", q: "" })}>Quitar filtros</button> : null}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
