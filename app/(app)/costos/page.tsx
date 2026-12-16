import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Flash } from "@/components/Flash";
import { ScopeToggle } from "@/components/ScopeToggle";
import { fmt, requireCompany, today } from "@/lib/data";
import { resolveReportScope } from "@/lib/doc-ref";
import { fmtDate } from "@/lib/format";
import { SOURCE_LABEL, centerRole, parsePeriod, periodLabel, rollupTree } from "@/lib/costos";
import { costsReady, loadCenters, loadElements, loadSums, periodStatus } from "@/lib/costos-data";
import { CostosHead, MissingMigration } from "./CostosHead";
import { CostTree, type TreeNode } from "./CostTree";
import { CostLedger, type LedgerLine } from "./CostLedger";
import { pendingProrrateo } from "./prorrateo/Descargos";

export const metadata: Metadata = { title: "Costos" };

type Search = { periodo?: string; ambito?: string; ok?: string; error?: string };

export default async function CostosPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, connectionCode, activeConnection, connections, allConnections } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Costos</h1><MissingMigration /></>;
  const cid = membership.company_id;

  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(sp.ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const filterConn = scopeInfo.filterConnId;

  const movQ = db.from("cost_movements")
    .select("*, cost_centers(path, name), cost_elements(name)")
    .eq("company_id", cid).eq("period", period);

  const [centers, sums, , status, levels, movements, proPendingRaw] = await Promise.all([
    loadCenters(db, cid),
    loadSums(db, cid, period, filterConn),
    loadElements(db, cid),
    periodStatus(db, cid, period, connectionId),
    db.from("cost_center_levels").select("depth, name").eq("company_id", cid).order("depth"),
    (filterConn ? movQ.eq("connection_id", filterConn) : movQ)
      .order("date", { ascending: false }).order("created_at", { ascending: false }).limit(5000),
    pendingProrrateo(db, cid, filterConn),
  ]);
  const allRows = rollupTree(centers, sums);
  const root = allRows.find((r) => r.center.parent_id == null);
  const proPending = proPendingRaw ?? 0;

  const levelName = new Map((levels.data ?? []).map((l) => [l.depth, l.name]));
  const treeNodes: TreeNode[] = allRows.map(({ center: c, rolled }) => ({
    id: c.id, parentId: c.parent_id ?? null, depth: c.depth, name: c.name, path: c.path,
    role: levelName.get(c.depth) && !(c.depth === 2 && !c.pond_id) ? levelName.get(c.depth)! : centerRole(c),
    erp: c.erp_code ?? null, period: rolled.period, total: rolled.total,
  }));
  const qp = `periodo=${period.slice(0, 7)}${scopeInfo.isConsolidated ? "&ambito=todos" : ""}`;
  const here = `/costos?${qp}`;
  // En modo consolidado (AZ + PL) la vista es estrictamente de solo lectura.
  const open = status === "abierto" && !scopeInfo.isConsolidated;
  const movs = (movements.data ?? []) as unknown as Array<{
    id: string; date: string; qty: number | null; unit: string | null; amount: number; source_type: string;
    document_ref: string | null; note: string | null; connection_id?: string | null;
    cost_centers: { path: string; name: string } | null; cost_elements: { name: string } | null;
  }>;
  const connCodeById = new Map(allConnections.map((c) => [c.id, c.code ?? c.name]));
  const farmName = new Map(centers.filter((c) => c.depth === 1).map((c) => [c.path, c.name]));
  const ledger: LedgerLine[] = movs.map((m) => {
    const path = m.cost_centers?.path ?? "";
    const cTag = scopeInfo.isConsolidated && m.connection_id ? connCodeById.get(m.connection_id) : null;
    return {
      id: m.id, date: m.date, dateLabel: fmtDate(m.date, { year: false }),
      qty: m.qty == null ? null : Number(m.qty), unit: m.unit, amount: Number(m.amount),
      manual: m.source_type === "manual",
      source: cTag ? `[${cTag}] ${SOURCE_LABEL[m.source_type] ?? m.source_type}` : (SOURCE_LABEL[m.source_type] ?? m.source_type),
      doc: m.document_ref,
      center: m.cost_centers?.name ?? "Sin centro", path, element: m.cost_elements?.name ?? "Sin elemento",
      farm: farmName.get(path.split(".").slice(0, 2).join(".")) ?? "Sin camaronera",
    };
  });

  return (
    <>
      <CostosHead
        active="/costos"
        title="Costos"
        sub={`${membership.companies.name} · ${scopeInfo.label} · costo por centro y por corrida`}
        period={period}
        status={status}
        today={day}
        ambito={scopeInfo.isConsolidated ? "todos" : undefined}
        badge={
          scopeInfo.isConsolidated
            ? <ConnectionBadge code={allCodes.join(" + ")} tone="all" size="md" />
            : connectionCode
              ? <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />
              : null
        }
        extra={
          <ScopeToggle
            basePath="/costos"
            params={{ periodo: period.slice(0, 7) }}
            scope={scopeInfo.scope}
            activeCode={connectionCode ?? "ERP"}
            allCodes={allCodes}
          />
        }
      />
      <Flash ok={sp.ok} error={sp.error} />

      {scopeInfo.isConsolidated && (
        <div className="scope-banner" role="status">
          <span><b>Vista consolidada ({allCodes.join(" + ")}) · Solo lectura:</b> suma los costos de todas las conexiones sin mezclar sus registros en ERP.</span>
          <Link href={`/costos?periodo=${period.slice(0, 7)}`} className="btn btn-ghost btn-sm">Volver a solo {connectionCode ?? "activa"}</Link>
        </div>
      )}

      <section className="bento" aria-label="Resumen del período">
        <div className="tile tile-wide">
          <p className="tile-label">Costo de {periodLabel(period)}</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(root?.rolled.period, 2)}</p>
          <p className="tile-foot">{scopeInfo.label} · sin IVA recuperable</p>
        </div>
        <div className="tile tile-wide">
          <p className="tile-label">Acumulado al cierre del mes</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(root?.rolled.total, 2)}</p>
          <p className="tile-foot">Desde el primer registro ({scopeInfo.label})</p>
        </div>
        <div className="tile tile-wide">
          <p className="tile-label">Por repartir</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(proPending, 2)}</p>
          <p className="tile-foot">
            {proPending < 0.005 ? "No hay descargos sin centro de costo por prorratear" : <Link href={`/costos/prorrateo?periodo=${period.slice(0, 7)}`}>Prorratear los descargos sin centro de costo</Link>}
          </p>
        </div>
      </section>

      <section className="panel" aria-labelledby="arbol">
        <header className="panel-head">
          <h2 id="arbol">Centros de costos</h2>
          <span className="count">{centers.length}</span>
        </header>
        <p className="panel-note">
          Empresa › camaronera › piscina › corrida › etapa. Toca «+» para abrir un nivel y «−» para cerrarlo, o elige hasta qué nivel ver. Los costos se cargan en las etapas (.10 Preparación … .90 Ajustes) y en los centros de servicio (1.12.901 a 905); cada nivel de arriba suma lo de adentro.
        </p>
        <CostTree nodes={treeNodes} periodName={periodLabel(period)} />
        <p className="panel-foot">Montos en USD ({scopeInfo.label}). El acumulado de una corrida es su costo de producción (activo biológico al costo).</p>
      </section>

      <section className="panel" aria-labelledby="libro">
        <header className="panel-head">
          <h2 id="libro">Libro de costos de {periodLabel(period)}</h2>
          <span className="count">{movs.length}</span>
        </header>
        {movs.length === 0 ? (
          <p className="panel-note">Sin costos en este período para {scopeInfo.label}.</p>
        ) : (
          <CostLedger lines={ledger} open={open} volver={here} />
        )}
        <p className="panel-foot">
          {scopeInfo.isConsolidated
            ? "Modo consolidado de solo lectura. Cambia a la conexión individual para editar o registrar."
            : open
              ? "Para corregir alimentación, siembra o gastos, edítalos en su ciclo: el libro se actualiza solo."
              : "Período cerrado: no se edita. Corrige con un registro en un período abierto."}
        </p>
      </section>
    </>
  );
}
