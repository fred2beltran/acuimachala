import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import { addDays, dayIn } from "@/lib/acciones";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { docLabel, RECORD_LABEL, type RecordKind } from "@/lib/registro";

export const metadata: Metadata = { title: "Historial" };
export const dynamic = "force-dynamic";

type Kind = Exclude<RecordKind, "expenses">;
const KINDS: Kind[] = ["feedings", "samplings", "water_readings", "harvests"];
type Search = { tipo?: string; camaronera?: string; piscina?: string; desde?: string; hasta?: string; anulados?: string };
type Row = Record<string, any>;
type Item = { kind: Kind; id: string; cycle_id: string; doc: string; when: string; day: string; pond: string; detail: string; voided: boolean };

const isDay = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const n = (v: unknown, d = 0) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v).toLocaleString("es-EC", { maximumFractionDigits: d }));
const join = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(" · ");
const LIMIT = 300;

/** Columnas por tipo: con número y anulación (migración 0011) y, si falla, sin ellas. */
const COLS: Record<Kind, [string, string]> = {
  feedings: ["date, kg, bags, brand, feed_type, cost", "date, kg, brand, cost"],
  samplings: ["date, avg_weight_g, sample_count, estimated_population", "date, avg_weight_g, estimated_population"],
  water_readings: ["taken_at, oxygen_mg_l, ph, temp_c, salinity_ppt", "taken_at, oxygen_mg_l, ph, temp_c, salinity_ppt"],
  harvests: ["date, pounds, harvest_type, avg_weight_g, price_per_lb", "date, pounds, price_per_lb"],
};

function detail(kind: Kind, r: Row): string {
  switch (kind) {
    case "feedings": return join([n(r.kg, 1) && `${n(r.kg, 1)} kg`, r.bags != null && `${n(r.bags, 1)} sacos`, r.brand, r.feed_type, Number(r.cost) > 0 && `USD ${n(r.cost, 2)}`]);
    case "samplings": return join([n(r.avg_weight_g, 2) && `${n(r.avg_weight_g, 2)} g`, r.sample_count != null && `${n(r.sample_count)} pesados`, r.estimated_population != null && `población ${n(r.estimated_population)}`]);
    case "water_readings": return join([r.oxygen_mg_l != null && `O₂ ${n(r.oxygen_mg_l, 1)} mg/L`, r.ph != null && `pH ${n(r.ph, 2)}`, r.temp_c != null && `${n(r.temp_c, 1)} °C`, r.salinity_ppt != null && `${n(r.salinity_ppt, 1)} ‰`]);
    case "harvests": return join([`${n(r.pounds)} lb`, r.harvest_type === "final" ? "final" : r.harvest_type === "raleo" ? "raleo" : null, r.avg_weight_g != null && `${n(r.avg_weight_g, 1)} g`, Number(r.price_per_lb) > 0 && `USD ${n(r.price_per_lb, 2)}/lb`]);
  }
}

/** Historial de toda la finca: los registros numerados de todas las piscinas, con filtros. */
export default async function HistorialPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  const cid = membership.company_id;
  const today = dayIn();
  const desde = isDay(sp.desde) ? sp.desde! : addDays(today, -6);
  const hasta = isDay(sp.hasta) ? sp.hasta! : today;
  const tipo = (KINDS as string[]).includes(sp.tipo ?? "") ? (sp.tipo as Kind) : null;
  const withVoided = sp.anulados === "1";

  const [farmsRes, pondsRes, cyclesRes] = await Promise.all([
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    db.from("ponds").select("id, name, farm_id").eq("company_id", cid),
    db.from("cycles").select("id, pond_id").eq("company_id", cid),
  ]);
  const farms = (farmsRes.error ? [] : farmsRes.data ?? []) as { id: string; code: string; name: string }[];
  let ponds = (pondsRes.data ?? []) as { id: string; name: string; farm_id?: string | null }[];
  if (pondsRes.error) ponds = (((await db.from("ponds").select("id, name").eq("company_id", cid)).data) ?? []) as typeof ponds;
  ponds.sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));
  const pondName = new Map(ponds.map((p) => [p.id, p.name]));
  const cycles = (cyclesRes.data ?? []) as { id: string; pond_id: string }[];
  const pondOfCycle = new Map(cycles.map((c) => [c.id, c.pond_id]));

  const farmId = farms.some((f) => f.id === sp.camaronera) ? sp.camaronera! : "";
  const pondId = ponds.some((p) => p.id === sp.piscina && (!farmId || p.farm_id === farmId)) ? sp.piscina! : "";
  const pondFilter = pondId ? new Set([pondId]) : farmId ? new Set(ponds.filter((p) => p.farm_id === farmId).map((p) => p.id)) : null;
  const cycleIds = pondFilter ? cycles.filter((c) => pondFilter.has(c.pond_id)).map((c) => c.id) : null;

  const read = async (kind: Kind): Promise<{ rows: Row[]; numbered: boolean }> => {
    if (cycleIds && cycleIds.length === 0) return { rows: [], numbered: true };
    const dateCol = kind === "water_readings" ? "taken_at" : "date";
    const q = (cols: string, numbered: boolean) => {
      let query = db.from(kind).select(`id, cycle_id, created_at, ${cols}${numbered ? ", doc_number, voided_at" : ""}`).eq("company_id", cid);
      query = kind === "water_readings"
        ? query.gte(dateCol, `${desde}T00:00:00-05:00`).lt(dateCol, `${addDays(hasta, 1)}T00:00:00-05:00`)
        : query.gte(dateCol, desde).lte(dateCol, hasta);
      if (cycleIds) query = query.in("cycle_id", cycleIds);
      if (numbered && !withVoided) query = query.is("voided_at", null);
      return query.order(dateCol, { ascending: false }).limit(LIMIT);
    };
    const full = await q(COLS[kind][0], true);
    if (!full.error) return { rows: (full.data ?? []) as unknown as Row[], numbered: true };
    const basic = await q(COLS[kind][1], false);
    return { rows: (basic.data ?? []) as unknown as Row[], numbered: false };
  };

  const kinds = tipo ? [tipo] : KINDS;
  const results = await Promise.all(kinds.map(read));
  const items: Item[] = results.flatMap(({ rows }, i) => {
    const kind = kinds[i];
    return rows.map((r) => ({
      kind,
      id: r.id,
      cycle_id: r.cycle_id,
      doc: docLabel(kind, r.doc_number),
      when: kind === "water_readings" ? fmtDateTime(r.taken_at) : fmtDate(r.date),
      day: kind === "water_readings" ? dayIn(new Date(r.taken_at)) : r.date,
      pond: pondName.get(pondOfCycle.get(r.cycle_id) ?? "") ?? "Piscina",
      detail: detail(kind, r),
      voided: !!r.voided_at,
    }));
  });
  items.sort((a, b) => b.day.localeCompare(a.day) || a.pond.localeCompare(b.pond, "es", { numeric: true }) || b.doc.localeCompare(a.doc));
  const truncated = results.some((r) => r.rows.length >= LIMIT);
  const counts = Object.fromEntries(kinds.map((k, i) => [k, results[i].rows.length])) as Record<Kind, number>;
  const farmOf = (p: { farm_id?: string | null }) => farms.find((f) => f.id === p.farm_id);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Historial</h1>
          <p className="page-sub">Registros de todas las piscinas, del {fmtDate(desde)} al {fmtDate(hasta)} · {items.length} {items.length === 1 ? "registro" : "registros"}</p>
        </div>
      </div>

      <form className="filter-bar" method="get">
        <label>Tipo
          <select name="tipo" defaultValue={tipo ?? ""}>
            <option value="">Todos</option>
            {KINDS.map((k) => <option key={k} value={k}>{RECORD_LABEL[k]}</option>)}
          </select>
        </label>
        {farms.length > 1 && (
          <label>Camaronera
            <select name="camaronera" defaultValue={farmId}>
              <option value="">Todas</option>
              {farms.map((f) => <option key={f.id} value={f.id}>{f.name || f.code}</option>)}
            </select>
          </label>
        )}
        <label>Piscina
          <select name="piscina" defaultValue={pondId}>
            <option value="">Todas</option>
            {farms.length > 1 && !farmId
              // Con «Todas», agrupadas por camaronera: P01 se repite entre camaroneras.
              ? [...farms.map((f) => ({ key: f.id, label: f.name || f.code, list: ponds.filter((p) => p.farm_id === f.id) })), { key: "-", label: "Sin camaronera", list: ponds.filter((p) => !farmOf(p)) }]
                  .filter((g) => g.list.length > 0)
                  .map((g) => <optgroup key={g.key} label={g.label}>{g.list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>)
              : ponds.filter((p) => !farmId || p.farm_id === farmId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>Desde<input type="date" name="desde" defaultValue={desde} max={today} /></label>
        <label>Hasta<input type="date" name="hasta" defaultValue={hasta} max={today} /></label>
        <label className="check-row filter-check"><input type="checkbox" name="anulados" value="1" defaultChecked={withVoided} /><span>Ver anulados</span></label>
        <div className="form-end"><button>Filtrar</button></div>
      </form>

      <section className="panel">
        <header className="panel-head">
          <h2>Registros</h2>
          <span className="panel-meta">
            {kinds.map((k) => `${RECORD_LABEL[k]}: ${counts[k]}`).join(" · ")}
          </span>
        </header>
        {truncated && <p className="panel-note">Se muestran los {LIMIT} más recientes de cada tipo. Acorta las fechas para ver el resto.</p>}
        {items.length === 0 ? (
          <p className="panel-body muted">No hay registros con estos filtros.</p>
        ) : (
          <div className="table-wrap">
            <table className="data records history-all">
              <thead>
                <tr><th scope="col">Nº</th><th scope="col">Fecha</th><th scope="col">Tipo</th><th scope="col">Piscina</th><th scope="col">Detalle</th></tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={`${it.kind}.${it.id}`} className={it.voided ? "is-voided" : undefined}>
                    <td className="doc-num">
                      <Link href={`/ciclos/${it.cycle_id}?tab=historial&editar=${it.kind}.${it.id}`}>{it.doc || "Ver"}</Link>
                      {it.voided && <span className="status neutral">Anulado</span>}
                    </td>
                    <td data-l="Fecha">{it.when}</td>
                    <td data-l="Tipo">{RECORD_LABEL[it.kind]}</td>
                    <td data-l="Piscina">{it.pond}</td>
                    <td data-l="Detalle" className="cell-wrap">{it.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="panel-foot">El número abre el registro en la ficha de su piscina, donde se ve, se corrige o se anula con motivo.</p>
      </section>
    </>
  );
}
