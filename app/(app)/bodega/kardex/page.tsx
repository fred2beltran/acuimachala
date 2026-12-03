import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import { issueLabel } from "@/lib/bodega";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { BodegaTabs } from "../BodegaTabs";

export const metadata: Metadata = { title: "Kardex" };
export const dynamic = "force-dynamic";

/** Movimientos de la app (salidas al confirmar, reversos al anular), con saldo acumulado por producto. */
export default async function KardexPage({ searchParams }: { searchParams: Promise<{ bodega?: string; item?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  const cid = membership.company_id;
  const { data: whs } = await db.from("warehouses").select("id, name, erp_code").eq("company_id", cid).order("name");
  const warehouses = (whs ?? []) as { id: string; name: string; erp_code: string }[];
  const wid = warehouses.find((w) => w.id === sp.bodega)?.id ?? warehouses[0]?.id;
  const item = (sp.item ?? "").trim();
  let q = db.from("stock_movements").select("id, item_code, date, kind, qty, unit_cost, issue_id, created_at, created_by").eq("company_id", cid)
    .order("created_at", { ascending: true }).limit(2000);
  if (wid) q = q.eq("warehouse_id", wid);
  if (item) q = q.eq("item_code", item);
  const [movs, issues, members, names] = await Promise.all([
    q,
    db.from("feed_issues").select("id, doc_number, status").eq("company_id", cid),
    db.rpc("company_members", { cid }),
    db.from("feed_issue_lines").select("item_code, item_name").eq("company_id", cid).limit(5000),
  ]);
  const rows = (movs.data ?? []) as { id: number; item_code: string; date: string; kind: string; qty: number; unit_cost: number | null; issue_id: string; created_at: string; created_by: string }[];
  const doc = new Map(((issues.data ?? []) as { id: string; doc_number: number; status: string }[]).map((i) => [i.id, i]));
  const who = new Map(((members.data ?? []) as { user_id: string; email: string }[]).map((m) => [m.user_id, m.email]));
  const nameOf = new Map(((names.data ?? []) as { item_code: string; item_name: string }[]).map((l) => [l.item_code, l.item_name]));
  const running = new Map<string, number>();
  const withBalance = rows.map((r) => {
    const b = (running.get(r.item_code) ?? 0) + Number(r.qty);
    running.set(r.item_code, b);
    return { ...r, balance: b };
  }).reverse();
  const f = (v: number) => v.toLocaleString("es-EC", { maximumFractionDigits: 3 });

  return (
    <>
      <div className="page-head">
        <div><h1>Bodega</h1><p className="page-sub">Kardex de la app: salidas por descargo y reversos por anulación. El saldo del ERP está en Stock.</p></div>
      </div>
      <BodegaTabs active="kardex" isAdmin={membership.role === "admin"} />
      <section className="panel">
        <form className="filter-bar" method="get">
          <label>Bodega
            <select name="bodega" defaultValue={wid}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.erp_code})</option>)}</select>
          </label>
          <label>Código del producto<input name="item" defaultValue={item} placeholder="Todos" /></label>
          <button className="secondary">Ver</button>
        </form>
        {withBalance.length === 0 ? (
          <p className="panel-body muted">Sin movimientos.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Fecha</th><th>Documento</th><th>Producto</th><th>Movimiento</th><th className="num">Cantidad</th><th className="num">Acumulado app</th><th className="num">Costo USD</th><th>Usuario</th></tr></thead>
              <tbody>
                {withBalance.map((r) => {
                  const d = doc.get(r.issue_id);
                  return (
                    <tr key={r.id}>
                      <td>{fmtDate(r.date)}<span className="cell-sub">{fmtDateTime(r.created_at)}</span></td>
                      <td>{d ? <Link href={`/bodega/descargo/${d.id}`}>{issueLabel(d.doc_number)}</Link> : "—"}</td>
                      <td>{nameOf.get(r.item_code) ?? r.item_code}<span className="cell-sub"><Link href={`/bodega/kardex?bodega=${wid}&item=${encodeURIComponent(r.item_code)}`}>{r.item_code}</Link></span></td>
                      <td>{r.kind === "salida" ? "Salida" : "Reverso por anulación"}</td>
                      <td className="num">{f(Number(r.qty))}</td>
                      <td className="num">{f(r.balance)}</td>
                      <td className="num">{r.unit_cost == null ? "" : Number(r.unit_cost).toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</td>
                      <td className="small">{who.get(r.created_by) ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
