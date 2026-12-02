import { fmtDate } from "@/lib/format";
import { notFound } from "next/navigation";
import { requireCompany } from "@/lib/data";

type Row = { id: string; name: string; pond_count: number; member_count: number; admin_email: string | null; created_at: string };

export default async function AdminPage() {
  const { supabase } = await requireCompany();
  const { data: isOwner } = await supabase.rpc("is_platform_admin");
  if (!isOwner) notFound();
  const { data: companies } = await supabase.rpc("platform_companies");
  const rows = (companies ?? []) as Row[];
  const ponds = rows.reduce((a, r) => a + Number(r.pond_count), 0);
  const members = rows.reduce((a, r) => a + Number(r.member_count), 0);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Administración</h1>
          <p className="page-sub">Acuimachala · {rows.length} camaroneras</p>
        </div>
      </header>

      <div className="bento bento-3 admin-metrics">
        <div className="tile"><p className="tile-label">Camaroneras</p><p className="tile-value">{rows.length}</p></div>
        <div className="tile"><p className="tile-label">Piscinas</p><p className="tile-value">{ponds}</p></div>
        <div className="tile"><p className="tile-label">Usuarios</p><p className="tile-value">{members}</p></div>
      </div>

      <section className="panel" aria-labelledby="camaroneras-admin">
        <div className="panel-head"><h2 id="camaroneras-admin">Camaroneras</h2><span className="count">{rows.length}</span></div>
        <div className="table-wrap">
        <table className="data">
          <thead><tr><th>Camaronera</th><th>Admin</th><th>Piscinas</th><th>Usuarios</th><th>Alta</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="cell-main">{r.name}</td><td>{r.admin_email ?? "—"}</td>
                <td className="num">{r.pond_count}</td><td className="num">{r.member_count}</td><td>{fmtDate(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </section>
    </>
  );
}
