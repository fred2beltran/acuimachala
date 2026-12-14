// Pasar CIF al activo biológico (migración 0057): cuando el usuario lo pide, el saldo de los centros 901–905 de una
// camaronera pasa a la etapa 30 de sus corridas del mes. Regla de Freddy: los CIF se registran en 901–905 y se pasan a
// pedido; la cosecha exige que la camaronera no tenga CIF ni descargos pendientes.
// La vista previa va por GET (lcam, lfecha, lbase) y «Pasar al activo biológico» por POST.
import { SubmitButton } from "@/components/SubmitButton";
import { fmt } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import type { supabaseServer } from "@/lib/supabase/server";
import { anularLiquidacionCif, liquidarCif } from "../actions";
import { AutoSelect } from "./AutoSelect";

type SupabaseClient = Awaited<ReturnType<typeof supabaseServer>>;

export const LIQ_BASIS: Record<string, string> = {
  hectareas_dia: "Hectáreas-día (del mes hasta la fecha)",
  hectareas: "Hectáreas",
  dias: "Días de corrida (del mes hasta la fecha)",
  kg_alimento: "Kg de alimento (del mes hasta la fecha)",
  iguales: "Partes iguales",
};

export type LiqSearch = { lcam?: string; lfecha?: string; lbase?: string; lnota?: string };
type Vista = {
  total: number;
  centros: { center_id: string; code: string; name: string; saldo: number }[];
  corridas: { cycle_id: string; label: string; weight: number; pct: number | null; amount: number | null }[];
};
type Doc = { id: string; doc_number: number; date: string; basis: string; total: number; status: string; note: string | null; farms: { name: string } | null };
const label = (n: number) => `CIF-${String(n).padStart(6, "0")}`;

export async function LiquidacionCif({ db, cid, sp, today, farms, here }: {
  db: SupabaseClient; cid: string; sp: LiqSearch; today: string; farms: { id: string; name: string }[]; here: string;
}) {
  const docsRes = await db.from("liquidaciones_cif").select("id, doc_number, date, basis, total, status, note, farms(name)")
    .eq("company_id", cid).order("created_at", { ascending: false }).limit(20);
  if (docsRes.error) {
    return (
      <section className="panel" aria-labelledby="liq">
        <header className="panel-head"><h2 id="liq">Pasar CIF al activo biológico</h2></header>
        <p className="panel-note">Falta ejecutar la migración <code>0057_cif_al_activo.sql</code> en Supabase para llevar los costos indirectos (901 a 905) a las corridas.</p>
      </section>
    );
  }
  const docs = (docsRes.data ?? []) as unknown as Doc[];
  const cam = farms.some((f) => f.id === sp.lcam) ? sp.lcam! : farms[0]?.id ?? "";
  const fecha = sp.lfecha && /^\d{4}-\d{2}-\d{2}$/.test(sp.lfecha) ? sp.lfecha : today;
  const base = sp.lbase && sp.lbase in LIQ_BASIS ? sp.lbase : "hectareas_dia";
  const res = cam ? await db.rpc("liquidacion_cif_vista", { cid, p: { date: fecha, farm_id: cam, basis: base } }) : null;
  const v = (res?.data as Vista | null) ?? null;
  const total = Number(v?.total ?? 0);
  const corridas = v?.corridas ?? [];
  const farmName = farms.find((f) => f.id === cam)?.name ?? "";

  return (
    <>
      <section className="panel" aria-labelledby="liq">
        <header className="panel-head"><h2 id="liq">Pasar CIF al activo biológico</h2></header>
        <p className="panel-note">
          Los costos indirectos registrados en los centros 901 a 905 pasan al activo biológico (1.2.03.01.001) de las corridas que estuvieron en cultivo en el mes. Para cosechar, la camaronera no debe tener saldo en esos centros ni descargos sin prorratear. Una corrida cerrada lo lleva a su cosecha final si aún no está en el ERP; si ya está, va al ajuste de cierre. Se arma un diario de tipo CIF al activo biológico.
        </p>
        {farms.length === 0 ? (
          <p className="panel-body empty">No hay camaroneras.</p>
        ) : (
          <form method="get" action="/costos/prorrateo" className="panel-body stack">
            <div className="form-grid">
              <label>Camaronera
                <AutoSelect name="lcam" defaultValue={cam}>
                  {farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </AutoSelect>
              </label>
              <label>Fecha<input type="date" name="lfecha" defaultValue={fecha} max={today} /></label>
              <label>Base
                <select name="lbase" defaultValue={base}>
                  {Object.entries(LIQ_BASIS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                </select>
              </label>
              <label className="filter-wide">Concepto (opcional)<input name="lnota" defaultValue={sp.lnota ?? ""} placeholder="CIF de diciembre" /></label>
            </div>
            {res?.error && <p className="flash flash-error" role="alert">{res.error.message}</p>}
            {v && (
              <div className="table-wrap">
                <table className="data">
                  <caption className="sr-only">Saldo de los centros CIF</caption>
                  <thead><tr><th scope="col">Centro CIF</th><th scope="col" className="num">Saldo USD</th></tr></thead>
                  <tbody>
                    {v.centros.length === 0 && <tr><td colSpan={2} className="empty">Sin saldo en los centros 901 a 905 a esta fecha.</td></tr>}
                    {v.centros.map((c) => (
                      <tr key={c.center_id}><td>{c.name}<span className="cell-sub">{c.code}</span></td><td className="num">{fmt(Number(c.saldo), 2)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {v && total !== 0 && (
              corridas.length === 0 ? (
                <p className="notice amarillo">No hay corridas de piscina en cultivo este mes con base mayor que cero: cambia la base o la fecha.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data">
                    <caption className="sr-only">Reparto a las corridas</caption>
                    <thead><tr><th scope="col">Corrida</th><th scope="col" className="num">Base</th><th scope="col" className="num">%</th><th scope="col" className="num">USD</th></tr></thead>
                    <tbody>
                      {corridas.map((c) => (
                        <tr key={c.cycle_id}>
                          <td>{c.label}</td>
                          <td className="num">{fmt(Number(c.weight), 2)}</td>
                          <td className="num">{c.pct != null ? fmt(Number(c.pct), 2) : "—"}</td>
                          <td className="num">{c.amount != null ? fmt(Number(c.amount), 2) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
            <div className="form-end"><button className="secondary">Ver reparto</button></div>
          </form>
        )}
        {v && total !== 0 && corridas.length > 0 && (
          <form action={liquidarCif} className="panel-actions">
            <input type="hidden" name="cam" value={cam} />
            <input type="hidden" name="fecha" value={fecha} />
            <input type="hidden" name="base" value={base} />
            <input type="hidden" name="nota" value={sp.lnota ?? ""} />
            <input type="hidden" name="volver" value={here} />
            <p className="muted">USD {fmt(total, 2)} de {farmName} entre {corridas.length} {corridas.length === 1 ? "corrida" : "corridas"} · {LIQ_BASIS[base]}</p>
            <SubmitButton pending="Pasando…" confirm={`¿Pasar USD ${fmt(total, 2)} de CIF de ${farmName} al activo biológico de a ${corridas.length} ${corridas.length === 1 ? "corrida" : "corridas"}?`}>Pasar al activo biológico</SubmitButton>
          </form>
        )}
      </section>

      {docs.length > 0 && (
        <section className="panel" aria-labelledby="liq-hist">
          <header className="panel-head"><h2 id="liq-hist">CIF pasados al activo biológico</h2></header>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">N°</th><th scope="col">Parámetros</th><th scope="col" className="num">USD</th><th scope="col">Estado</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id}>
                    <td>{label(d.doc_number)}<span className="cell-sub">{fmtDate(d.date)}</span></td>
                    <td>{d.farms?.name ?? "—"} · {LIQ_BASIS[d.basis] ?? d.basis}{d.note && <span className="cell-sub">{d.note}</span>}</td>
                    <td className="num">{fmt(Number(d.total), 2)}</td>
                    <td>{d.status === "aplicado" ? <span className="status verde">Aplicado</span> : <span className="status neutral">Anulado</span>}</td>
                    <td className="row-actions">
                      {d.status === "aplicado" && (
                        <details>
                          <summary className="btn btn-ghost btn-sm">Anular</summary>
                          <form action={anularLiquidacionCif} className="form-stack">
                            <input type="hidden" name="id" value={d.id} />
                            <label>Motivo<input name="motivo" required /></label>
                            <SubmitButton className="danger-ghost small" pending="Anulando…">Anular traslado</SubmitButton>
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
