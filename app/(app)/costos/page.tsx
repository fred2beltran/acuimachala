import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { KIND_LABEL, SOURCE_LABEL, centerRole, parsePeriod, periodEnd, periodLabel, postableCenters, rollupTree, type CenterKind } from "@/lib/costos";
import { costsReady, loadCenters, loadElements, loadFarms, loadSums, periodStatus } from "@/lib/costos-data";
import { assignPonds, createFarm, deleteCenter, deleteMovement, fillErpCodes, importErpStructure, saveLevels, updateCenter } from "./actions";
import { CostosHead, MissingMigration } from "./CostosHead";
import { CenterPicker, type PickNode } from "./CenterPicker";
import { CostTree, type TreeNode } from "./CostTree";
import { pendingProrrateo } from "./prorrateo/Descargos";

export const metadata: Metadata = { title: "Costos" };

type Search = { periodo?: string; ok?: string; error?: string; editar?: string };
const NEW_KINDS: CenterKind[] = ["servicio", "administrativo", "comun", "agrupador"];

export default async function CostosPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Costos</h1><MissingMigration /></>;
  const cid = membership.company_id;

  const [centers, sums, elements, status, levels, movements, farms] = await Promise.all([
    loadCenters(db, cid),
    loadSums(db, cid, period),
    loadElements(db, cid),
    periodStatus(db, cid, period),
    db.from("cost_center_levels").select("depth, name").eq("company_id", cid).order("depth"),
    db.from("cost_movements")
      .select("*, cost_centers(path, name), cost_elements(name)")
      .eq("company_id", cid).eq("period", period)
      .order("date", { ascending: false }).order("created_at", { ascending: false }).limit(100),
    loadFarms(db, cid),
  ]);
  const withErp = centers.filter((c) => c.erp_code).length;
  const allRows = rollupTree(centers, sums);
  const farmNodes = allRows.filter((r) => r.center.farm_id);
  const pondsPerFarm = new Map(farmNodes.map((f) => [f.center.id, allRows.filter((r) => r.center.parent_id === f.center.id && r.center.pond_id).length]));
  const parentChoices = allRows.filter((r) => !r.center.parent_id || r.center.farm_id || (r.center.kind === "agrupador" && !r.center.pond_id));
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
  // Piscinas que la migración dejó en «00 Camaronera por asignar».
  const unassignedFarm = farmNodes.find((f) => f.center.code === "00");
  const unassigned = unassignedFarm ? allRows.filter((r) => r.center.parent_id === unassignedFarm.center.id && r.center.pond_id) : [];
  const realFarms = farms.filter((x) => x.code !== "00");
  const levelName = new Map((levels.data ?? []).map((l) => [l.depth, l.name]));
  const maxDepth = Math.max(0, ...centers.map((c) => c.depth));
  const editing = sp.editar ? centers.find((c) => c.id === sp.editar) : undefined;
  const editingPond = Boolean(editing?.pond_id && editing.kind === "productivo");
  const editingStructural = Boolean(editing && (!editing.parent_id || editing.farm_id || editing.pond_id || editing.cycle_id || editing.kind === "etapa"));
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

  return (
    <>
      <CostosHead active="/costos" title="Costos" sub={`${membership.companies.name} · costo por centro y por corrida`} period={period} status={status} today={day} />
      {!sp.editar && <Flash ok={sp.ok} error={sp.error} />}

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
          <span className="count">{movs.length === 100 ? "100+" : movs.length}</span>
        </header>
        {movs.length === 0 ? (
          <p className="panel-note">Sin costos en este período. La alimentación, la siembra y los gastos del ciclo aparecen aquí solos.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Fecha</th>
                  <th scope="col">Centro</th>
                  <th scope="col">Elemento</th>
                  <th scope="col" className="num hide-sm">Cantidad</th>
                  <th scope="col" className="num">USD</th>
                  <th scope="col" className="hide-sm">Origen</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {movs.map((m) => (
                  <tr key={m.id}>
                    <td>{fmtDate(m.date, { year: false })}</td>
                    <td>{m.cost_centers?.name}<span className="cell-sub">{m.cost_centers?.path}</span></td>
                    <td>{m.cost_elements?.name}</td>
                    <td className="num hide-sm">{m.qty == null ? "—" : `${fmt(Number(m.qty), 2)} ${m.unit ?? ""}`}</td>
                    <td className="num">{fmt(Number(m.amount), 2)}</td>
                    <td className="hide-sm">{SOURCE_LABEL[m.source_type] ?? m.source_type}{m.document_ref ? <span className="cell-sub">{m.document_ref}</span> : null}</td>
                    <td className="row-actions">
                      {m.source_type === "manual" && open && (
                        <form action={deleteMovement}>
                          <input type="hidden" name="id" value={m.id} />
                          <input type="hidden" name="volver" value={here} />
                          <SubmitButton className="danger-ghost small" pending="Quitando…" confirm="¿Quitar este costo del libro?">Quitar</SubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="panel-foot">
          {open
            ? "Para corregir alimentación, siembra o gastos, edítalos en su ciclo: el libro se actualiza solo."
            : "Período cerrado: no se edita. Corrige con un registro en un período abierto."}
        </p>
      </section>

      <section className="panel" aria-labelledby="camaroneras">
        <header className="panel-head">
          <h2 id="camaroneras">Camaroneras</h2>
          <span className="count">{farms.length}</span>
        </header>
        {farmNodes.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Código</th>
                  <th scope="col">Camaronera</th>
                  <th scope="col" className="num">Piscinas</th>
                  <th scope="col" className="num">Acumulado</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {farmNodes.map((f) => (
                  <tr key={f.center.id}>
                    <td>{f.center.path}</td>
                    <th scope="row">{f.center.name}</th>
                    <td className="num">{pondsPerFarm.get(f.center.id) ?? 0}</td>
                    <td className="num">{fmt(f.rolled.total, 2)}</td>
                    <td className="row-actions">
                      <Link href={`${here}&editar=${f.center.id}`} scroll={false} className="btn btn-ghost btn-sm" aria-label={`Editar ${f.center.name}`}>Editar</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <form action={createFarm} className="panel-body form-grid">
          <input type="hidden" name="volver" value={here} />
          <label>Número (2 dígitos)<input name="code" required pattern="[0-9]{2}" maxLength={2} inputMode="numeric" placeholder="80" title="2 dígitos, por ejemplo 80" autoComplete="off" /></label>
          <label>Nombre<input name="name" placeholder="Camaronera 12" /></label>
          <div className="form-end"><SubmitButton pending="Creando…">Agregar camaronera</SubmitButton></div>
        </form>
        {unassigned.length > 0 && realFarms.length > 0 && (
          <form action={assignPonds} className="panel-body form-stack">
            <input type="hidden" name="volver" value={here} />
            <h3>Piscinas por asignar ({unassigned.length})</h3>
            <p className="muted small-note">Estas piscinas aún están en «00 Camaronera por asignar». Elige la camaronera de cada una: se mueven con sus corridas, etapas y costos, y su código cambia solo.</p>
            <div className="form-grid">
              {unassigned.map((r) => (
                <label key={r.center.id}>{r.center.name}
                  <select name={`piscina_${r.center.pond_id}`} defaultValue="">
                    <option value="">Dejar por asignar</option>
                    {realFarms.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <div><SubmitButton pending="Moviendo…">Asignar piscinas</SubmitButton></div>
          </form>
        )}
        <p className="panel-foot">Cada piscina pertenece a una camaronera. Las piscinas sin camaronera quedan en «00 Camaronera por asignar» hasta que las asignes.</p>
      </section>

      <section className="panel" aria-labelledby="erp-estructura">
        <header className="panel-head">
          <h2 id="erp-estructura">Estructura del ERP</h2>
          <span className="panel-meta">{withErp} de {centers.length} centros con código del ERP</span>
        </header>
        <p className="panel-note">
          Sube el Excel de centros de costos del ERP (columnas Código y Centro de costos). Se crean las camaroneras que falten, sus centros de administración y servicios (901 a 905) y las etapas de la corrida. Cada piscina toma «camaronera.número», cada corrida «piscina.AANN» (año y número de corrida del año) y cada etapa «corrida.EE»: el código de la app es el mismo del ERP.
        </p>
        <form action={importErpStructure} className="panel-body form-grid">
          <label>Archivo<input name="archivo" type="file" accept=".xlsx,.csv,.txt" required /></label>
          <label>Solo esta camaronera (opcional)<input name="camaronera" placeholder="12" pattern="[0-9.]+" autoComplete="off" /></label>
          <label>Piscinas del archivo
            <select name="crear_piscinas" defaultValue="on">
              <option value="on">Crear las que falten (P01, P02…)</option>
              <option value="">No crearlas</option>
            </select>
          </label>
          <label>Hectáreas por defecto de cada piscina<input name="hectareas" type="number" inputMode="decimal" step="0.01" min="0.01" placeholder="Si el Excel no trae una tercera columna" /></label>
          <div className="form-end"><SubmitButton pending="Importando…">Importar estructura</SubmitButton></div>
        </form>
        <form action={fillErpCodes} className="panel-actions">
          <SubmitButton className="secondary" pending="Completando…">Completar códigos que falten</SubmitButton>
        </form>
      </section>

      <form action={saveLevels} className="panel" aria-labelledby="niveles">
        <header className="panel-head"><h2 id="niveles">Niveles del árbol</h2></header>
        <p className="panel-note">Nombre de cada nivel, de la raíz hacia abajo (Empresa, Camaronera, Piscina, Corrida, Etapa de la corrida). Es solo una etiqueta.</p>
        <div className="panel-body form-grid">
          {Array.from({ length: maxDepth + 2 }, (_, d) => (
            <label key={d}>Nivel {d}<input name={`nivel_${d}`} defaultValue={levelName.get(d) ?? ""} placeholder={d === maxDepth + 1 ? "Opcional" : undefined} /></label>
          ))}
        </div>
        <div className="panel-actions"><SubmitButton>Guardar niveles</SubmitButton></div>
      </form>

      {editing && (
        <Drawer title={`Editar ${editing.name}`} closeHref={here}>
          <Flash ok={undefined} error={sp.error} />
          <form action={updateCenter} className="form-stack">
            <input type="hidden" name="id" value={editing.id} />
            <input type="hidden" name="volver" value={`${here}&editar=${editing.id}`} />
            {!editingStructural && editing.parent_id && (
              <label>Dentro de
                <select name="parent_id" defaultValue={editing.parent_id}>
                  {parentChoices
                    .filter((r) => r.center.path !== editing.path && !r.center.path.startsWith(editing.path + "."))
                    .map((r) => <option key={r.center.id} value={r.center.id}>{"· ".repeat(r.center.depth)}{r.center.name} ({r.center.path})</option>)}
                </select>
              </label>
            )}
            {editingPond && (
              <label>Camaronera
                <select name="farm_id" defaultValue={farmNodes.find((f) => f.center.id === editing.parent_id)?.center.farm_id ?? ""}>
                  {farms.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}
                </select>
              </label>
            )}
            <div className="form-row">
              {editing.farm_id ? (
                <label>Número (2 dígitos)<input name="code" defaultValue={editing.code} required pattern="[0-9]{2}" maxLength={2} inputMode="numeric" title="2 dígitos, por ejemplo 80" autoComplete="off" /></label>
              ) : editingStructural ? (
                <label>Código<input value={editing.path} readOnly /></label>
              ) : (
                <label>Código<input name="code" defaultValue={editing.code} required pattern="[A-Za-z0-9_\-]{1,30}" autoComplete="off" /></label>
              )}
              {editingStructural ? (
                <label>Nivel<input value={centerRole(editing)} readOnly /></label>
              ) : (
                <label>Tipo
                  <select name="kind" defaultValue={editing.kind}>
                    {NEW_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                </label>
              )}
            </div>
            {editingPond ? (
              <label>Nombre<input value={editing.name} readOnly /></label>
            ) : (
              <label>Nombre<input name="name" defaultValue={editing.name} required /></label>
            )}
            <div className="form-row">
              <label>Hectáreas<input name="hectares" type="number" inputMode="decimal" step="0.01" min="0.01" defaultValue={editing.hectares == null ? "" : String(editing.hectares)} /></label>
              <label>Código en el ERP<input name="erp_code" defaultValue={editing.erp_code ?? ""} autoComplete="off" /></label>
            </div>
            <SubmitButton>Guardar</SubmitButton>
          </form>
          {!editingStructural && (
            <form action={deleteCenter} className="form-stack drawer-danger">
              <input type="hidden" name="id" value={editing.id} />
              <SubmitButton className="danger-ghost" pending="Eliminando…" confirm={`¿Eliminar el centro ${editing.name}? Solo se puede si no tiene costos ni centros hijos.`}>Eliminar centro</SubmitButton>
            </form>
          )}
        </Drawer>
      )}
    </>
  );
}
