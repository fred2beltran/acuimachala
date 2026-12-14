import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { IconCheck } from "@/components/icons";
import { SubmitButton } from "@/components/SubmitButton";
import { requireCompany } from "@/lib/data";
import { CostosTabs } from "../costos/CostosHead";
import { MOVEMENTS, type Movement } from "@/lib/cuentas-contables";
import { deleteAccount, importAccounts, saveAccount, saveProrrateoAccount, saveHarvestAccounts, saveTransferAccounts, saveVrAccounts } from "./actions";

export const metadata: Metadata = { title: "Cuentas contables" };
export const dynamic = "force-dynamic";

type Search = { q?: string; mov?: string; editar?: string; ok?: string; error?: string };
type Row = {
  id: string; product_code: string; product_name: string | null; movement: Movement;
  debit_account: string; debit_name: string | null; credit_account: string; credit_name: string | null;
  /** Migración 0036; sin ella no viene. */
  prorratea?: boolean;
};
const COLS = "id, product_code, product_name, movement, debit_account, debit_name, credit_account, credit_name";

/** Configuración de cuentas contables por producto del ERP: base de los diarios de cada movimiento. */
export default async function CuentasContablesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;

  const accounts = (cols: string) => db.from("product_accounts").select(cols)
    .eq("company_id", cid).order("product_code").order("movement").range(0, 9999);
  const [acc0, usedRes, invRes] = await Promise.all([
    accounts(`${COLS}, prorratea`),
    db.from("feed_issue_lines").select("item_code, item_name").eq("company_id", cid).order("item_code").range(0, 9999),
    db.from("inventory_settings").select("*").eq("company_id", cid).maybeSingle(),
  ]);
  // Sin la migración 0036 no existe la columna prorratea: se muestra lo demás.
  const hasProrratea = !(acc0.error && ["42703", "PGRST204"].includes(acc0.error.code ?? ""));
  const accRes = hasProrratea ? acc0 : await accounts(COLS);
  // Cuentas de transferencias biológicas (migración 0034): sin la columna, no se muestra el bloque.
  const inv = (invRes.data ?? {}) as Record<string, string | null>;
  const hasTransfer = !invRes.error && (invRes.data == null || "transfer_debit_account" in inv);
  // Contrapartida del prorrateo de descargos (migración 0038).
  const hasProrrateoAcc = !invRes.error && (invRes.data == null || "prorrateo_account" in inv);
  // Cuentas de la cosecha (migración 0048).
  const hasHarvestAcc = !invRes.error && invRes.data != null && "harvest_entero_account" in inv;
  // Cuentas de Valor Razonable NIC 41 (migración 0060).
  const hasVrAcc = !invRes.error && invRes.data != null && "vr_asset_account" in inv;
  const missingTable = accRes.error && ["42P01", "PGRST205"].includes(accRes.error.code ?? "");
  const all = (accRes.data ?? []) as unknown as Row[];

  // Nombre del producto: el del Excel o, si no lo trae, el que quedó en los descargos.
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

  const qs = new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(mov ? { mov } : {}) }).toString();
  const here = `/cuentas-contables${qs ? `?${qs}` : ""}`;
  const editHref = (id: string) => `/cuentas-contables?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(mov ? { mov } : {}), editar: id })}`;
  const editing = sp.editar === "nuevo" ? null : all.find((r) => r.id === sp.editar);
  const showDrawer = sp.editar === "nuevo" || !!editing;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Cuentas contables</h1>
          <p className="page-sub">
            Cuenta débito y crédito de cada producto del ERP. Con ellas se arma el diario contable de cada descargo, siembra y cosecha.
            {!missingTable && <> · {products} {products === 1 ? "producto" : "productos"} configurados</>}
          </p>
        </div>
        {!missingTable && (
          <div className="page-actions">
            <a className="btn btn-ghost" href="/cuentas-contables/excel">Descargar Excel</a>
            <Link className="btn" href={editHref("nuevo")} scroll={false}>Agregar producto</Link>
          </div>
        )}
      </div>
      <CostosTabs active="/cuentas-contables" />
      {!showDrawer && <Flash ok={sp.ok} error={sp.error} />}

      {missingTable ? (
        <div className="panel empty"><p>Falta ejecutar la migración <code>0023_cuentas_contables_producto.sql</code> en el editor SQL de Supabase.</p></div>
      ) : (
        <>
          <section className="panel" aria-labelledby="cargar">
            <header className="panel-head"><h2 id="cargar">Cargar desde Excel</h2></header>
            <p className="panel-note">
              Columnas: <b>codigo producto</b>, <b>cta_debito</b>, <b>nombre_deb</b>, <b>cta_credito</b>, <b>nombre_cre</b>. Opcionales: <b>movimiento</b> (todos, descargo, siembra o cosecha; vacío es todos), <b>nombre producto</b>{hasProrratea && <> y <b>prorratea</b> (si o no; vacío deja lo que tenía)</>}.
              Si el archivo tiene una fila con error no se carga nada y se indica la fila. Para cambiar varias cuentas, descarga el Excel, edítalo y vuelve a cargarlo.
            </p>
            <form action={importAccounts} className="panel-body form-grid">
              <label>Archivo<input name="archivo" type="file" accept=".xlsx,.csv,.txt" required /></label>
              <label>Al cargar
                <select name="modo" defaultValue="agregar">
                  <option value="agregar">Agregar y actualizar (no borra nada)</option>
                  <option value="reemplazar">Reemplazar todo (borra lo que no venga en el archivo)</option>
                </select>
              </label>
              <div className="form-end"><SubmitButton pending="Cargando…">Cargar Excel</SubmitButton></div>
            </form>
          </section>

          {hasTransfer && (
            <section className="panel" aria-labelledby="transfer">
              <header className="panel-head"><h2 id="transfer">Transferencias de juveniles</h2></header>
              <p className="panel-note">Diario de cada transferencia: Debe recepción de juveniles con el centro de la etapa 20 de la piscina; Haber liquidación y transferencia biológica con el centro de la etapa 40 del pre-criadero.</p>
              <form action={saveTransferAccounts} className="panel-body form-grid">
                <label>Recepción de juveniles (debe)<input name="transfer_debit_account" defaultValue={inv.transfer_debit_account ?? ""} placeholder="1.2.03.01.001" inputMode="decimal" /></label>
                <label>Nombre<input name="transfer_debit_name" defaultValue={inv.transfer_debit_name ?? ""} /></label>
                <label>Liquidación y transferencia (haber)<input name="transfer_credit_account" defaultValue={inv.transfer_credit_account ?? ""} placeholder="1.2.03.01.001" inputMode="decimal" /></label>
                <label>Nombre<input name="transfer_credit_name" defaultValue={inv.transfer_credit_name ?? ""} /></label>
                <div className="form-end"><SubmitButton>Guardar cuentas</SubmitButton></div>
              </form>
            </section>
          )}

          {hasVrAcc && (
            <section className="panel" aria-labelledby="vr-acc">
              <header className="panel-head"><h2 id="vr-acc">Valor razonable (NIC 41)</h2></header>
              <p className="panel-note">Subcuenta separada del costo histórico (1.2.03.01.001) para medir biomasa a valor razonable neto sin alterar el costo por libra ni la base fiscal SRI. Todas las líneas llevan el centro de costo de su piscina.</p>
              <form action={saveVrAccounts} className="panel-body form-grid">
                <label>Activo Biológico — Ajuste VR<input name="vr_asset_account" defaultValue={inv.vr_asset_account ?? "1.2.03.01.002"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="vr_asset_name" defaultValue={inv.vr_asset_name ?? "ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE (NIC 41)"} /></label>
                <label>Ganancia por ajuste NIC 41 (Ingreso)<input name="vr_gain_account" defaultValue={inv.vr_gain_account ?? "4.1.04.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="vr_gain_name" defaultValue={inv.vr_gain_name ?? "GANANCIA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"} /></label>
                <label>Pérdida por ajuste NIC 41 (Gasto)<input name="vr_loss_account" defaultValue={inv.vr_loss_account ?? "5.1.03.02.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="vr_loss_name" defaultValue={inv.vr_loss_name ?? "PÉRDIDA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"} /></label>
                <label>Tarifa IR Ecuador (%) para NIC 12<input name="vr_tax_rate" type="number" step="0.01" min="0" max="100" defaultValue={String(inv.vr_tax_rate ?? "25")} /></label>
                <label>Peso mínimo comercial (g)<input name="vr_min_weight_g" type="number" step="0.1" min="0" defaultValue={String(inv.vr_min_weight_g ?? "5")} /></label>
                <div className="form-end"><SubmitButton>Guardar cuentas NIC 41</SubmitButton></div>
              </form>
            </section>
          )}

          {!hasProrratea && (
            <section className="notice amarillo" role="status">
              <p><b>Falta la columna Prorratea.</b> Ejecuta la migración <code>0036_prorratea_producto.sql</code> en el editor SQL de Supabase y recarga esta página: aparecerá la casilla en cada producto.</p>
            </section>
          )}

          {hasProrrateoAcc && (
            <section className="panel" aria-labelledby="prorrateo-acc">
              <header className="panel-head"><h2 id="prorrateo-acc">Prorrateo de descargos</h2></header>
              <p className="panel-note">En el descargo sin centro de costo (productos con Prorratea) la cuenta débito del producto es transitoria. Al prorratear, esa cuenta pasa al haber sin centro y esta cuenta va al debe con el centro de cada piscina.</p>
              <form action={saveProrrateoAccount} className="panel-body form-grid">
                <label>Contrapartida (debe)<input name="prorrateo_account" defaultValue={inv.prorrateo_account ?? "1.2.03.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="prorrateo_account_name" defaultValue={inv.prorrateo_account_name ?? "ANIMALES VIVOS EN CRECIMIENTO"} /></label>
                <div className="form-end"><SubmitButton>Guardar cuenta</SubmitButton></div>
              </form>
            </section>
          )}

          {hasHarvestAcc && (
            <section className="panel" aria-labelledby="cosecha-acc">
              <header className="panel-head"><h2 id="cosecha-acc">Cosecha y cierre de la corrida</h2></header>
              <p className="panel-note">Cosecha: Debe inventario de camarón (entero o cola) con el centro .40 / Haber animales vivos con el centro de cada etapa.
                Mortalidad anormal: Debe la cuenta de mortalidad con el centro .90. Ajuste de cierre: Debe costo de ventas con el centro .50 (si la corrida no tuvo cosecha final, va a mortalidad).</p>
              <form action={saveHarvestAccounts} className="panel-body form-grid">
                <label>Camarón entero cosechado<input name="harvest_entero_account" defaultValue={inv.harvest_entero_account ?? "1.1.07.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="harvest_entero_name" defaultValue={inv.harvest_entero_name ?? "CAMARÓN ENTERO COSECHADO"} /></label>
                <label>Camarón cola cosechado<input name="harvest_cola_account" defaultValue={inv.harvest_cola_account ?? "1.1.07.01.002"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="harvest_cola_name" defaultValue={inv.harvest_cola_name ?? "CAMARÓN COLA COSECHADO"} /></label>
                <label>Animales vivos (haber)<input name="animals_account" defaultValue={inv.animals_account ?? "1.2.03.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="animals_name" defaultValue={inv.animals_name ?? "ANIMALES VIVOS EN CRECIMIENTO"} /></label>
                <label>Mortalidad anormal<input name="mortality_account" defaultValue={inv.mortality_account ?? "5.1.03.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="mortality_name" defaultValue={inv.mortality_name ?? "CAPACIDAD NO UTILIZADA Y MORTALIDAD ANORMAL"} /></label>
                <label>Costo de ventas (ajuste de cierre)<input name="close_account" defaultValue={inv.close_account ?? "5.1.01.01.001"} placeholder="5.1.01.01.001" pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="close_name" defaultValue={inv.close_name ?? "COSTO DE VENTAS CAMARÓN ENTERO"} /></label>
                <div className="form-end"><SubmitButton>Guardar cuentas</SubmitButton></div>
              </form>
            </section>
          )}

          {hasVrAcc && (
            <section className="panel" aria-labelledby="vr-acc">
              <header className="panel-head"><h2 id="vr-acc">Valor razonable (NIC 41)</h2></header>
              <p className="panel-note">Subcuenta separada del costo histórico (1.2.03.01.001) para medir biomasa a valor razonable neto sin alterar el costo por libra ni la base fiscal SRI. Todas las líneas llevan el centro de costo de su piscina.</p>
              <form action={saveVrAccounts} className="panel-body form-grid">
                <label>Activo Biológico — Ajuste VR<input name="vr_asset_account" defaultValue={inv.vr_asset_account ?? "1.2.03.01.002"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="vr_asset_name" defaultValue={inv.vr_asset_name ?? "ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE (NIC 41)"} /></label>
                <label>Ganancia por ajuste NIC 41 (Ingreso)<input name="vr_gain_account" defaultValue={inv.vr_gain_account ?? "4.1.04.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="vr_gain_name" defaultValue={inv.vr_gain_name ?? "GANANCIA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"} /></label>
                <label>Pérdida por ajuste NIC 41 (Gasto)<input name="vr_loss_account" defaultValue={inv.vr_loss_account ?? "5.1.03.02.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" /></label>
                <label>Nombre<input name="vr_loss_name" defaultValue={inv.vr_loss_name ?? "PÉRDIDA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"} /></label>
                <label>Tarifa IR Ecuador (%) para NIC 12<input name="vr_tax_rate" type="number" step="0.01" min="0" max="100" defaultValue={String(inv.vr_tax_rate ?? "25")} /></label>
                <label>Peso mínimo comercial (g)<input name="vr_min_weight_g" type="number" step="0.1" min="0" defaultValue={String(inv.vr_min_weight_g ?? "5")} /></label>
                <div className="form-end"><SubmitButton>Guardar cuentas NIC 41</SubmitButton></div>
              </form>
            </section>
          )}

          {withoutAccount.length > 0 && (
            <section className="notice amarillo stack" role="status">
              <p><b>{withoutAccount.length} {withoutAccount.length === 1 ? "producto usado" : "productos usados"} en descargos sin cuentas contables.</b> Sus movimientos no podrán ir al diario hasta que se configuren.</p>
              <p>{withoutAccount.slice(0, 12).map(([code, name]) => `${code} ${name}`).join(" · ")}{withoutAccount.length > 12 ? " · …" : ""}</p>
            </section>
          )}

          <section className="panel" aria-labelledby="lista">
            <header className="panel-head"><h2 id="lista">Productos</h2><span className="count">{rows.length}</span></header>
            <form className="filter-bar" method="get">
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
              <p className="panel-body empty">{all.length === 0 ? "Aún no hay cuentas. Carga el Excel de contabilidad o agrega un producto." : "Ningún producto coincide con la búsqueda."}</p>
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
                          <form action={deleteAccount.bind(null, r.id)}>
                            <SubmitButton className="danger-ghost btn-compact" pending="Borrando…" confirm={`¿Borrar las cuentas de ${r.product_code} (${r.movement === "todos" ? "general" : MOVEMENTS[r.movement]})?`}>Borrar</SubmitButton>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="panel-foot"><b>General:</b> se usa en todos los movimientos del producto. Si un movimiento necesita otras cuentas, agrega una fila para ese movimiento: tiene prioridad sobre la general.{hasProrratea && <> <b>Prorratea:</b> en el descargo de bodega el producto se puede registrar sin piscina, sin centro de costo.</>}</p>
          </section>
        </>
      )}

      {showDrawer && (
        <Drawer title={editing ? `Cuentas de ${editing.product_code}` : "Agregar producto"} closeHref={here}>
          <Flash ok={sp.ok} error={sp.error} />
          <form action={saveAccount} className="form-stack">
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
            <SubmitButton>Guardar</SubmitButton>
          </form>
        </Drawer>
      )}
    </>
  );
}
