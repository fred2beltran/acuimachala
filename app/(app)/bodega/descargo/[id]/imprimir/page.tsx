import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { CONSUMPTION_TYPES, issueLabel, STATUS_LABEL, type IssueStatus } from "@/lib/bodega";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { APP_NAME } from "@/lib/brand";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { PrintButton } from "@/components/PrintButton";

export const metadata: Metadata = { title: "Imprimir descargo" };
export const dynamic = "force-dynamic";

const n = (v: unknown, d = 2) => (v == null ? "" : Number(v).toLocaleString("es-EC", { minimumFractionDigits: d, maximumFractionDigits: d }));
const q = (v: unknown) => (v == null ? "" : Number(v).toLocaleString("es-EC", { maximumFractionDigits: 3 }));

/** Comprobante del descargo para imprimir o guardar en PDF (desde el navegador). */
export default async function ImprimirDescargo({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { supabase: db, membership, allConnections } = await requireCompany();
  const cid = membership.company_id;
  const [issueRes, linesRes, members, phasesRes] = await Promise.all([
    db.from("feed_issues").select("*, warehouses(name, erp_code), farms(code, name)").eq("id", id).eq("company_id", cid).maybeSingle(),
    db.from("feed_issue_lines").select("*, cycles(ponds(name, farms(name)))").eq("issue_id", id).order("line_no"),
    db.rpc("company_members", { cid }),
    db.from("cost_phases").select("code, name").eq("company_id", cid),
  ]);
  const i = issueRes.data as Record<string, any> | null;
  if (!i) notFound();
  const conn = i.connection_id ? allConnections.find((c) => c.id === i.connection_id) : null;
  const lines = (linesRes.data ?? []) as Record<string, any>[];
  const phaseName = new Map(((phasesRes.data ?? []) as { code: string; name: string }[]).map((ph) => [ph.code, ph.name]));
  const who = new Map(((members.data ?? []) as { user_id: string; email: string }[]).map((m) => [m.user_id, m.email]));
  const type = CONSUMPTION_TYPES.find(([v]) => v === i.consumption_type)?.[1] ?? i.consumption_type;
  const kg = lines.reduce((s, l) => s + Number(l.kg ?? 0), 0);

  return (
    <article className="report issue-print">
      <div className="no-print report-actions">
        <Link href={`/bodega/descargo/${id}`}>← Volver al descargo</Link>
        <PrintButton />
      </div>
      <header>
        <p className="muted">{APP_NAME} · {membership.companies.name}{conn ? ` · Conexión ${conn.code ?? conn.name} (${conn.database_name})` : ""} · impreso el {fmtDateTime(new Date().toISOString())}</p>
        <h1>
          Descargo de bodega {issueLabel(i.doc_number, i.doc_prefix)}{" "}
          {conn && <ConnectionBadge code={conn.code ?? conn.name} name={conn.name} connections={allConnections} connectionId={conn.id} size="md" />}{" "}
          <span className="muted">· {STATUS_LABEL[i.status as IssueStatus]}</span>
        </h1>
      </header>
      <dl className="issue-facts">
        <dt>Fecha</dt><dd>{fmtDate(i.date)}</dd>
        <dt>Bodega</dt><dd>{i.warehouses ? `${i.warehouses.name} (${i.warehouses.erp_code})` : "—"}</dd>
        <dt>Camaronera</dt><dd>{i.farms?.name ?? "Todas"}</dd>
        <dt>Tipo de consumo</dt><dd>{type}</dd>
        <dt>Solicitante</dt><dd>{who.get(i.requested_by) ?? "—"}</dd>
        {i.confirmed_at && <><dt>Grabado</dt><dd>{fmtDateTime(i.confirmed_at)} · {who.get(i.confirmed_by) ?? "—"}</dd></>}
        {i.erp_doc && <><dt>Egreso ERP</dt><dd>{i.erp_doc}</dd></>}
        {i.void_reason && <><dt>Anulado</dt><dd>{i.void_reason}</dd></>}
        {i.notes && <><dt>Observaciones</dt><dd>{i.notes}</dd></>}
      </dl>
      <section className="report-table">
        <table className="data">
          <thead><tr><th>#</th><th>Código</th><th>Producto</th><th>Piscina</th><th>Centro de costo</th><th className="num">Cantidad</th><th>UM</th><th className="num">kg</th><th className="num">Costo unit.</th><th className="num">Subtotal USD</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td>{l.line_no}</td><td>{l.item_code}</td><td>{l.item_name}</td><td>{l.cycles?.ponds?.name ?? (l.cycle_id ? "—" : "Sin centro de costo")}{l.cycles?.ponds?.farms?.name && <span className="cell-sub">{l.cycles.ponds.farms.name}</span>}</td><td>{l.cycle_id ? phaseName.get(l.phase_code ?? "30") ?? l.phase_code ?? "30" : "Prorratea"}</td>
                <td className="num">{q(l.qty)}</td><td>{l.unit_name ?? l.unit}</td><td className="num">{q(l.kg)}</td><td className="num">{n(l.unit_cost, 4)}</td><td className="num">{n(l.subtotal)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th colSpan={7}>Total</th><th className="num">{q(kg)}</th><th /><th className="num">{n(i.total)}</th></tr></tfoot>
        </table>
      </section>
      <div className="issue-signs">
        <p>Entregado por (bodega)</p>
        <p>Recibido por</p>
      </div>
    </article>
  );
}
