import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { IconCheck } from "@/components/icons";
import { SubmitButton } from "@/components/SubmitButton";
import { requireCompany } from "@/lib/data";
import { erpConnectionTone } from "@/lib/conexiones";
import { CostosTabs } from "../costos/CostosHead";
import { MOVEMENTS, type Movement } from "@/lib/cuentas-contables";
import { deleteAccount, importAccounts, saveAccount } from "./actions";

export const metadata: Metadata = { title: "Cuentas contables" };
export const dynamic = "force-dynamic";

type Search = { conn?: string; q?: string; mov?: string; editar?: string; ok?: string; error?: string };
type Row = {
  id: string; product_code: string; product_name: string | null; movement: Movement;
  debit_account: string; debit_name: string | null; credit_account: string; credit_name: string | null;
  prorratea?: boolean;
};
const COLS = "id, product_code, product_name, movement, debit_account, debit_name, credit_account, credit_name";

/** Configuración de cuentas contables por producto del ERP, segregada por conexión (AZ / PL). */
export default async function CuentasContablesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, allConnections } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;

  const selected =
    (sp.conn ? allConnections.find((c) => c.id === sp.conn) : null)
    ?? allConnections.find((c) => c.id === connectionId)
    ?? allConnections[0]
    ?? null;
  const targetConnId = selected?.id ?? connectionId;
  const selectedCode = selected?.code ?? selected?.name ?? "ERP";

  if (!targetConnId) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Cuentas contables</h1>
            <p className="page-sub">Configura primero una conexión ERP para administrar el catálogo de cuentas por producto.</p>
          </div>
          <div className="page-actions">
            <Link className="btn" href="/ajustes/erp">Ir a Configuración ERP</Link>
          </div>
        </div>
        <CostosTabs active="/cuentas-contables" />
      </>
    );
  }

  const accounts = (cols: string) => db.from("product_accounts").select(cols)
    .eq("company_id", cid).eq("connection_id", targetConnId).order("product_code").order("movement").range(0, 9999);
  const [acc0, usedRes, cfgRes] = await Promise.all([
    accounts(`${COLS}, prorratea`),
    db.from("feed_issue_lines").select("item_code, item_name").eq("company_id", cid).eq("connection_id", targetConnId).order("item_code").range(0, 9999),
    db.from("erp_connection_settings").select("animals_account, prorrateo_account, harvest_entero_account, vr_asset_account").eq("company_id", cid).eq("connection_id", targetConnId).maybeSingle(),
  ]);
  const hasProrratea = !(acc0.error && ["42703", "PGRST204"].includes(acc0.error.code ?? ""));
  const accRes = hasProrratea ? acc0 : await accounts(COLS);
  const missingTable = accRes.error && ["42P01", "PGRST205"].includes(accRes.error.code ?? "");
  const all = (accRes.data ?? []) as unknown as Row[];
  const cfg = (cfgRes.data ?? {}) as Record<string, string | null>;

  const names = new Map<string, string>();
  for (const l of usedRes.data ?? []) if (l.item_code && l.item_name) names.set(l.item_code, l.item_name);
  const nameOf = (r: Row) => r.product_name ?? names.get(r.product_code) ?? null;
  const configured = new Set(all.map((r) => r.product_code));
  const withoutAccount = [...names.entries()].filter(([code]) => !configured.has(code));

  const q = (sp.q ?? "").trim().toLowerCase();
  const mov = sp.mov && sp.mov in MOVEMENTS ? (sp.mov as Movement) : null;
  const rows = all.filter((r) =>
    (!mov || r.movement === mov) &&
    (!q || [r.product_code, nameOf(r), r.debit_account, r.debit_name, r.credit_account, r.credit_name].some((v) => v?.toLowerCase().includes(q))));
  const products = configured.size;

  const qsObj = { conn: targetConnId, ...(sp.q ? { q: sp.q } : {}), ...(mov ? { mov } : {}) };
  const here = `/cuentas-contables?${new URLSearchParams(qsObj).toString()}`;
  const editHref = (id: string) => `/cuentas-contables?${new URLSearchParams({ ...qsObj, editar: id }).toString()}`;
  const editing = sp.editar === "nuevo" ? null : all.find((r) => r.id === sp.editar);
  const showDrawer = sp.editar === "nuevo" || !!editing;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Cuentas contables · {selectedCode}</h1>
          <p className="page-sub">
            Cuenta débito y crédito de cada producto en el ERP <b>{selected?.name ?? selectedCode}</b> ({selected?.database_name}).
            {!missingTable && <> · {products} {products === 1 ? "producto" : "productos"} configurados</>}
          </p>
        </div>
        {!missingTable && (
          <div className="page-actions">
            <a className="btn btn-ghost" href={`/cuentas-contables/excel?conn=${targetConnId}`}>Descargar Excel ({selectedCode})</a>
            <Link className="btn" href={editHref("nuevo")} scroll={false}>Agregar producto</Link>
          </div>
        )}
      </div>
      <CostosTabs active="/cuentas-contables" />
      {!showDrawer && <Flash ok={sp.ok} error={sp.error} />}

      {allConnections.length > 1 && (
        <section className="panel" aria-label="Conexión ERP a configurar">
          <div className="panel-body" style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
              <span className="muted" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Catálogo de conexión:</span>
              {allConnections.map((c) => {
                const isSel = c.id === targetConnId;
                const tone = erpConnectionTone(allConnections, c.id);
                const cCode = c.code ?? c.name;
                return (
                  <Link
                    key={c.id}
                    href={`/cuentas-contables?conn=${c.id}`}
                    className={`btn btn-sm ${isSel ? "" : "btn-ghost"}`}
                    data-erp-tone={tone}
                  >
                    <strong>{cCode}</strong> · {c.name} ({c.database_name})
                  </Link>
                );
              })}
            </div>
            <Link href={`/ajustes/erp?conn=${targetConnId}&tab=diarios`} className="btn btn-ghost btn-sm">
              Cuentas globales y diarios de {selectedCode} →
            </Link>
          </div>
        </section>
      )}

      {missingTable ? (
        <div className="panel empty"><p>Falta ejecutar la migración <code>0023_cuentas_contables_producto.sql</code> en el editor SQL de Supabase.</p></div>
      ) : (
        <>
          <section className="panel" aria-labelledby="globales-resumen">
            <header className="panel-head">
              <h2 id="globales-resumen">Cuentas maestras centralizadas · {selectedCode}</h2>
              <Link href={`/ajustes/erp?conn=${targetConnId}&tab=diarios`} className="btn btn-ghost btn-sm">
                Editar en Configuración ERP
              </Link>
            </header>
            <p className="panel-note">
              Las cuentas globales de <b>{selectedCode}</b> (transferencias, prorrateo, cosecha, cierre y Valor Razonable NIC 41) se administran ahora desde el módulo centralizado{" "}
              <Link href={`/ajustes/erp?conn=${targetConnId}&tab=diarios`}>Configuración ERP › Diarios y cuentas</Link>.
              {" "}Activas en {selectedCode}: Activo biológico <code>{cfg.animals_account ?? "1.2.03.01.001"}</code> · Prorrateo <code>{cfg.prorrateo_account ?? "1.2.03.01.001"}</code> · Cosecha entero <code>{cfg.harvest_entero_account ?? "1.1.07.01.001"}</code> · NIC 41 <code>{cfg.vr_asset_account ?? "1.2.03.01.002"}</code>.
            </p>
          </section>

          <section className="panel" aria-labelledby="cargar">
            <header className="panel-head"><h2 id="cargar">Cargar desde Excel · {selectedCode}</h2></header>
            <p className="panel-note">
              Columnas: <b>codigo producto</b>, <b>cta_debito</b>, <b>nombre_deb</b>, <b>cta_credito</b>, <b>nombre_cre</b>. Opcionales: <b>movimiento</b> (todos, descargo, siembra o cosecha; vacío es todos), <b>nombre producto</b>{hasProrratea && <> y <b>prorratea</b> (si o no; vacío deja lo que tenía)</>}.
              La carga aplica únicamente a la conexión <b>{selectedCode}</b> y no modifica la otra conexión.
            </p>
            <form action={importAccounts} className="panel-body form-grid">
              <input type="hidden" name="connection_id" value={targetConnId} />
              <label>Archivo<input name="archivo" type="file" accept=".xlsx,.csv,.txt" required /></label>
              <label>Al cargar
                <select name="modo" defaultValue="agregar">
                  <option value="agregar">Agregar y actualizar (no borra nada)</option>
                  <option value="reemplazar">Reemplazar todo en {selectedCode} (borra lo que no venga en el archivo)</option>
                </select>
              </label>
              <div className="form-end"><SubmitButton pending="Cargando…">Cargar Excel en {selectedCode}</SubmitButton></div>
            </form>
          </section>

          {withoutAccount.length > 0 && (
            <section className="notice amarillo stack" role="status">
              <p><b>{withoutAccount.length} {withoutAccount.length === 1 ? "producto usado" : "productos usados"} en descargos de {selectedCode} sin cuentas contables.</b> Sus movimientos no podrán ir al diario hasta que se configuren.</p>
              <p>{withoutAccount.slice(0, 12).map(([code, name]) => `${code} ${name}`).join(" · ")}{withoutAccount.length > 12 ? " · …" : ""}</p>
            </section>
          )}

          <section className="panel" aria-labelledby="lista">
            <header className="panel-head"><h2 id="lista">Productos · {selectedCode}</h2><span className="count">{rows.length}</span></header>
            <form className="filter-bar" method="get">
              <input type="hidden" name="conn" value={targetConnId} />
              <label className="filter-wide">Buscar<input name="q" defaultValue={sp.q ?? ""} placeholder="Producto o cuenta" /></label>
              <label>Movimiento
                <select name="mov" defaultValue={mov ?? ""}>
                  <option value="">Todos</option>
                  {Object.entries(MOVEMENTS).filter(([k]) => k !== "todos").map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  <option value="todos">Solo la cuenta general</option>
                </select>
              </label>
              <button className="secondary">Ver</button>
            </form>
            {rows.length === 0 ? (
              <p className="panel-body empty">{all.length === 0 ? `Aún no hay cuentas en ${selectedCode}. Carga el Excel de contabilidad o agrega un producto.` : "Ningún producto coincide con la búsqueda."}</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Producto</th><th scope="col">Movimiento</th><th scope="col">Cuenta débito</th><th scope="col">Cuenta crédito</th>
                      {hasProrratea && <th scope="col">Prorratea</th>}
                      <th scope="col"><span className="sr-only">Acciones</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td><span className="cell-main">{r.product_code}</span>{nameOf(r) && <span className="cell-sub">{nameOf(r)}</span>}</td>
                        <td>{r.movement === "todos" ? "General" : MOVEMENTS[r.movement]}</td>
                        <td><span className="cell-main">{r.debit_account}</span>{r.debit_name && <span className="cell-sub">{r.debit_name}</span>}</td>
                        <td><span className="cell-main">{r.credit_account}</span>{r.credit_name && <span className="cell-sub">{r.credit_name}</span>}</td>
                        {hasProrratea && <td>{r.prorratea ? <span title="En el descargo de bodega puede ir sin centro de costo" className="yes-mark"><IconCheck size={14} /> Sí</span> : <span className="muted">No</span>}</td>}
                        <td className="row-actions">
                          <Link className="btn btn-ghost btn-sm" href={editHref(r.id)} scroll={false}>Editar</Link>
                          <form action={deleteAccount.bind(null, r.id, targetConnId)}>
                            <SubmitButton className="danger-ghost btn-compact" pending="Borrando…" confirm={`¿Borrar las cuentas de ${r.product_code} en ${selectedCode} (${r.movement === "todos" ? "general" : MOVEMENTS[r.movement]})?`}>Borrar</SubmitButton>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="panel-foot"><b>General:</b> se usa en todos los movimientos del producto en {selectedCode}. Si un movimiento necesita otras cuentas, agrega una fila para ese movimiento: tiene prioridad sobre la general.{hasProrratea && <> <b>Prorratea:</b> en el descargo de bodega el producto se puede registrar sin piscina, sin centro de costo.</>}</p>
          </section>
        </>
      )}

      {showDrawer && (
        <Drawer title={editing ? `Cuentas de ${editing.product_code} (${selectedCode})` : `Agregar producto (${selectedCode})`} closeHref={here}>
          <Flash ok={sp.ok} error={sp.error} />
          <form action={saveAccount} className="form-stack">
            <input type="hidden" name="connection_id" value={targetConnId} />
            {editing && <input type="hidden" name="id" value={editing.id} />}
            <label>Código del producto en el ERP<input name="product_code" defaultValue={editing?.product_code} required placeholder="02-ALI-ADA-0004" autoComplete="off" /></label>
            <label>Nombre del producto (opcional)<input name="product_name" defaultValue={editing?.product_name ?? ""} /></label>
            <label>Movimiento
              <select name="movement" defaultValue={editing?.movement ?? "todos"}>
                {Object.entries(MOVEMENTS).map(([k, v]) => <option key={k} value={k}>{k === "todos" ? "General (todos los movimientos)" : v}</option>)}
              </select>
            </label>
            <label>Cuenta débito<input name="debit_account" defaultValue={editing?.debit_account} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" placeholder="1.2.03.01.001" autoComplete="off" /></label>
            <label>Nombre de la cuenta débito<input name="debit_name" defaultValue={editing?.debit_name ?? ""} placeholder="ANIMALES VIVOS EN CRECIMIENTO" /></label>
            <label>Cuenta crédito<input name="credit_account" defaultValue={editing?.credit_account} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" placeholder="1.1.03.01.001" autoComplete="off" /></label>
            <label>Nombre de la cuenta crédito<input name="credit_name" defaultValue={editing?.credit_name ?? ""} placeholder="INV. DE MATERIALES DIRECTOS MPD." /></label>
            {hasProrratea && (
              <label className="check-row">
                <input type="checkbox" name="prorratea" defaultChecked={editing?.prorratea ?? false} />
                <span>Prorratea<span className="field-hint">En el descargo de bodega se puede registrar sin piscina (sin centro de costo).</span></span>
              </label>
            )}
            <SubmitButton>Guardar en {selectedCode}</SubmitButton>
          </form>
        </Drawer>
      )}
    </>
  );
}
