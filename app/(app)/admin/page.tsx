import { fmtDate } from "@/lib/format";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { notFound } from "next/navigation";
import { requireCompany, today } from "@/lib/data";
import { recordPayment, updatePlan } from "./actions";

type Row = { id: string; name: string; plan: string; plan_expires_at: string | null; pond_count: number; member_count: number; admin_email: string | null; created_at: string };

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const { supabase } = await requireCompany();
  const { data: isOwner } = await supabase.rpc("is_platform_admin");
  if (!isOwner) notFound();
  const [{ data: companies }, { data: plans }] = await Promise.all([
    supabase.rpc("platform_companies"),
    supabase.from("plans").select("*").order("sort_order"),
  ]);
  const rows = (companies ?? []) as Row[];
  const now = today();
  const nextMonth = new Date(Date.now() + 31 * 86_400_000).toISOString().slice(0, 10);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Administración</h1>
          <p className="page-sub">Acuimachala · {rows.length} camaroneras</p>
        </div>
      </header>
      <Flash ok={ok} error={error} />

      <div className="bento bento-3 admin-metrics">
        <div className="tile"><p className="tile-label">Camaroneras</p><p className="tile-value">{rows.length}</p></div>
        <div className="tile"><p className="tile-label">Planes vigentes</p><p className="tile-value">{rows.filter((r) => r.plan !== "gratis" && r.plan_expires_at && r.plan_expires_at >= now).length}</p></div>
        <div className="tile"><p className="tile-label">Pagos vencidos</p><p className="tile-value">{rows.filter((r) => r.plan !== "gratis" && r.plan_expires_at && r.plan_expires_at < now).length}</p></div>
      </div>

      <section className="panel" aria-labelledby="clientes-admin">
        <div className="panel-head"><h2 id="clientes-admin">Clientes</h2><span className="count">{rows.length}</span></div>
        <div className="table-wrap">
        <table className="data">
          <thead><tr><th>Camaronera</th><th>Admin</th><th>Plan</th><th>Pagado hasta</th><th>Piscinas</th><th>Usuarios</th><th>Alta</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="cell-main">{r.name}</td><td>{r.admin_email ?? "—"}</td><td>{r.plan}</td>
                <td className={r.plan_expires_at && r.plan_expires_at < now ? "cell-bad" : "num"}>{fmtDate(r.plan_expires_at)}</td>
                <td className="num">{r.pond_count}</td><td className="num">{r.member_count}</td><td>{fmtDate(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </section>

      <section className="panel" aria-labelledby="registrar-pago">
        <div className="panel-head"><h2 id="registrar-pago">Registrar pago</h2></div>
        <form action={recordPayment} className="admin-form form-stack">
          <div className="form-row">
            <label>Camaronera<select name="company_id" required><option value="">Seleccionar</option>{rows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
            <label>Plan<select name="plan">{(plans ?? []).filter((p) => p.code !== "gratis").map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</select></label>
            <label>Monto (USD)<input name="amount" type="number" step="0.01" min="0" required /></label>
            <label>Pagado hasta<input name="paid_until" type="date" defaultValue={nextMonth} required /></label>
            <label>Método<select name="method"><option value="transferencia">Transferencia</option><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="otro">Otro</option></select></label>
            <label>Referencia<input name="reference" placeholder="N.º de comprobante" /></label>
          </div>
          <div className="panel-actions"><SubmitButton>Registrar y activar</SubmitButton></div>
        </form>
      </section>

      <section className="panel" aria-labelledby="precios-plan">
        <div className="panel-head"><h2 id="precios-plan">Precios de los planes</h2></div>
        <div className="admin-plan-list">
          {(plans ?? []).map((p) => (
            <form key={p.code} action={updatePlan.bind(null, p.code)} className="admin-plan-row">
              <label>Plan<input value={p.name} disabled /></label>
              <label>Precio USD/mes<input name="price_month" type="number" step="0.01" min="0" defaultValue={p.price_month ?? ""} /></label>
              <label>Piscinas máximas<input name="pond_limit" type="number" min="1" defaultValue={p.pond_limit} required /></label>
              <SubmitButton className="secondary">Guardar</SubmitButton>
            </form>
          ))}
        </div>
      </section>
    </>
  );
}
