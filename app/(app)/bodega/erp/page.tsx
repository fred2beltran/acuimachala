import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { requireCompany } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { costoDistinto, INV_MODE_LABEL, INV_STATUS_LABEL, invSettings, SOURCE_LABEL, syncIssues, type InvSource, type InvStatus } from "@/lib/descargos-erp";
import { BodegaTabs } from "../BodegaTabs";
import { sendPendingMoves } from "./actions";

export const metadata: Metadata = { title: "Egresos en el ERP" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Search = { estado?: string; vista?: string; ok?: string; error?: string };
type Row = {
  id: string; source: InvSource; issue_id: string | null; cycle_id: string | null; reference: string | null; status: InvStatus; message: string | null;
  created_cedula: string | null; created_at: string; attempts: number; last_try_at: string | null; erp_tran: string | null;
  erp_num_comp: number | null; erp_num_sec: string | null; erp_total: number | null;
};
const FILTERS: { key: string; label: string; match: (s: InvStatus) => boolean }[] = [
  { key: "pendientes", label: "Pendientes", match: (s) => s === "pendiente" || s === "error" },
  { key: "enviados", label: "En el ERP", match: (s) => s === "enviado" || s === "existia" },
  { key: "anulados", label: "Anulados", match: (s) => s === "anulado" },
  { key: "todos", label: "Todos", match: () => true },
];
const Status = ({ s }: { s: keyof typeof INV_STATUS_LABEL }) => <span className={`status ${INV_STATUS_LABEL[s].cls}`}>{INV_STATUS_LABEL[s].text}</span>;
const n2 = (v: number, d = 2) => v.toLocaleString("es-EC", { minimumFractionDigits: d, maximumFractionDigits: d });
const q = (v: number) => v.toLocaleString("es-EC", { maximumFractionDigits: 4 });

/**
 * Bodega › En el ERP (administración): cada descargo y cada siembra con larva del ERP, grabados como egreso
 * (saeminv + saedmov), con su estado, el número que dio el ERP y lo que falló para reintentar.
 */
export default async function EgresosErpPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/bodega");
  const cid = membership.company_id;

  const res = await db.from("erp_inventory_sync")
    .select("id, source, issue_id, cycle_id, reference, status, message, created_cedula, created_at, attempts, last_try_at, erp_tran, erp_num_comp, erp_num_sec, erp_total")
    .eq("company_id", cid).order("created_at", { ascending: false }).range(0, 1999);
  const missing = res.error && ["42P01", "PGRST205"].includes(res.error.code ?? "");
  const rows = (res.data ?? []) as Row[];
  const settings = missing ? null : await invSettings(db, cid);

  const filter = FILTERS.find((f) => f.key === sp.estado) ?? FILTERS[0];
  const shown = rows.filter((r) => filter.match(r.status));
  const pending = rows.filter((r) => r.status === "pendiente" || r.status === "error").length;
  const preview = sp.vista === "1" && pending > 0 && settings?.mode !== "apagado" ? await syncIssues(db, cid, { preview: true }) : null;
  const base = `/bodega/erp${sp.estado ? `?estado=${sp.estado}` : ""}`;
  const href = (r: Row) => (r.issue_id ? `/bodega/descargo/${r.issue_id}` : r.cycle_id ? `/ciclos/${r.cycle_id}` : null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Bodega</h1>
          <p className="page-sub">Descargos y siembras grabados en el ERP como egreso de bodega, uno por uno en el momento de grabarlos. Lo que falla queda aquí con su motivo.</p>
        </div>
      </div>
      <BodegaTabs active="erp" isAdmin />
      <Flash ok={sp.ok} error={sp.error} />

      {missing || !settings ? (
        <div className="panel empty"><p>Falta ejecutar la migración <code>0042_descargos_erp.sql</code> en el editor SQL de Supabase.</p></div>
      ) : (
        <>
          <section className="panel" aria-labelledby="envio">
            <header className="panel-head">
              <h2 id="envio">Envío al ERP</h2>
              <span className={`status ${settings.mode === "activo" ? "verde" : settings.mode === "vista_previa" ? "amarillo" : "neutral"}`}>{INV_MODE_LABEL[settings.mode]}</span>
            </header>
            <p className="panel-body muted">Transacción {settings.tran} · tablas <code>saeminv</code> y <code>saedmov</code>. El modo y la transacción se cambian en <Link href="/ajustes#egresos-erp">Ajustes › Descargos en el ERP</Link>.</p>
            <div className="panel-actions">
              {pending > 0 && settings.mode !== "apagado" && <Link className="btn btn-ghost" href={`${base}${base.includes("?") ? "&" : "?"}vista=1`} scroll={false}>Ver vista previa</Link>}
              {pending > 0 && settings.mode === "activo" && (
                <form action={sendPendingMoves}>
                  <SubmitButton pending="Enviando…" confirm={`¿Grabar en el ERP ${pending} ${pending === 1 ? "movimiento pendiente" : "movimientos pendientes"}?`}>Enviar pendientes ({pending})</SubmitButton>
                </form>
              )}
            </div>
          </section>

          {preview && (
            <section className="panel" aria-labelledby="vista">
              <header className="panel-head">
                <h2 id="vista">Vista previa</h2>
                <Link className="btn btn-ghost btn-sm" href={base} scroll={false}>Cerrar</Link>
              </header>
              <p className={`panel-body ${preview.ok ? "muted" : "alert"}`}>{preview.message}</p>
              {preview.resultados.length > 0 && (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th scope="col">Movimiento</th><th scope="col">Producto</th><th scope="col">Centro de costo</th><th scope="col" className="hide-sm">Cuenta</th>
                        <th scope="col" className="num">Cantidad</th><th scope="col" className="num">Costo ERP</th><th scope="col" className="num">Total</th>
                        <th scope="col" className="num hide-sm">Saldo antes</th><th scope="col" className="num hide-sm">Saldo después</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.resultados.flatMap((r) => r.lineas.length === 0
                        ? [<tr key={r.sync_id}><td>{SOURCE_LABEL[r.source]} · {r.documento}</td><td colSpan={8}><Status s={r.estado} /><span className="cell-sub">{r.mensaje}</span></td></tr>]
                        : r.lineas.map((l, i) => (
                          <tr key={`${r.sync_id}-${i}`}>
                            <td>{i === 0 ? <>{SOURCE_LABEL[r.source]} · {r.documento}<span className="cell-sub">Secuencial {r.num_sec}</span></> : ""}</td>
                            <td>{l.nombre}<span className="cell-sub">{l.producto}</span></td>
                            <td>{l.centro ?? <span className="muted">sin centro</span>}</td>
                            <td className="hide-sm">{l.cuenta}</td>
                            <td className="num">{q(l.cantidad)}</td>
                            <td className="num">{n2(l.costo, 6)}{costoDistinto(l.costo_app, l.costo) && <span className="cell-sub">app {n2(l.costo_app!, 6)}</span>}</td>
                            <td className="num">{n2(l.total)}</td>
                            <td className="num hide-sm">{q(l.saldo_anterior)}</td>
                            <td className="num hide-sm">{q(l.saldo_nuevo)}</td>
                          </tr>
                        )))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <section className="panel" aria-labelledby="bitacora">
            <header className="panel-head">
              <h2 id="bitacora">Bitácora</h2>
              <nav className="chips" aria-label="Filtrar por estado">
                {FILTERS.map((f) => {
                  const c = rows.filter((r) => f.match(r.status)).length;
                  return <Link key={f.key} href={`/bodega/erp?estado=${f.key}`} aria-current={f.key === filter.key ? "true" : undefined}>{f.label} ({c})</Link>;
                })}
              </nav>
            </header>
            {shown.length === 0 ? (
              <p className="panel-body empty">{rows.length === 0 ? "Aún no hay movimientos. Aparecen aquí al grabar descargos y siembras." : "Nada en este filtro."}</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Movimiento</th><th scope="col" className="hide-sm">Grabado</th><th scope="col">Estado</th>
                      <th scope="col">En el ERP</th><th scope="col" className="hide-sm">Último intento</th><th scope="col"><span className="sr-only">Acción</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => {
                      const h = href(r);
                      return (
                        <tr key={r.id}>
                          <td>{SOURCE_LABEL[r.source]}{h ? <> · <Link href={h}>{r.reference?.replace(/^ACUIMACHALA (SIEMBRA )?/, "") ?? "ver"}</Link></> : <span className="cell-sub">{r.reference}</span>}</td>
                          <td className="hide-sm">{fmtDate(r.created_at.slice(0, 10))}{r.created_cedula && <span className="cell-sub">Cédula {r.created_cedula}</span>}</td>
                          <td><Status s={r.status} />{r.message && <span className="cell-sub">{r.message}</span>}</td>
                          <td>{r.erp_num_comp != null ? <>{r.erp_tran} {r.erp_num_sec}<span className="cell-sub">Comprobante {r.erp_num_comp}{r.erp_total != null ? ` · USD ${n2(Number(r.erp_total))}` : ""}</span></> : ""}</td>
                          <td className="hide-sm">{r.last_try_at ? fmtDate(r.last_try_at.slice(0, 10)) : ""}{r.attempts > 0 && <span className="cell-sub">{r.attempts} {r.attempts === 1 ? "intento" : "intentos"}</span>}</td>
                          <td className="row-actions">
                            {(r.status === "pendiente" || r.status === "error") && settings.mode === "activo" && (
                              <form action={sendPendingMoves}>
                                <input type="hidden" name="sync_id" value={r.id} />
                                <SubmitButton className="secondary small" pending="Enviando…">{r.status === "error" ? "Reintentar" : "Enviar"}</SubmitButton>
                              </form>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
