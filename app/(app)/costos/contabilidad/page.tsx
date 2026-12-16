import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDateTime } from "@/lib/format";
import { parsePeriod, periodLabel } from "@/lib/costos";
import { costsReady, loadElements, loadMappings, periodStatus } from "@/lib/costos-data";
import { ERP_KEY_COOKIE } from "@/lib/erp-key";
import { SITE_URL } from "@/lib/site";
import {
  approveBatch, closePeriod, createApiKey, generateBatches, markPosted, reopenPeriod, resetBatch, revokeApiKey, saveMappings,
} from "../actions";
import { CostosHead, MissingMigration, STATUS_LABEL } from "../CostosHead";

export const metadata: Metadata = { title: "Cierre y ERP" };

type Search = { periodo?: string; ok?: string; error?: string; lote?: string };
const BATCH_STATUS: Record<string, { text: string; cls: string }> = {
  borrador: { text: "Borrador", cls: "neutral" },
  aprobado: { text: "Listo para el ERP", cls: "amarillo" },
  enviado: { text: "Enviado", cls: "amarillo" },
  contabilizado: { text: "Contabilizado", cls: "verde" },
  error: { text: "Rechazado por el ERP", cls: "rojo" },
};
const KIND: Record<string, string> = { costos: "Consumos", prorrateo: "Prorrateo", nic41: "Ajuste NIC 41", cosecha: "Cosecha" };

export default async function ContabilidadPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, connectionCode } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Cierre y ERP</h1><MissingMigration /></>;
  const cid = membership.company_id;

  const keysQuery = db.from("erp_api_keys").select("id, name, key_prefix, created_at, last_used_at, revoked_at").eq("company_id", cid);
  const periodsQuery = db.from("cost_periods").select("period, status, closed_at").eq("company_id", cid);
  const batchesQuery = db.from("journal_batches").select("*").eq("company_id", cid);
  const accountsQuery = db.from("erp_accounts").select("code", { count: "exact", head: true }).eq("company_id", cid);
  const [status, closedRes, batchesRes, elements, mappings, keysRes, accountsRes] = await Promise.all([
    periodStatus(db, cid, period, connectionId),
    (connectionId ? periodsQuery.eq("connection_id", connectionId) : periodsQuery).order("period", { ascending: false }).limit(24),
    (connectionId ? batchesQuery.eq("connection_id", connectionId) : batchesQuery).order("period", { ascending: false }).order("created_at", { ascending: false }).limit(30),
    loadElements(db, cid),
    loadMappings(db, cid),
    (connectionId ? keysQuery.eq("connection_id", connectionId) : keysQuery).order("created_at", { ascending: false }),
    connectionId ? accountsQuery.eq("connection_id", connectionId) : accountsQuery,
  ]);
  const batches = batchesRes.data ?? [];
  const keys = keysRes.data ?? [];
  const newKey = (await cookies()).get(ERP_KEY_COOKIE)?.value;
  const here = `/costos/contabilidad?periodo=${period.slice(0, 7)}`;
  const general = (id: string) => mappings.find((m) => m.cost_element_id === id && m.center_kind == null);
  const bridge = (id: string) => mappings.find((m) => m.cost_element_id === id && m.center_kind === "servicio");
  const lote = sp.lote ? batches.find((b) => b.id === sp.lote) : undefined;
  const lines = lote
    ? (await db.from("journal_lines").select("line_no, account_code, cost_center_code, debit, credit, description").eq("batch_id", lote.id).order("line_no").limit(2000)).data ?? []
    : [];
  const api = `${SITE_URL}/api/erp`;

  return (
    <>
      <CostosHead active="/costos/contabilidad" title="Cierre y ERP" sub="Cierre mensual, asientos para la contabilidad y conexión con el ERP" period={period} status={status} today={day} />
      {!sp.lote && <Flash ok={sp.ok} error={sp.error} />}
      {newKey && (
        <section className="notice amarillo stack" role="status">
          <p><b>Clave de servicio nueva.</b> Cópiala y guárdala en el ERP: no se volverá a mostrar.</p>
          <p><code className="secret">{newKey}</code></p>
        </section>
      )}

      <section className="panel" aria-labelledby="cierre">
        <header className="panel-head">
          <h2 id="cierre">Cierre de {periodLabel(period)}</h2>
          <span className={`status ${STATUS_LABEL[status].cls}`}>{STATUS_LABEL[status].text}</span>
        </header>
        <ol className="panel-body steps">
          <li><Link href={`/costos/prorrateo?periodo=${period.slice(0, 7)}`}>Prorratea</Link> los descargos sin centro de costo del mes.</li>
          <li>Cierra el mes: desde ese momento no se puede registrar ni editar nada con fecha de ese mes.</li>
          <li>Genera los asientos, revísalos y apruébalos. El ERP los toma por la API, o descargas el archivo y lo importas.</li>
          <li>Cuando el ERP confirma el asiento, el mes queda contabilizado y ya no se puede reabrir.</li>
        </ol>
        <div className="panel-actions action-row">
          {status === "abierto" && (
            <form action={closePeriod}>
              <input type="hidden" name="periodo" value={period.slice(0, 7)} />
              <input type="hidden" name="volver" value={here} />
              <SubmitButton pending="Cerrando…" confirm={`¿Cerrar ${periodLabel(period)}? No se podrá registrar ni editar con fechas de ese mes hasta reabrirlo.`}>Cerrar el mes</SubmitButton>
            </form>
          )}
          {status === "cerrado" && (
            <form action={reopenPeriod}>
              <input type="hidden" name="periodo" value={period.slice(0, 7)} />
              <input type="hidden" name="volver" value={here} />
              <SubmitButton className="secondary" pending="Reabriendo…">Reabrir el mes</SubmitButton>
            </form>
          )}
          {status !== "exportado" && (
            <form action={generateBatches}>
              <input type="hidden" name="periodo" value={period.slice(0, 7)} />
              <input type="hidden" name="volver" value={here} />
              <SubmitButton className={status === "abierto" ? "secondary" : undefined} pending="Generando…">Generar asientos</SubmitButton>
            </form>
          )}
        </div>
        {(closedRes.data ?? []).length > 0 && (
          <p className="panel-foot">
            Meses cerrados: {(closedRes.data ?? []).filter((p) => p.status !== "abierto").map((p) => `${periodLabel(p.period)} (${STATUS_LABEL[p.status as keyof typeof STATUS_LABEL].text.toLowerCase()})`).join(" · ") || "ninguno"}
          </p>
        )}
      </section>

      <section className="panel" aria-labelledby="lotes">
        <header className="panel-head"><h2 id="lotes">Lotes de asientos</h2><span className="count">{batches.length}</span></header>
        {batches.length === 0 ? <p className="panel-note">Todavía no hay asientos. Genera los del mes con el botón de arriba.</p> : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Período</th>
                  <th scope="col">Tipo</th>
                  <th scope="col">Estado</th>
                  <th scope="col" className="num">Debe</th>
                  <th scope="col" className="num hide-sm">Haber</th>
                  <th scope="col" className="hide-sm">Asiento ERP</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => {
                  const st = BATCH_STATUS[b.status] ?? { text: b.status, cls: "neutral" };
                  return (
                    <tr key={b.id}>
                      <td>{periodLabel(b.period)}</td>
                      <td>{KIND[b.kind] ?? b.kind}</td>
                      <td><span className={`status ${st.cls}`}>{st.text}</span>{b.error ? <span className="cell-sub">{b.error}</span> : null}</td>
                      <td className="num">{fmt(Number(b.total_debit), 2)}</td>
                      <td className="num hide-sm">{fmt(Number(b.total_credit), 2)}</td>
                      <td className="hide-sm">{b.erp_document_id ?? <span className="muted">—</span>}</td>
                      <td className="row-actions">
                        <Link href={`${here}&lote=${b.id}`} scroll={false} className="btn btn-ghost btn-sm">Ver</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <form action={saveMappings} className="panel" aria-labelledby="cuentas">
        <header className="panel-head">
          <h2 id="cuentas">Cuentas contables</h2>
          <span className="panel-meta">{accountsRes.count ? `${accountsRes.count} cuentas sincronizadas desde el ERP` : "Plan de cuentas sin sincronizar"}</span>
        </header>
        <p className="panel-note">
          Código de la cuenta del ERP para cada elemento. <b>Cuenta del centro</b>: donde se acumula el costo de las corridas (activos biológicos en proceso) o el gasto. <b>Contrapartida</b>: inventario, cuentas por pagar, nómina o depreciación acumulada. <b>Cuenta puente</b>: la de los centros de servicio, comunes y administrativos antes del prorrateo (si se deja vacía, usan la cuenta del centro).
        </p>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th scope="col">Elemento</th><th scope="col">Cuenta del centro</th><th scope="col">Contrapartida</th><th scope="col">Cuenta puente</th></tr></thead>
            <tbody>
              {elements.map((e) => (
                <tr key={e.id}>
                  <th scope="row">{e.name}<span className="cell-sub">{e.code}{e.behavior === "gasto_periodo" ? " · gasto del período" : ""}</span></th>
                  <td><input name={`debe_${e.id}`} defaultValue={general(e.id)?.debit_account ?? ""} aria-label={`Cuenta del centro para ${e.name}`} className="input-account" /></td>
                  <td><input name={`haber_${e.id}`} defaultValue={general(e.id)?.credit_account ?? ""} aria-label={`Contrapartida para ${e.name}`} className="input-account" /></td>
                  <td><input name={`puente_${e.id}`} defaultValue={bridge(e.id)?.debit_account ?? ""} aria-label={`Cuenta puente para ${e.name}`} className="input-account" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="panel-actions"><SubmitButton>Guardar cuentas</SubmitButton></div>
      </form>

      <section className="panel" aria-labelledby="api">
        <header className="panel-head">
          <h2 id="api">Conexión con el ERP{connectionCode ? ` · ${connectionCode}` : ""}</h2>
          <Link href={connectionId ? `/ajustes/erp?conn=${connectionId}&tab=api` : "/ajustes/erp?tab=api"} className="btn btn-ghost btn-sm">
            Administrar en Configuración ERP
          </Link>
        </header>
        <p className="panel-note">
          Funciona con cualquier ERP. Si tiene API, usa una clave de servicio con estas rutas (cabecera <code>Authorization: Bearer &lt;clave&gt;</code>). Si no, descarga cada lote en CSV o Excel y márcalo como contabilizado con el número de asiento.
        </p>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th scope="col">Ruta</th><th scope="col">Para qué</th></tr></thead>
            <tbody>
              <tr><td><code>GET {api}/batches?status=aprobado</code></td><td className="cell-wrap">Lotes listos para contabilizar, con sus líneas</td></tr>
              <tr><td><code>POST {api}/batches/&#123;id&#125;/ack</code></td><td className="cell-wrap">Confirma el asiento: <code>{`{"idempotency_key", "erp_document_id"}`}</code> o <code>{`{"idempotency_key", "error"}`}</code></td></tr>
              <tr><td><code>PUT {api}/accounts</code></td><td className="cell-wrap">Sincroniza el plan de cuentas: <code>{`[{"code", "name", "postable"}]`}</code></td></tr>
              <tr><td><code>GET · PUT {api}/cost-centers</code></td><td className="cell-wrap">Lee el árbol o asigna el código del ERP: <code>{`[{"path", "erp_code"}]`}</code></td></tr>
              <tr><td><code>GET {api}/cycles/&#123;id&#125;/cost</code></td><td className="cell-wrap">Costo acumulado, libras y costo por libra de una corrida</td></tr>
            </tbody>
          </table>
        </div>
        {keys.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Clave</th><th scope="col" className="hide-sm">Creada</th><th scope="col">Último uso</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <th scope="row">{k.name}<span className="cell-sub">{k.key_prefix}…</span></th>
                    <td className="hide-sm">{fmtDateTime(k.created_at)}</td>
                    <td>{k.revoked_at ? <span className="status neutral">Revocada</span> : k.last_used_at ? fmtDateTime(k.last_used_at) : <span className="muted">Nunca</span>}</td>
                    <td className="row-actions">
                      {!k.revoked_at && (
                        <form action={revokeApiKey}>
                          <input type="hidden" name="id" value={k.id} />
                          <SubmitButton className="danger-ghost small" pending="Revocando…" confirm={`¿Revocar la clave ${k.name}? El ERP dejará de conectarse con ella.`}>Revocar</SubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <form action={createApiKey} className="panel-actions action-row">
          <label className="sr-only" htmlFor="key-name">Nombre de la clave</label>
          <input id="key-name" name="name" placeholder="Nombre (p. ej. ERP contable)" required />
          <SubmitButton pending="Creando…">Crear clave de servicio</SubmitButton>
        </form>
      </section>

      {lote && (
        <Drawer title={`${KIND[lote.kind] ?? lote.kind} · ${periodLabel(lote.period)}`} closeHref={here}>
          <Flash ok={sp.ok} error={sp.error} />
          <p>
            <span className={`status ${(BATCH_STATUS[lote.status] ?? BATCH_STATUS.borrador).cls}`}>{(BATCH_STATUS[lote.status] ?? BATCH_STATUS.borrador).text}</span>{" "}
            Debe {fmt(Number(lote.total_debit), 2)} · Haber {fmt(Number(lote.total_credit), 2)}
          </p>
          {lines.some((l) => !l.account_code) && <p className="alert">Hay líneas sin cuenta. Completa las cuentas contables y vuelve a generar los asientos.</p>}
          <div className="page-actions">
            <a className="btn btn-ghost btn-sm" href={`/costos/lotes/${lote.id}?formato=csv`}>Descargar CSV</a>
            <a className="btn btn-ghost btn-sm" href={`/costos/lotes/${lote.id}?formato=xlsx`}>Descargar Excel</a>
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Cuenta</th><th scope="col">Centro</th><th scope="col" className="num">Debe</th><th scope="col" className="num">Haber</th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.line_no}>
                    <td className={l.account_code ? undefined : "cell-bad"}>{l.account_code ?? "Sin cuenta"}<span className="cell-sub">{l.description}</span></td>
                    <td>{l.cost_center_code}</td>
                    <td className="num">{Number(l.debit) ? fmt(Number(l.debit), 2) : ""}</td>
                    <td className="num">{Number(l.credit) ? fmt(Number(l.credit), 2) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {lote.status === "borrador" && (
            <form action={approveBatch} className="form-stack">
              <input type="hidden" name="id" value={lote.id} />
              <input type="hidden" name="volver" value={`${here}&lote=${lote.id}`} />
              <SubmitButton pending="Aprobando…">Aprobar para el ERP</SubmitButton>
            </form>
          )}
          {["aprobado", "enviado", "error"].includes(lote.status) && (
            <>
              <form action={markPosted} className="form-stack">
                <input type="hidden" name="id" value={lote.id} />
                <input type="hidden" name="volver" value={`${here}&lote=${lote.id}`} />
                <label>Número de asiento en el ERP<input name="erp_document_id" required autoComplete="off" /></label>
                <SubmitButton pending="Guardando…" confirm="Al marcarlo contabilizado el mes queda bloqueado definitivamente. ¿Continuar?">Marcar como contabilizado</SubmitButton>
              </form>
              <form action={resetBatch} className="form-stack drawer-danger">
                <input type="hidden" name="id" value={lote.id} />
                <input type="hidden" name="volver" value={`${here}&lote=${lote.id}`} />
                <SubmitButton className="secondary" pending="Guardando…">Devolver a borrador</SubmitButton>
              </form>
            </>
          )}
        </Drawer>
      )}
    </>
  );
}
