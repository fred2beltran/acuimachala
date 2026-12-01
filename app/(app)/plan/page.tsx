import { fmtDate } from "@/lib/format";
import { redirect } from "next/navigation";
import { fmt, planStatus, requireCompany } from "@/lib/data";

export default async function PlanPage() {
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const c = membership.companies;
  const status = planStatus(c);
  const [{ data: plans }, { data: payments }, { count: ponds }] = await Promise.all([
    supabase.from("plans").select("*").order("sort_order"),
    supabase.from("payments").select("created_at, plan, amount, method, reference, paid_until").eq("company_id", membership.company_id).order("created_at", { ascending: false }),
    supabase.from("ponds").select("id", { count: "exact", head: true }),
  ]);
  const instructions = process.env.PAYMENT_INSTRUCTIONS ?? "Escríbenos para coordinar el pago por transferencia.";

  return (
    <>
      <h1>Mi plan</h1>
      <div className="card">
        <p>
          Plan actual: <b>{plans?.find((p) => p.code === c.plan)?.name ?? c.plan}</b>
          {c.plan_expires_at && <> · pagado hasta {fmtDate(c.plan_expires_at)}</>}
          {status.expired && <span className="error"> (vencido: rigen los límites del plan gratis)</span>}
        </p>
        <p className="muted">Piscinas usadas: {ponds ?? 0} de {status.expired ? 3 : c.pond_limit}.</p>
      </div>

      <h2>Planes</h2>
      <div className="grid">
        {(plans ?? []).map((p) => (
          <div key={p.code} className="kpi">
            <span>{p.name}{p.code === c.plan && " · tu plan"}</span>
            <b>{p.price_month == null ? "Precio por definir" : Number(p.price_month) === 0 ? "Gratis" : `USD ${fmt(Number(p.price_month), 2)}/mes`}</b>
            <p className="muted">{p.description} Hasta {p.pond_limit} piscinas.</p>
          </div>
        ))}
      </div>

      <h2>Cómo pagar</h2>
      <div className="card">
        <p style={{ whiteSpace: "pre-line" }}>{instructions}</p>
        <p className="muted">Cuando confirmemos el pago, tu plan se activa hasta la fecha pagada.</p>
      </div>

      {(payments ?? []).length > 0 && (
        <>
          <h2>Pagos</h2>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Fecha</th><th>Plan</th><th>Monto (USD)</th><th>Método</th><th>Referencia</th><th>Válido hasta</th></tr></thead>
              <tbody>
                {(payments ?? []).map((p, i) => (
                  <tr key={i}><td>{fmtDate(p.created_at)}</td><td>{p.plan}</td><td>{fmt(Number(p.amount), 2)}</td><td>{p.method}</td><td>{p.reference ?? ""}</td><td>{fmtDate(p.paid_until)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
