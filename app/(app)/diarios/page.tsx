import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany } from "@/lib/data";
import { CostosTabs } from "../costos/CostosHead";
import { fmtDate } from "@/lib/format";
import { entryStatus, entryTotals, journalsBySource, monthRange, monthStatus, sourceDoc, SOURCES, type MonthLine, type Source } from "@/lib/diarios";
import { markExported, rebuildEntries, sendEntriesToErp, sendToErp, voidErpJournal } from "./actions";
import { astoSettings, checkJournalsInErp, isBatch } from "@/lib/diarios-erp";
import { ErpAsiento, type ErpJournal } from "./ErpAsiento";
import { ResultFlash } from "./ResultFlash";
import { checkErpCosts } from "@/lib/descargos-erp";

export const metadata: Metadata = { title: "Diarios contables" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Search = { periodo?: string; ver?: string; ok?: string; error?: string; erp?: string; en?: string; t?: string };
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

/** Anular en el ERP un asiento que grabó la app: vista previa siempre; anular solo con el envío Activo. */
function AnularAsiento({ id, code, month, activo, en }: { id: string; code: string | null; month: string; activo: boolean; en: string }) {
  return (
    <div className="panel-actions">
      <form action={voidErpJournal}>
        <input type="hidden" name="periodo" value={month} />
        <input type="hidden" name="asiento" value={id} />
        <input type="hidden" name="en" value={en} />
        <input type="hidden" name="vista_previa" value="1" />
        <SubmitButton className="secondary" pending="Revisando en el ERP…">Vista previa de anulación</SubmitButton>
      </form>
      {activo && (
        <form action={voidErpJournal}>
          <input type="hidden" name="periodo" value={month} />
          <input type="hidden" name="asiento" value={id} />
        <input type="hidden" name="en" value={en} />
          <SubmitButton className="danger-ghost" pending="Anulando en el ERP…" confirm={`¿Anular el asiento ${code ?? ""} en el ERP? Queda en estado AN, sus movimientos de inventario vuelven a pendiente de contabilizar y el diario vuelve a pendiente de enviar en la app.`}>Anular en el ERP</SubmitButton>
        </form>
      )}
    </div>
  );
}

/**
 * Diarios previos para el ERP: uno por tipo de movimiento en el mes (Descargo de bodega, Siembra, Prorrateo…),
 * con fecha del último día. Debajo, el detalle por movimiento para revisar de dónde sale cada valor.
 */
export default async function DiariosPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;
  const r = monthRange(sp.periodo ?? "");
  // Antes de revisar o exportar: el costo de los descargos y siembras sigue al ERP (0044), cada 30 minutos como máximo.
  const costs = await checkErpCosts(db, cid);
  const costAlerts = ((await db.from("erp_inventory_sync").select("id", { count: "exact", head: true }).eq("company_id", cid)
    .in("status", ["enviado", "existia"]).not("cost_alert", "is", null)).count) ?? 0;

  const res = await db.from("accounting_entries")
    .select("id, source, date, doc, description, status, missing, total_debit, total_credit, exported_at")
    .eq("company_id", cid).gte("date", r.from).lte("date", r.to).order("date").order("doc").range(0, 4999);
  const missingTable = res.error && ["42P01", "PGRST205"].includes(res.error.code ?? "");
  const entries = (res.data ?? []) as Entry[];
  const live = entries.filter((e) => e.status !== "anulado");
  const incomplete = live.filter((e) => e.status === "incompleto" && !e.exported_at);

  const monthLines = live.length
    ? ((await db.from("accounting_entry_lines")
        .select("entry_id, line_no, account_code, account_name, cost_center_code, debit, credit, accounting_entries!inner(date, status, source)")
        .eq("company_id", cid).gte("accounting_entries.date", r.from).lte("accounting_entries.date", r.to)
        .neq("accounting_entries.status", "anulado").order("line_no").range(0, 49999)).data ?? []) as unknown as (Line & { entry_id: string; accounting_entries: { source: Source } })[]
    : [];
  const order = Object.keys(SOURCES);
  const byType = [...entries].sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source));
  const diarios = journalsBySource(monthLines.map((l) => ({ ...l, source: l.accounting_entries.source })));
  // Siembras, cosechas, prorrateos…: un diario por movimiento, igual que en el ERP (1 a 1). Solo descargos van por lote.
  const linesByEntry = new Map<string, Line[]>();
  for (const l of monthLines) linesByEntry.set(l.entry_id, [...(linesByEntry.get(l.entry_id) ?? []), l]);

  // Diarios al ERP (0063): modo de envío y asientos ya grabados en el mes.
  const asto = await astoSettings(db, cid);
  type Sent = ErpJournal & { source: Source; status: string };
  const sentQuery = (cols: string) => db.from("erp_journals").select(cols).eq("company_id", cid).eq("month", r.month).order("part");
  let sent: Sent[] = [];
  if (asto) {
    // Con 0064 trae también lo leído del ERP (info); sin ella, lo básico.
    const full = await sentQuery("id, source, part, asto_code, tidu, total, lines, status, sent_at, info");
    sent = ((full.error ? (await sentQuery("id, source, part, asto_code, tidu, total, lines, status, sent_at")).data : full.data) ?? []) as unknown as Sent[];
  }
  // «Consultar en el ERP»: cómo están hoy los asientos del mes en el ERP (solo lectura); lo leído queda guardado.
  // Los asientos grabados sin esa información (antes de 0064 o del agente 1.12) se consultan solos una vez.
  let erpCheck: string | null = null;
  const sinInfo = sent.filter((x) => x.asto_code && !x.info && "info" in x);
  if (sp.erp !== "1" && sinInfo.length) {
    const live = await checkJournalsInErp(db, cid, sinInfo.map((x) => x.asto_code ?? ""));
    if (live.ok) for (const x of sinInfo) x.info = live.asientos.get(x.asto_code!) ?? x.info;
  }
  if (sp.erp === "1" && sent.length) {
    const live = await checkJournalsInErp(db, cid, sent.map((x) => x.asto_code ?? ""));
    if (live.ok) {
      for (const x of sent) if (x.asto_code && live.asientos.has(x.asto_code)) x.info = live.asientos.get(x.asto_code) ?? { estado: "NE", estado_nombre: "No está en el ERP" };
      const raros = sent.filter((x) => (x.info?.estado ?? "MY") !== "MY").length;
      erpCheck = raros ? `${raros} ${raros === 1 ? "asiento no está mayorizado" : "asientos no están mayorizados"} en el ERP: revisa los marcados en rojo` : `Consultado en el ERP: los ${sent.length} asientos del mes están mayorizados`;
    } else erpCheck = `No se pudo consultar el ERP: ${live.message}`;
  }
  // Asiento de cada movimiento (solo con 0063).
  const entryAsto = new Map<string, string>();
  const entryJournal = new Map<string, Sent>();
  if (asto && entries.length) {
    const byId = new Map(sent.map((x) => [x.id, x]));
    const ej = ((await db.from("accounting_entries").select("id, erp_journal_id").eq("company_id", cid).gte("date", r.from).lte("date", r.to)
      .not("erp_journal_id", "is", null).range(0, 4999)).data ?? []) as { id: string; erp_journal_id: string }[];
    for (const x of ej) {
      const j = byId.get(x.erp_journal_id);
      if (j?.asto_code) { entryAsto.set(x.id, j.asto_code); entryJournal.set(x.id, j); }
    }
  }
  const erpOn = !!asto && asto.mode !== "apagado";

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
          <p className="page-sub">Los descargos de bodega van en un diario por mes; siembras, cosechas, prorrateos y lo demás, un diario por movimiento. Cada diario es un asiento en el ERP, con su código, fecha y estado.</p>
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
      {!open && (!sp.en || !(entries.some((e) => `mov-${e.id}` === sp.en) || diarios.some((d) => `diario-${d.source}` === sp.en))) && <ResultFlash key={sp.t} ok={sp.ok} error={sp.error} />}

      {missingTable ? (
        <div className="panel empty"><p>Falta ejecutar las migraciones <code>0023_cuentas_contables_producto.sql</code> y <code>0024_diarios_por_movimiento.sql</code> en el editor SQL de Supabase.</p></div>
      ) : (
        <>
          {costs.ran && costs.cambiados > 0 && (
            <section className="notice stack" role="status">
              <p><b>El ERP recalculó el costo de {costs.cambiados} {costs.cambiados === 1 ? "movimiento" : "movimientos"}:</b> sus diarios ya están actualizados. Detalle en <Link href="/bodega/erp">Bodega › En el ERP</Link>.</p>
            </section>
          )}
          {costAlerts > 0 && (
            <section className="notice amarillo stack" role="status">
              <p><b>{costAlerts} {costAlerts === 1 ? "movimiento tiene" : "movimientos tienen"} un costo distinto en el ERP que no se recalculó</b> (mes cerrado o diario ya exportado). Revísalo en <Link href="/bodega/erp">Bodega › En el ERP</Link>.</p>
            </section>
          )}
          {erpCheck && (
            <section className={`notice stack${erpCheck.startsWith("Consultado") ? "" : " amarillo"}`} role="status"><p>{erpCheck}</p></section>
          )}
          {incomplete.length > 0 && (
            <section className="notice amarillo stack" role="status">
              <p><b>{incomplete.length} {incomplete.length === 1 ? "movimiento sin cuentas" : "movimientos sin cuentas"}: hay diarios del mes sin completar.</b> Configúralas en <Link href="/cuentas-contables">Cuentas contables</Link> y luego pulsa «Actualizar diarios del mes».</p>
            </section>
          )}

          <div className="page-actions">
            <form action={rebuildEntries}>
              <input type="hidden" name="periodo" value={r.month} />
              <SubmitButton className="secondary" pending="Actualizando…">Actualizar diarios del mes</SubmitButton>
            </form>
            {diarios.length > 1 && <a className="btn btn-ghost" href={`/diarios/excel?periodo=${r.month}`}>Descargar todos en Excel</a>}
            {sent.length > 0 && <Link className="btn btn-ghost" href={`${`/diarios?periodo=${r.month}`}&erp=1`}>Consultar en el ERP</Link>}
          </div>

          {diarios.length === 0 && (
            <section className="panel">
              <p className="panel-body empty">No hay movimientos en este mes. Los diarios se arman con los descargos confirmados, las siembras, los prorrateos, las transferencias y las cosechas; para los movimientos anteriores a esta opción pulsa «Actualizar diarios del mes».</p>
            </section>
          )}

          {diarios.map((d) => {
            const own = entries.filter((e) => e.source === d.source);
            const st = monthStatus(own);
            const pending = own.filter((e) => e.status !== "anulado" && !e.exported_at).length;
            const blocked = own.some((e) => e.status === "incompleto" && !e.exported_at);
            const doc = sourceDoc(r.month, d.source);
            const asientos = sent.filter((x) => x.source === d.source);
            const lote = isBatch(d.source);
            if (!lote) {
              const movs = own.filter((e) => e.status !== "anulado" || entryJournal.has(e.id));
              const enErp = movs.filter((e) => entryJournal.has(e.id)).length;
              return (
                <section key={d.source} className="stack" aria-labelledby={`diario-${d.source}`}>
                  <section className="panel">
                    <header className="panel-head">
                      <h2 id={`diario-${d.source}`}>Diarios de {(SOURCES[d.source] ?? d.source).toLowerCase()} · {r.month.slice(5, 7)}/{r.month.slice(0, 4)}</h2>
                      <span className="count">{movs.length}</span>
                      <span className={`status ${st.cls}`}>{st.text}</span>
                    </header>
                    {sp.en === `diario-${d.source}` && <div className="panel-body"><ResultFlash key={sp.t} ok={sp.ok} error={sp.error} /></div>}
                    <p className="panel-body">Un diario por movimiento, con su propio asiento en el ERP{erpOn ? `: ${enErp} de ${movs.length} ya están en el ERP` : ""}.</p>
                    <div className="panel-actions">
                      <a className="btn btn-ghost" href={`/diarios/excel?periodo=${r.month}&tipo=${d.source}`}>Descargar Excel</a>
                      {pending > 0 && erpOn && (
                        <>
                          <form action={sendEntriesToErp}>
                            <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`diario-${d.source}`} />
                            <input type="hidden" name="tipo" value={d.source} />
                            <input type="hidden" name="vista_previa" value="1" />
                            <SubmitButton className="secondary" pending="Revisando en el ERP…">Vista previa en el ERP</SubmitButton>
                          </form>
                          {asto?.mode === "activo" && (
                            <form action={sendEntriesToErp}>
                              <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`diario-${d.source}`} />
                              <input type="hidden" name="tipo" value={d.source} />
                              <SubmitButton pending="Enviando al ERP…" confirm={`¿Enviar al ERP los ${pending} movimientos pendientes? Cada uno entra como su propio asiento ${asto.tidu[d.source]}.`}>Enviar pendientes al ERP</SubmitButton>
                            </form>
                          )}
                        </>
                      )}
                      {pending > 0 && !blocked && !erpOn && (
                        <form action={markExported}>
                          <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`diario-${d.source}`} />
                          <input type="hidden" name="tipo" value={d.source} />
                          <SubmitButton className="secondary" pending="Marcando…" confirm={`¿Marcar los diarios de ${(SOURCES[d.source] ?? d.source).toLowerCase()} del mes como exportados? Sus movimientos ya no se volverán a armar.`}>Marcar como exportados</SubmitButton>
                        </form>
                      )}
                    </div>
                  </section>
                  {movs.map((e) => {
                    const est = entryStatus(e);
                    const j = entryJournal.get(e.id);
                    const rows = linesByEntry.get(e.id) ?? [];
                    return (
                      <section key={e.id} className="panel" aria-labelledby={`mov-${e.id}`}>
                        <header className="panel-head">
                          <h3 id={`mov-${e.id}`}>{SOURCES[e.source] ?? e.source} {e.doc ?? ""} · {fmtDate(e.date)}</h3>
                          <span className={`status ${est.cls}`}>{est.text}</span>
                        </header>
                        <div className="panel-body stack">
                          {sp.en === `mov-${e.id}` && <ResultFlash key={sp.t} ok={sp.ok} error={sp.error} />}
                          {e.description && <p>{e.description}</p>}
                          {e.missing && e.status !== "anulado" && <p className="alert">{e.missing}</p>}
                          {j ? (
                            <>
                              <ErpAsiento j={{ ...j, info: { fecha: e.date, ...(j.info ?? {}) } }} inventario={e.source === "siembra" || e.source === "cosecha"} />
                              {j.status !== "anulado" && erpOn && <AnularAsiento id={j.id} code={j.asto_code} month={r.month} activo={asto?.mode === "activo"} en={`mov-${e.id}`} />}
                            </>
                          ) : erpOn ? (
                            <p className="muted">{e.exported_at ? "Marcado como exportado sin asiento en el ERP." : e.status === "anulado" ? "Anulado: no va al ERP." : e.status === "incompleto" ? "Aún no está en el ERP: faltan cuentas contables." : "Aún no está en el ERP: se envía solo al grabar el movimiento, o con «Enviar al ERP»."}</p>
                          ) : null}
                          {rows.length > 0 && (
                            <details>
                              <summary>Líneas del diario ({rows.length}) · USD {fmt(Number(e.total_debit), 2)}</summary>
                              <LinesTable rows={rows} />
                            </details>
                          )}
                        </div>
                        {erpOn && (!j || j.status === "anulado") && e.status === "listo" && !e.exported_at && (
                          <div className="panel-actions">
                            <form action={sendEntriesToErp}>
                              <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`mov-${e.id}`} />
                              <input type="hidden" name="entry" value={e.id} />
                              <input type="hidden" name="vista_previa" value="1" />
                              <SubmitButton className="secondary" pending="Revisando en el ERP…">Vista previa en el ERP</SubmitButton>
                            </form>
                            {asto?.mode === "activo" && (
                              <form action={sendEntriesToErp}>
                                <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`mov-${e.id}`} />
                                <input type="hidden" name="entry" value={e.id} />
                                <SubmitButton pending="Enviando al ERP…">Enviar al ERP</SubmitButton>
                              </form>
                            )}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </section>
              );
            }
            return (
              <section key={d.source} className="panel" aria-labelledby={`diario-${d.source}`}>
                <header className="panel-head">
                  <h2 id={`diario-${d.source}`}>{doc} · {fmtDate(r.to)}</h2>
                  <span className="count">{own.filter((e) => e.status !== "anulado").length}</span>
                  <span className={`status ${st.cls}`}>{st.text}</span>
                </header>
                {sp.en === `diario-${d.source}` && <div className="panel-body"><ResultFlash key={sp.t} ok={sp.ok} error={sp.error} /></div>}
                <LinesTable rows={d.lines} />
                {asientos.length > 0 && (
                  <div className="panel-body stack">
                    {asientos.map((x) => (
                      <div key={x.id} className="stack">
                        <ErpAsiento j={{ ...x, info: { fecha: r.to, ...(x.info ?? {}) } }} inventario lote />
                        {x.status !== "anulado" && erpOn && <AnularAsiento id={x.id} code={x.asto_code} month={r.month} activo={asto?.mode === "activo"} en={`diario-${d.source}`} />}
                      </div>
                    ))}
                  </div>
                )}
                <div className="panel-actions">
                  <a className="btn btn-ghost" href={`/diarios/excel?periodo=${r.month}&tipo=${d.source}`}>Descargar Excel</a>
                  {pending > 0 && !blocked && erpOn && (
                    <>
                      <form action={sendToErp}>
                        <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`diario-${d.source}`} />
                        <input type="hidden" name="tipo" value={d.source} />
                        <input type="hidden" name="vista_previa" value="1" />
                        <SubmitButton className="secondary" pending="Revisando en el ERP…">Vista previa en el ERP</SubmitButton>
                      </form>
                      {asto?.mode === "activo" && (
                        <form action={sendToErp}>
                          <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`diario-${d.source}`} />
                          <input type="hidden" name="tipo" value={d.source} />
                          <SubmitButton pending="Enviando al ERP…" confirm={`¿Enviar el ${doc} al ERP? Se graba como asiento ${asto.tidu[d.source]} y sus movimientos quedan como exportados.`}>Enviar al ERP</SubmitButton>
                        </form>
                      )}
                    </>
                  )}
                  {pending > 0 && !blocked && !erpOn && (
                    <form action={markExported}>
                      <input type="hidden" name="periodo" value={r.month} />
                    <input type="hidden" name="en" value={`diario-${d.source}`} />
                      <input type="hidden" name="tipo" value={d.source} />
                      <SubmitButton className="secondary" pending="Marcando…" confirm={`¿Marcar el ${doc} como exportado? Sus movimientos ya no se volverán a armar.`}>Marcar como exportado</SubmitButton>
                    </form>
                  )}
                </div>
              </section>
            );
          })}
          {diarios.length > 0 && <p className="page-sub">Exportado: el diario ya no cambia aunque cambien las cuentas. Si después entra un movimiento de ese tipo con fecha de ese mes, su diario vuelve a quedar pendiente{erpOn ? " y se envía al ERP como una parte nueva, solo con lo que faltaba" : ""}.</p>}

          {entries.length > 0 && (
            <section className="panel" aria-labelledby="detalle">
              <header className="panel-head"><h2 id="detalle">Movimientos del mes</h2><span className="count">{entries.length}</span></header>
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Fecha</th><th scope="col">Documento</th><th scope="col">Movimiento</th><th scope="col">Detalle</th>
                      <th scope="col" className="num">Valor</th><th scope="col">Estado</th>{erpOn && <th scope="col">Asiento ERP</th>}<th scope="col"><span className="sr-only">Acciones</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {byType.map((e) => {
                      const st = entryStatus(e);
                      return (
                        <tr key={e.id}>
                          <td>{fmtDate(e.date)}</td>
                          <td>{e.doc}</td>
                          <td>{SOURCES[e.source] ?? e.source}</td>
                          <td><span className="cell-main">{e.description}</span>{e.missing && e.status !== "anulado" && <span className="cell-sub">{e.missing}</span>}</td>
                          <td className="num">{fmt(Number(e.total_debit), 2)}</td>
                          <td><span className={`status ${st.cls}`}>{st.text}</span></td>
                          {erpOn && <td>{entryAsto.get(e.id) ?? ""}</td>}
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
          <p className="panel-note">Así entra este movimiento en el {sourceDoc(r.month, open.source)}.</p>
          <LinesTable rows={lines} />
          {entryJournal.get(open.id) && (
            <ErpAsiento j={{ ...entryJournal.get(open.id)!, info: { fecha: open.date, ...(entryJournal.get(open.id)!.info ?? {}) } }}
              inventario={["siembra", "cosecha"].includes(open.source)} />
          )}
          {erpOn && !isBatch(open.source) && open.status === "listo" && !open.exported_at && (
            <div className="panel-actions">
              <form action={sendEntriesToErp}>
                <input type="hidden" name="periodo" value={r.month} />
                <input type="hidden" name="entry" value={open.id} />
                <input type="hidden" name="vista_previa" value="1" />
                <SubmitButton className="secondary" pending="Revisando en el ERP…">Vista previa en el ERP</SubmitButton>
              </form>
              {asto?.mode === "activo" && (
                <form action={sendEntriesToErp}>
                  <input type="hidden" name="periodo" value={r.month} />
                  <input type="hidden" name="entry" value={open.id} />
                  <SubmitButton pending="Enviando al ERP…">Enviar al ERP</SubmitButton>
                </form>
              )}
            </div>
          )}
        </Drawer>
      )}
    </>
  );
}
