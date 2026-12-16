import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { requireCompany } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { checkErpCosts, costoDistinto, ING_MODE_LABEL, INV_MODE_LABEL, INV_STATUS_LABEL, invSettings, modeFor, SOURCE_LABEL, syncIssues, type InvSource, type InvStatus } from "@/lib/descargos-erp";
import { BodegaTabs } from "../BodegaTabs";
import { checkCostsNow, sendPendingMoves } from "./actions";

export const metadata: Metadata = { title: "Egresos en el ERP" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Search = { estado?: string; vista?: string; ok?: string; error?: string };
type Row = {
  id: string; source: InvSource; issue_id: string | null; cycle_id: string | null; harvest_id?: string | null; reference: string | null; status: InvStatus; message: string | null;
  created_cedula: string | null; created_at: string; attempts: number; last_try_at: string | null; erp_tran: string | null;
  erp_num_comp: number | null; erp_num_sec: string | null; erp_total: number | null;
  cost_changed_at?: string | null; cost_alert?: string | null;
};
type Change = {
  id: string; sync_id: string; source: InvSource; issue_id: string | null; cycle_id: string | null; item_code: string; item_name: string | null; qty: number | null;
  old_unit_cost: number | null; new_unit_cost: number; old_amount: number | null; new_amount: number | null; status: "aplicado" | "alerta"; reason: string | null; detected_at: string;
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
  const { supabase: db, membership, connectionId, connectionCode, activeConnection, connections } = await requireCompany();
  if (membership.role !== "admin") redirect("/bodega");
  const cid = membership.company_id;

  // Costo recalculado por el ERP (0044): se relee solo cada 30 minutos al abrir esta pantalla, estrictamente en la conexión activa.
  const pre = await invSettings(db, cid, connectionId);
  const costs = pre && pre.mode !== "apagado" ? await checkErpCosts(db, cid, { connectionId }) : null;
  const cols = "id, source, issue_id, cycle_id, reference, status, message, created_cedula, created_at, attempts, last_try_at, erp_tran, erp_num_comp, erp_num_sec, erp_total";
  const list = (c: string) => {
    const q = db.from("erp_inventory_sync").select(c).eq("company_id", cid);
    return (connectionId ? q.eq("connection_id", connectionId) : q).order("created_at", { ascending: false }).range(0, 1999);
  };
  let res: { data: unknown[] | null; error: { code?: string } | null } = await list(`${cols}, cost_changed_at, cost_alert, harvest_id`);
  if (res.error) res = await list(`${cols}, cost_changed_at, cost_alert`);
  const has0044 = !res.error;
  if (res.error) res = await list(cols);
  const missing = res.error && ["42P01", "PGRST205"].includes(res.error.code ?? "");
  const rows = (res.data ?? []) as unknown as Row[];
  const settings = missing ? null : pre;
  const changesQ = db.from("erp_cost_changes").select("id, sync_id, source, issue_id, cycle_id, item_code, item_name, qty, old_unit_cost, new_unit_cost, old_amount, new_amount, status, reason, detected_at").eq("company_id", cid);
  const [changesRes, checkedRes] = has0044
    ? await Promise.all([
        (connectionId ? changesQ.eq("connection_id", connectionId) : changesQ).order("detected_at", { ascending: false }).limit(50),
        connectionId
          ? db.from("erp_connection_settings").select("erp_cost_checked_at").eq("company_id", cid).eq("connection_id", connectionId).maybeSingle()
          : db.from("inventory_settings").select("erp_cost_checked_at").eq("company_id", cid).maybeSingle(),
      ])
    : [null, null];
  const changes = (changesRes?.data ?? []) as Change[];
  const checkedAt = (checkedRes?.data?.erp_cost_checked_at as string | null | undefined) ?? null;
  const alerts = rows.filter((r) => r.cost_alert && (r.status === "enviado" || r.status === "existia")).length;

  // Cosechas (0049): la corrida de cada una, para el enlace.
  const harvestIds = rows.map((r) => r.harvest_id).filter((x): x is string => !!x);
  const harvestCycle = new Map(harvestIds.length
    ? (((await db.from("harvests").select("id, cycle_id").in("id", harvestIds)).data ?? []) as { id: string; cycle_id: string }[]).map((h) => [h.id, h.cycle_id])
    : []);
  const rowMode = (r: Row) => (settings ? modeFor(settings, r.source) : "apagado");

  const filter = FILTERS.find((f) => f.key === sp.estado) ?? FILTERS[0];
  const shown = rows.filter((r) => filter.match(r.status));
  const pendRows = rows.filter((r) => (r.status === "pendiente" || r.status === "error") && rowMode(r) !== "apagado");
  const pending = pendRows.length;
  const sendable = pendRows.filter((r) => rowMode(r) === "activo").length;
  const preview = sp.vista === "1" && pending > 0 ? await syncIssues(db, cid, { preview: true, connectionId }) : null;
  const base = `/bodega/erp${sp.estado ? `?estado=${sp.estado}` : ""}`;
  const erpCfgHref = connectionId ? `/ajustes/erp?conn=${connectionId}&tab=integracion` : "/ajustes/erp?tab=integracion";
  const href = (r: Row) => (r.issue_id ? `/bodega/descargo/${r.issue_id}` : r.cycle_id ? `/ciclos/${r.cycle_id}`
    : r.harvest_id && harvestCycle.get(r.harvest_id) ? `/ciclos/${harvestCycle.get(r.harvest_id)}` : null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Bodega · En el ERP{" "}
            {connectionCode && <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />}
          </h1>
          <p className="page-sub">Movimientos de inventario sincronizados únicamente con el ERP de la conexión activa ({activeConnection?.database_name ?? connectionCode ?? "ERP"}).</p>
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
              <h2 id="envio">Envío al ERP ({connectionCode ?? "ERP"})</h2>
              <span className={`status ${settings.mode === "activo" ? "verde" : settings.mode === "vista_previa" ? "amarillo" : "neutral"}`}>{INV_MODE_LABEL[settings.mode]}</span>
            </header>
            <p className="panel-body muted">Descargos y siembras: egreso {settings.tran} · tablas <code>saeminv</code> y <code>saedmov</code>. El modo y la transacción se cambian en <Link href={erpCfgHref}>Configuración ERP › Inventario y centros</Link>.</p>
            {settings.ingMode && (
              <p className="panel-body muted">Cosechas: ingreso {settings.ingTran} a la bodega {settings.ingBodega} · <span className={`status ${settings.ingMode === "activo" ? "verde" : settings.ingMode === "vista_previa" ? "amarillo" : "neutral"}`}>{ING_MODE_LABEL[settings.ingMode]}</span>. Se cambia en <Link href={erpCfgHref}>Configuración ERP › Inventario y centros</Link>.</p>
            )}
            <div className="panel-actions">
              {pending > 0 && <Link className="btn btn-ghost" href={`${base}${base.includes("?") ? "&" : "?"}vista=1`} scroll={false}>Ver vista previa</Link>}
              {sendable > 0 && (
                <form action={sendPendingMoves}>
                  <SubmitButton pending="Enviando…" confirm={`¿Grabar en el ERP ${sendable} ${sendable === 1 ? "movimiento pendiente" : "movimientos pendientes"}?`}>Enviar pendientes ({sendable})</SubmitButton>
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
                        <th scope="col" className="num">Cantidad</th><th scope="col" className="num">Costo</th><th scope="col" className="num">Total</th>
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

          <section className="panel" aria-labelledby="costo-erp">
            <header className="panel-head">
              <h2 id="costo-erp">Costo del ERP</h2>
              {has0044 && <span className={`status ${alerts ? "rojo" : "verde"}`}>{alerts ? `${alerts} con alerta` : "Al día"}</span>}
            </header>
            {!has0044 ? (
              <p className="panel-body muted">Falta ejecutar la migración <code>0044_costo_erp_recalculado.sql</code> para traer el costo que recalcula el ERP.</p>
            ) : (
              <>
                <p className="panel-body muted">
                  El costo lo manda el ERP: cuando recalcula el costo promedio, la app actualiza el descargo o la siembra, su costo en la corrida, el prorrateo y el diario del mes.
                  {" "}{checkedAt ? <>Última revisión: {new Date(checkedAt).toLocaleString("es-EC", { timeZone: "America/Guayaquil", dateStyle: "short", timeStyle: "short" })}.</> : "Aún no se ha revisado."}
                </p>
                {costs && !costs.ok && costs.ran === false && costs.message && <p className="panel-body alert">{costs.message}</p>}
                {settings.mode !== "apagado" && (
                  <div className="panel-actions">
                    <form action={checkCostsNow}><SubmitButton className="secondary" pending="Revisando…">Revisar costos del ERP</SubmitButton></form>
                  </div>
                )}
                {changes.length > 0 && (
                  <div className="table-wrap">
                    <table className="data">
                      <thead>
                        <tr>
                          <th scope="col">Movimiento</th><th scope="col">Producto</th><th scope="col" className="num">Costo antes</th><th scope="col" className="num">Costo ERP</th>
                          <th scope="col" className="num">Total antes</th><th scope="col" className="num">Total ahora</th><th scope="col">Estado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {changes.map((c) => {
                          const row = rows.find((r) => r.id === c.sync_id);
                          const h = c.issue_id ? `/bodega/descargo/${c.issue_id}` : c.cycle_id ? `/ciclos/${c.cycle_id}` : null;
                          const label = row?.reference?.replace(/^ACUIMACHALA (SIEMBRA )?/, "") ?? "ver";
                          return (
                            <tr key={c.id}>
                              <td>{SOURCE_LABEL[c.source]} · {h ? <Link href={h}>{label}</Link> : label}<span className="cell-sub">{fmtDate(c.detected_at.slice(0, 10))}</span></td>
                              <td>{c.item_name ?? c.item_code}<span className="cell-sub">{c.item_code}{c.qty != null ? ` · ${q(Number(c.qty))}` : ""}</span></td>
                              <td className="num">{c.old_unit_cost != null ? n2(Number(c.old_unit_cost), 4) : ""}</td>
                              <td className="num">{n2(Number(c.new_unit_cost), 4)}</td>
                              <td className="num">{c.old_amount != null ? n2(Number(c.old_amount)) : ""}</td>
                              <td className="num">{c.status === "aplicado" && c.new_amount != null ? n2(Number(c.new_amount)) : c.old_amount != null ? n2(Number(c.old_amount)) : ""}</td>
                              <td>{c.status === "aplicado" ? <span className="status verde">Actualizado</span> : <><span className="status rojo">Alerta</span><span className="cell-sub">{c.reason}</span></>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>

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
                          <td>{SOURCE_LABEL[r.source] ?? r.source}{h ? <> · <Link href={h}>{r.reference?.replace(/^ACUIMACHALA (SIEMBRA )?/, "") ?? "ver"}</Link></> : <span className="cell-sub">{r.reference}</span>}</td>
                          <td className="hide-sm">{fmtDate(r.created_at.slice(0, 10))}{r.created_cedula && <span className="cell-sub">Cédula {r.created_cedula}</span>}</td>
                          <td>
                            <Status s={r.status} />{r.message && <span className="cell-sub">{r.message}</span>}
                            {r.cost_alert && <span className="cell-sub error">{r.cost_alert}</span>}
                            {!r.cost_alert && r.cost_changed_at && <span className="cell-sub">Costo actualizado desde el ERP el {fmtDate(r.cost_changed_at.slice(0, 10))}</span>}
                          </td>
                          <td>{r.erp_num_comp != null ? <>{r.erp_tran} {r.erp_num_sec}<span className="cell-sub">Comprobante {r.erp_num_comp}{r.erp_total != null ? ` · USD ${n2(Number(r.erp_total))}` : ""}</span></> : ""}</td>
                          <td className="hide-sm">{r.last_try_at ? fmtDate(r.last_try_at.slice(0, 10)) : ""}{r.attempts > 0 && <span className="cell-sub">{r.attempts} {r.attempts === 1 ? "intento" : "intentos"}</span>}</td>
                          <td className="row-actions">
                            {(r.status === "pendiente" || r.status === "error") && rowMode(r) === "activo" && (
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
