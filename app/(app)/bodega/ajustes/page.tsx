import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { BodegaTabs } from "../BodegaTabs";
import { saveSettings, saveWarehouse } from "./actions";

export const metadata: Metadata = { title: "Ajustes de bodega" };
export const dynamic = "force-dynamic";

/** Conexión del ERP y bodegas. Los productos (código, nombre, código de barras, unidad y stock) se leen del ERP y no se editan aquí. */
export default async function BodegaAjustesPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/bodega");
  const cid = membership.company_id;
  const [settings, conns, whs, farms] = await Promise.all([
    db.from("inventory_settings").select("*").eq("company_id", cid).maybeSingle(),
    db.from("db_connections").select("id, name, mode, last_test_ok").eq("company_id", cid).order("name"),
    db.from("warehouses").select("*").eq("company_id", cid).order("name"),
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
  ]);
  if (settings.error?.code === "42P01" || whs.error?.code === "42P01") {
    return <div className="panel empty"><h1>Ajustes de bodega</h1><p>Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p></div>;
  }
  const st = settings.data as Record<string, any> | null;
  const connections = (conns.data ?? []) as { id: string; name: string; mode: string; last_test_ok: boolean | null }[];
  const warehouses = (whs.data ?? []) as { id: string; erp_code: string; name: string; farm_id: string | null; active: boolean }[];
  const farmList = (farms.data ?? []) as { id: string; code: string; name: string }[];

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
          La app lee los productos (código, nombre, código de barras, unidad), su stock disponible y su costo promedio con una consulta fija de solo lectura (saeprbo, saeprod, saeunid…), tal cual,, filtrada por empresa, sucursal y bodega. Los productos se crean y cambian en el ERP.
          Las conexiones se crean en <Link href="/ajustes#conexiones">Ajustes › Conexiones</Link>; por agente hace falta la versión 1.3.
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
            <label>Empresa en el ERP (prbo_cod_empr)<input name="erp_company" defaultValue={st?.erp_company ?? "1"} required maxLength={20} /></label>
            <label>Sucursal en el ERP (prbo_cod_sucu)<input name="erp_branch" defaultValue={st?.erp_branch ?? "1"} required maxLength={20} /></label>
          </div>
          <div><SubmitButton>Guardar</SubmitButton></div>
        </form>
      </section>

      <section className="panel" id="bodegas">
        <div className="panel-head"><h2>Bodegas</h2><span className="count">{warehouses.length}</span></div>
        <p className="panel-note">El código es el de la bodega en el ERP (prbo_cod_bode). La camaronera de la bodega se propone en el descargo; el costo de cada línea va a la etapa Engorde de la corrida de su piscina.</p>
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
