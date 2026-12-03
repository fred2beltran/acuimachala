import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import { issueLabel, STATUS_LABEL, STATUS_TONE, type IssueStatus } from "@/lib/bodega";
import { fmtDate } from "@/lib/format";
import { Flash } from "@/components/Flash";
import { BodegaTabs } from "./BodegaTabs";

export const metadata: Metadata = { title: "Bodega" };
export const dynamic = "force-dynamic";

const STATUSES: IssueStatus[] = ["borrador", "confirmado", "contabilizado", "anulado"];

/** Descargos de alimento: los últimos, con filtro por estado. */
export default async function BodegaPage({ searchParams }: { searchParams: Promise<{ estado?: string; ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  const cid = membership.company_id;
  const estado = (STATUSES as string[]).includes(sp.estado ?? "") ? (sp.estado as IssueStatus) : null;
  let q = db.from("feed_issues").select("id, doc_number, date, status, total, reference, requested_by, warehouse_id, created_at").eq("company_id", cid)
    .order("doc_number", { ascending: false }).limit(200);
  if (estado) q = q.eq("status", estado);
  const [issues, wh, members, lines] = await Promise.all([
    q,
    db.from("warehouses").select("id, name").eq("company_id", cid),
    db.rpc("company_members", { cid }),
    db.from("feed_issue_lines").select("issue_id, kg").eq("company_id", cid).limit(5000),
  ]);
  if (issues.error?.code === "42P01") {
    return <div className="panel empty"><h1>Bodega</h1><p>Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p></div>;
  }
  const rows = (issues.data ?? []) as { id: string; doc_number: number; date: string; status: IssueStatus; total: number; reference: string | null; requested_by: string; warehouse_id: string | null }[];
  const whName = new Map(((wh.data ?? []) as { id: string; name: string }[]).map((w) => [w.id, w.name]));
  const who = new Map(((members.data ?? []) as { user_id: string; email: string }[]).map((m) => [m.user_id, m.email]));
  const kgOf = new Map<string, number>();
  for (const l of (lines.data ?? []) as { issue_id: string; kg: number | null }[]) kgOf.set(l.issue_id, (kgOf.get(l.issue_id) ?? 0) + Number(l.kg ?? 0));
  const drafts = rows.filter((r) => r.status === "borrador").length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Bodega</h1>
          <p className="page-sub">Descargos de alimento con el stock del ERP. Al confirmar, cada línea queda como alimento de su piscina.</p>
        </div>
        <div className="page-actions"><Link className="btn btn-lg" href="/bodega/descargo/nuevo">Nuevo descargo</Link></div>
      </div>
      <BodegaTabs active="descargos" isAdmin={membership.role === "admin"} />
      <Flash ok={sp.ok} error={sp.error} />
      <section className="panel">
        <div className="panel-head">
          <h2>Descargos</h2><span className="count">{rows.length}</span>
          <nav className="chips" aria-label="Filtrar por estado">
            <Link href="/bodega" aria-current={!estado ? "true" : undefined}>Todos</Link>
            {STATUSES.map((s) => (
              <Link key={s} href={`/bodega?estado=${s}`} aria-current={estado === s ? "true" : undefined}>
                {STATUS_LABEL[s]}{s === "borrador" && !estado && drafts > 0 ? <span className="chip-n"> {drafts}</span> : null}
              </Link>
            ))}
          </nav>
        </div>
        {rows.length === 0 ? (
          <p className="panel-body muted">Aún no hay descargos{estado ? " en ese estado" : ""}.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>N°</th><th>Fecha</th><th>Bodega</th><th>Solicitante</th><th>Referencia</th><th className="num">kg</th><th className="num">USD</th><th>Estado</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><Link className="row-link" href={`/bodega/descargo/${r.id}`}>{issueLabel(r.doc_number)}</Link></td>
                    <td>{fmtDate(r.date)}</td>
                    <td>{(r.warehouse_id && whName.get(r.warehouse_id)) ?? "—"}</td>
                    <td>{who.get(r.requested_by) ?? "—"}</td>
                    <td>{r.reference ?? ""}</td>
                    <td className="num">{(kgOf.get(r.id) ?? 0).toLocaleString("es-EC", { maximumFractionDigits: 1 })}</td>
                    <td className="num">{Number(r.total).toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    <td><span className={`status ${STATUS_TONE[r.status]}`}>{STATUS_LABEL[r.status]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
