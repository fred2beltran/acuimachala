import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { requireCompany } from "@/lib/data";
import { fmtDateTime } from "@/lib/format";
import { erpConnectionTone, isPrivateHost } from "@/lib/conexiones";
import { MODE_LABEL, type SyncMode } from "@/lib/centros-erp";
import { ING_MODE_LABEL, INV_MODE_LABEL, type InvMode } from "@/lib/descargos-erp";
import { ASTO_MODE_LABEL, DEFAULT_TIDU, INTEGRACION_LABEL, integracionDe, type Integracion } from "@/lib/diarios-erp";
import { SOURCES, type Source } from "@/lib/diarios";
import { ERP_KEY_COOKIE } from "@/lib/erp-key";
import { ConnectionForm, type ConnectionView } from "../ConnectionForm";
import { deleteConnection, testSavedConnection } from "../conexiones-actions";
import {
  createErpApiKey,
  revokeErpApiKey,
  saveErpAstoSettings,
  saveErpCentrosMode,
  saveErpGeneral,
  saveErpGlobalAccounts,
  saveErpIngSettings,
  saveErpInvSettings,
  saveErpWarehouse,
} from "./actions";

export const metadata: Metadata = { title: "Configuración ERP" };
export const dynamic = "force-dynamic";

type TabKey = "conexion" | "integracion" | "diarios" | "api" | "firewall";
const TABS: { key: TabKey; label: string }[] = [
  { key: "conexion", label: "Conexiones y bodegas" },
  { key: "integracion", label: "Inventario y centros" },
  { key: "diarios", label: "Diarios y cuentas" },
  { key: "api", label: "Claves API" },
  { key: "firewall", label: "Firewall ERP" },
];

type Search = { conn?: string; tab?: string; conexion?: string; ok?: string; error?: string };

export default async function ErpSettingsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, allConnections } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;

  const tab: TabKey = TABS.some((t) => t.key === sp.tab) ? (sp.tab as TabKey) : "conexion";

  // Lectura de conexiones con metadatos (sin exponer secretos cifrados).
  const BASE_COLS = "id, name, code, is_default, host, port, database_name, username, ssl_mode, last_test_at, last_test_ok, last_test_message";
  const connRes = await db
    .from("db_connections")
    .select(`${BASE_COLS}, mode, agent_url, agent_key_enc, cf_access_client_id, cf_access_secret_enc`)
    .eq("company_id", cid)
    .order("is_default", { ascending: false })
    .order("created_at");

  type ConnRow = ConnectionView & {
    code: string | null;
    is_default: boolean;
    last_test_at: string | null;
    last_test_ok: boolean | null;
    last_test_message: string | null;
  };
  const conns: ConnRow[] = ((connRes.data ?? []) as any[]).map(({ agent_key_enc, cf_access_secret_enc, ...x }) => ({
    ...x,
    mode: x.mode ?? "directa",
    has_agent_key: !!agent_key_enc,
    has_cf_secret: !!cf_access_secret_enc,
  }));

  const selected =
    conns.find((c) => c.id === sp.conn) ??
    conns.find((c) => c.id === connectionId) ??
    conns[0] ??
    null;

  const selectedId = selected?.id ?? "";
  const selectedCode = selected?.code?.trim().toUpperCase() || selected?.name || "ERP";
  const selectedTone = erpConnectionTone(allConnections, selected?.id ?? null);
  const connNameById = new Map(conns.map((c) => [c.id, c.code || c.name]));

  const [settingsRes, whRes, farmsRes, prodAccCountRes, keysRes, auditRes] = await Promise.all([
    selectedId
      ? db.from("erp_connection_settings").select("*").eq("company_id", cid).eq("connection_id", selectedId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    selectedId
      ? db.from("warehouses").select("*").eq("company_id", cid).eq("connection_id", selectedId).order("name")
      : Promise.resolve({ data: [], error: null }),
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    selectedId
      ? db.from("product_accounts").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("connection_id", selectedId)
      : Promise.resolve({ count: 0, error: null }),
    selectedId
      ? db.from("erp_api_keys").select("id, name, key_prefix, created_at, last_used_at, revoked_at").eq("company_id", cid).eq("connection_id", selectedId).order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    db
      .from("erp_security_audit")
      .select("id, created_at, module, action, entity_type, record_connection_id, target_connection_id, active_connection_id, reason")
      .eq("company_id", cid)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  const st = (settingsRes.data ?? {}) as Record<string, any>;
  const integ = integracionDe(st.erp_asto_integracion);
  const warehouses = (whRes.data ?? []) as { id: string; erp_code: string; name: string; farm_id: string | null; active: boolean }[];
  const farmList = (farmsRes.data ?? []) as { id: string; code: string; name: string }[];
  const prodAccCount = prodAccCountRes.count ?? 0;
  const apiKeys = (keysRes.data ?? []) as { id: string; name: string; key_prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null }[];
  const audits = (auditRes.data ?? []) as {
    id: string;
    created_at: string;
    module: string;
    action: string;
    entity_type: string;
    record_connection_id: string | null;
    target_connection_id: string | null;
    active_connection_id: string | null;
    reason: string;
  }[];

  const newKey = (await cookies()).get(ERP_KEY_COOKIE)?.value ?? null;
  const hasCipherKey = (process.env.CONEXIONES_CLAVE ?? "").trim().length >= 32;
  const editing = sp.conexion === "nueva" ? null : conns.find((x) => x.id === sp.conexion);
  const baseHref = (nextConn: string, nextTab: TabKey) => `/ajustes/erp?conn=${nextConn}&tab=${nextTab}`;
  const returnTo = selectedId ? baseHref(selectedId, tab) : `/ajustes/erp?tab=${tab}`;

  const farmSelect = (value: string | null) => (
    <select name="farm_id" defaultValue={value ?? ""}>
      <option value="">—</option>
      {farmList.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
    </select>
  );

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Configuración ERP</h1>
          <p className="page-sub">
            Módulo centralizado para administrar credenciales, bodegas, integración contable y Firewall ERP de forma independiente por conexión.
          </p>
        </div>
        <div className="page-actions">
          <Link href="/ajustes" className="btn btn-ghost">Volver a Ajustes</Link>
          <Link href={`${returnTo}&conexion=nueva#conexiones`} scroll={false} className="btn">Nueva conexión</Link>
        </div>
      </header>

      <Flash ok={sp.ok} error={sp.error} />

      {/* Selector superior de conexión ERP (AZ | PL) */}
      {conns.length > 0 && (
        <section className="panel" aria-label="Elegir conexión ERP a configurar">
          <div className="panel-body" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.75rem" }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
              <span className="small muted" style={{ marginRight: "0.25rem" }}>Configurando conexión:</span>
              {conns.map((c) => {
                const isSel = c.id === selected?.id;
                const cTone = erpConnectionTone(allConnections, c.id);
                return (
                  <Link
                    key={c.id}
                    href={baseHref(c.id, tab)}
                    className={`btn btn-sm ${isSel ? "" : "btn-ghost"}`}
                    aria-current={isSel ? "true" : undefined}
                    style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}
                  >
                    <span className={`erp-bar-dot erp-dot--${cTone}`} aria-hidden="true" />
                    <strong>{c.code || c.name}</strong>
                    {c.name.toUpperCase() !== (c.code ?? "").toUpperCase() && <span>· {c.name}</span>}
                    {c.is_default && <span className="small" style={{ opacity: 0.8 }}>(Principal)</span>}
                  </Link>
                );
              })}
            </div>
            {selected && (
              <div className="small muted" style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span className={`erp-bar-dot erp-dot--${selectedTone}`} aria-hidden="true" />
                <span>
                  Editando <b>{selectedCode}</b> ({selected.database_name}) ·{" "}
                  {selected.last_test_ok === true ? "Conexión verificada" : selected.last_test_ok === false ? "Última prueba falló" : "Sin probar"}
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      <nav className="page-tabs" aria-label="Secciones de configuración ERP">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={selectedId ? baseHref(selectedId, t.key) : `/ajustes/erp?tab=${t.key}`}
            aria-current={tab === t.key ? "page" : undefined}
          >
            {t.label}
            {t.key === "firewall" && audits.length > 0 && <span className="count" style={{ marginLeft: "0.35rem" }}>{audits.length}</span>}
          </Link>
        ))}
      </nav>

      {/* ==================== TAB 1: CONEXIONES Y BODEGAS ==================== */}
      {tab === "conexion" && (
        <>
          <section className="panel" aria-labelledby="conexiones-t" id="conexiones">
            <header className="panel-head">
              <h2 id="conexiones-t">Conexiones ERP de {membership.companies.name}</h2>
              <span className="panel-meta">{conns.length === 1 ? "1 conexión" : `${conns.length} conexiones`}</span>
            </header>
            <p className="panel-note">
              Cada conexión apunta a su propia base de datos PostgreSQL del ERP con prefijo independiente (ej. <b>AZ</b> y <b>PL</b>). Las contraseñas se cifran en servidor y nunca regresan al navegador.
            </p>
            {!hasCipherKey && (
              <div className="panel-body">
                <div className="notice amarillo stack" role="status">
                  <b>Falta la clave de cifrado del servidor</b>
                  <p className="small-note">Configura <code>CONEXIONES_CLAVE</code> (32+ caracteres) en Vercel y en <code>.env.local</code>.</p>
                </div>
              </div>
            )}
            {conns.length > 0 && (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Prefijo</th>
                      <th scope="col">Conexión y destino</th>
                      <th scope="col" className="hide-sm">Usuario</th>
                      <th scope="col">Última prueba</th>
                      <th scope="col"><span className="sr-only">Acciones</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {conns.map((x) => {
                      const xTone = erpConnectionTone(allConnections, x.id);
                      return (
                        <tr key={x.id}>
                          <td>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                              <span className={`erp-bar-dot erp-dot--${xTone}`} aria-hidden="true" />
                              <b>{x.code || x.name}</b>
                            </span>
                            {x.is_default && <span className="cell-sub">Principal</span>}
                          </td>
                          <th scope="row">
                            {x.name}
                            <span className="cell-sub">{x.host}:{x.port} · {x.database_name}{x.ssl_mode !== "disable" ? " · SSL" : ""}</span>
                            {x.mode === "agente" && x.agent_url && <span className="cell-sub">Por agente · {x.agent_url.replace(/^https?:\/\//, "")}</span>}
                          </th>
                          <td className="hide-sm">{x.username}</td>
                          <td className="cell-wrap">
                            {x.last_test_at == null ? <span className="status neutral">Sin probar</span>
                              : x.last_test_ok ? <span className="status verde">Correcta</span>
                              : <span className="status rojo">Falló</span>}
                            {x.last_test_at && <span className="cell-sub">{fmtDateTime(x.last_test_at)}{!x.last_test_ok && x.last_test_message ? ` · ${x.last_test_message}` : ""}</span>}
                          </td>
                          <td className="row-actions">
                            <div className="conn-actions">
                              <form action={testSavedConnection}>
                                <input type="hidden" name="id" value={x.id} />
                                <input type="hidden" name="return_to" value={baseHref(x.id, "conexion")} />
                                <SubmitButton className="secondary small" pending="Probando…">Probar</SubmitButton>
                              </form>
                              <Link href={`${baseHref(x.id, "conexion")}&conexion=${x.id}#conexiones`} scroll={false} className="btn btn-ghost btn-sm">Editar</Link>
                              <form action={deleteConnection}>
                                <input type="hidden" name="id" value={x.id} />
                                <input type="hidden" name="return_to" value="/ajustes/erp?tab=conexion" />
                                <SubmitButton className="danger-ghost small" pending="Eliminando…" confirm={`¿Eliminar la conexión ${x.name}? Se borrarán sus credenciales guardadas.`}>Eliminar</SubmitButton>
                              </form>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {conns.some((x) => x.mode !== "agente" && isPrivateHost(x.host)) && (
              <p className="panel-note panel-note-end">
                Las IP de red interna (10.x, 172.16–31.x, 192.168.x) requieren el tipo «Por agente (túnel)» con el agente instalado en tu red.
              </p>
            )}
          </section>

          {selected && (
            <>
              <section className="panel" id="general" aria-labelledby="general-t">
                <header className="panel-head">
                  <h2 id="general-t">Empresa, sucursal y tope de campo · {selectedCode}</h2>
                  <span className="panel-meta">{selected.database_name}</span>
                </header>
                <p className="panel-note">
                  Parámetros de lectura de inventario (<code>saeprod</code>/<code>saeprbo</code>) y tope de confirmación de campo exclusivos de la conexión <b>{selectedCode}</b>.
                </p>
                <form action={saveErpGeneral} className="form-stack panel-body" key={`gen-${selected.id}`}>
                  <input type="hidden" name="connection_id" value={selected.id} />
                  <div className="form-row">
                    <label>Empresa en el ERP (prbo_cod_empr)<input name="erp_company" defaultValue={st.erp_company ?? "1"} required maxLength={20} /></label>
                    <label>Sucursal en el ERP (prbo_cod_sucu)<input name="erp_branch" defaultValue={st.erp_branch ?? "1"} required maxLength={20} /></label>
                    <label>Tope por descargo para campo (USD)
                      <input name="confirm_limit_usd" inputMode="decimal" defaultValue={st.confirm_limit_usd ?? ""} placeholder="Sin tope" />
                      <span className="field-hint">Más que esto queda en borrador y lo graba la administración.</span>
                    </label>
                  </div>
                  <div><SubmitButton>Guardar parámetros de {selectedCode}</SubmitButton></div>
                </form>
              </section>

              <section className="panel" id="bodegas" aria-labelledby="bodegas-t">
                <header className="panel-head">
                  <h2 id="bodegas-t">Bodegas del descargo · {selectedCode}</h2>
                  <span className="count">{warehouses.length}</span>
                </header>
                <p className="panel-note">
                  Bodegas disponibles únicamente cuando el usuario opera en la conexión <b>{selectedCode}</b> (código <code>prbo_cod_bode</code> en su ERP).
                </p>
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Código ERP</th><th>Nombre</th><th>Camaronera</th><th>Activa</th><th><span className="sr-only">Guardar</span></th></tr></thead>
                    <tbody>
                      {warehouses.map((w) => (
                        <tr key={w.id}>
                          <td colSpan={5}>
                            <form action={saveErpWarehouse} className="inline wh-row">
                              <input type="hidden" name="connection_id" value={selected.id} />
                              <input type="hidden" name="id" value={w.id} />
                              <label className="sr-only" htmlFor={`c-${w.id}`}>Código</label>
                              <input id={`c-${w.id}`} name="erp_code" defaultValue={w.erp_code} required maxLength={20} />
                              <label className="sr-only" htmlFor={`n-${w.id}`}>Nombre</label>
                              <input id={`n-${w.id}`} name="name" defaultValue={w.name} required maxLength={80} />
                              {farmSelect(w.farm_id)}
                              <select name="active" defaultValue={w.active ? "1" : "0"} aria-label="Activa"><option value="1">Activa</option><option value="0">Inactiva</option></select>
                              <SubmitButton className="secondary small">Guardar</SubmitButton>
                            </form>
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td colSpan={5}>
                          <form action={saveErpWarehouse} className="inline wh-row">
                            <input type="hidden" name="connection_id" value={selected.id} />
                            <input name="erp_code" placeholder="Código ERP" aria-label="Código ERP de la bodega nueva" required maxLength={20} />
                            <input name="name" placeholder="Nombre" aria-label="Nombre de la bodega nueva" required maxLength={80} />
                            {farmSelect(null)}
                            <input type="hidden" name="active" value="1" />
                            <SubmitButton className="small">Agregar bodega a {selectedCode}</SubmitButton>
                          </form>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </>
      )}

      {/* ==================== TAB 2: INVENTARIO Y CENTROS ==================== */}
      {tab === "integracion" && selected && (
        <>
          <section className="panel" id="centros-erp" aria-labelledby="centros-erp-t">
            <header className="panel-head">
              <h2 id="centros-erp-t">Centros de costo en el ERP · {selectedCode}</h2>
              <Link href="/centros-erp" className="btn btn-ghost btn-sm">Ver bitácora de centros</Link>
            </header>
            <p className="panel-note">
              El árbol de centros de costo (camaroneras, piscinas, corridas y etapas) es único en la app y se encola automáticamente para <b>todas las conexiones</b> (AZ y PL). Aquí eliges si el envío hacia <b>{selectedCode}</b> está apagado, en vista previa o activo.
            </p>
            <form action={saveErpCentrosMode} className="form-stack panel-body" key={`cc-${selected.id}`}>
              <input type="hidden" name="connection_id" value={selected.id} />
              <div className="form-row">
                <label>Envío de centros a {selectedCode}
                  <select name="erp_cc_mode" defaultValue={(st.erp_cc_mode as SyncMode | undefined) ?? "vista_previa"}>
                    {(Object.keys(MODE_LABEL) as SyncMode[]).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                  </select>
                </label>
              </div>
              <div><SubmitButton>Guardar modo de centros ({selectedCode})</SubmitButton></div>
            </form>
          </section>

          <section className="panel" id="egresos-erp" aria-labelledby="egresos-erp-t">
            <header className="panel-head">
              <h2 id="egresos-erp-t">Descargos y siembras en el ERP · {selectedCode}</h2>
              <Link href="/bodega/erp" className="btn btn-ghost btn-sm">Ver bitácora de bodega</Link>
            </header>
            <p className="panel-note">
              Egresos de bodega (<code>saeminv</code> + <code>saedmov</code>) generados únicamente para los descargos y siembras registrados en <b>{selectedCode}</b>.
            </p>
            <form action={saveErpInvSettings} className="form-stack panel-body" key={`inv-${selected.id}`}>
              <input type="hidden" name="connection_id" value={selected.id} />
              <div className="form-row">
                <label>Envío
                  <select name="erp_inv_mode" defaultValue={(st.erp_inv_mode as InvMode | undefined) ?? "vista_previa"}>
                    {(Object.keys(INV_MODE_LABEL) as InvMode[]).map((m) => <option key={m} value={m}>{INV_MODE_LABEL[m]}</option>)}
                  </select>
                </label>
                <label>Transacción del ERP
                  <input name="erp_inv_tran" defaultValue={st.erp_inv_tran ?? "C001"} required maxLength={5} pattern="[A-Za-z0-9]{1,5}" />
                  <span className="field-hint">Código en saetran (ej. C001).</span>
                </label>
              </div>
              <div><SubmitButton>Guardar descargos ({selectedCode})</SubmitButton></div>
            </form>
          </section>

          <section className="panel" id="cosecha-erp" aria-labelledby="cosecha-erp-t">
            <header className="panel-head"><h2 id="cosecha-erp-t">Cosecha en el ERP · {selectedCode}</h2></header>
            <p className="panel-note">
              Ingreso de producción (transacción <code>005</code>, bodega de productos terminados) y cuentas deudoras de inventario de camarón para <b>{selectedCode}</b>.
            </p>
            <form action={saveErpIngSettings} className="form-stack panel-body" key={`ing-${selected.id}`}>
              <input type="hidden" name="connection_id" value={selected.id} />
              <div className="form-row">
                <label>Envío
                  <select name="erp_ing_mode" defaultValue={(st.erp_ing_mode as InvMode | undefined) ?? "vista_previa"}>
                    {(Object.keys(ING_MODE_LABEL) as InvMode[]).map((m) => <option key={m} value={m}>{ING_MODE_LABEL[m]}</option>)}
                  </select>
                </label>
                <label>Transacción del ERP
                  <input name="erp_ing_tran" defaultValue={st.erp_ing_tran ?? "005"} required maxLength={5} pattern="[A-Za-z0-9]{1,5}" />
                </label>
                <label>Bodega en el ERP
                  <input name="harvest_warehouse_code" defaultValue={st.harvest_warehouse_code ?? "4"} required maxLength={10} pattern="[0-9]{1,10}" inputMode="numeric" />
                </label>
              </div>
              <div className="form-row">
                <label>Producto camarón entero
                  <input name="harvest_item_code" defaultValue={st.harvest_item_code ?? ""} required maxLength={40} placeholder="001-VTA-CAM-CAM-0001" />
                </label>
                <label>Producto camarón cola
                  <input name="harvest_item_code_cola" defaultValue={st.harvest_item_code_cola ?? ""} required maxLength={40} placeholder="001-VTA-CAM-CAM-0002" />
                </label>
              </div>
              <div className="form-row">
                <label>Cuenta inventario camarón entero (debe)
                  <input name="harvest_entero_account" defaultValue={st.harvest_entero_account ?? "1.1.07.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" />
                </label>
                <label>Nombre (entero)
                  <input name="harvest_entero_name" defaultValue={st.harvest_entero_name ?? "CAMARÓN ENTERO COSECHADO"} maxLength={120} />
                </label>
              </div>
              <div className="form-row">
                <label>Cuenta inventario camarón cola (debe)
                  <input name="harvest_cola_account" defaultValue={st.harvest_cola_account ?? "1.1.07.01.002"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" />
                </label>
                <label>Nombre (cola)
                  <input name="harvest_cola_name" defaultValue={st.harvest_cola_name ?? "CAMARÓN COLA COSECHADO"} maxLength={120} />
                </label>
              </div>
              <div><SubmitButton>Guardar cosecha ({selectedCode})</SubmitButton></div>
            </form>
          </section>
        </>
      )}

      {/* ==================== TAB 3: DIARIOS Y CUENTAS ==================== */}
      {tab === "diarios" && selected && (
        <>
          <section className="panel" id="diarios-erp" aria-labelledby="diarios-erp-t">
            <header className="panel-head">
              <h2 id="diarios-erp-t">Diarios contables en el ERP · {selectedCode}</h2>
              <Link href={`/cuentas-contables?conn=${selected.id}`} className="btn btn-ghost btn-sm">
                Cuentas por producto ({prodAccCount})
              </Link>
            </header>
            <p className="panel-note">
              Configuración de asientos (<code>saeasto</code> + <code>saedasi</code>), tipos de diario <code>saetidu</code> y modalidad línea/lote exclusiva de <b>{selectedCode}</b>.
            </p>
            <form action={saveErpAstoSettings} className="form-stack panel-body" key={`asto-${selected.id}`}>
              <input type="hidden" name="connection_id" value={selected.id} />
              <div className="form-row">
                <label>Envío
                  <select name="erp_asto_mode" defaultValue={(st.erp_asto_mode as InvMode | undefined) ?? "vista_previa"}>
                    {(Object.keys(ASTO_MODE_LABEL) as InvMode[]).map((m) => <option key={m} value={m}>{ASTO_MODE_LABEL[m]}</option>)}
                  </select>
                </label>
                <label>Estado del asiento
                  <input name="erp_asto_estado" defaultValue={st.erp_asto_estado ?? "MY"} required maxLength={2} pattern="[A-Za-z]{1,2}" />
                  <span className="field-hint">MY = mayorizado.</span>
                </label>
              </div>
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr><th scope="col">Movimiento</th><th scope="col">Integración</th><th scope="col">Tipo de diario (saetidu)</th></tr>
                  </thead>
                  <tbody>
                    {(Object.keys(SOURCES) as Source[]).map((k) => (
                      <tr key={k}>
                        <th scope="row">{SOURCES[k]}</th>
                        <td>
                          <select name={`integ_${k}`} defaultValue={integ[k]} aria-label={`Integración de ${SOURCES[k]}`}>
                            {(Object.keys(INTEGRACION_LABEL) as Integracion[]).map((m) => <option key={m} value={m}>{INTEGRACION_LABEL[m]}</option>)}
                          </select>
                        </td>
                        <td>
                          <input name={`tidu_${k}`} defaultValue={st.erp_asto_tidu?.[k] ?? DEFAULT_TIDU[k]} required maxLength={3} pattern="[0-9]{3}" inputMode="numeric" size={4} aria-label={`Tipo de diario de ${SOURCES[k]}`} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div><SubmitButton>Guardar diarios ({selectedCode})</SubmitButton></div>
            </form>
          </section>

          <section className="panel" id="cuentas-globales" aria-labelledby="cuentas-globales-t">
            <header className="panel-head"><h2 id="cuentas-globales-t">Cuentas contables globales · {selectedCode}</h2></header>
            <p className="panel-note">
              Cuentas maestras aplicadas a los diarios de <b>{selectedCode}</b> (al guardar se reconstruyen únicamente los diarios no exportados de esta conexión).
            </p>
            <form action={saveErpGlobalAccounts} className="form-stack panel-body" key={`acc-${selected.id}`}>
              <input type="hidden" name="connection_id" value={selected.id} />
              <div className="form-row">
                <label>Animales vivos / Activo Biológico<input name="animals_account" defaultValue={st.animals_account ?? "1.2.03.01.001"} required pattern="[0-9]+(\.[0-9]+)*" /></label>
                <label>Nombre<input name="animals_name" defaultValue={st.animals_name ?? "ANIMALES VIVOS EN CRECIMIENTO"} /></label>
              </div>
              <div className="form-row">
                <label>Contrapartida Prorrateo (debe)<input name="prorrateo_account" defaultValue={st.prorrateo_account ?? "1.2.03.01.001"} required pattern="[0-9]+(\.[0-9]+)*" /></label>
                <label>Nombre<input name="prorrateo_account_name" defaultValue={st.prorrateo_account_name ?? "ANIMALES VIVOS EN CRECIMIENTO"} /></label>
              </div>
              <div className="form-row">
                <label>Transferencia · Recepción de juveniles (debe)<input name="transfer_debit_account" defaultValue={st.transfer_debit_account ?? ""} placeholder="1.2.03.01.002" /></label>
                <label>Nombre<input name="transfer_debit_name" defaultValue={st.transfer_debit_name ?? ""} /></label>
              </div>
              <div className="form-row">
                <label>Transferencia · Liquidación biológica (haber)<input name="transfer_credit_account" defaultValue={st.transfer_credit_account ?? ""} placeholder="1.2.03.01.003" /></label>
                <label>Nombre<input name="transfer_credit_name" defaultValue={st.transfer_credit_name ?? ""} /></label>
              </div>
              <div className="form-row">
                <label>Mortalidad anormal<input name="mortality_account" defaultValue={st.mortality_account ?? "5.1.03.01.001"} required pattern="[0-9]+(\.[0-9]+)*" /></label>
                <label>Nombre<input name="mortality_name" defaultValue={st.mortality_name ?? "CAPACIDAD NO UTILIZADA Y MORTALIDAD ANORMAL"} /></label>
              </div>
              <div className="form-row">
                <label>Ajuste de cierre (costo de ventas)<input name="close_account" defaultValue={st.close_account ?? ""} placeholder="5.1.01.01.001" /></label>
                <label>Nombre<input name="close_name" defaultValue={st.close_name ?? ""} /></label>
              </div>
              <div className="form-row">
                <label>NIC 41 · Activo Biológico Ajuste VR<input name="vr_asset_account" defaultValue={st.vr_asset_account ?? "1.2.03.01.002"} required pattern="[0-9]+(\.[0-9]+)*" /></label>
                <label>Nombre<input name="vr_asset_name" defaultValue={st.vr_asset_name ?? "ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE (NIC 41)"} /></label>
              </div>
              <div className="form-row">
                <label>NIC 41 · Ganancia (Ingreso)<input name="vr_gain_account" defaultValue={st.vr_gain_account ?? "4.1.04.01.001"} required pattern="[0-9]+(\.[0-9]+)*" /></label>
                <label>Nombre<input name="vr_gain_name" defaultValue={st.vr_gain_name ?? "GANANCIA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"} /></label>
              </div>
              <div className="form-row">
                <label>NIC 41 · Pérdida (Gasto)<input name="vr_loss_account" defaultValue={st.vr_loss_account ?? "5.1.03.02.001"} required pattern="[0-9]+(\.[0-9]+)*" /></label>
                <label>Nombre<input name="vr_loss_name" defaultValue={st.vr_loss_name ?? "PÉRDIDA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"} /></label>
              </div>
              <div className="form-row">
                <label>NIC 41 · Tarifa IR Ecuador (%)<input name="vr_tax_rate" type="number" step="0.01" min="0" max="100" defaultValue={String(st.vr_tax_rate ?? "25")} /></label>
                <label>NIC 41 · Peso mínimo comercial (g)<input name="vr_min_weight_g" type="number" step="0.1" min="0" defaultValue={String(st.vr_min_weight_g ?? "5")} /></label>
              </div>
              <div><SubmitButton>Guardar cuentas globales ({selectedCode})</SubmitButton></div>
            </form>
          </section>
        </>
      )}

      {/* ==================== TAB 4: CLAVES API EXTERNA ==================== */}
      {tab === "api" && selected && (
        <section className="panel" id="api-keys" aria-labelledby="api-keys-t">
          <header className="panel-head">
            <h2 id="api-keys-t">Claves API externa · {selectedCode}</h2>
            <span className="count">{apiKeys.filter((k) => !k.revoked_at).length} activas</span>
          </header>
          <p className="panel-note">
            Cada clave de servicio (<code>Authorization: Bearer acm_…</code>) queda vinculada estrictamente a la conexión <b>{selectedCode}</b>. El Firewall ERP rechaza cualquier intento de consultar o confirmar lotes de otra conexión.
          </p>
          {newKey && (
            <div className="panel-body">
              <div className="notice verde stack" role="status">
                <b>Clave recién creada (cópiala ahora, no se volverá a mostrar):</b>
                <code style={{ wordBreak: "break-all" }}>{newKey}</code>
              </div>
            </div>
          )}
          <form action={createErpApiKey} className="inline panel-body">
            <input type="hidden" name="connection_id" value={selected.id} />
            <label>Nombre de la clave<input name="name" placeholder={`ERP ${selectedCode}`} maxLength={80} required /></label>
            <SubmitButton pending="Creando…">Crear clave para {selectedCode}</SubmitButton>
          </form>
          {apiKeys.length > 0 && (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Nombre</th><th>Prefijo</th><th>Creada</th><th>Último uso</th><th>Estado</th><th><span className="sr-only">Acción</span></th></tr></thead>
                <tbody>
                  {apiKeys.map((k) => (
                    <tr key={k.id}>
                      <td>{k.name}</td>
                      <td><code>{k.key_prefix}…</code></td>
                      <td>{fmtDateTime(k.created_at)}</td>
                      <td>{k.last_used_at ? fmtDateTime(k.last_used_at) : "Nunca"}</td>
                      <td><span className={`status ${k.revoked_at ? "neutral" : "verde"}`}>{k.revoked_at ? "Revocada" : "Activa"}</span></td>
                      <td className="row-actions">
                        {!k.revoked_at && (
                          <form action={revokeErpApiKey}>
                            <input type="hidden" name="connection_id" value={selected.id} />
                            <input type="hidden" name="id" value={k.id} />
                            <SubmitButton className="danger-ghost small" confirm={`¿Revocar la clave ${k.name}?`}>Revocar</SubmitButton>
                          </form>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ==================== TAB 5: AUDITORÍA FIREWALL ERP ==================== */}
      {tab === "firewall" && (
        <section className="panel" id="firewall" aria-labelledby="firewall-t">
          <header className="panel-head">
            <h2 id="firewall-t">Bitácora del Firewall Lógico ERP</h2>
            <span className={`status ${audits.length === 0 ? "verde" : "amarillo"}`}>
              {audits.length === 0 ? "0 intentos de cruce" : `${audits.length} eventos registrados`}
            </span>
          </header>
          <p className="panel-note">
            Registra todo intento bloqueado de enviar, modificar o anular en el ERP un documento perteneciente a otra conexión (cruce AZ ↔ PL). La protección opera en 3 capas: aplicación, RPCs y triggers de base de datos.
          </p>
          {audits.length === 0 ? (
            <p className="panel-body muted">Sin intentos de cruce registrados. El Firewall Lógico ERP está activo en todas las operaciones.</p>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Módulo / Acción</th>
                    <th>Registro</th>
                    <th>Destino</th>
                    <th>Motivo</th>
                  </tr>
                </thead>
                <tbody>
                  {audits.map((a) => (
                    <tr key={a.id}>
                      <td>{fmtDateTime(a.created_at)}</td>
                      <td><b>{a.module}</b><span className="cell-sub">{a.action} · {a.entity_type}</span></td>
                      <td>{a.record_connection_id ? (connNameById.get(a.record_connection_id) ?? a.record_connection_id.slice(0, 8)) : "—"}</td>
                      <td>{a.target_connection_id ? (connNameById.get(a.target_connection_id) ?? a.target_connection_id.slice(0, 8)) : "—"}</td>
                      <td className="cell-wrap">{a.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {!connRes.error && (sp.conexion === "nueva" || editing) && (
        <Drawer title={editing ? `Editar conexión ${editing.name}` : "Nueva conexión ERP"} closeHref={returnTo}>
          <ConnectionForm key={editing?.id ?? "nueva"} initial={editing ?? undefined} agentCols returnTo={returnTo} />
        </Drawer>
      )}
    </>
  );
}
