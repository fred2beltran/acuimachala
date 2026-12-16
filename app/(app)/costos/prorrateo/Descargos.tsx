// Descargos sin centro de costo (productos con «Prorratea»): se eligen, se definen los parámetros, se ve
// la vista previa y se prorratean. Todo con formularios: la vista previa va por GET (la URL guarda la
// selección) y «Prorratear» por POST.
import { SubmitButton } from "@/components/SubmitButton";
import { fmt } from "@/lib/data";
import { formatDocRef } from "@/lib/doc-ref";
import { fmtDate } from "@/lib/format";
import type { supabaseServer } from "@/lib/supabase/server";
import { anularProrrateo, prorratearDescargos } from "../actions";
import { AutoSelect } from "./AutoSelect";

type SupabaseClient = Awaited<ReturnType<typeof supabaseServer>>;

export const PRO_BASIS: Record<string, string> = {
  hectareas: "Hectáreas",
  hectareas_dia: "Hectáreas-día (del mes hasta la fecha)",
  dias: "Días de corrida (del mes hasta la fecha)",
  kg_alimento: "Kg de alimento (del mes hasta la fecha)",
  muestreos: "Número de muestreos (del mes)",
  iguales: "Partes iguales",
};
const STAGES: Record<string, string> = { "30": "30 Engorde", "10": "10 Preparación" };

export type ProSearch = { l?: string | string[]; cam?: string; base?: string; etapa?: string; pis?: string | string[]; fecha?: string; nota?: string; pv?: string; destino?: string; cc?: string | string[] };
type Pend = { issue_line_id: string; doc_number: number; doc_prefix?: string | null; date: string; farm_id: string | null; farm_name: string | null; item_code: string; item_name: string; qty: number | null; unit_name: string | null; amount: number };
// «id» es la corrida o el centro CIF (0046); antes de 0046 solo viene cycle_id.
type Dest = { id?: string; cycle_id?: string; label: string; path?: string; weight: number; pct: number; amount: number };
const destId = (d: Dest) => d.id ?? d.cycle_id ?? "";
type Doc = { id: string; doc_number: number; doc_prefix?: string | null; date: string; basis: string; stage: string; total: number; status: string; note: string | null; destino?: string; farms: { name: string } | null };

const list = (v?: string | string[]) => (Array.isArray(v) ? v : v ? [v] : []);
const label = (n: number, p: string, prefix?: string | null) => formatDocRef(prefix, p, n);

/** Lo pendiente de prorratear (para el recuadro «Por repartir»). `connectionId = null` suma todas las conexiones (consolidado). */
export async function pendingProrrateo(db: SupabaseClient, cid: string, connectionId: string | null = null): Promise<number | null> {
  const q = db.from("prorrateo_pendientes").select("amount").eq("company_id", cid);
  const { data, error } = await (connectionId ? q.eq("connection_id", connectionId) : q).range(0, 9999);
  if (error) return null;
  return (data ?? []).reduce((a, r) => a + Number(r.amount ?? 0), 0);
}

export async function DescargosPorProrratear({ db, cid, connectionId, sp, today, farms, here }: {
  db: SupabaseClient; cid: string; connectionId?: string | null; sp: ProSearch; today: string; farms: { id: string; name: string }[]; here: string;
}) {
  const pendQ = db.from("prorrateo_pendientes")
    .select("issue_line_id, doc_number, doc_prefix, date, farm_id, farm_name, item_code, item_name, qty, unit_name, amount")
    .eq("company_id", cid);
  const docsQ = db.from("prorrateos")
    .select("id, doc_number, doc_prefix, date, basis, stage, total, status, note, destino, farms(name)")
    .eq("company_id", cid);
  const [pendRes, docsRes] = await Promise.all([
    (connectionId ? pendQ.eq("connection_id", connectionId) : pendQ).order("date").order("doc_number").range(0, 999),
    (connectionId ? docsQ.eq("connection_id", connectionId) : docsQ).order("created_at", { ascending: false }).limit(20),
  ]);
  if (pendRes.error) {
    return (
      <section className="panel" aria-labelledby="pend">
        <header className="panel-head"><h2 id="pend">Descargos por prorratear</h2></header>
        <p className="panel-note">Falta ejecutar la migración <code>0037_prorrateo_descargos.sql</code> en Supabase para prorratear los descargos sin centro de costo.</p>
      </section>
    );
  }
  const pend = (pendRes.data ?? []) as Pend[];
  const docs = (docsRes.data ?? []) as unknown as Doc[];

  // Parámetros elegidos (o los de por defecto).
  const chosen = sp.pv ? list(sp.l).filter((id) => pend.some((x) => x.issue_line_id === id)) : pend.map((x) => x.issue_line_id);
  const base = sp.base && sp.base in PRO_BASIS ? sp.base : "hectareas";
  const etapa = sp.etapa === "10" ? "10" : "30";
  const fecha = sp.fecha && /^\d{4}-\d{2}-\d{2}$/.test(sp.fecha) ? sp.fecha : today;
  const cam = farms.some((f) => f.id === sp.cam) ? sp.cam! : "";
  const cif = sp.destino === "cif";
  const pis = list(sp.pis);
  // Centros CIF: hay que elegirlos (ninguno marcado por defecto).
  const cc = list(sp.cc);
  const picked = cif ? cc : pis;
  const params = { connection_id: connectionId ?? null, date: fecha, basis: base, stage: etapa, farm_id: cam || null, line_ids: chosen, destino: cif ? "cif" : "corridas" };

  // Destinos posibles (corridas o centros CIF de la camaronera) y reparto con los elegidos.
  const [allRes, prevRes] = pend.length && chosen.length
    ? await Promise.all([
        db.rpc("prorrateo_vista", { cid, p: { ...params, cycle_ids: [], center_ids: [] } }),
        cif && cc.length === 0 ? Promise.resolve(null) : db.rpc("prorrateo_vista", { cid, p: { ...params, cycle_ids: pis, center_ids: cc } }),
      ])
    : [null, null];
  const candidates = ((allRes?.data as { destinos?: Dest[] } | null)?.destinos ?? []);
  // Sin la migración 0046 la vista no conoce el destino CIF y devuelve corridas.
  const cifMissing = cif && candidates.length > 0 && candidates.every((c) => !c.path);
  const preview = (prevRes?.data as { total?: number; destinos?: Dest[] } | null) ?? null;
  const dests = cifMissing ? [] : preview?.destinos ?? [];
  const share = new Map(dests.map((d) => [destId(d), d]));
  const selectedPis = cif ? cc : pis.length ? pis : candidates.map(destId);
  const total = pend.filter((x) => chosen.includes(x.issue_line_id)).reduce((a, x) => a + Number(x.amount), 0);
  const err = allRes?.error ?? prevRes?.error;

  return (
    <>
      <section className="panel" aria-labelledby="pend">
        <header className="panel-head">
          <h2 id="pend">Descargos por prorratear</h2>
          <span className="count">{pend.length}</span>
        </header>
        <p className="panel-note">
          Productos con «Prorratea» descargados de bodega sin piscina (sin centro de costo), por ejemplo el diésel. Elige los descargos, a dónde van (las corridas o los centros de costos indirectos CIF 901 a 905) y los parámetros, revisa la vista previa y pulsa Prorratear: se arma un diario de tipo Prorrateo.
        </p>
        {pend.length === 0 ? (
          <p className="panel-body empty">No hay descargos por prorratear.</p>
        ) : (
          <form key={`${cif ? "cif" : "corridas"}-${cam}`} method="get" action="/costos/prorrateo" className="panel-body stack">
            <input type="hidden" name="pv" value="1" />
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr><th scope="col"><span className="sr-only">Elegir</span></th><th scope="col">Descargo</th><th scope="col">Producto</th><th scope="col" className="hide-sm">Camaronera</th><th scope="col" className="num">USD</th></tr>
                </thead>
                <tbody>
                  {pend.map((x) => (
                    <tr key={x.issue_line_id}>
                      <td><input type="checkbox" name="l" value={x.issue_line_id} defaultChecked={chosen.includes(x.issue_line_id)} aria-label={`Elegir ${x.item_name} de ${label(x.doc_number, "DA", x.doc_prefix)}`} /></td>
                      <td>{label(x.doc_number, "DA", x.doc_prefix)}<span className="cell-sub">{fmtDate(x.date)}</span></td>
                      <td>{x.item_name}<span className="cell-sub">{x.item_code}{x.qty != null ? ` · ${fmt(Number(x.qty), 2)} ${x.unit_name ?? ""}` : ""}</span></td>
                      <td className="hide-sm">{x.farm_name ?? "—"}</td>
                      <td className="num">{fmt(Number(x.amount), 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-grid">
              <label>Fecha del prorrateo<input type="date" name="fecha" defaultValue={fecha} max={today} /></label>
              <label>Camaronera
                <AutoSelect name="cam" defaultValue={cam}>
                  <option value="">Todas</option>
                  {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </AutoSelect>
              </label>
              <label>Va a
                <AutoSelect name="destino" defaultValue={cif ? "cif" : "corridas"}>
                  <option value="corridas">Corridas (piscinas)</option>
                  <option value="cif">Costos indirectos CIF (901 a 905)</option>
                </AutoSelect>
              </label>
              <label>Base
                <select name="base" defaultValue={base}>
                  {Object.entries(PRO_BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              {!cif && (
                <label>Etapa que recibe
                  <select name="etapa" defaultValue={etapa}>
                    {Object.entries(STAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </label>
              )}
              <label className="filter-wide">Concepto (opcional)<input name="nota" defaultValue={sp.nota ?? ""} placeholder="Diésel de bombeo de noviembre" /></label>
            </div>
            {cifMissing && <p className="notice amarillo">Para prorratear a los centros CIF falta ejecutar la migración <code>0046_prorrateo_cif.sql</code> en Supabase.</p>}
            {candidates.length > 0 && !cifMissing && (
              <fieldset className="stack">
                <legend>{cif ? "Centros CIF que reciben" : "Piscinas que reciben"} ({selectedPis.length} de {candidates.length})</legend>
                {!cif && <p className="muted small-note">Reciben las corridas abiertas y las cerradas en el mes del prorrateo. En una corrida cerrada el costo va a su cosecha final si aún no está en el ERP; si ya está, al ajuste de cierre (costo de ventas).</p>}
                {cif && <p className="muted small-note">Marca uno o varios y pulsa Ver reparto. La base se mide en la camaronera de cada centro (sus corridas del mes): entre camaroneras pesa la base y entre centros de una misma camaronera queda igual. El costo queda en el centro indirecto, no en las corridas.</p>}
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th scope="col"><span className="sr-only">Incluir</span></th><th scope="col">{cif ? "Centro de costo" : "Piscina"}</th><th scope="col" className="num">{cif ? "Base camaronera" : "Base"}</th><th scope="col" className="num">%</th><th scope="col" className="num">USD</th></tr></thead>
                    <tbody>
                      {candidates.map((c) => {
                        const id = destId(c);
                        const d = share.get(id);
                        return (
                          <tr key={id}>
                            <td><input type="checkbox" name={cif ? "cc" : "pis"} value={id} defaultChecked={selectedPis.includes(id)} aria-label={`Incluir ${c.label}`} /></td>
                            <td>{c.label}{cif && <span className="cell-sub">{c.path}</span>}</td>
                            <td className="num">{fmt(Number(c.weight), 2)}</td>
                            <td className="num">{d ? fmt(Number(d.pct), 2) : "—"}</td>
                            <td className="num">{d ? fmt(Number(d.amount), 2) : "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </fieldset>
            )}
            {chosen.length > 0 && candidates.length === 0 && !err && (
              <p className="notice amarillo">{cif ? "Esta camaronera no tiene centros de costos indirectos (901 a 905)." : "No hay corridas con base mayor que cero con estos parámetros: cambia la base, la etapa o la camaronera."}</p>
            )}
            {err && <p className="flash flash-error" role="alert">{err.message}</p>}
            <div className="form-end"><button className="secondary">Ver reparto</button></div>
          </form>
        )}
        {pend.length > 0 && chosen.length > 0 && dests.length > 0 && (
          <form action={prorratearDescargos} className="panel-actions">
            {chosen.map((id) => <input key={id} type="hidden" name="l" value={id} />)}
            {!cif && pis.map((id) => <input key={id} type="hidden" name="pis" value={id} />)}
            {cif && cc.map((id) => <input key={id} type="hidden" name="cc" value={id} />)}
            <input type="hidden" name="destino" value={cif ? "cif" : "corridas"} />
            <input type="hidden" name="fecha" value={fecha} />
            <input type="hidden" name="cam" value={cam} />
            <input type="hidden" name="base" value={base} />
            <input type="hidden" name="etapa" value={etapa} />
            <input type="hidden" name="nota" value={sp.nota ?? ""} />
            <input type="hidden" name="volver" value={here} />
            <p className="muted">
              {cif
                ? `USD ${fmt(total, 2)} a ${dests.length} ${dests.length === 1 ? "centro CIF" : "centros CIF"} · ${PRO_BASIS[base]}`
                : `USD ${fmt(total, 2)} entre ${dests.length} ${dests.length === 1 ? "corrida" : "corridas"} · ${PRO_BASIS[base]} · etapa ${STAGES[etapa]}`}
            </p>
            <SubmitButton pending="Prorrateando…" confirm={`¿Prorratear USD ${fmt(total, 2)} ${cif ? `a ${dests.length} ${dests.length === 1 ? "centro CIF" : "centros CIF"}` : `entre ${dests.length} corridas`}?`}>Prorratear</SubmitButton>
          </form>
        )}
      </section>

      {docs.length > 0 && (
        <section className="panel" aria-labelledby="pro-hist">
          <header className="panel-head"><h2 id="pro-hist">Prorrateos de descargos</h2></header>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">N°</th><th scope="col">Parámetros</th><th scope="col" className="num">USD</th><th scope="col">Estado</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id}>
                    <td>{label(d.doc_number, "PRO", d.doc_prefix)}<span className="cell-sub">{fmtDate(d.date)}</span></td>
                    <td>{d.destino === "cif" ? `A costos indirectos (CIF) · ${PRO_BASIS[d.basis] ?? d.basis}` : `${PRO_BASIS[d.basis] ?? d.basis} · etapa ${STAGES[d.stage] ?? d.stage}`}<span className="cell-sub">{d.farms?.name ?? "Todas las camaroneras"}{d.note ? ` · ${d.note}` : ""}</span></td>
                    <td className="num">{fmt(Number(d.total), 2)}</td>
                    <td>{d.status === "aplicado" ? <span className="status verde">Aplicado</span> : <span className="status neutral">Anulado</span>}</td>
                    <td className="row-actions">
                      {d.status === "aplicado" && (
                        <details>
                          <summary className="btn btn-ghost btn-sm">Anular</summary>
                          <form action={anularProrrateo} className="form-stack">
                            <input type="hidden" name="id" value={d.id} />
                            <label>Motivo<input name="motivo" required /></label>
                            <SubmitButton className="danger-ghost small" pending="Anulando…">Anular prorrateo</SubmitButton>
                          </form>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
