import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import { issueLabel, type IssueListRow, type IssueStatus } from "@/lib/bodega";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Flash } from "@/components/Flash";
import { BodegaTabs } from "./BodegaTabs";
import { DescargosReport } from "./DescargosReport";

export const metadata: Metadata = { title: "Bodega" };
export const dynamic = "force-dynamic";

const STATUSES: IssueStatus[] = ["borrador", "confirmado", "contabilizado", "anulado"];

/** Descargos de alimento: reporte dinámico con totales en USD, numeración y filtros, segregado por conexión ERP. */
export default async function BodegaPage({ searchParams }: { searchParams: Promise<{ estado?: string; ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, connectionCode, activeConnection, connections } = await requireCompany();
  const cid = membership.company_id;
  const initialStatus: IssueStatus | "todos" = (STATUSES as string[]).includes(sp.estado ?? "") ? (sp.estado as IssueStatus) : "todos";

  const issuesQ = db.from("feed_issues").select("id, doc_number, doc_prefix, date, status, total, reference, requested_by, warehouse_id, created_at").eq("company_id", cid);
  const whQ = db.from("warehouses").select("id, name").eq("company_id", cid);
  const linesQ = db.from("feed_issue_lines").select("issue_id, qty").eq("company_id", cid);
  const erpSyncQ = db.from("erp_inventory_sync").select("issue_id, cycle_id, source, status, erp_num_sec, created_cedula, reference").eq("company_id", cid).in("source", ["descargo", "siembra"]);
  const sowingsQ = db.from("cycles").select("id, stocking_date, larvae_item_code, larvae_item_name, larvae_qty, larvae_cost, larvae_warehouse_id, ponds(name)").eq("company_id", cid)
    .not("larvae_item_code", "is", null).not("stocking_date", "is", null);

  const [issues, wh, members, lines, erpSync, sowings] = await Promise.all([
    (connectionId ? issuesQ.eq("connection_id", connectionId) : issuesQ).order("doc_number", { ascending: false }).limit(500),
    (connectionId ? whQ.eq("connection_id", connectionId) : whQ).order("name"),
    db.rpc("company_members", { cid }),
    (connectionId ? linesQ.eq("connection_id", connectionId) : linesQ).limit(5000),
    (connectionId ? erpSyncQ.eq("connection_id", connectionId) : erpSyncQ).limit(2000),
    (connectionId ? sowingsQ.eq("larvae_connection_id", connectionId) : sowingsQ).order("stocking_date", { ascending: false }).limit(500),
  ]);
  if (issues.error?.code === "42P01") {
    return <div className="panel empty"><h1>Bodega</h1><p>Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p></div>;
  }
  const warehouses = (wh.data ?? []) as { id: string; name: string }[];
  const whName = new Map(warehouses.map((w) => [w.id, w.name]));
  const memberList = (members.data ?? []) as { user_id: string; email: string; cedula?: string | null; usuario_erp?: string | null }[];
  const who = new Map(memberList.map((m) => [m.user_id, m.usuario_erp?.trim() || m.email]));
  const whoByCedula = new Map<string, string>();
  for (const m of memberList) {
    const ced = m.cedula?.trim();
    if (ced) whoByCedula.set(ced, m.usuario_erp?.trim() || m.email);
  }
  const qtyOf = new Map<string, number>();
  for (const l of (lines.data ?? []) as { issue_id: string; qty: number | null }[]) qtyOf.set(l.issue_id, (qtyOf.get(l.issue_id) ?? 0) + Number(l.qty ?? 0));
  const erpSecOf = new Map<string, string>();
  const siembraSyncOf = new Map<string, { erp_num_sec: string | null; status: string; created_cedula: string | null; reference: string | null }>();
  if (!erpSync.error) {
    for (const s of (erpSync.data ?? []) as { issue_id: string | null; cycle_id: string | null; source: string; status: string; erp_num_sec: string | null; created_cedula: string | null; reference: string | null }[]) {
      const sec = s.erp_num_sec?.trim() || null;
      if (s.source === "descargo" && s.issue_id && sec) erpSecOf.set(s.issue_id, sec);
      if (s.source === "siembra" && s.cycle_id) siembraSyncOf.set(s.cycle_id, { erp_num_sec: sec, status: s.status, created_cedula: s.created_cedula, reference: s.reference });
    }
  }

  const rawRows = (issues.data ?? []) as { id: string; doc_number: number; doc_prefix?: string | null; date: string; status: IssueStatus; total: number; reference: string | null; requested_by: string; warehouse_id: string | null }[];
  const descargoRows: IssueListRow[] = rawRows.map((r) => ({
    id: r.id,
    kind: "descargo",
    doc_number: r.doc_number,
    doc_label: issueLabel(r.doc_number, r.doc_prefix),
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

  const rawSowings = (sowings.error ? [] : (sowings.data ?? [])) as unknown as {
    id: string;
    stocking_date: string;
    larvae_item_name: string | null;
    larvae_qty: number | null;
    larvae_cost: number | null;
    larvae_warehouse_id: string | null;
    ponds: { name: string } | null;
  }[];
  const siembraRows: IssueListRow[] = rawSowings.map((c) => {
    const sync = siembraSyncOf.get(c.id);
    const ced = sync?.created_cedula?.trim();
    return {
      id: `siembra-${c.id}`,
      kind: "siembra",
      doc_number: 0,
      doc_label: `Siembra · ${c.ponds?.name ?? "Piscina"}`,
      href: `/ciclos/${c.id}`,
      erp_num_sec: sync?.erp_num_sec ?? null,
      date: c.stocking_date,
      status: sync?.status === "anulado" ? "anulado" : "confirmado",
      total: Number(c.larvae_cost) || 0,
      qty: Number(c.larvae_qty) || 0,
      reference: sync?.reference ?? c.larvae_item_name ?? null,
      warehouse_id: c.larvae_warehouse_id,
      warehouse_name: (c.larvae_warehouse_id && whName.get(c.larvae_warehouse_id)) ?? "—",
      requester: (ced && whoByCedula.get(ced)) ?? "—",
    };
  });

  const rows: IssueListRow[] = [...descargoRows, ...siembraRows];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Bodega{" "}
            {connectionCode && <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />}
          </h1>
          <p className="page-sub">Descargos de alimento e insumos de la conexión activa ({activeConnection?.database_name ?? connectionCode ?? "ERP"}). Al grabar, cada línea queda como alimento o costo de su piscina.</p>
        </div>
        <div className="page-actions"><Link className="btn btn-lg" href="/bodega/descargo/nuevo">Nuevo descargo</Link></div>
      </div>
      <BodegaTabs active="descargos" isAdmin={membership.role === "admin"} />
      <Flash ok={sp.ok} error={sp.error} />
      <DescargosReport rows={rows} warehouses={warehouses} initialStatus={initialStatus} />
    </>
  );
}
