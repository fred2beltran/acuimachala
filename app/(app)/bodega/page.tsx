import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import type { IssueListRow, IssueStatus } from "@/lib/bodega";
import { Flash } from "@/components/Flash";
import { BodegaTabs } from "./BodegaTabs";
import { DescargosReport } from "./DescargosReport";

export const metadata: Metadata = { title: "Bodega" };
export const dynamic = "force-dynamic";

const STATUSES: IssueStatus[] = ["borrador", "confirmado", "contabilizado", "anulado"];

/** Descargos de alimento: reporte dinámico con totales en USD, numeración y filtros. */
export default async function BodegaPage({ searchParams }: { searchParams: Promise<{ estado?: string; ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  const cid = membership.company_id;
  const initialStatus: IssueStatus | "todos" = (STATUSES as string[]).includes(sp.estado ?? "") ? (sp.estado as IssueStatus) : "todos";
  const [issues, wh, members, lines, erpSync] = await Promise.all([
    db.from("feed_issues").select("id, doc_number, date, status, total, reference, requested_by, warehouse_id, created_at").eq("company_id", cid)
      .order("doc_number", { ascending: false }).limit(500),
    db.from("warehouses").select("id, name").eq("company_id", cid).order("name"),
    db.rpc("company_members", { cid }),
    db.from("feed_issue_lines").select("issue_id, qty").eq("company_id", cid).limit(5000),
    db.from("erp_inventory_sync").select("issue_id, erp_num_sec").eq("company_id", cid).not("issue_id", "is", null).limit(2000),
  ]);
  if (issues.error?.code === "42P01") {
    return <div className="panel empty"><h1>Bodega</h1><p>Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p></div>;
  }
  const warehouses = (wh.data ?? []) as { id: string; name: string }[];
  const whName = new Map(warehouses.map((w) => [w.id, w.name]));
  const who = new Map(
    ((members.data ?? []) as { user_id: string; email: string; usuario_erp?: string | null }[]).map((m) => [
      m.user_id,
      m.usuario_erp?.trim() || m.email,
    ]),
  );
  const qtyOf = new Map<string, number>();
  for (const l of (lines.data ?? []) as { issue_id: string; qty: number | null }[]) qtyOf.set(l.issue_id, (qtyOf.get(l.issue_id) ?? 0) + Number(l.qty ?? 0));
  const erpSecOf = new Map<string, string>();
  if (!erpSync.error) {
    for (const s of (erpSync.data ?? []) as { issue_id: string | null; erp_num_sec: string | null }[]) {
      const sec = s.erp_num_sec?.trim();
      if (s.issue_id && sec) erpSecOf.set(s.issue_id, sec);
    }
  }

  const rawRows = (issues.data ?? []) as { id: string; doc_number: number; date: string; status: IssueStatus; total: number; reference: string | null; requested_by: string; warehouse_id: string | null }[];
  const rows: IssueListRow[] = rawRows.map((r) => ({
    id: r.id,
    doc_number: r.doc_number,
    erp_num_sec: erpSecOf.get(r.id) ?? null,
    date: r.date,
    status: r.status,
    total: Number(r.total) || 0,
    qty: qtyOf.get(r.id) ?? 0,
    reference: r.reference,
    warehouse_id: r.warehouse_id,
    warehouse_name: (r.warehouse_id && whName.get(r.warehouse_id)) ?? "—",
    requester: who.get(r.requested_by) ?? "—",
  }));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Bodega</h1>
          <p className="page-sub">Descargos de alimento con el stock del ERP. Al grabar, cada línea queda como alimento de su piscina.</p>
        </div>
        <div className="page-actions"><Link className="btn btn-lg" href="/bodega/descargo/nuevo">Nuevo descargo</Link></div>
      </div>
      <BodegaTabs active="descargos" isAdmin={membership.role === "admin"} />
      <Flash ok={sp.ok} error={sp.error} />
      <DescargosReport rows={rows} warehouses={warehouses} initialStatus={initialStatus} />
    </>
  );
}
