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
import { addMovement, assignPonds, createCenter, createFarm, deleteCenter, deleteMovement, fillErpCodes, importErpStructure, saveLevels, updateCenter } from "./actions";
import { CostosHead, MissingMigration } from "./CostosHead";
import { CenterPicker, type PickNode } from "./CenterPicker";

export const metadata: Metadata = { title: "Costos" };

type Search = { periodo?: string; ok?: string; error?: string; nuevo?: string; editar?: string; etapas?: string };
const NEW_KINDS: CenterKind[] = ["servicio", "administrativo", "comun", "agrupador"];
const SHARED: CenterKind[] = ["servicio", "comun", "administrativo"];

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
  // Las etapas (10 a 90) de cada corrida se ven al pedirlas; si no, la corrida muestra su total.
  const showStages = sp.etapas === "1";
  const rows = showStages ? allRows : allRows.filter((r) => r.center.kind !== "etapa");
  const farmNodes = allRows.filter((r) => r.center.farm_id);
  const pondsPerFarm = new Map(farmNodes.map((f) => [f.center.id, allRows.filter((r) => r.center.parent_id === f.center.id && r.center.pond_id).length]));
  const parentChoices = allRows.filter((r) => !r.center.parent_id || r.center.farm_id || (r.center.kind === "agrupador" && !r.center.pond_id));
  const root = rows.find((r) => r.center.parent_id == null);
  const pending = allRows.filter((r) => SHARED.includes(r.center.kind)).reduce((a, r) => a + r.own.period, 0);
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
      {!sp.nuevo && !sp.editar && <Flash ok={sp.ok} error={sp.error} />}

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
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(pending, 2)}</p>
          <p className="tile-foot">
            {Math.abs(pending) < 0.005 ? "Los centros de servicio quedaron en cero" : <Link href={`/costos/prorrateo?${qp}`}>Correr el prorrateo del mes</Link>}
          </p>
        </div>
      </section>

      <section className="panel" aria-labelledby="arbol">
        <header className="panel-head">
          <h2 id="arbol">Centros de costos</h2>
          <span className="count">{centers.length}</span>
          <div className="page-actions panel-meta">
            {open && <Link href={`/costos/registros?${qp}&nuevo=1`} className="btn btn-ghost btn-sm">Registrar costo</Link>}
            {open && <Link href={`${here}&nuevo=costo`} scroll={false} className="btn btn-ghost btn-sm">Movimiento manual</Link>}
            <Link href={`${here}${showStages ? "" : "&etapas=1"}`} scroll={false} className="btn btn-ghost btn-sm">{showStages ? "Ocultar etapas" : "Ver etapas"}</Link>
            <Link href={`${here}&nuevo=centro`} scroll={false} className="btn btn-sm">Nuevo centro</Link>
          </div>
        </header>
        <p className="panel-note">
          Cinco niveles, con el código del ERP: empresa (1) › camaronera (1.12) › piscina (1.12.001) › corrida (1.12.001.2601) › etapa (.10 Preparación … .90 Ajustes). Piscinas, corridas y etapas se crean solas; los costos se registran en las etapas y en los centros de servicio (1.12.901 a 905), y los niveles de arriba solo suman.
        </p>
        <div className="table-wrap">
          <table className="data cost-tree">
            <thead>
              <tr>
                <th scope="col">Centro</th>
                <th scope="col" className="hide-sm">Tipo</th>
                <th scope="col" className="hide-sm">Código ERP</th>
                <th scope="col" className="num">{periodLabel(period)}</th>
                <th scope="col" className="num">Acumulado</th>
                <th scope="col"><span className="sr-only">Acciones</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.center.id} className={r.leaf ? undefined : "is-group"}>
                  <th scope="row" className="tree-name" style={{ "--depth": r.center.depth } as React.CSSProperties}>
                    {r.center.name}
                    <span className="cell-sub">{r.center.path}{levelName.get(r.center.depth) ? ` · ${levelName.get(r.center.depth)}` : ""}</span>
                  </th>
                  <td className="hide-sm">{centerRole(r.center)}</td>
                  <td className="hide-sm">{r.center.erp_code ?? <span className="muted">—</span>}</td>
                  <td className="num">{fmt(r.rolled.period, 2)}</td>
                  <td className="num">{fmt(r.rolled.total, 2)}</td>
                  <td className="row-actions">
                    <Link href={`${here}&editar=${r.center.id}`} scroll={false} className="btn btn-ghost btn-sm" aria-label={`Editar ${r.center.name}`}>Editar</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
          <label>Número<input name="code" required pattern="[0-9]{1,4}" inputMode="numeric" placeholder="12" autoComplete="off" /></label>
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

      {sp.nuevo === "centro" && (
        <Drawer title="Nuevo centro de costos" closeHref={here}>
          <Flash ok={undefined} error={sp.error} />
          <form action={createCenter} className="form-stack">
            <input type="hidden" name="volver" value={`${here}&nuevo=centro`} />
            <label>Dentro de
              <select name="parent_id" required defaultValue={farmNodes[0]?.center.id ?? root?.center.id}>
                {parentChoices.map((r) => <option key={r.center.id} value={r.center.id}>{"· ".repeat(r.center.depth)}{r.center.name} ({r.center.path})</option>)}
              </select>
            </label>
            <div className="form-row">
              <label>Código<input name="code" required pattern="[A-Za-z0-9_\-]{1,30}" placeholder="906" autoComplete="off" /></label>
              <label>Tipo
                <select name="kind" defaultValue="servicio">
                  {NEW_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
              </label>
            </div>
            <label>Nombre<input name="name" required placeholder="Bodega, Estación de bombeo…" /></label>
            <div className="form-row">
              <label>Hectáreas<input name="hectares" type="number" inputMode="decimal" step="0.01" min="0.01" /></label>
              <label>Código en el ERP<input name="erp_code" autoComplete="off" /></label>
            </div>
            <p className="muted small-note">Solo para centros de administración y servicios de una camaronera (901 a 905 en el ERP): reciben costos compartidos que luego se prorratean a las corridas. Las piscinas no se crean aquí: se crean en Piscinas, y sus corridas y etapas se crean solas al sembrar. Para cargar un costo a un ciclo o a todos los ciclos activos usa «Registrar costo».</p>
            <SubmitButton>Crear centro</SubmitButton>
          </form>
        </Drawer>
      )}

      {sp.nuevo === "costo" && (
        <Drawer title="Movimiento manual" closeHref={here}>
          <p className="muted small-note">Para ajustes contables en un centro elegido a mano. Los costos del día a día van en <Link href={`/costos/registros?${qp}&nuevo=1`}>Registro de costos</Link>.</p>
          <Flash ok={undefined} error={sp.error} />
          <form action={addMovement} className="form-stack">
            <input type="hidden" name="volver" value={`${here}&nuevo=costo`} />
            <CenterPicker nodes={pickNodes} name="cost_center_id" />
            <label>Elemento de costo
              <select name="cost_element_id" required>
                {elements.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </label>
            <div className="form-row">
              <label>Fecha<input name="date" type="date" required defaultValue={day.slice(0, 7) === period.slice(0, 7) ? day : periodEnd(period)} /></label>
              <label>Monto sin IVA (USD)<input name="amount" type="number" inputMode="decimal" step="0.01" required /></label>
            </div>
            <div className="form-row">
              <label>Cantidad<input name="qty" type="number" inputMode="decimal" step="0.001" /></label>
              <label>Unidad<input name="unit" placeholder="gal, kWh, jornal" /></label>
            </div>
            <div className="form-row">
              <label>Factura o comprobante<input name="document_ref" /></label>
              <label>Nota<input name="note" /></label>
            </div>
            <p className="muted small-note">Registra aquí lo que no viene de un ciclo: combustible de bombeo, nómina de campo, depreciación, preparación de piscinas. En una corrida elige su etapa (por ejemplo 40 Cosecha); si la piscina aún no tiene corrida, el costo va a «Preparación antes de sembrar». Las corridas aparecen cuando se siembra la piscina (Piscinas › Iniciar ciclo). Un monto negativo es una devolución o corrección.</p>
            <SubmitButton>Registrar</SubmitButton>
          </form>
        </Drawer>
      )}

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
                <label>Número<input name="code" defaultValue={editing.code} required pattern="[0-9]{1,4}" inputMode="numeric" autoComplete="off" /></label>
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
