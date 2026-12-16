import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { parsePeriod } from "@/lib/costos";
import { costsReady, periodStatus } from "@/lib/costos-data";
import { vrLabel, type VrAccounts, type VrPrevLine } from "@/lib/valor-razonable";
import { CostosHead, MissingMigration } from "../CostosHead";
import { anularValorRazonable } from "./actions";
import { ValorRazonableForm, type CandidateRow } from "./ValorRazonableForm";

export const metadata: Metadata = { title: "Valor razonable (NIC 41)" };
export const dynamic = "force-dynamic";

type Search = { periodo?: string; fecha?: string; ok?: string; error?: string };

type Doc = {
  id: string;
  doc_number: number;
  doc_prefix?: string | null;
  date: string;
  reverses_id: string | null;
  total_vrn: number;
  total_book: number;
  total_gain: number;
  total_loss: number;
  net_adjustment: number;
  deferred_tax: number;
  note: string | null;
  status: string;
};

export default async function ValorRazonablePage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership, connectionId, connectionCode } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Valor razonable (NIC 41)</h1><MissingMigration /></>;
  const cid = membership.company_id;
  const date = sp.fecha && /^\d{4}-\d{2}-\d{2}$/.test(sp.fecha) ? sp.fecha : day;

  const docsQ = db.from("valuaciones_nic41")
    .select("id, doc_number, doc_prefix, date, reverses_id, total_vrn, total_book, total_gain, total_loss, net_adjustment, deferred_tax, note, status")
    .eq("company_id", cid);

  const [status, accRes, candRes, docsRes] = await Promise.all([
    periodStatus(db, cid, `${date.slice(0, 7)}-01`, connectionId),
    db.rpc("vr_accounts", { cid, p_connection: connectionId }),
    db.rpc("vr_candidatos", { cid, d: date, p_connection: connectionId }),
    (connectionId ? docsQ.eq("connection_id", connectionId) : docsQ)
      .order("date", { ascending: false })
      .order("doc_number", { ascending: false })
      .limit(20),
  ]);

  if (accRes.error || candRes.error) {
    return (
      <>
        <CostosHead active="/costos/valor-razonable" title="Valor razonable (NIC 41)" sub="Ajuste de biomasa a valor de mercado neto, separado del costo histórico" period={period} status={status} today={day} />
        <section className="panel empty">
          <h2>Falta activar Valor razonable (NIC 41)</h2>
          <p className="muted">Ejecuta la migración <code>0060_valor_razonable_nic41.sql</code> en el editor SQL de Supabase.</p>
        </section>
      </>
    );
  }

  const accRow = ((accRes.data ?? []) as Record<string, unknown>[])[0] ?? {};
  const accounts: VrAccounts = {
    asset: String(accRow.asset ?? "1.2.03.01.002"),
    assetName: String(accRow.asset_name ?? "ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE (NIC 41)"),
    gain: String(accRow.gain ?? "4.1.04.01.001"),
    gainName: String(accRow.gain_name ?? "GANANCIA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"),
    loss: String(accRow.loss ?? "5.1.03.02.001"),
    lossName: String(accRow.loss_name ?? "PÉRDIDA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)"),
    taxRate: Number(accRow.tax_rate ?? 25),
    minWeightG: Number(accRow.min_weight_g ?? 5),
  };

  const candidates = ((candRes.data ?? []) as Record<string, unknown>[]).map((r): CandidateRow => ({
    cycle_id: String(r.cycle_id),
    pond_label: String(r.pond_label),
    farm_name: String(r.farm_name),
    center_code: r.center_code ? String(r.center_code) : null,
    stocking_date: String(r.stocking_date),
    population: r.population != null ? Number(r.population) : null,
    avg_weight_g: r.avg_weight_g != null ? Number(r.avg_weight_g) : null,
    biomass_lb: Number(r.biomass_lb ?? 0),
    book_cost: Number(r.book_cost ?? 0),
    prev_adjustment: Number(r.prev_adjustment ?? 0),
  }));

  const docs = (docsRes.data ?? []) as unknown as Doc[];
  const latestActive = docs.find((d) => d.status === "aplicado" && d.date <= date) ?? null;
  let prev: { docLabel: string; date: string; lines: VrPrevLine[] } | null = null;
  if (latestActive) {
    const prevLinesRes = await db
      .from("valuacion_nic41_lineas")
      .select("pond_label, center_code, adjustment")
      .eq("valuacion_id", latestActive.id);
    const prevLines = ((prevLinesRes.data ?? []) as { pond_label: string; center_code: string | null; adjustment: number }[]).map((l) => ({
      pondLabel: l.pond_label,
      centerCode: l.center_code,
      adjustment: Number(l.adjustment ?? 0),
    }));
    prev = { docLabel: vrLabel(latestActive.doc_number, latestActive.doc_prefix), date: fmtDate(latestActive.date), lines: prevLines };
  }

  const reversedIds = new Set(docs.filter((d) => d.status === "aplicado" && d.reverses_id).map((d) => d.reverses_id!));

  return (
    <>
      <CostosHead
        active="/costos/valor-razonable"
        title={`Valor razonable (NIC 41)${connectionCode ? ` · ${connectionCode}` : ""}`}
        sub="Medición de biomasa a valor razonable neto de la conexión activa (subcuenta separada del costo histórico) con reverso automático del mes anterior"
        period={period}
        status={status}
        today={day}
      />
      <Flash ok={sp.ok} error={sp.error} />

      <form className="filter-bar" method="get" action="/costos/valor-razonable">
        <input type="hidden" name="periodo" value={period.slice(0, 7)} />
        <label>
          Fecha de corte
          <input type="date" name="fecha" defaultValue={date} max={day} />
        </label>
        <div className="filter-clear">
          <button className="secondary">Calcular al corte</button>
        </div>
        <div className="filter-clear">
          <Link href={connectionId ? `/ajustes/erp?conn=${connectionId}&tab=diarios#cuentas-globales` : "/ajustes/erp?tab=diarios"} className="btn btn-ghost">Configurar cuentas NIC 41</Link>
        </div>
      </form>

      <ValorRazonableForm
        key={`${date}|${candidates.length}|${latestActive?.id ?? ""}`}
        date={date}
        candidates={candidates}
        accounts={accounts}
        prev={prev}
        openPeriod={status === "abierto"}
      />

      {docs.length > 0 && (
        <section className="panel" aria-labelledby="vr-hist">
          <header className="panel-head">
            <h2 id="vr-hist">Valuaciones registradas</h2>
            <span className="count">{docs.length}</span>
          </header>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">N°</th>
                  <th scope="col" className="num">VRN ($)</th>
                  <th scope="col" className="num">Costo libros</th>
                  <th scope="col" className="num">Ganancia</th>
                  <th scope="col" className="num">Pérdida</th>
                  <th scope="col" className="num">Imp. diferido</th>
                  <th scope="col">Estado</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => {
                  const canVoid = d.status === "aplicado" && !reversedIds.has(d.id);
                  return (
                    <tr key={d.id}>
                      <td>
                        {vrLabel(d.doc_number, d.doc_prefix)}
                        <span className="cell-sub">{fmtDate(d.date)}{d.note ? ` · ${d.note}` : ""}</span>
                      </td>
                      <td className="num">{fmt(Number(d.total_vrn), 2)}</td>
                      <td className="num">{fmt(Number(d.total_book), 2)}</td>
                      <td className="num">{fmt(Number(d.total_gain), 2)}</td>
                      <td className="num">{fmt(Number(d.total_loss), 2)}</td>
                      <td className="num">{fmt(Number(d.deferred_tax), 2)}</td>
                      <td>
                        {d.status === "aplicado"
                          ? <span className="status verde">{reversedIds.has(d.id) ? "Reversado" : "Aplicado"}</span>
                          : <span className="status neutral">Anulado</span>}
                      </td>
                      <td className="row-actions">
                        {canVoid && (
                          <details>
                            <summary className="btn btn-ghost btn-sm">Anular</summary>
                            <form action={anularValorRazonable} className="form-stack">
                              <input type="hidden" name="id" value={d.id} />
                              <label>Motivo<input name="motivo" required /></label>
                              <SubmitButton className="danger-ghost small" pending="Anulando…">Anular valuación</SubmitButton>
                            </form>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
