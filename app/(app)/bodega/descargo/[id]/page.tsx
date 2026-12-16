import { corridaLabel } from "@/lib/estructura";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import { issueLabel, STATUS_LABEL, type IssueHeader, type IssueLine, type IssueStatus } from "@/lib/bodega";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { loadWarehouseStock } from "@/lib/inventario-erp";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { DescargoForm, type CycleOption, type LastIssue } from "../../DescargoForm";
import { postIssueAction, voidIssueAction } from "../../actions";
import { invSettings, syncIssues } from "@/lib/descargos-erp";
import { ErpEgreso, type SyncInfo } from "./ErpEgreso";

export const metadata: Metadata = { title: "Descargo de bodega" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ACTION_LABEL: Record<string, string> = {
  crear: "Creó el borrador", editar: "Editó el borrador", confirmar: "Grabó", anular: "Anuló", contabilizar: "Contabilizó en el ERP", costo_erp: "Costo actualizado desde el ERP",
};

export default async function DescargoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string; n?: string; erp?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase: db, membership, user, connectionId, connectionCode, allConnections } = await requireCompany();
  const cid = membership.company_id;
  const isAdmin = membership.role === "admin";
  const isNew = id === "nuevo";
  if (!isNew && !/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const whQuery = db.from("warehouses").select("id, name, erp_code, farm_id, active").eq("company_id", cid).order("name");
  const periodsQuery = db.from("cost_periods").select("period, status").eq("company_id", cid).neq("status", "abierto");
  const prorrQuery = db.from("product_accounts").select("product_code, movement, prorratea").eq("company_id", cid).in("movement", ["todos", "descargo"]);

  const [whRes, farmsRes, cyclesRes, membersRes, periodsRes, issueRes, linesRes, histRes, centersRes, phasesRes, prorrRes] = await Promise.all([
    connectionId ? whQuery.eq("connection_id", connectionId) : whQuery,
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    db.from("cycles").select("*, ponds(name, farm_id, hectares, kind)").eq("company_id", cid),
    db.rpc("company_members", { cid }),
    connectionId ? periodsQuery.eq("connection_id", connectionId) : periodsQuery,
    isNew ? Promise.resolve({ data: null, error: null }) : db.from("feed_issues").select("*").eq("id", id).eq("company_id", cid).maybeSingle(),
    isNew ? Promise.resolve({ data: [], error: null }) : db.from("feed_issue_lines").select("*").eq("issue_id", id).order("line_no"),
    isNew || !isAdmin ? Promise.resolve({ data: [], error: null }) : db.from("record_history").select("id, action, changed_by, changed_at, new_data").eq("record_id", id).order("changed_at", { ascending: false }).limit(100),
    db.from("cost_centers").select("id, parent_id, code, path, name, kind, cycle_id").eq("company_id", cid),
    db.from("cost_phases").select("code, name, sort_order").eq("company_id", cid).order("sort_order"),
    (connectionId ? prorrQuery.eq("connection_id", connectionId) : prorrQuery).range(0, 9999),
  ]);

  if (whRes.error?.code === "42P01") {
    return <div className="panel empty"><h1>Descargo de bodega</h1><p>Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p></div>;
  }
  const issue = issueRes.data as Record<string, any> | null;
  if (!isNew && !issue) notFound();

  const farms = ((farmsRes.data ?? []) as { id: string; code: string; name: string }[]).map((f) => ({ id: f.id, label: f.name }));
  const farmLabel = new Map(farms.map((f) => [f.id, f.label]));
  const warehouses = ((whRes.data ?? []) as { id: string; name: string; erp_code: string; farm_id: string | null; active: boolean }[])
    .filter((w) => w.active || w.id === issue?.warehouse_id)
    .map((w) => ({ id: w.id, label: `${w.name} (${w.erp_code})`, farm_id: w.farm_id }));
  const allCycles = (cyclesRes.data ?? []) as unknown as { id: string; closed_at: string | null; start_date: string | null; stocking_date: string | null; stocking_origin?: string; ponds: { name: string; farm_id: string | null; hectares: number | null; kind?: string | null } | null }[];
  type Center = { id: string; parent_id: string | null; code: string; path: string; name: string; kind: string; cycle_id: string | null };
  const centers = (centersRes.data ?? []) as Center[];
  const corridaOf = new Map(centers.filter((c) => c.cycle_id).map((c) => [c.cycle_id!, c]));
  const stagesOf = new Map<string, Center[]>();
  for (const c of centers) if (c.kind === "etapa" && c.parent_id) stagesOf.set(c.parent_id, [...(stagesOf.get(c.parent_id) ?? []), c]);
  // Etapas de la empresa, para una corrida que aún no tiene sus etapas creadas (se crean al cargar el primer costo).
  const phases = ((phasesRes.data ?? []) as { code: string; name: string }[]);
  const phaseName = new Map(phases.map((ph) => [ph.code, ph.name]));
  const toOption = (c: (typeof allCycles)[number]): CycleOption => {
    const pond = c.ponds?.name ?? "?";
    const farm = c.ponds?.farm_id ? farmLabel.get(c.ponds.farm_id) : undefined;
    const corrida = corridaOf.get(c.id);
    const own = corrida ? (stagesOf.get(corrida.id) ?? []).sort((a, b) => a.code.localeCompare(b.code, "es", { numeric: true })) : [];
    const stages = own.length
      ? own.map((s) => ({ code: s.code, label: phaseName.get(s.code) ?? s.name }))
      : phases.map((ph) => ({ code: ph.code, label: ph.name }));
    return {
      id: c.id, pond, farm_id: c.ponds?.farm_id ?? null, farm: farm ?? null, hectares: c.ponds?.hectares == null ? null : Number(c.ponds.hectares),
      label: (farm ? `${pond} · ${farm}` : pond) + (c.stocking_date ? "" : " · preparación"),
      // Nombre corto de la corrida (fecha de inicio); el código queda en Costos.
      corrida: c.start_date ? corridaLabel(c.start_date) : corrida?.name ?? null, stages, sown: c.stocking_date != null, received: c.stocking_origin === "transferencia", precria: c.ponds?.kind === "precriadero",
    };
  };
  // Orden: camaronera (como en la lista de camaroneras) y luego piscina (P2 antes que P10).
  const farmOrder = new Map(farms.map((f, i) => [f.id, i]));
  const byFarmPond = (a: CycleOption, b: CycleOption) =>
    (farmOrder.get(a.farm_id ?? "") ?? farms.length) - (farmOrder.get(b.farm_id ?? "") ?? farms.length) || a.pond.localeCompare(b.pond, "es", { numeric: true });
  const cycles = allCycles.filter((c) => !c.closed_at).map(toOption).sort(byFarmPond);
  const lineCycles = allCycles.filter((c) => c.closed_at).map(toOption);
  const members = new Map(((membersRes.data ?? []) as { user_id: string; email: string }[]).map((m) => [m.user_id, m.email]));
  const closedPeriods = ((periodsRes.data ?? []) as { period: string }[]).map((p) => p.period.slice(0, 7));

  const header: IssueHeader = issue
    ? { date: issue.date, warehouse_id: issue.warehouse_id ?? "", farm_id: issue.farm_id ?? "", area: issue.area ?? "", consumption_type: issue.consumption_type, reference: issue.reference ?? "", notes: issue.notes ?? "" }
    : { date: dayIn(), warehouse_id: warehouses.length === 1 ? warehouses[0].id : "", farm_id: warehouses.length === 1 ? warehouses[0].farm_id ?? "" : "", area: "", consumption_type: "alimentacion", reference: "", notes: "" };
  const toLine = (l: Record<string, any>): IssueLine => ({
    key: l.id, item_code: l.item_code, item_name: l.item_name, unit: l.unit, unit_name: l.unit_name ?? (l.unit === "kg" ? "KG" : "SACO"), cycle_id: l.cycle_id ?? "", phase_code: l.phase_code ?? "30",
    qty: l.qty == null ? "" : String(Number(l.qty)), kg: l.kg == null ? "" : String(Number(l.kg)), unit_cost: l.unit_cost == null ? "" : String(Number(l.unit_cost)),
    kind: l.kind === "insumo" ? "insumo" : "alimento",
  });
  const lines: IssueLine[] = ((linesRes.data ?? []) as Record<string, any>[]).map(toLine);
  const status: IssueStatus = issue?.status ?? "borrador";

  // «Repetir el último descargo»: el último grabado de cada camaronera en la conexión activa.
  let lastIssues: LastIssue[] = [];
  if (status === "borrador" && lines.length === 0) {
    const recentQ = db.from("feed_issues").select("id, doc_number, doc_prefix, date, farm_id").eq("company_id", cid)
      .in("status", ["confirmado", "contabilizado"]);
    const recent = await (connectionId ? recentQ.eq("connection_id", connectionId) : recentQ).order("confirmed_at", { ascending: false }).limit(40);
    const picked: { id: string; doc_number: number; doc_prefix?: string | null; date: string; farm_id: string | null }[] = [];
    for (const r of (recent.data ?? []) as { id: string; doc_number: number; doc_prefix?: string | null; date: string; farm_id: string | null }[])
      if (!picked.length || !picked.some((x) => x.farm_id === r.farm_id)) picked.push(r);
    if (picked.length) {
      const ls = await db.from("feed_issue_lines").select("*").in("issue_id", picked.map((x) => x.id)).order("line_no");
      lastIssues = picked.map((x) => ({
        farm_id: x.farm_id, doc_number: x.doc_number, doc_prefix: x.doc_prefix, date: x.date,
        lines: ((ls.data ?? []) as Record<string, any>[]).filter((l) => l.issue_id === x.id).map(toLine),
      }));
    }
  }

  // Stock del ERP solo si se va a editar y ya hay bodega.
  let initialStock: { items: any[]; at: string } | { error: string } | null = null;
  let limitUsd: number | null = null;
  const effectiveConn = (issue?.connection_id as string | null | undefined) ?? connectionId;
  if (status === "borrador" && header.warehouse_id) {
    const r = await loadWarehouseStock(db, cid, header.warehouse_id, undefined, effectiveConn);
    limitUsd = r.limitUsd;
    initialStock = r.ok ? { items: r.items, at: new Date().toISOString() } : { error: r.message };
  } else if (status === "borrador") {
    const s = effectiveConn
      ? await db.from("erp_connection_settings").select("confirm_limit_usd").eq("company_id", cid).eq("connection_id", effectiveConn).maybeSingle()
      : await db.from("inventory_settings").select("confirm_limit_usd").eq("company_id", cid).maybeSingle();
    limitUsd = s.data?.confirm_limit_usd == null ? null : Number(s.data.confirm_limit_usd);
  }

  // Egreso en el ERP (migración 0042), solo para administración y descargos ya grabados.
  let erp: { settings: NonNullable<Awaited<ReturnType<typeof invSettings>>>; sync: SyncInfo | null; preview: Parameters<typeof ErpEgreso>[0]["preview"] } | null = null;
  if (isAdmin && issue && status !== "borrador") {
    const settings = await invSettings(db, cid, effectiveConn);
    if (settings && settings.mode !== "apagado") {
      const syncRes = await db.from("erp_inventory_sync")
        .select("id, status, message, attempts, last_try_at, sent_at, erp_tran, erp_num_comp, erp_num_sec, erp_total").eq("issue_id", issue.id).maybeSingle();
      const sync = (syncRes.data ?? null) as SyncInfo | null;
      let preview: Parameters<typeof ErpEgreso>[0]["preview"] = null;
      if (sp.erp === "vista" && sync && (sync.status === "pendiente" || sync.status === "error")) {
        const r = await syncIssues(db, cid, { syncId: sync.id, preview: true, connectionId: effectiveConn });
        preview = r.resultados[0] ?? { error: r.message };
      }
      erp = { settings, sync, preview };
    }
  }

  const inErp = !!erp?.sync && (erp.sync.status === "enviado" || erp.sync.status === "existia");

  const hist = (histRes.data ?? []) as { id: number; action: string; changed_by: string | null; changed_at: string; new_data: any }[];

  const issueConn = effectiveConn ? allConnections.find((c) => c.id === effectiveConn) : null;
  const effectiveCode = issueConn?.code ?? connectionCode;
  const crossConnection = !!(issue?.connection_id && connectionId && issue.connection_id !== connectionId);

  return (
    <>
      <Flash ok={sp.ok} error={sp.error} />
      {crossConnection && (
        <section className="notice amarillo" role="status">
          <p><b>Firewall ERP · Otra conexión ({effectiveCode}):</b> este descargo pertenece a <b>{effectiveCode}</b>, mientras tu sesión está en <b>{connectionCode}</b>. Cambia de conexión arriba para editarlo, anularlo o enviarlo al ERP.</p>
        </section>
      )}
      {!isNew && warehouses.length === 0 && <p className="flash flash-error">No hay bodegas: un administrador debe crearlas en Configuración ERP.</p>}
      <DescargoForm
        key={`${id}-${effectiveConn ?? ""}-${sp.n ?? ""}-${sp.ok ?? ""}`}
        companyId={cid}
        connectionId={effectiveConn}
        connectionCode={effectiveCode}
        userId={user.id}
        userLabel={user.email ?? "Tú"}
        isAdmin={isAdmin}
        today={dayIn()}
        issue={issue ? { id: issue.id, doc_number: issue.doc_number, doc_prefix: issue.doc_prefix ?? "", status, created_by: issue.created_by, requested_by_label: members.get(issue.requested_by) ?? "—" } : null}
        initialHeader={header}
        initialLines={lines}
        warehouses={warehouses}
        farms={farms}
        cycles={[...cycles, ...lineCycles.filter((c) => lines.some((l) => l.cycle_id === c.id))]}
        closedPeriods={closedPeriods}
        initialStock={initialStock}
        limitUsd={limitUsd}
        lastIssues={lastIssues}
        prorrateaCodes={prorrateaCodes((prorrRes.error ? [] : prorrRes.data ?? []) as { product_code: string; movement: string; prorratea: boolean }[])}
      />

      {!crossConnection && issue && (status === "borrador" || (status === "confirmado" && isAdmin) || (status === "contabilizado" && isAdmin && inErp)) && (isAdmin || issue.created_by === user.id) && (
        <section className="panel">
          <div className="panel-head"><h2>Anular</h2></div>
          <p className="panel-note">
            {inErp
              ? "Está en el ERP: se anula primero allá (cantidades y costos en cero) y luego aquí el alimento, el costo de los insumos y el diario. Si el ERP ya lo contabilizó, no se puede anular."
              : status === "confirmado"
              ? "Anula el alimento, el costo de los insumos y el diario. El número queda."
              : "El borrador no afectó el stock. El número queda anulado."}
          </p>
          <form action={voidIssueAction} className="inline panel-body">
            <input type="hidden" name="id" value={issue.id} />
            <label>Motivo<input name="reason" required maxLength={200} placeholder="Ej. piscina equivocada" /></label>
            <SubmitButton className="danger-ghost" pending="Anulando…" confirm={`¿Anular ${issueLabel(issue.doc_number, issue.doc_prefix)}? No se puede deshacer.`}>Anular descargo</SubmitButton>
          </form>
        </section>
      )}

      {/* Solo administración: estado, contabilización en el ERP y auditoría, plegados. */}
      {isAdmin && issue && (status !== "borrador" || hist.length > 0) && (
        <section className="panel">
          <div className="panel-body">
            <details open={sp.erp === "vista" || undefined}>
              <summary>Detalles para administración</summary>

              {status !== "borrador" && (
                <dl className="issue-facts">
                  {issue.confirmed_at && <><dt>Grabado</dt><dd>{fmtDateTime(issue.confirmed_at)} · {members.get(issue.confirmed_by) ?? "—"}</dd></>}
                  {issue.posted_at && <><dt>Contabilizado</dt><dd>{fmtDateTime(issue.posted_at)} · egreso ERP <b>{issue.erp_doc}</b></dd></>}
                  {issue.voided_at && <><dt>Anulado</dt><dd>{fmtDateTime(issue.voided_at)} · {members.get(issue.voided_by) ?? "—"} · {issue.void_reason}</dd></>}
                  <dt>Qué generó</dt><dd>Registros de alimento en cada piscina ({issueLabel(issue.doc_number, issue.doc_prefix)}), costo de insumos en la etapa de la corrida y diario contable.</dd>
                </dl>
              )}

              {erp && <ErpEgreso issueId={issue.id} settings={erp.settings} sync={erp.sync} preview={erp.preview} />}

              {status === "confirmado" && !erp && (
                <>
                  <h3>Contabilizar en el ERP</h3>
                  <p className="small muted">Con el N° de egreso del ERP, el descargo deja de restarse del stock.</p>
                  <form action={postIssueAction} className="inline">
                    <input type="hidden" name="id" value={issue.id} />
                    <label>N° de egreso en el ERP<input name="erp_doc" required maxLength={40} /></label>
                    <SubmitButton pending="Guardando…">Marcar contabilizado</SubmitButton>
                  </form>
                </>
              )}

              {hist.length > 0 && (
                <>
                  <h3>Auditoría <span className="count">{hist.length}</span></h3>
                  <div className="table-wrap">
                    <table className="data">
                      <thead><tr><th>Cuándo</th><th>Quién</th><th>Qué</th><th>Detalle</th></tr></thead>
                      <tbody>
                        {hist.map((h) => (
                          <tr key={h.id}>
                            <td>{fmtDateTime(h.changed_at)}</td>
                            <td>{(h.changed_by && members.get(h.changed_by)) ?? "—"}</td>
                            <td>{ACTION_LABEL[h.action] ?? h.action}</td>
                            <td className="small">{historyDetail(h.action, h.new_data)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </details>
          </div>
        </section>
      )}
    </>
  );
}

function historyDetail(action: string, d: any): string {
  if (!d) return "";
  if (action === "anular") return d.void_reason ?? "";
  if (action === "contabilizar") return `Egreso ERP ${d.erp_doc ?? ""}`;
  if (action === "confirmar") return d.stock_erp ? `Stock ERP al confirmar: ${Object.entries(d.stock_erp).map(([k, v]) => `${k} ${v}`).join(", ")}` : "";
  if (Array.isArray(d.lines)) {
    const total = d.lines.reduce((s: number, l: any) => s + Number(l.subtotal ?? 0), 0);
    return `${d.lines.length} línea(s) · USD ${total.toFixed(2)}${d.date ? ` · ${fmtDate(d.date)}` : ""}${d.status ? ` · ${STATUS_LABEL[d.status as IssueStatus] ?? d.status}` : ""}`;
  }
  return "";
}

/** Productos que se prorratean en el descargo: manda la fila «descargo» si existe, si no la general (como product_account_for). */
function prorrateaCodes(rows: { product_code: string; movement: string; prorratea: boolean }[]): string[] {
  const by = new Map<string, boolean>();
  for (const r of rows) if (r.movement === "descargo" || !by.has(r.product_code)) by.set(r.product_code, r.prorratea);
  return [...by].filter(([, v]) => v).map(([k]) => k);
}
