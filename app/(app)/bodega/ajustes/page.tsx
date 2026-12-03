import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { BodegaTabs } from "../BodegaTabs";
import { saveItem, saveSettings, saveWarehouse } from "./actions";

export const metadata: Metadata = { title: "Ajustes de bodega" };
export const dynamic = "force-dynamic";

/** Conexión del ERP, bodegas y datos que el ERP no tiene de cada producto (UM, kg por saco, mínimo, código de barras). */
export default async function BodegaAjustesPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; item?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/bodega");
  const cid = membership.company_id;
  const [settings, conns, whs, farms, item] = await Promise.all([
    db.from("inventory_settings").select("*").eq("company_id", cid).maybeSingle(),
    db.from("db_connections").select("id, name, mode, last_test_ok").eq("company_id", cid).order("name"),
    db.from("warehouses").select("*").eq("company_id", cid).order("name"),
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    sp.item ? db.from("feed_items").select("*").eq("company_id", cid).eq("erp_code", sp.item).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  if (settings.error?.code === "42P01" || whs.error?.code === "42P01") {
    return <div className="panel empty"><h1>Ajustes de bodega</h1><p>Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p></div>;
  }
  const st = settings.data as Record<string, any> | null;
  const connections = (conns.data ?? []) as { id: string; name: string; mode: string; last_test_ok: boolean | null }[];
  const warehouses = (whs.data ?? []) as { id: string; erp_code: string; name: string; farm_id: string | null; active: boolean }[];
  const farmList = (farms.data ?? []) as { id: string; code: string; name: string }[];
  const it = item.data as Record<string, any> | null;

  const farmSelect = (value: string | null) => (
    <select name="farm_id" defaultValue={value ?? ""}>
      <option value="">—</option>
      {farmList.map((f) => <option key={f.id} value={f.id}>{f.code} · {f.name}</option>)}
    </select>
  );

  return (
    <>
      <div className="page-head"><div><h1>Bodega</h1><p className="page-sub">Ajustes de inventario. Solo la administración los ve.</p></div></div>
      <BodegaTabs active="ajustes" isAdmin />
      <Flash ok={sp.ok} error={sp.error} />

      <section className="panel">
        <div className="panel-head"><h2>Conexión con el inventario del ERP</h2></div>
        <p className="panel-note">
          La app lee productos y stock con una consulta fija de solo lectura (tablas saeprod y saeprbo), filtrada por empresa, sucursal y bodega.
          Las conexiones se crean en <Link href="/ajustes#conexiones">Ajustes › Conexiones</Link>; por agente hace falta la versión 1.1.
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
              <span className="field-hint">Más que esto queda en borrador y lo confirma la administración.</span>
            </label>
          </div>
          <div className="form-row">
            <label>Empresa en el ERP (prod_cod_empr)<input name="erp_company" defaultValue={st?.erp_company ?? "1"} required maxLength={20} /></label>
            <label>Sucursal en el ERP (prod_cod_sucu)<input name="erp_branch" defaultValue={st?.erp_branch ?? "1"} required maxLength={20} /></label>
          </div>
          <div><SubmitButton>Guardar</SubmitButton></div>
        </form>
      </section>

      <section className="panel" id="bodegas">
        <div className="panel-head"><h2>Bodegas</h2><span className="count">{warehouses.length}</span></div>
        <p className="panel-note">El código es el de la bodega en el ERP (prbo_cod_bode). La camaronera se propone como centro de costo del descargo.</p>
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

      <section className="panel" id="producto">
        <div className="panel-head"><h2>Datos de un producto</h2></div>
        <p className="panel-note">
          Lo que el ERP no dice: en qué unidad está su stock, cuántos kg trae el saco, el stock mínimo y el código de barras.
          El costo unitario se propone en el descargo y se actualiza con el último usado. Elige el producto desde <Link href="/bodega/stock">Stock</Link> › Ajustar.
        </p>
        <form action={saveItem} className="form-stack panel-body">
          <div className="form-row">
            <label>Código del ERP<input name="erp_code" defaultValue={it?.erp_code ?? sp.item ?? ""} required /></label>
            <label>Código de barras<input name="barcode" defaultValue={it?.barcode ?? ""} placeholder="Opcional: lo que lee el escáner" /></label>
          </div>
          <div className="form-row">
            <label>Unidad del stock en el ERP
              <select name="unit" defaultValue={it?.unit ?? "saco"}><option value="saco">Saco</option><option value="kg">Kilogramo</option></select>
            </label>
            <label>kg por saco<input name="kg_per_unit" inputMode="decimal" defaultValue={it?.kg_per_unit ?? 25} /></label>
          </div>
          <div className="form-row">
            <label>Stock mínimo (en la unidad del ERP)<input name="min_stock" inputMode="decimal" defaultValue={it?.min_stock ?? ""} placeholder="Sin alerta" /></label>
            <label>Costo unitario USD<input name="unit_cost" inputMode="decimal" defaultValue={it?.unit_cost ?? ""} placeholder="Se toma del último descargo" /></label>
          </div>
          <div><SubmitButton>Guardar producto</SubmitButton></div>
        </form>
      </section>
    </>
  );
}
