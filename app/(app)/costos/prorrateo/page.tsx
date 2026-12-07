import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { BASIS_LABEL, KIND_LABEL, parsePeriod, periodLabel, postableCenters, rollupTree } from "@/lib/costos";
import { costsReady, loadCenters, loadPhases, loadSums, periodStatus } from "@/lib/costos-data";
import { createRule, deleteRule, reverseAllocation, runAllocation } from "../actions";
import { CostosHead, MissingMigration } from "../CostosHead";
import { DescargosPorProrratear, type ProSearch } from "./Descargos";

export const metadata: Metadata = { title: "Prorrateo de costos" };

type Search = ProSearch & { periodo?: string; ok?: string; error?: string; nuevo?: string };
type Rule = {
  id: string; name: string; from_center_id: string; basis: string; scope_path: string | null;
  fixed_shares: Record<string, number> | null; step_order: number; valid_from: string; valid_to: string | null;
  target_stage?: string | null;
};

export default async function ProrrateoPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Prorrateo</h1><MissingMigration /></>;
  const cid = membership.company_id;

  const [centers, sums, status, rulesRes, runsRes, phases, farmsRes] = await Promise.all([
    loadCenters(db, cid),
    loadSums(db, cid, period),
    periodStatus(db, cid, period),
    db.from("allocation_rules").select("*").eq("company_id", cid).order("step_order").order("created_at"),
    db.from("allocation_runs").select("id, period, status, warnings, created_at").eq("company_id", cid).order("created_at", { ascending: false }).limit(12),
    loadPhases(db, cid),
    db.from("farms").select("id, name").eq("company_id", cid).order("code"),
  ]);
  const rows = rollupTree(centers, sums);
  const byId = new Map(centers.map((c) => [c.id, c]));
  const rowById = new Map(rows.map((r) => [r.center.id, r]));
  const rules = (rulesRes.data ?? []) as Rule[];
  const runs = runsRes.data ?? [];
  const sources = postableCenters(rows).filter((c) => !c.cycle_id && c.kind !== "etapa");
  const phaseName = new Map(phases.map((p) => [p.code, p.name]));
  // Rama que recibe: la empresa o una camaronera.
  const groups = rows.filter((r) => !r.leaf && (!r.center.parent_id || r.center.farm_id || (r.center.kind === "agrupador" && !r.center.pond_id)));
  const here = `/costos/prorrateo?periodo=${period.slice(0, 7)}`;
  const open = status === "abierto";
  const applied = runs.find((r) => r.period === period && r.status === "aplicado");

  return (
    <>
      <CostosHead active="/costos/prorrateo" title="Prorrateo" sub="Reparte los costos compartidos de los centros de servicio a las corridas" period={period} status={status} today={day} />
      {!sp.nuevo && <Flash ok={sp.ok} error={sp.error} />}

      <DescargosPorProrratear db={db} cid={cid} sp={sp} today={day} farms={(farmsRes.data ?? []) as { id: string; name: string }[]} here={here} />

      <section className="panel" aria-labelledby="correr">
        <header className="panel-head">
          <h2 id="correr">Prorrateo de {periodLabel(period)}</h2>
          {applied ? <span className="status verde">Aplicado</span> : <span className="status neutral">Sin aplicar</span>}
        </header>
        <p className="panel-note">
          Toma el saldo del mes de cada centro origen y lo reparte, elemento por elemento, entre las corridas activas del mes según su base, en la etapa que diga la regla (normalmente .30 Engorde). Las reglas corren en orden: primero las de menor número (método escalonado), así un servicio puede repartirse a otro antes de llegar a las corridas. Volver a correrlo reemplaza el anterior.
        </p>
        {applied && applied.warnings?.length > 0 && (
          <ul className="panel-body warn-list">{applied.warnings.map((w: string) => <li key={w} className="alert">{w}</li>)}</ul>
        )}
        <div className="panel-actions">
          {open ? (
            <form action={runAllocation}>
              <input type="hidden" name="periodo" value={period.slice(0, 7)} />
              <input type="hidden" name="volver" value={here} />
              <SubmitButton pending="Repartiendo…" confirm={applied ? "Esto reemplaza el prorrateo ya aplicado en el mes. ¿Continuar?" : undefined}>
                {applied ? "Volver a correr" : "Correr prorrateo"}
              </SubmitButton>
            </form>
          ) : <p className="muted">El período está cerrado.</p>}
        </div>
      </section>

      <section className="panel" aria-labelledby="reglas">
        <header className="panel-head">
          <h2 id="reglas">Reglas</h2>
          <span className="count">{rules.length}</span>
          <div className="page-actions panel-meta">
            <Link href={`${here}&nuevo=regla`} scroll={false} className="btn btn-sm">Nueva regla</Link>
          </div>
        </header>
        {rules.length === 0 ? (
          <p className="panel-note">
            Aún no hay reglas. Ejemplo: crea en <Link href={`/costos?periodo=${period.slice(0, 7)}&nuevo=centro`}>Centros</Link> un centro de servicio «Estación de bombeo», registra ahí el combustible del mes y crea una regla que lo reparta por hectáreas-día.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col" className="num">Orden</th>
                  <th scope="col">Regla</th>
                  <th scope="col">Origen</th>
                  <th scope="col" className="num hide-sm">Saldo del mes</th>
                  <th scope="col">Base</th>
                  <th scope="col" className="hide-sm">Destino</th>
                  <th scope="col" className="hide-sm">Vigencia</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => {
                  const from = byId.get(r.from_center_id);
                  const fixed = r.fixed_shares ? Object.entries(r.fixed_shares) : [];
                  return (
                    <tr key={r.id}>
                      <td className="num">{r.step_order}</td>
                      <th scope="row">{r.name}</th>
                      <td>{from?.name}<span className="cell-sub">{from ? `${from.path} · ${KIND_LABEL[from.kind]}` : ""}</span></td>
                      <td className="num hide-sm">{fmt(rowById.get(r.from_center_id)?.own.period, 2)}</td>
                      <td>{BASIS_LABEL[r.basis] ?? r.basis}</td>
                      <td className="hide-sm cell-wrap">
                        {r.basis === "fijo"
                          ? fixed.map(([id, w]) => `${byId.get(id)?.path ?? "?"} (${w})`).join(", ")
                          : `${r.scope_path ? `Corridas bajo ${r.scope_path}` : "Todas las corridas activas"} · etapa ${r.target_stage ?? "30"}${phaseName.get(r.target_stage ?? "30") ? ` ${phaseName.get(r.target_stage ?? "30")}` : ""}`}
                      </td>
                      <td className="hide-sm">Desde {fmtDate(r.valid_from)}{r.valid_to ? ` hasta ${fmtDate(r.valid_to)}` : ""}</td>
                      <td className="row-actions">
                        <form action={deleteRule}>
                          <input type="hidden" name="id" value={r.id} />
                          <SubmitButton className="danger-ghost small" pending="Quitando…" confirm={`¿Quitar la regla ${r.name}? Los prorrateos ya aplicados no cambian.`}>Quitar</SubmitButton>
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="historial">
        <header className="panel-head"><h2 id="historial">Historial</h2></header>
        {runs.length === 0 ? <p className="panel-note">Todavía no se ha corrido ningún prorrateo.</p> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Período</th><th scope="col">Corrido</th><th scope="col">Estado</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>{periodLabel(r.period)}</td>
                    <td>{fmtDateTime(r.created_at)}</td>
                    <td>{r.status === "aplicado" ? <span className="status verde">Aplicado</span> : <span className="status neutral">Reversado</span>}</td>
                    <td className="row-actions">
                      {r.status === "aplicado" && (
                        <form action={reverseAllocation}>
                          <input type="hidden" name="id" value={r.id} />
                          <input type="hidden" name="volver" value={here} />
                          <SubmitButton className="danger-ghost small" pending="Reversando…" confirm="¿Reversar este prorrateo? Los costos vuelven a sus centros de origen.">Reversar</SubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {sp.nuevo === "regla" && (
        <Drawer title="Nueva regla de prorrateo" closeHref={here}>
          <Flash ok={undefined} error={sp.error} />
          {sources.length === 0 ? (
            <p className="muted">Primero crea un centro de servicio o común (por ejemplo «Estación de bombeo») en <Link href={`/costos?periodo=${period.slice(0, 7)}&nuevo=centro`}>Centros</Link>.</p>
          ) : (
            <form action={createRule} className="form-stack">
              <label>Nombre<input name="name" required placeholder="Bombeo por hectáreas-día" /></label>
              <label>Centro origen
                <select name="from_center_id" required>
                  {sources.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.path})</option>)}
                </select>
              </label>
              <div className="form-row">
                <label>Base
                  <select name="basis" defaultValue="hectareas_dia">
                    {Object.entries(BASIS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
                <label>Orden<input name="step_order" type="number" inputMode="numeric" defaultValue={100} min={0} /></label>
              </div>
              <label>Rama que recibe
                <select name="scope_path" defaultValue="">
                  <option value="">Toda la empresa</option>
                  {groups.map((r) => <option key={r.center.id} value={r.center.path}>{"· ".repeat(r.center.depth)}{r.center.name} ({r.center.path})</option>)}
                </select>
              </label>
              {phases.length > 0 && (
                <label>Etapa de la corrida que recibe
                  <select name="target_stage" defaultValue="30">
                    {phases.map((p) => <option key={p.code} value={p.code}>{p.code} · {p.name}</option>)}
                  </select>
                </label>
              )}
              <label>Porcentajes fijos (solo base «Porcentajes fijos»)
                <textarea name="fixed" rows={4} placeholder={"1.12.902 = 30\n1.12.001.2601.30 = 70"} />
              </label>
              <label>Vigente desde<input name="periodo" type="month" defaultValue={period.slice(0, 7)} required /></label>
              <p className="muted small-note">
                Hectáreas-día: superficie por días en cultivo dentro del mes (bombeo, guardianía, mano de obra). Kg de alimento: bodega y logística. Muestreos: laboratorio. Porcentajes fijos: un peso por centro destino, uno por línea; sirve también para repartir un servicio a otro.
              </p>
              <SubmitButton>Crear regla</SubmitButton>
            </form>
          )}
        </Drawer>
      )}
    </>
  );
}
