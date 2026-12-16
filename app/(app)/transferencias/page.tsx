import type { Metadata } from "next";
import Link from "next/link";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { Ruta } from "@/components/Ruta";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import { fmtDate } from "@/lib/format";
import { avgWeightG, transferLabel } from "@/lib/transferencias";
import { TransferForm, type DestOpt, type FarmOpt, type OriginOpt } from "./TransferForm";
import { voidTransfer } from "./actions";

export const metadata: Metadata = { title: "Transferir" };
export const dynamic = "force-dynamic";

type Search = { ok?: string; error?: string; nueva?: string; origen?: string; cam?: string; ver?: string };
type Pond = { id: string; name: string; number: number | null; kind: string; farm_id: string | null };
type Cy = { id: string; pond_id: string; start_date: string; stocking_date: string | null; larvae_stocked: number | null; closed_at: string | null; stocking_origin: string };
type Line = { id: string; line_no: number; origin_cycle_id: string; dest_cycle_id: string; juveniles: number; pounds: number | string | null; share_pct: number | string; cost: number | string };
type Transfer = { id: string; doc_number: number; doc_prefix?: string | null; date: string; basis: string; is_final?: boolean; notes: string | null; status: string; farm_id: string | null; void_reason: string | null; bio_transfer_lines: Line[] };

/**
 * Transferir: los juveniles de uno o varios pre-criaderos pasan a una o varias piscinas. El costo acumulado del
 * pre-criadero se va con ellos (por juveniles o libras) y el pre-criadero queda cerrado. Solo la administración.
 */
export default async function TransferenciasPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { ok, error, nueva, origen, cam, ver } = await searchParams;
  const { supabase, membership, connectionId, connectionCode, activeConnection, connections } = await requireCompany();
  const cid = membership.company_id;
  if (membership.role !== "admin") {
    return <div className="panel empty"><h1>Transferir</h1><p>Solo la administración registra transferencias.</p></div>;
  }

  const trQ = supabase.from("bio_transfers").select("*, farm_id, void_reason, bio_transfer_lines(id, line_no, origin_cycle_id, dest_cycle_id, juveniles, pounds, share_pct, cost)").eq("company_id", cid);
  const [farmsRes, pondsRes, cyclesRes, trRes] = await Promise.all([
    supabase.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    supabase.from("ponds").select("id, name, number, kind, farm_id").eq("company_id", cid),
    supabase.from("cycles").select("id, pond_id, start_date, stocking_date, larvae_stocked, closed_at, stocking_origin").eq("company_id", cid),
    (connectionId ? trQ.eq("connection_id", connectionId) : trQ).order("date", { ascending: false }).order("doc_number", { ascending: false }).limit(100),
  ]);
  if (trRes.error && (trRes.error.code === "42P01" || trRes.error.code === "PGRST205")) {
    return <div className="panel empty"><h1>Transferir</h1><p>Falta ejecutar la migración <code>0034_precriaderos_transferencias.sql</code> en Supabase.</p></div>;
  }
  const farmsAll = (farmsRes.data ?? []) as { id: string; code: string; name: string }[];
  const farmName = new Map(farmsAll.map((f) => [f.id, f.name?.trim() || `Camaronera ${f.code}`]));
  const ponds = (pondsRes.data ?? []) as Pond[];
  const pondById = new Map(ponds.map((p) => [p.id, p]));
  const cycles = (cyclesRes.data ?? []) as Cy[];
  const cycleById = new Map(cycles.map((c) => [c.id, c]));
  const pondOf = (cycleId: string) => pondById.get(cycleById.get(cycleId)?.pond_id ?? "");
  const pondName = (cycleId: string) => pondOf(cycleId)?.name ?? "—";

  // Pre-criaderos sembrados con la corrida abierta, y su costo acumulado (para la vista previa).
  const openOrigins = cycles.filter((c) => !c.closed_at && c.stocking_date && pondById.get(c.pond_id)?.kind === "precriadero");
  const costByCycle = new Map<string, number>();
  if (openOrigins.length) {
    const { data: centers } = await supabase.from("cost_centers").select("id, parent_id, cycle_id").eq("company_id", cid)
      .in("cycle_id", openOrigins.map((c) => c.id));
    const corridas = (centers ?? []) as { id: string; cycle_id: string }[];
    const { data: stages } = corridas.length ? await supabase.from("cost_centers").select("id, parent_id").in("parent_id", corridas.map((c) => c.id)) : { data: [] };
    const cycleOfCenter = new Map<string, string>(corridas.map((c) => [c.id, c.cycle_id]));
    for (const s of (stages ?? []) as { id: string; parent_id: string }[]) cycleOfCenter.set(s.id, cycleOfCenter.get(s.parent_id)!);
    const ids = [...cycleOfCenter.keys()];
    if (ids.length) {
      const movQ = supabase.from("cost_movements").select("cost_center_id, amount").in("cost_center_id", ids);
      const { data: movs } = await (connectionId ? movQ.eq("connection_id", connectionId) : movQ);
      for (const m of (movs ?? []) as { cost_center_id: string; amount: number | string }[]) {
        const cy = cycleOfCenter.get(m.cost_center_id)!;
        costByCycle.set(cy, Math.round(((costByCycle.get(cy) ?? 0) + Number(m.amount)) * 100) / 100);
      }
    }
  }
  // Juveniles disponibles de cada pre-criadero: sembrados menos los ya transferidos (para la parcial).
  const transfersAll = (trRes.data ?? []) as unknown as Transfer[];
  const sent = new Map<string, number>();
  for (const t of transfersAll) if (t.status !== "anulada") for (const l of t.bio_transfer_lines) sent.set(l.origin_cycle_id, (sent.get(l.origin_cycle_id) ?? 0) + Number(l.juveniles));
  const byName = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, "es", { numeric: true });
  const origins: OriginOpt[] = openOrigins.map((c) => {
    const p = pondById.get(c.pond_id)!;
    return { id: c.id, farm_id: p.farm_id ?? "", label: `${p.name}${c.larvae_stocked ? ` · ${fmt(c.larvae_stocked - (sent.get(c.id) ?? 0))} disponibles` : ""}`, larvae: c.larvae_stocked, cost: costByCycle.get(c.id) ?? 0,
      available: Math.max(0, (c.larvae_stocked ?? 0) - (sent.get(c.id) ?? 0)) };
  }).sort(byName);
  const dests: DestOpt[] = cycles
    .filter((c) => !c.closed_at && pondById.get(c.pond_id)?.kind !== "precriadero" && (!c.stocking_date || c.stocking_origin === "transferencia"))
    .map((c) => { const p = pondById.get(c.pond_id)!; return { id: c.id, farm_id: p.farm_id ?? "", label: p.name, received: !!c.stocking_date }; })
    .sort(byName);
  const farms: FarmOpt[] = farmsAll.filter((f) => origins.some((o) => o.farm_id === f.id) || dests.some((d) => d.farm_id === f.id)).map((f) => ({ id: f.id, label: farmName.get(f.id)! }));

  const transfers = transfersAll;
  const detail = ver ? transfers.find((t) => t.id === ver) : undefined;
  const panel = nueva || origen ? "nueva" : null;
  const uniq = (xs: string[]) => [...new Set(xs)];

  return (
    <>
      <header className="page-head">
        <div>
          <Ruta label="Estructura" niveles={[{ valor: membership.companies.name }]} />
          <h1>
            Transferir{" "}
            {connectionCode && <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />}
          </h1>
          <p className="page-sub">Juveniles del pre-criadero a las piscinas</p>
        </div>
        {origins.length > 0 && <div className="page-actions"><Link href="/transferencias?nueva=1" scroll={false} className="btn btn-sm">Nueva transferencia</Link></div>}
      </header>
      {!panel && !detail && <Flash ok={ok} error={error} />}

      {transfers.length === 0 ? (
        <section className="panel empty">
          <h2>Todavía no hay transferencias</h2>
          <p className="muted">
            {origins.length
              ? "Cuando el lote del pre-criadero esté listo, pásalo a una o varias piscinas."
              : <>Primero crea un pre-criadero en <Link href="/piscinas?nuevo=piscina">Piscinas</Link> (tipo Pre-criadero), inicia su corrida y siémbralo.</>}
          </p>
          {origins.length > 0 && <Link href="/transferencias?nueva=1" scroll={false} className="btn">Nueva transferencia</Link>}
        </section>
      ) : (
        <section className="panel" aria-labelledby="lista">
          <header className="panel-head"><h2 id="lista">Transferencias</h2></header>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th scope="col">Documento</th><th scope="col">Fecha</th><th scope="col" className="hide-sm">Tipo</th><th scope="col">Pre-criadero</th><th scope="col">Piscinas</th><th scope="col" className="num">Juveniles</th><th scope="col" className="num hide-sm">Costo USD</th><th scope="col">Estado</th></tr>
              </thead>
              <tbody>
                {transfers.map((t) => (
                  <tr key={t.id}>
                    <th scope="row"><Link href={`/transferencias?ver=${t.id}`} scroll={false} className="row-link">{transferLabel(t.doc_number, t.doc_prefix)}</Link>
                      {t.farm_id && <span className="cell-sub">{farmName.get(t.farm_id)}</span>}</th>
                    <td>{fmtDate(t.date)}</td>
                    <td className="hide-sm">{t.is_final === false ? "Parcial" : "Vaciado final"}</td>
                    <td>{uniq(t.bio_transfer_lines.map((l) => pondName(l.origin_cycle_id))).join(", ")}</td>
                    <td>{uniq(t.bio_transfer_lines.map((l) => pondName(l.dest_cycle_id))).join(", ")}</td>
                    <td className="num">{fmt(t.bio_transfer_lines.reduce((a, l) => a + Number(l.juveniles), 0))}</td>
                    <td className="num hide-sm">{fmt(t.bio_transfer_lines.reduce((a, l) => a + Number(l.cost), 0), 2)}</td>
                    <td>{t.status === "anulada" ? <span className="status neutral">Anulada</span> : <span className="status verde">Registrada</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {panel === "nueva" && (
        <Drawer title="Nueva transferencia" closeHref="/transferencias">
          <TransferForm farms={farms} origins={origins} dests={dests} today={dayIn()} preselect={origen} farmPre={cam} errorMsg={error} />
        </Drawer>
      )}

      {detail && (
        <Drawer title={`Transferencia ${transferLabel(detail.doc_number, detail.doc_prefix)}`} closeHref="/transferencias">
          <Flash ok={ok} error={error} />
          <p className="small-note">{fmtDate(detail.date)}{detail.farm_id && <> · {farmName.get(detail.farm_id)}</>} · {detail.is_final === false ? "Parcial" : "Vaciado final"} · costo repartido por {detail.basis === "libras" ? "libras" : "juveniles"}
            {detail.status === "anulada" && <> · <b>Anulada</b>{detail.void_reason && <> ({detail.void_reason})</>}</>}</p>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Pre-criadero</th><th scope="col">Piscina</th><th scope="col" className="num">Juveniles</th><th scope="col" className="num">Libras</th><th scope="col" className="num">% de lo que sale</th><th scope="col" className="num">USD</th></tr></thead>
              <tbody>
                {[...detail.bio_transfer_lines].sort((a, b) => a.line_no - b.line_no).map((l) => {
                  const g = avgWeightG(Number(l.juveniles), l.pounds == null ? null : Number(l.pounds));
                  return (
                    <tr key={l.id}>
                      <td><Link href={`/ciclos/${l.origin_cycle_id}`}>{pondName(l.origin_cycle_id)}</Link></td>
                      <td><Link href={`/ciclos/${l.dest_cycle_id}`}>{pondName(l.dest_cycle_id)}</Link></td>
                      <td className="num">{fmt(Number(l.juveniles))}</td>
                      <td className="num">{l.pounds == null ? "—" : fmt(Number(l.pounds), 2)}{g != null && <span className="cell-sub">{fmt(g, 2)} g</span>}</td>
                      <td className="num">{fmt(Number(l.share_pct), 2)}</td>
                      <td className="num">{fmt(Number(l.cost), 2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {detail.notes && <p className="small-note">{detail.notes}</p>}
          {detail.status !== "anulada" && (
            <details>
              <summary>Anular</summary>
              <form action={voidTransfer} className="form-stack">
                <input type="hidden" name="id" value={detail.id} />
                <p className="muted small-note">Solo si ninguna piscina se cosechó ni cerró, el diario no se exportó y no hay una transferencia posterior del mismo pre-criadero. El costo vuelve al pre-criadero{detail.is_final === false ? "" : ", que se abre otra vez"}.</p>
                <label>Motivo<input name="reason" autoComplete="off" /></label>
                <SubmitButton className="btn btn-ghost btn-sm" pending="Anulando…" confirm="¿Anular esta transferencia?">Anular transferencia</SubmitButton>
              </form>
            </details>
          )}
        </Drawer>
      )}
    </>
  );
}
