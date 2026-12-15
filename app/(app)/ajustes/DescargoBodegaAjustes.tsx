import { SubmitButton } from "@/components/SubmitButton";
import type { requireCompany } from "@/lib/data";
import { ING_MODE_LABEL, INV_MODE_LABEL, type InvMode } from "@/lib/descargos-erp";
import { ASTO_MODE_LABEL, DEFAULT_TIDU, INTEGRACION_LABEL, integracionDe, type Integracion } from "@/lib/diarios-erp";
import { SOURCES, type Source } from "@/lib/diarios";
import { saveAstoErp, saveIngErp, saveInvErp, saveSettings, saveWarehouse } from "./bodega-actions";

type Db = Awaited<ReturnType<typeof requireCompany>>["supabase"];

/**
 * Ajustes › Descargo de bodega (solo administración): conexión del ERP y bodegas.
 * Los productos (código, nombre, unidad, stock y costo) se leen del ERP y no se editan aquí.
 */
export async function DescargoBodegaAjustes({ db, cid }: { db: Db; cid: string }) {
  const [settings, conns, whs, farms] = await Promise.all([
    db.from("inventory_settings").select("*").eq("company_id", cid).maybeSingle(),
    db.from("db_connections").select("id, name, mode, last_test_ok").eq("company_id", cid).order("name"),
    db.from("warehouses").select("*").eq("company_id", cid).order("name"),
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
  ]);
  if (settings.error?.code === "42P01" || whs.error?.code === "42P01") {
    return (
      <section className="panel" id="descargo-bodega" aria-labelledby="descargo-bodega-t">
        <header className="panel-head"><h2 id="descargo-bodega-t">Descargo de bodega</h2></header>
        <p className="panel-body muted">Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p>
      </section>
    );
  }
  const st = settings.data as Record<string, any> | null;
  // Integración en línea o en lote por tipo (0067); sin la columna, la tabla avisa.
  const integ = st && "erp_asto_integracion" in st ? integracionDe(st.erp_asto_integracion) : null;
  const connections = (conns.data ?? []) as { id: string; name: string; mode: string; last_test_ok: boolean | null }[];
  const warehouses = (whs.data ?? []) as { id: string; erp_code: string; name: string; farm_id: string | null; active: boolean }[];
  const farmList = (farms.data ?? []) as { id: string; code: string; name: string }[];

  const farmSelect = (value: string | null) => (
    <select name="farm_id" defaultValue={value ?? ""}>
      <option value="">—</option>
      {farmList.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
    </select>
  );

  return (
    <>
      <section className="panel" id="descargo-bodega" aria-labelledby="descargo-bodega-t">
        <header className="panel-head"><h2 id="descargo-bodega-t">Descargo de bodega</h2></header>
        <p className="panel-note">
          La app lee los productos (código, nombre, código de barras, unidad), su stock disponible y su costo promedio del inventario del ERP con una consulta fija de solo lectura, filtrada por empresa, sucursal y bodega. Los productos se crean y cambian en el ERP.
          La conexión se crea abajo, en <a href="#conexiones">Conexiones</a>; por agente hace falta la versión 1.3.
        </p>
        <form action={saveSettings} className="form-stack panel-body">
          <div className="form-row">
            <label>Conexión
              <select name="connection_id" defaultValue={st?.connection_id ?? ""}>
                <option value="">Elegir…</option>
                {connections.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.mode === "agente" ? "por agente" : "directa"}{c.last_test_ok === false ? " · última prueba falló" : ""}</option>)}
              </select>
            </label>
            <label>Tope por descargo para campo (USD)
              <input name="confirm_limit_usd" inputMode="decimal" defaultValue={st?.confirm_limit_usd ?? ""} placeholder="Sin tope" />
              <span className="field-hint">Más que esto queda en borrador y lo graba la administración.</span>
            </label>
          </div>
          <div className="form-row">
            <label>Empresa en el ERP (prbo_cod_empr)<input name="erp_company" defaultValue={st?.erp_company ?? "1"} required maxLength={20} /></label>
            <label>Sucursal en el ERP (prbo_cod_sucu)<input name="erp_branch" defaultValue={st?.erp_branch ?? "1"} required maxLength={20} /></label>
          </div>
          <div><SubmitButton>Guardar</SubmitButton></div>
        </form>
      </section>

      <section className="panel" id="egresos-erp" aria-labelledby="egresos-erp-t">
        <header className="panel-head"><h2 id="egresos-erp-t">Descargos en el ERP</h2></header>
        <p className="panel-note">
          Cada descargo y cada siembra con larva del ERP se graban en el ERP como egreso de bodega en el momento de grabarlos (cabecera en saeminv y una línea por producto en saedmov), pendientes de contabilizar allá. La bitácora está en Bodega › En el ERP.
          Usa la misma conexión; por agente hace falta la versión 1.7 (la 1.7 también trae el costo que recalcula el ERP). En vista previa no se escribe nada: Bodega › En el ERP muestra lo que se grabaría.
        </p>
        {st && !("erp_inv_mode" in st) ? (
          <p className="panel-body muted">Falta ejecutar la migración <code>0042_descargos_erp.sql</code> en Supabase.</p>
        ) : (
          <form action={saveInvErp} className="form-stack panel-body">
            <div className="form-row">
              <label>Envío
                <select name="erp_inv_mode" defaultValue={st?.erp_inv_mode ?? "vista_previa"}>
                  {(Object.keys(INV_MODE_LABEL) as InvMode[]).map((m) => <option key={m} value={m}>{INV_MODE_LABEL[m]}</option>)}
                </select>
              </label>
              <label>Transacción del ERP
                <input name="erp_inv_tran" defaultValue={st?.erp_inv_tran ?? "C001"} required maxLength={5} pattern="[A-Za-z0-9]{1,5}" />
                <span className="field-hint">Código en saetran (minv_cod_tran) y su secuencial en saedefi.</span>
              </label>
            </div>
            <div><SubmitButton>Guardar</SubmitButton></div>
          </form>
        )}
      </section>

      <section className="panel" id="cosecha-erp" aria-labelledby="cosecha-erp-t">
        <header className="panel-head"><h2 id="cosecha-erp-t">Cosecha en el ERP</h2></header>
        <p className="panel-note">
          Cada cosecha registrada entra al ERP como ingreso de producción a la bodega de productos terminados: una línea con las libras de la pesca,
          el costo de la corrida que se lleva la cosecha, el centro de costo .40 y la cuenta de inventario de la presentación. Suma el stock y recalcula
          el costo promedio de esa bodega. Por agente hace falta la versión 1.10. En vista previa no se escribe nada: Bodega › En el ERP muestra lo que se grabaría.
        </p>
        {st && !("erp_ing_mode" in st) ? (
          <p className="panel-body muted">Falta ejecutar la migración <code>0049_cosecha_ingreso_erp.sql</code> en Supabase.</p>
        ) : (
          <form action={saveIngErp} className="form-stack panel-body">
            <div className="form-row">
              <label>Envío
                <select name="erp_ing_mode" defaultValue={st?.erp_ing_mode ?? "vista_previa"}>
                  {(Object.keys(ING_MODE_LABEL) as InvMode[]).map((m) => <option key={m} value={m}>{ING_MODE_LABEL[m]}</option>)}
                </select>
              </label>
              <label>Transacción del ERP
                <input name="erp_ing_tran" defaultValue={st?.erp_ing_tran ?? "005"} required maxLength={5} pattern="[A-Za-z0-9]{1,5}" />
                <span className="field-hint">Ingreso de producción (saetran); su secuencial en saedefi, tipo 0.</span>
              </label>
              <label>Bodega en el ERP
                <input name="harvest_warehouse_code" defaultValue={st?.harvest_warehouse_code ?? "4"} required maxLength={10} pattern="[0-9]{1,10}" inputMode="numeric" />
                <span className="field-hint">Código de la bodega (prbo_cod_bode): 4 Productos terminados.</span>
              </label>
            </div>
            <div className="form-row">
              <label>Producto camarón entero
                <input name="harvest_item_code" defaultValue={st?.harvest_item_code ?? ""} required maxLength={40} placeholder="001-VTA-CAM-CAM-0001" />
              </label>
              <label>Producto camarón cola
                <input name="harvest_item_code_cola" defaultValue={st?.harvest_item_code_cola ?? ""} required maxLength={40} placeholder="001-VTA-CAM-CAM-0002" />
                <span className="field-hint">Cada producto debe estar creado en esa bodega del ERP.</span>
              </label>
            </div>
            <div className="form-row">
              <label>Cuenta inventario camarón entero (debe)
                <input name="harvest_entero_account" defaultValue={st?.harvest_entero_account ?? "1.1.07.01.001"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" placeholder="1.1.07.01.001" />
                <span className="field-hint">Cuenta deudora del Diario de Cosecha para productos terminados (entero).</span>
              </label>
              <label>Nombre de cuenta (entero)
                <input name="harvest_entero_name" defaultValue={st?.harvest_entero_name ?? "CAMARÓN ENTERO COSECHADO"} maxLength={120} />
              </label>
            </div>
            <div className="form-row">
              <label>Cuenta inventario camarón cola (debe)
                <input name="harvest_cola_account" defaultValue={st?.harvest_cola_account ?? "1.1.07.01.002"} required pattern="[0-9]+(\.[0-9]+)*" inputMode="decimal" placeholder="1.1.07.01.002" />
                <span className="field-hint">Cuenta deudora del Diario de Cosecha para productos terminados (cola).</span>
              </label>
              <label>Nombre de cuenta (cola)
                <input name="harvest_cola_name" defaultValue={st?.harvest_cola_name ?? "CAMARÓN COLA COSECHADO"} maxLength={120} />
              </label>
            </div>
            <div><SubmitButton>Guardar</SubmitButton></div>
          </form>
        )}
      </section>

      <section className="panel" id="diarios-erp" aria-labelledby="diarios-erp-t">
        <header className="panel-head"><h2 id="diarios-erp-t">Diarios en el ERP</h2></header>
        <p className="panel-note">
          Los diarios entran al ERP como asientos (saeasto y saedasi), igual que cuando el ERP mayoriza. En la tabla eliges cómo se integra cada
          movimiento: <b>en línea</b>, el movimiento de inventario y su asiento contable se graban al mismo tiempo, uno por movimiento; <b>en lote</b>,
          al registrar solo va el inventario y la parte contable la integras tú al cerrar el periodo o cuando lo requieras (un asiento por tipo y mes,
          «Enviar al ERP» en Diarios). Los egresos e ingresos de inventario que contabiliza cada asiento quedan mayorizados en el ERP. Antes de grabar
          se revisa que cuadre, que existan las cuentas y los centros y que el periodo esté abierto.
        </p>
        {st && !("erp_asto_mode" in st) ? (
          <p className="panel-body muted">Falta ejecutar la migración <code>0063_diarios_erp.sql</code> en Supabase.</p>
        ) : (
          <form action={saveAstoErp} className="form-stack panel-body">
            <div className="form-row">
              <label>Envío
                <select name="erp_asto_mode" defaultValue={st?.erp_asto_mode ?? "vista_previa"}>
                  {(Object.keys(ASTO_MODE_LABEL) as InvMode[]).map((m) => <option key={m} value={m}>{ASTO_MODE_LABEL[m]}</option>)}
                </select>
              </label>
              <label>Estado del asiento
                <input name="erp_asto_estado" defaultValue={st?.erp_asto_estado ?? "MY"} required maxLength={2} pattern="[A-Za-z]{1,2}" />
                <span className="field-hint">MY = mayorizado, como los asientos del ERP.</span>
              </label>
            </div>
            <div className="table-wrap">
              <table className="data">
                <caption className="sr-only">Integración de cada tipo de movimiento con el ERP</caption>
                <thead>
                  <tr><th scope="col">Movimiento</th><th scope="col">Integración</th><th scope="col">Tipo de diario (saetidu)</th></tr>
                </thead>
                <tbody>
                  {(Object.keys(SOURCES) as Source[]).map((k) => (
                    <tr key={k}>
                      <th scope="row">{SOURCES[k]}</th>
                      <td>
                        <label className="sr-only" htmlFor={`integ_${k}`}>Integración de {SOURCES[k]}</label>
                        {integ ? (
                          <select id={`integ_${k}`} name={`integ_${k}`} defaultValue={integ[k]}>
                            {(Object.keys(INTEGRACION_LABEL) as Integracion[]).map((m) => <option key={m} value={m}>{INTEGRACION_LABEL[m]}</option>)}
                          </select>
                        ) : <span className="muted">Falta la migración 0067</span>}
                      </td>
                      <td>
                        <label className="sr-only" htmlFor={`tidu_${k}`}>Tipo de diario de {SOURCES[k]}</label>
                        <input id={`tidu_${k}`} name={`tidu_${k}`} defaultValue={st?.erp_asto_tidu?.[k] ?? DEFAULT_TIDU[k]} required maxLength={3} pattern="[0-9]{3}" inputMode="numeric" size={4} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="field-hint">Tipo de diario del ERP (saetidu): egresos 010, ingresos 009 (Freddy); 051 Producción - Diarios y 001 Contabilidad - Diarios para lo que no es inventario.</p>
            <div><SubmitButton>Guardar</SubmitButton></div>
          </form>
        )}
      </section>

      <section className="panel" id="bodegas">
        <div className="panel-head"><h2>Bodegas del descargo</h2><span className="count">{warehouses.length}</span></div>
        <p className="panel-note">El código es el de la bodega en el ERP (prbo_cod_bode). La camaronera de la bodega se propone en el descargo.</p>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Código ERP</th><th>Nombre</th><th>Camaronera</th><th>Activa</th><th><span className="sr-only">Guardar</span></th></tr></thead>
            <tbody>
              {warehouses.map((w) => (
                <tr key={w.id}>
                  <td colSpan={5}>
                    <form action={saveWarehouse} className="inline wh-row">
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
                  <form action={saveWarehouse} className="inline wh-row">
                    <input name="erp_code" placeholder="Código ERP" aria-label="Código ERP de la bodega nueva" required maxLength={20} />
                    <input name="name" placeholder="Nombre" aria-label="Nombre de la bodega nueva" required maxLength={80} />
                    {farmSelect(null)}
                    <input type="hidden" name="active" value="1" />
                    <SubmitButton className="small">Agregar bodega</SubmitButton>
                  </form>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
