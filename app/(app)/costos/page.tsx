import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Flash } from "@/components/Flash";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { SOURCE_LABEL, centerRole, parsePeriod, periodEnd, periodLabel, postableCenters, rollupTree } from "@/lib/costos";
import { costsReady, loadCenters, loadElements, loadSums, periodStatus } from "@/lib/costos-data";
import { CostosHead, MissingMigration } from "./CostosHead";
import { CenterPicker, type PickNode } from "./CenterPicker";
import { CostTree, type TreeNode } from "./CostTree";
import { CostLedger, type LedgerLine } from "./CostLedger";
import { pendingProrrateo } from "./prorrateo/Descargos";

export const metadata: Metadata = { title: "Costos" };

type Search = { periodo?: string; ok?: string; error?: string };

export default async function CostosPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Costos</h1><MissingMigration /></>;
  const cid = membership.company_id;

  const [centers, sums, elements, status, levels, movements] = await Promise.all([
    loadCenters(db, cid),
    loadSums(db, cid, period),
    loadElements(db, cid),
    periodStatus(db, cid, period),
    db.from("cost_center_levels").select("depth, name").eq("company_id", cid).order("depth"),
    db.from("cost_movements")
      .select("*, cost_centers(path, name), cost_elements(name)")
      .eq("company_id", cid).eq("period", period)
      .order("date", { ascending: false }).order("created_at", { ascending: false }).limit(5000),
  ]);
  const allRows = rollupTree(centers, sums);
  const root = allRows.find((r) => r.center.parent_id == null);
  // Descargos sin centro de costo (Prorratea) que esperan su prorrateo (migración 0037).
  const proPending = (await pendingProrrateo(db, cid)) ?? 0;
  const postable = postableCenters(allRows);
  // Para registrar un costo: se baja por camaronera › piscina › corrida › etapa hasta un centro sin hijos.
  const LEVEL = ["Empresa", "Camaronera", "Piscina o centro de servicio", "Corrida o preparación", "Etapa de la corrida"];
  const pickable = new Set(postable.map((c) => c.id));
  for (const c of [...postable]) {
    let p = c.parent_id ? allRows.find((r) => r.center.id === c.parent_id)?.center : undefined;
    while (p && !pickable.has(p.id)) { pickable.add(p.id); p = p.parent_id ? allRows.find((r) => r.center.id === p!.parent_id)?.center : undefined; }
  }
  const pickNodes: PickNode[] = allRows.filter((r) => pickable.has(r.center.id)).map(({ center: c }) => ({
    id: c.id,
    parent_id: c.parent_id ?? null,
    level: LEVEL[c.depth] ?? "Centro",
    label: c.farm_id || c.kind === "etapa" ? `${c.code} · ${c.name}` : c.pond_id || c.cycle_id ? c.name : `${c.name} (${c.code})`,
  }));
  const levelName = new Map((levels.data ?? []).map((l) => [l.depth, l.name]));
  // Árbol de 5 niveles para el reporte (se expande y contrae en el navegador).
  const treeNodes: TreeNode[] = allRows.map(({ center: c, rolled }) => ({
    id: c.id, parentId: c.parent_id ?? null, depth: c.depth, name: c.name, path: c.path,
    role: levelName.get(c.depth) && !(c.depth === 2 && !c.pond_id) ? levelName.get(c.depth)! : centerRole(c),
    erp: c.erp_code ?? null, period: rolled.period, total: rolled.total,
  }));
  const qp = `periodo=${period.slice(0, 7)}`;
  const here = `/costos?${qp}`;
  const open = status === "abierto";
  const movs = (movements.data ?? []) as unknown as Array<{
    id: string; date: string; qty: number | null; unit: string | null; amount: number; source_type: string;
    document_ref: string | null; note: string | null; cost_centers: { path: string; name: string } | null; cost_elements: { name: string } | null;
  }>;
  // Libro agrupado (por elemento, camaronera u origen): la camaronera sale del código 1.NN del centro.
  const farmName = new Map(centers.filter((c) => c.depth === 1).map((c) => [c.path, c.name]));
  const ledger: LedgerLine[] = movs.map((m) => {
    const path = m.cost_centers?.path ?? "";
    return {
      id: m.id, date: m.date, dateLabel: fmtDate(m.date, { year: false }),
      qty: m.qty == null ? null : Number(m.qty), unit: m.unit, amount: Number(m.amount),
      manual: m.source_type === "manual", source: SOURCE_LABEL[m.source_type] ?? m.source_type, doc: m.document_ref,
      center: m.cost_centers?.name ?? "Sin centro", path, element: m.cost_elements?.name ?? "Sin elemento",
      farm: farmName.get(path.split(".").slice(0, 2).join(".")) ?? "Sin camaronera",
    };
  });

  return (
    <>
      <CostosHead active="/costos" title="Costos" sub={`${membership.companies.name} · costo por centro y por corrida`} period={period} status={status} today={day} />
      <Flash ok={sp.ok} error={sp.error} />

      <section className="bento" aria-label="Resumen del período">
        <div className="tile tile-wide">
          <p className="tile-label">Costo de {periodLabel(period)}</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(root?.rolled.period, 2)}</p>
          <p className="tile-foot">Toda la empresa, sin IVA recuperable</p>
        </div>
        <div className="tile tile-wide">
          <p className="tile-label">Acumulado al cierre del mes</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(root?.rolled.total, 2)}</p>
          <p className="tile-foot">Desde el primer registro</p>
        </div>
        <div className="tile tile-wide">
          <p className="tile-label">Por repartir</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(proPending, 2)}</p>
          <p className="tile-foot">
            {proPending < 0.005 ? "No hay descargos sin centro de costo por prorratear" : <Link href={`/costos/prorrateo?${qp}`}>Prorratear los descargos sin centro de costo</Link>}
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
        <p className="panel-foot">Montos en USD. El acumulado de una corrida es su costo de producción (activo biológico al costo).</p>
      </section>

      <section className="panel" aria-labelledby="libro">
        <header className="panel-head">
          <h2 id="libro">Libro de costos de {periodLabel(period)}</h2>
          <span className="count">{movs.length}</span>
        </header>
        {movs.length === 0 ? (
          <p className="panel-note">Sin costos en este período. La alimentación, la siembra y los gastos del ciclo aparecen aquí solos.</p>
        ) : (
          <CostLedger lines={ledger} open={open} volver={here} />
        )}
        <p className="panel-foot">
          {open
            ? "Para corregir alimentación, siembra o gastos, edítalos en su ciclo: el libro se actualiza solo."
            : "Período cerrado: no se edita. Corrige con un registro en un período abierto."}
        </p>
      </section>

    </>
  );
}
