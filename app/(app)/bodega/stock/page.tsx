import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import { available } from "@/lib/bodega";
import { loadWarehouseStock } from "@/lib/inventario-erp";
import { BodegaTabs } from "../BodegaTabs";

export const metadata: Metadata = { title: "Stock de bodega" };
export const dynamic = "force-dynamic";

const n = (v: number | null, d = 3) => (v == null ? "—" : v.toLocaleString("es-EC", { maximumFractionDigits: d }));

/** Stock de una bodega: lo del ERP, lo confirmado aquí que el ERP aún no descontó y lo disponible. */
export default async function StockPage({ searchParams }: { searchParams: Promise<{ bodega?: string; q?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  const cid = membership.company_id;
  const isAdmin = membership.role === "admin";
  const { data: whs } = await db.from("warehouses").select("id, name, erp_code").eq("company_id", cid).eq("active", true).order("name");
  const warehouses = (whs ?? []) as { id: string; name: string; erp_code: string }[];
  const wid = warehouses.find((w) => w.id === sp.bodega)?.id ?? warehouses[0]?.id;
  const r = wid ? await loadWarehouseStock(db, cid, wid) : null;
  const q = (sp.q ?? "").trim().toLowerCase();
  const items = r?.ok ? r.items.filter((i) => !q || i.code.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)) : [];

  return (
    <>
      <div className="page-head">
        <div><h1>Bodega</h1><p className="page-sub">Stock leído del ERP en este momento.</p></div>
        <div className="page-actions"><Link className="btn btn-lg" href="/bodega/descargo/nuevo">Nuevo descargo</Link></div>
      </div>
      <BodegaTabs active="stock" isAdmin={isAdmin} />
      {warehouses.length === 0 ? (
        <div className="panel empty"><p>No hay bodegas. {isAdmin ? <Link href="/bodega/ajustes">Créalas en Ajustes</Link> : "Pide a la administración que las cree."}</p></div>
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
                  <tr><th>Código</th><th>Producto</th><th>Línea · categoría</th><th>UM</th><th className="num">ERP</th><th className="num">Confirmado sin ERP</th><th className="num">Disponible</th><th className="num">Mínimo</th><th className="num">Costo USD</th>{isAdmin && <th><span className="sr-only">Ajustar</span></th>}</tr>
                </thead>
                <tbody>
                  {items.map((i) => {
                    const av = available(i);
                    const low = av != null && i.minStock != null && av < i.minStock;
                    return (
                      <tr key={i.code}>
                        <td>{i.code}</td>
                        <td>{i.name}</td>
                        <td className="small">{[i.line, i.category].filter(Boolean).join(" · ")}</td>
                        <td>{i.unit === "saco" ? `saco ${n(i.kgPerUnit, 2)} kg` : "kg"}</td>
                        <td className="num">{n(i.erpStock)}</td>
                        <td className="num">{i.committed ? n(i.committed) : ""}</td>
                        <td className="num"><b>{n(av)}</b>{low && <> <span className="status amarillo">Bajo mínimo</span></>}</td>
                        <td className="num">{n(i.minStock)}</td>
                        <td className="num">{i.unitCost == null ? "—" : i.unitCost.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</td>
                        {isAdmin && <td className="row-actions"><Link href={`/bodega/ajustes?item=${encodeURIComponent(i.code)}&bodega=${wid}#producto`}>Ajustar</Link></td>}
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
