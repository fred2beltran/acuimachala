import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { entryStatus, entryTotals, monthRange, SOURCES, type Source } from "@/lib/diarios";
import { markExported, rebuildEntries } from "./actions";

export const metadata: Metadata = { title: "Diarios contables" };
export const dynamic = "force-dynamic";

type Search = { periodo?: string; mov?: string; estado?: string; ver?: string; ok?: string; error?: string };
type Entry = {
  id: string; source: Source; date: string; doc: string | null; description: string | null; status: string; missing: string | null;
  total_debit: number; total_credit: number; exported_at: string | null;
};
type Line = { line_no: number; account_code: string | null; account_name: string | null; cost_center_code: string | null; debit: number; credit: number; description: string | null };

/** Diario contable de cada movimiento (descargo de bodega y siembra), armado con las cuentas por producto. */
export default async function DiariosPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;
  const r = monthRange(sp.periodo ?? "");
  const mov = sp.mov && sp.mov in SOURCES ? (sp.mov as Source) : null;

  let query = db.from("accounting_entries")
    .select("id, source, date, doc, description, status, missing, total_debit, total_credit, exported_at")
    .eq("company_id", cid).gte("date", r.from).lte("date", r.to).order("date").order("doc").range(0, 4999);
  if (mov) query = query.eq("source", mov);
  if (sp.estado === "exportado") query = query.not("exported_at", "is", null);
  else if (sp.estado) query = query.eq("status", sp.estado).is("exported_at", null);
  const res = await query;
  const missingTable = res.error && ["42P01", "PGRST205"].includes(res.error.code ?? "");
  const entries = (res.data ?? []) as Entry[];
  const incomplete = entries.filter((e) => e.status === "incompleto");
  const pendingExport = entries.filter((e) => e.status === "listo" && !e.exported_at).length;
  const totals = entryTotals(entries.filter((e) => e.status !== "anulado").map((e) => ({ debit: e.total_debit, credit: e.total_credit })));

  const keep = { periodo: r.month, ...(mov ? { mov } : {}), ...(sp.estado ? { estado: sp.estado } : {}) };
  const here = `/diarios?${new URLSearchParams(keep)}`;
  const open = sp.ver ? entries.find((e) => e.id === sp.ver) : undefined;
  const lines = open
    ? ((await db.from("accounting_entry_lines").select("line_no, account_code, account_name, cost_center_code, debit, credit, description").eq("entry_id", open.id).order("line_no")).data ?? []) as Line[]
    : [];
  const openTotals = entryTotals(lines);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Diarios contables</h1>
          <p className="page-sub">Un asiento por cada descargo de bodega y siembra: debe a la cuenta del producto con el centro de costo de la etapa, haber a la cuenta de inventario.</p>
        </div>
        {!missingTable && (
          <div className="page-actions">
            <a className="btn btn-ghost" href={`/diarios/excel?${new URLSearchParams(keep)}`}>Descargar Excel</a>
          </div>
        )}
      </div>
      {!open && <Flash ok={sp.ok} error={sp.error} />}

      {missingTable ? (
        <div className="panel empty"><p>Falta ejecutar las migraciones <code>0023_cuentas_contables_producto.sql</code> y <code>0024_diarios_por_movimiento.sql</code> en el editor SQL de Supabase.</p></div>
      ) : (
        <>
          {incomplete.length > 0 && (
            <section className="notice amarillo stack" role="status">
              <p><b>{incomplete.length} {incomplete.length === 1 ? "diario incompleto" : "diarios incompletos"}.</b> Configura las cuentas en <Link href="/cuentas-contables">Cuentas contables</Link> y luego pulsa «Actualizar diarios del mes».</p>
            </section>
          )}
          <section className="panel" aria-labelledby="lista">
            <header className="panel-head">
              <h2 id="lista">Diarios</h2>
              <span className="panel-meta">Debe {fmt(totals.debit, 2)} · Haber {fmt(totals.credit, 2)}</span>
            </header>
            <form className="filter-bar" method="get">
              <label>Mes<input type="month" name="periodo" defaultValue={r.month} /></label>
              <label>Movimiento
                <select name="mov" defaultValue={mov ?? ""}>
                  <option value="">Todos</option>
                  {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>Estado
                <select name="estado" defaultValue={sp.estado ?? ""}>
                  <option value="">Todos</option>
                  <option value="listo">Listo</option>
                  <option value="incompleto">Incompleto</option>
                  <option value="exportado">Exportado</option>
                  <option value="anulado">Anulado</option>
                </select>
              </label>
              <button className="secondary">Ver</button>
            </form>
            {entries.length === 0 ? (
              <p className="panel-body empty">No hay diarios en este mes. Se generan al confirmar un descargo o grabar una siembra; para los movimientos anteriores pulsa «Actualizar diarios del mes».</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Fecha</th><th scope="col">Documento</th><th scope="col">Movimiento</th><th scope="col">Glosa</th>
                      <th scope="col" className="num">Debe</th><th scope="col" className="num">Haber</th><th scope="col">Estado</th>
                      <th scope="col"><span className="sr-only">Acciones</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((e) => {
                      const st = entryStatus(e);
                      return (
                        <tr key={e.id}>
                          <td>{fmtDate(e.date)}</td>
                          <td>{e.doc}</td>
                          <td>{SOURCES[e.source] ?? e.source}</td>
                          <td><span className="cell-main">{e.description}</span>{e.missing && e.status !== "anulado" && <span className="cell-sub">{e.missing}</span>}</td>
                          <td className="num">{fmt(Number(e.total_debit), 2)}</td>
                          <td className="num">{fmt(Number(e.total_credit), 2)}</td>
                          <td><span className={`status ${st.cls}`}>{st.text}</span></td>
                          <td className="row-actions"><Link className="btn btn-ghost btn-sm" href={`${here}&ver=${e.id}`} scroll={false}>Ver</Link></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="panel-actions">
              <form action={rebuildEntries}>
                <input type="hidden" name="periodo" value={r.month} />
                <SubmitButton className="secondary" pending="Actualizando…">Actualizar diarios del mes</SubmitButton>
              </form>
              {pendingExport > 0 && (
                <form action={markExported}>
                  <input type="hidden" name="periodo" value={r.month} />
                  <SubmitButton className="secondary" pending="Marcando…" confirm={`¿Marcar ${pendingExport} diarios listos como exportados? Ya no se volverán a armar.`}>Marcar listos como exportados</SubmitButton>
                </form>
              )}
            </div>
            <p className="panel-foot">Los diarios exportados no cambian aunque cambien las cuentas. Un descargo anulado deja su diario anulado.</p>
          </section>
        </>
      )}

      {open && (
        <Drawer title={`${open.doc ?? "Diario"} · ${fmtDate(open.date)}`} closeHref={here}>
          <p><span className={`status ${entryStatus(open).cls}`}>{entryStatus(open).text}</span> {open.description}</p>
          {open.missing && open.status !== "anulado" && <p className="alert">{open.missing}</p>}
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th scope="col">Cuenta</th><th scope="col">Centro de costo ERP</th><th scope="col" className="num">Débito</th><th scope="col" className="num">Crédito</th></tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.line_no}>
                    <td><span className="cell-main">{l.account_code ?? "Sin cuenta"}</span>{l.account_name && <span className="cell-sub">{l.account_name}</span>}</td>
                    <td>{l.cost_center_code ?? ""}</td>
                    <td className="num">{fmt(Number(l.debit), 2)}</td>
                    <td className="num">{fmt(Number(l.credit), 2)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={2}>Totales{openTotals.balanced ? "" : " (no cuadra)"}</th>
                  <td className="num"><b>{fmt(openTotals.debit, 2)}</b></td>
                  <td className="num"><b>{fmt(openTotals.credit, 2)}</b></td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="page-actions">
            <a className="btn btn-ghost btn-sm" href={`/diarios/excel?id=${open.id}`}>Descargar Excel</a>
          </div>
        </Drawer>
      )}
    </>
  );
}
