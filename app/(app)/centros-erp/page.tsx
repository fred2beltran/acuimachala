import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { requireCompany } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { countBy, MODE_LABEL, STATUS_LABEL, syncCostCenters, syncMode, type SyncRow, type SyncStatus } from "@/lib/centros-erp";
import { CostosTabs } from "../costos/CostosHead";
import { sendPending, setSyncMode } from "./actions";

export const metadata: Metadata = { title: "Centros de costo en el ERP" };
export const dynamic = "force-dynamic";

type Search = { estado?: string; vista?: string; ok?: string; error?: string };
const FILTERS: { key: string; label: string; match: (s: SyncStatus) => boolean }[] = [
  { key: "pendientes", label: "Pendientes", match: (s) => s === "pendiente" || s === "error" || s === "conflicto" },
  { key: "enviados", label: "En el ERP", match: (s) => s === "enviado" || s === "existia" },
  { key: "anulados", label: "Anulados", match: (s) => s === "anulado" },
  { key: "todos", label: "Todos", match: () => true },
];

const Status = ({ s }: { s: keyof typeof STATUS_LABEL }) => <span className={`status ${STATUS_LABEL[s].cls}`}>{STATUS_LABEL[s].text}</span>;

/**
 * Administración › Costos › Centros en el ERP: qué centros de costo de la app se crean en el ERP (saeccosn),
 * con qué datos, quién y cuándo, y qué respondió el ERP. Solo INSERT de lo que falta; nunca modifica ni borra.
 */
export default async function CentrosErpPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, connectionCode, activeConnection, connections } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;

  const q = db.from("erp_cost_center_sync")
    .select("id, code, parent_code, name, level, movement, start_date, status, message, created_cedula, created_at, attempts, last_try_at, sent_at, erp_order")
    .eq("company_id", cid);
  const res = await (connectionId ? q.eq("connection_id", connectionId) : q).order("level").order("code").range(0, 9999);
  const missing = res.error && ["42P01", "PGRST205"].includes(res.error.code ?? "");
  const rows = (res.data ?? []) as SyncRow[];
  const mode = missing ? null : await syncMode(db, cid, connectionId);
  const { data: settings } = connectionId
    ? await db.from("erp_connection_settings").select("erp_company, erp_branch, connection_id").eq("company_id", cid).eq("connection_id", connectionId).maybeSingle()
    : await db.from("inventory_settings").select("erp_company, erp_branch, connection_id").eq("company_id", cid).maybeSingle();

  const filter = FILTERS.find((f) => f.key === sp.estado) ?? FILTERS[0];
  const shown = rows.filter((r) => filter.match(r.status));
  const counts = countBy(rows.map((r) => ({ estado: r.status })));
  const pending = (counts.pendiente ?? 0) + (counts.error ?? 0);
  const preview = sp.vista === "1" && pending > 0 ? await syncCostCenters(db, cid, { preview: true, connectionId }) : null;
  const base = `/centros-erp${sp.estado ? `?estado=${sp.estado}` : ""}`;
  const erpCfgHref = connectionId ? `/ajustes/erp?conn=${connectionId}&tab=integracion` : "/ajustes/erp?tab=integracion";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Centros de costo en el ERP{" "}
            {connectionCode && <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />}
          </h1>
          <p className="page-sub">El árbol de centros de costo es único y se encola automáticamente en todas las conexiones (AZ y PL). Aquí ves el estado de envío en <b>{activeConnection?.database_name ?? connectionCode ?? "ERP"}</b>.</p>
        </div>
      </div>
      <CostosTabs active="/centros-erp" />
      <Flash ok={sp.ok} error={sp.error} />

      {missing ? (
        <div className="panel empty"><p>Falta ejecutar la migración <code>0041_centros_costo_erp.sql</code> en el editor SQL de Supabase.</p></div>
      ) : (
        <>
          <section className="panel" aria-labelledby="envio">
            <header className="panel-head">
              <h2 id="envio">Envío al ERP ({connectionCode ?? "ERP"})</h2>
              {mode && <span className={`status ${mode === "activo" ? "verde" : mode === "vista_previa" ? "amarillo" : "neutral"}`}>{MODE_LABEL[mode]}</span>}
            </header>
            <div className="panel-body stack">
              {!settings?.connection_id ? (
                <p className="alert">Primero configura la conexión en <Link href={erpCfgHref}>Configuración ERP</Link>.</p>
              ) : (
                <p className="muted">Tabla <code>saeccosn</code> · empresa {settings.erp_company} · sucursal {settings.erp_branch} · destino <b>{activeConnection?.database_name ?? connectionCode}</b> (<Link href={erpCfgHref}>Configuración ERP</Link>).</p>
              )}
              <form action={setSyncMode} className="page-actions">
                <label className="sr-only" htmlFor="cc-mode">Modo de envío</label>
                <select id="cc-mode" name="mode" defaultValue={mode ?? "vista_previa"}>
                  <option value="vista_previa">{MODE_LABEL.vista_previa}</option>
                  <option value="activo">{MODE_LABEL.activo}</option>
                  <option value="apagado">{MODE_LABEL.apagado}</option>
                </select>
                <SubmitButton className="secondary">Guardar</SubmitButton>
              </form>
            </div>
            <div className="panel-actions">
              {pending > 0 && <Link className="btn btn-ghost" href={`${base}${base.includes("?") ? "&" : "?"}vista=1`} scroll={false}>Ver vista previa</Link>}
              {pending > 0 && mode === "activo" && (
                <form action={sendPending}>
                  <SubmitButton pending="Enviando…" confirm={`¿Crear en el ERP ${pending} ${pending === 1 ? "centro de costo pendiente" : "centros de costo pendientes"}? Solo se agregan los que faltan.`}>
                    Enviar pendientes ({pending})
                  </SubmitButton>
                </form>
              )}
            </div>
            <p className="panel-foot">Vista previa lee el ERP sin escribir y muestra qué se crearía. En modo activo, lo que falle queda aquí con su motivo para reintentar.</p>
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
                        <th scope="col">Código</th><th scope="col">Nombre</th><th scope="col">Padre</th><th scope="col" className="num">Nivel</th>
                        <th scope="col" className="num">Mov.</th><th scope="col" className="hide-sm">Inicio</th><th scope="col" className="num hide-sm">Orden</th>
                        <th scope="col" className="hide-sm">Usuario</th><th scope="col">Resultado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.resultados.map((r) => (
                        <tr key={r.codigo}>
                          <td><code>{r.codigo}</code></td>
                          <td>{r.nombre}</td>
                          <td><code>{r.padre}</code></td>
                          <td className="num">{r.nivel}</td>
                          <td className="num">{r.movimiento}</td>
                          <td className="hide-sm">{r.inicio ? fmtDate(r.inicio) : ""}</td>
                          <td className="num hide-sm">{r.orden ?? ""}</td>
                          <td className="hide-sm">{r.usuario}</td>
                          <td><Status s={r.estado} />{r.estado !== "se_crearia" && <span className="cell-sub">{r.mensaje}</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="panel-foot">Además, cada fila lleva estado N, sucursal {settings?.erp_branch ?? "1"}, ciudad 0, proyecto e impresión N, porcentaje y distribución 0, y la fecha de hoy como fecha de creación.</p>
            </section>
          )}

          <section className="panel" aria-labelledby="bitacora">
            <header className="panel-head">
              <h2 id="bitacora">Bitácora</h2>
              <nav className="chips" aria-label="Filtrar por estado">
                {FILTERS.map((f) => {
                  const n = rows.filter((r) => f.match(r.status)).length;
                  return <Link key={f.key} href={`/centros-erp?estado=${f.key}`} aria-current={f.key === filter.key ? "true" : undefined}>{f.label} ({n})</Link>;
                })}
              </nav>
            </header>
            {shown.length === 0 ? (
              <p className="panel-body empty">{rows.length === 0 ? "Aún no hay centros de costo. Aparecen aquí al crear camaroneras, piscinas y corridas." : "Nada en este filtro."}</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Código ERP</th><th scope="col">Nombre</th><th scope="col" className="num">Nivel</th>
                      <th scope="col" className="hide-sm">Creado en la app</th><th scope="col">Estado</th><th scope="col" className="hide-sm">Último intento</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.id}>
                        <td><code>{r.code}</code><span className="cell-sub">Padre {r.parent_code}</span></td>
                        <td>{r.name}{r.start_date && <span className="cell-sub">Inicio {fmtDate(r.start_date)}</span>}</td>
                        <td className="num">{r.level}{r.movement ? " · mov." : ""}</td>
                        <td className="hide-sm">{fmtDate(r.created_at.slice(0, 10))}{r.created_cedula && <span className="cell-sub">Cédula {r.created_cedula}</span>}</td>
                        <td><Status s={r.status} />{r.message && r.status !== "pendiente" && <span className="cell-sub">{r.message}</span>}{r.erp_order != null && <span className="cell-sub">Orden {r.erp_order}</span>}</td>
                        <td className="hide-sm">{r.last_try_at ? fmtDate(r.last_try_at.slice(0, 10)) : ""}{r.attempts > 0 && <span className="cell-sub">{r.attempts} {r.attempts === 1 ? "intento" : "intentos"}</span>}</td>
                      </tr>
                    ))}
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
