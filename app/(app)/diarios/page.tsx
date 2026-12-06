import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany } from "@/lib/data";
import { CostosTabs } from "../costos/CostosHead";
import { fmtDate } from "@/lib/format";
import { consolidateMonth, entryStatus, entryTotals, monthDoc, monthRange, monthStatus, SOURCES, type MonthLine, type Source } from "@/lib/diarios";
import { markExported, rebuildEntries } from "./actions";

export const metadata: Metadata = { title: "Diarios contables" };
export const dynamic = "force-dynamic";

type Search = { periodo?: string; ver?: string; ok?: string; error?: string };
type Entry = {
  id: string; source: Source; date: string; doc: string | null; description: string | null; status: string; missing: string | null;
  total_debit: number; total_credit: number; exported_at: string | null;
};
type Line = MonthLine & { line_no: number };

function LinesTable({ rows }: { rows: Line[] }) {
  const t = entryTotals(rows);
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr><th scope="col">Cuenta</th><th scope="col">Centro de costo ERP</th><th scope="col" className="num">Débito</th><th scope="col" className="num">Crédito</th></tr>
        </thead>
        <tbody>
          {rows.map((l) => (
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
            <th scope="row" colSpan={2}>Totales{t.balanced ? "" : " (no cuadra)"}</th>
            <td className="num"><b>{fmt(t.debit, 2)}</b></td>
            <td className="num"><b>{fmt(t.credit, 2)}</b></td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/**
 * Un solo diario contable por mes, con fecha del último día: suma los descargos, siembras y cosechas del mes.
 * Debajo, el detalle por movimiento para revisar de dónde sale cada valor.
 */
export default async function DiariosPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;
  const r = monthRange(sp.periodo ?? "");

  const res = await db.from("accounting_entries")
    .select("id, source, date, doc, description, status, missing, total_debit, total_credit, exported_at")
    .eq("company_id", cid).gte("date", r.from).lte("date", r.to).order("date").order("doc").range(0, 4999);
  const missingTable = res.error && ["42P01", "PGRST205"].includes(res.error.code ?? "");
  const entries = (res.data ?? []) as Entry[];
  const live = entries.filter((e) => e.status !== "anulado");
  const incomplete = live.filter((e) => e.status === "incompleto" && !e.exported_at);
  const pendingExport = live.filter((e) => !e.exported_at).length;
  const status = monthStatus(entries);

  const monthLines = live.length
    ? ((await db.from("accounting_entry_lines")
        .select("account_code, account_name, cost_center_code, debit, credit, accounting_entries!inner(date, status)")
        .eq("company_id", cid).gte("accounting_entries.date", r.from).lte("accounting_entries.date", r.to)
        .neq("accounting_entries.status", "anulado").range(0, 49999)).data ?? []) as unknown as MonthLine[]
    : [];
  const diario = consolidateMonth(monthLines);

  const here = `/diarios?periodo=${r.month}`;
  const open = sp.ver ? entries.find((e) => e.id === sp.ver) : undefined;
  const lines = open
    ? ((await db.from("accounting_entry_lines").select("line_no, account_code, account_name, cost_center_code, debit, credit").eq("entry_id", open.id).order("line_no")).data ?? []) as Line[]
    : [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Diarios contables</h1>
          <p className="page-sub">Un diario por mes, con fecha del último día: debe a la cuenta de cada producto con el centro de costo de la etapa, haber a la cuenta de inventario.</p>
        </div>
        {!missingTable && (
          <form className="page-actions" method="get">
            <label className="sr-only" htmlFor="periodo">Mes</label>
            <input id="periodo" type="month" name="periodo" defaultValue={r.month} />
            <button className="secondary">Ver</button>
          </form>
        )}
      </div>
      <CostosTabs active="/diarios" />
      {!open && <Flash ok={sp.ok} error={sp.error} />}

      {missingTable ? (
        <div className="panel empty"><p>Falta ejecutar las migraciones <code>0023_cuentas_contables_producto.sql</code> y <code>0024_diarios_por_movimiento.sql</code> en el editor SQL de Supabase.</p></div>
      ) : (
        <>
          {incomplete.length > 0 && (
            <section className="notice amarillo stack" role="status">
              <p><b>{incomplete.length} {incomplete.length === 1 ? "movimiento sin cuentas" : "movimientos sin cuentas"}: el diario del mes no está completo.</b> Configúralas en <Link href="/cuentas-contables">Cuentas contables</Link> y luego pulsa «Actualizar diario del mes».</p>
            </section>
          )}

          <section className="panel" aria-labelledby="diario">
            <header className="panel-head">
              <h2 id="diario">{monthDoc(r.month)} · {fmtDate(r.to)}</h2>
              <span className={`status ${status.cls}`}>{status.text}</span>
            </header>
            {diario.length === 0 ? (
              <p className="panel-body empty">No hay movimientos en este mes. El diario se arma con los descargos confirmados, las siembras y las cosechas; para los movimientos anteriores a esta opción pulsa «Actualizar diario del mes».</p>
            ) : (
              <LinesTable rows={diario} />
            )}
            <div className="panel-actions">
              {diario.length > 0 && <a className="btn btn-ghost" href={`/diarios/excel?periodo=${r.month}`}>Descargar Excel</a>}
              <form action={rebuildEntries}>
                <input type="hidden" name="periodo" value={r.month} />
                <SubmitButton className="secondary" pending="Actualizando…">Actualizar diario del mes</SubmitButton>
              </form>
              {pendingExport > 0 && incomplete.length === 0 && (
                <form action={markExported}>
                  <input type="hidden" name="periodo" value={r.month} />
                  <SubmitButton className="secondary" pending="Marcando…" confirm={`¿Marcar el ${monthDoc(r.month)} como exportado? Sus movimientos ya no se volverán a armar.`}>Marcar como exportado</SubmitButton>
                </form>
              )}
            </div>
            <p className="panel-foot">Exportado: el diario ya no cambia aunque cambien las cuentas. Si después entra un movimiento con fecha de ese mes, el diario vuelve a quedar pendiente.</p>
          </section>

          {entries.length > 0 && (
            <section className="panel" aria-labelledby="detalle">
              <header className="panel-head"><h2 id="detalle">Movimientos del mes</h2><span className="count">{entries.length}</span></header>
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Fecha</th><th scope="col">Documento</th><th scope="col">Movimiento</th><th scope="col">Detalle</th>
                      <th scope="col" className="num">Valor</th><th scope="col">Estado</th><th scope="col"><span className="sr-only">Acciones</span></th>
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
                          <td><span className={`status ${st.cls}`}>{st.text}</span></td>
                          <td className="row-actions"><Link className="btn btn-ghost btn-sm" href={`${here}&ver=${e.id}`} scroll={false}>Ver</Link></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {open && (
        <Drawer title={`${open.doc ?? "Movimiento"} · ${fmtDate(open.date)}`} closeHref={here}>
          <p><span className={`status ${entryStatus(open).cls}`}>{entryStatus(open).text}</span> {open.description}</p>
          {open.missing && open.status !== "anulado" && <p className="alert">{open.missing}</p>}
          <p className="panel-note">Así entra este movimiento en el {monthDoc(r.month)}.</p>
          <LinesTable rows={lines} />
        </Drawer>
      )}
    </>
  );
}
