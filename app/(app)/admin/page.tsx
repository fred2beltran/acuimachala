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
      <h1>Administración de ZoraAqua</h1>
      <Flash ok={ok} error={error} />

      <div className="grid">
        <div className="kpi"><span>Camaroneras</span><b>{rows.length}</b></div>
        <div className="kpi"><span>Con plan pagado vigente</span><b>{rows.filter((r) => r.plan !== "gratis" && r.plan_expires_at && r.plan_expires_at >= now).length}</b></div>
        <div className="kpi"><span>Vencidas</span><b>{rows.filter((r) => r.plan !== "gratis" && r.plan_expires_at && r.plan_expires_at < now).length}</b></div>
      </div>

      <h2>Clientes</h2>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Camaronera</th><th>Admin</th><th>Plan</th><th>Pagado hasta</th><th>Piscinas</th><th>Usuarios</th><th>Alta</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td><td>{r.admin_email ?? ""}</td><td>{r.plan}</td>
                <td className={r.plan_expires_at && r.plan_expires_at < now ? "error" : ""}>{fmtDate(r.plan_expires_at)}</td>
                <td>{r.pond_count}</td><td>{r.member_count}</td><td>{fmtDate(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Registrar pago</h2>
      <div className="card">
        <form action={recordPayment} className="inline">
          <label>Camaronera<select name="company_id" required>{rows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label>Plan<select name="plan">{(plans ?? []).filter((p) => p.code !== "gratis").map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</select></label>
          <label>Monto (USD)<input name="amount" type="number" step="0.01" min="0" required /></label>
          <label>Pagado hasta<input name="paid_until" type="date" defaultValue={nextMonth} required /></label>
          <label>Método<select name="method"><option value="transferencia">Transferencia</option><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="otro">Otro</option></select></label>
          <label>Referencia<input name="reference" placeholder="N.º de comprobante" /></label>
          <SubmitButton>Registrar y activar</SubmitButton>
        </form>
      </div>

      <h2>Precios de los planes</h2>
      <div className="card">
        {(plans ?? []).map((p) => (
          <form key={p.code} action={updatePlan.bind(null, p.code)} className="inline" style={{ marginBottom: 8 }}>
            <label>Plan<input value={p.name} disabled /></label>
            <label>Precio USD/mes (vacío = por definir)<input name="price_month" type="number" step="0.01" min="0" defaultValue={p.price_month ?? ""} /></label>
            <label>Piscinas máximas<input name="pond_limit" type="number" min="1" defaultValue={p.pond_limit} required /></label>
            <SubmitButton className="secondary">Guardar</SubmitButton>
          </form>
        ))}
      </div>
    </>
  );
}
