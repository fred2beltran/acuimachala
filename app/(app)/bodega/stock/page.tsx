import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import { available } from "@/lib/bodega";
import { loadWarehouseStock } from "@/lib/inventario-erp";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { BodegaTabs } from "../BodegaTabs";

export const metadata: Metadata = { title: "Stock de bodega" };
export const dynamic = "force-dynamic";

const n = (v: number | null, d = 3) => (v == null ? "—" : v.toLocaleString("es-EC", { maximumFractionDigits: d }));

/** Stock de una bodega tal como lo da el ERP de la conexión activa (sin saldo 0): disponible, unidad y costo promedio. */
export default async function StockPage({ searchParams }: { searchParams: Promise<{ bodega?: string; q?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, connectionCode, activeConnection, connections } = await requireCompany();
  const cid = membership.company_id;
  const isAdmin = membership.role === "admin";
  const whQ = db.from("warehouses").select("id, name, erp_code").eq("company_id", cid).eq("active", true);
  const { data: whs } = await (connectionId ? whQ.eq("connection_id", connectionId) : whQ).order("name");
  const warehouses = (whs ?? []) as { id: string; name: string; erp_code: string }[];
  const wid = warehouses.find((w) => w.id === sp.bodega)?.id ?? warehouses[0]?.id;
  const r = wid ? await loadWarehouseStock(db, cid, wid, undefined, connectionId) : null;
  const q = (sp.q ?? "").trim().toLowerCase();
  const items = r?.ok ? r.items.filter((i) => !q || i.code.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)) : [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Bodega · Stock{" "}
            {connectionCode && <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />}
          </h1>
          <p className="page-sub">Productos y stock leídos en vivo desde el ERP de la conexión activa ({activeConnection?.database_name ?? connectionCode ?? "ERP"}).</p>
        </div>
        <div className="page-actions"><Link className="btn btn-lg" href="/bodega/descargo/nuevo">Nuevo descargo</Link></div>
      </div>
      <BodegaTabs active="stock" isAdmin={isAdmin} />
      {warehouses.length === 0 ? (
        <div className="panel empty">
          <p>
            No hay bodegas en {connectionCode ?? "esta conexión"}.{" "}
            {isAdmin
              ? <Link href={connectionId ? `/ajustes/erp?conn=${connectionId}&tab=conexion` : "/ajustes/erp?tab=conexion"}>Créalas en Configuración ERP</Link>
              : "Pide a la administración que las cree."}
          </p>
        </div>
      ) : (
        <section className="panel">
          <form className="filter-bar" method="get">
            <label>Bodega
              <select name="bodega" defaultValue={wid}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.erp_code})</option>)}</select>
            </label>
            <label className="filter-wide">Buscar<input name="q" defaultValue={sp.q ?? ""} placeholder="Código o nombre" /></label>
            <button className="secondary">Ver</button>
          </form>
          {r && !r.ok ? (
            <p className="flash flash-error panel-body">{r.message}</p>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr><th>Código</th><th>Producto</th><th>Unidad</th><th className="num col-avail">Disponible</th><th className="num">Costo promedio USD</th></tr>
                </thead>
                <tbody>
                  {items.map((i) => {
                    const av = available(i);
                    return (
                      <tr key={i.code}>
                        <td>{i.code}</td>
                        <td>{i.name}</td>
                        <td>{i.unitName}</td>
                        <td className="num col-avail">{n(av)}{av != null && av < 0 && <> <span className="status rojo">Negativo</span></>}</td>
                        <td className="num">{i.unitCost == null ? "—" : i.unitCost.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {items.length === 0 && <p className="panel-body muted">Sin productos{q ? " con esa búsqueda" : ""}.</p>}
            </div>
          )}
        </section>
      )}
    </>
  );
}
