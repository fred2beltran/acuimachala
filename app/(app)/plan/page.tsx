import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { fmt, planStatus, requireCompany } from "@/lib/data";
import { fmtDate } from "@/lib/format";

export const metadata: Metadata = { title: "Mi plan" };

const FREE_LIMIT = 3;

export default async function PlanPage() {
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const c = membership.companies;
  const status = planStatus(c);
  const [{ data: plans }, { data: payments }, { count }] = await Promise.all([
    supabase.from("plans").select("*").order("sort_order"),
    supabase.from("payments").select("created_at, plan, amount, method, reference, paid_until").eq("company_id", membership.company_id).order("created_at", { ascending: false }),
    supabase.from("ponds").select("id", { count: "exact", head: true }),
  ]);
  const instructions = process.env.PAYMENT_INSTRUCTIONS ?? "Escríbenos para coordinar el pago por transferencia.";
  const current = plans?.find((p) => p.code === c.plan);
  const ponds = count ?? 0;
  const limit = status.expired ? FREE_LIMIT : c.pond_limit;
  const usage = limit > 0 ? Math.min(100, Math.round((ponds / limit) * 100)) : 0;
  const near = usage >= 80;
  const price = (v: unknown) => (v == null ? "Por definir" : Number(v) === 0 ? "USD 0" : `USD ${fmt(Number(v), 2)}`);
  const planName = (code: string) => plans?.find((p) => p.code === code)?.name ?? code;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Mi plan</h1>
          <p className="page-sub">{c.name} · plan {current?.name ?? c.plan}</p>
        </div>
      </header>

      {status.expired && (
        <section className="notice rojo" aria-label="Plan vencido">
          <span className="dot rojo" aria-hidden="true" />
          <div>
            <b>Plan vencido</b>
            <ul><li>Venció el {fmtDate(c.plan_expires_at)}. Mientras tanto rigen los límites del plan Gratis ({FREE_LIMIT} piscinas).</li></ul>
          </div>
        </section>
      )}

      <section className="bento bento-3" aria-label="Estado del plan">
        <article className="tile">
          <p className="tile-label">Plan actual</p>
          <p className="tile-value">{current?.name ?? c.plan}</p>
          <p className="tile-foot">{price(current?.price_month)}{current?.price_month != null && Number(current.price_month) > 0 && " al mes"}</p>
        </article>
        <article className="tile">
          <p className="tile-label">Vigencia</p>
          <p className="tile-value tile-value-sm">{c.plan_expires_at ? fmtDate(c.plan_expires_at) : "Sin vencimiento"}</p>
          <p className="tile-foot">
            {status.daysLeft == null ? "El plan Gratis no vence"
              : status.expired ? <span className="status rojo">Vencido</span>
              : status.daysLeft <= 15 ? <span className="status amarillo">Vence en {status.daysLeft} {status.daysLeft === 1 ? "día" : "días"}</span>
              : <>Quedan {status.daysLeft} días</>}
          </p>
        </article>
        <article className="tile">
          <p className="tile-label">Piscinas usadas</p>
          <p className="tile-value">{ponds}<span className="unit">de {limit}</span></p>
          <div className={`meter${near ? " is-near" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={ponds} aria-label="Piscinas usadas">
            <span style={{ width: `${usage}%` }} />
          </div>
          <p className="tile-foot">{near ? "Cerca del límite: considera subir de plan" : `${Math.max(0, limit - ponds)} disponibles`}</p>
        </article>
      </section>

      <section className="panel" aria-labelledby="planes">
        <header className="panel-head"><h2 id="planes">Planes</h2></header>
        <div className="plan-grid">
          {(plans ?? []).map((p) => {
            const mine = p.code === c.plan;
            return (
              <article key={p.code} className={`plan-card${mine ? " is-current" : ""}`}>
                <div className="plan-card-head">
                  <h3>{p.name}</h3>
                  {mine && <span className="status verde">Tu plan</span>}
                </div>
                <p className="plan-price">{price(p.price_month)}{p.price_month != null && Number(p.price_month) > 0 && <span className="unit">/mes</span>}</p>
                <p className="plan-limit">Hasta {p.pond_limit} piscinas</p>
                {p.description && !p.description.includes(`${p.pond_limit} piscinas`) && <p className="muted small">{p.description}</p>}
              </article>
            );
          })}
        </div>
      </section>

      <section className="panel" aria-labelledby="pagar">
        <header className="panel-head"><h2 id="pagar">Cómo pagar</h2></header>
        <div className="panel-body">
          <p className="pre-line">{instructions}</p>
          <p className="muted small">Cuando confirmemos el pago, tu plan se activa hasta la fecha pagada.</p>
        </div>
      </section>

      {(payments ?? []).length > 0 && (
        <section className="panel" aria-labelledby="pagos">
          <header className="panel-head"><h2 id="pagos">Pagos</h2><span className="count">{payments!.length}</span></header>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Fecha</th><th scope="col">Plan</th><th scope="col" className="num">Monto (USD)</th><th scope="col">Método</th><th scope="col">Referencia</th><th scope="col">Válido hasta</th></tr></thead>
              <tbody>
                {payments!.map((p, i) => (
                  <tr key={i}><td>{fmtDate(p.created_at)}</td><td>{planName(p.plan)}</td><td className="num">{fmt(Number(p.amount), 2)}</td><td>{p.method}</td><td>{p.reference ?? ""}</td><td>{fmtDate(p.paid_until)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
