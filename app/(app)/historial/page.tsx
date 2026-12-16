import type { Metadata } from "next";
import Link from "next/link";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { FarmPondSelects, FilterForm } from "@/components/FilterForm";
import { ScopeToggle } from "@/components/ScopeToggle";
import { requireCompany } from "@/lib/data";
import { resolveReportScope } from "@/lib/doc-ref";
import { addDays, dayIn } from "@/lib/acciones";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { docLabel, RECORD_LABEL, type RecordKind } from "@/lib/registro";

export const metadata: Metadata = { title: "Historial" };
export const dynamic = "force-dynamic";

type Kind = Exclude<RecordKind, "expenses">;
const KINDS: Kind[] = ["feedings", "samplings", "water_readings", "harvests"];
type Search = { tipo?: string; camaronera?: string; piscina?: string; desde?: string; hasta?: string; anulados?: string; ambito?: string };
type Row = Record<string, any>;
type Item = { kind: Kind; id: string; cycle_id: string; doc: string; connection_id?: string | null; when: string; day: string; pond: string; detail: string; voided: boolean };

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
  const { supabase: db, membership, connectionId, connectionCode, activeConnection, connections, allConnections } = await requireCompany();
  const cid = membership.company_id;
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(sp.ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const ambitoParam = scopeInfo.isConsolidated ? "todos" : undefined;
  const connCodeById = new Map(allConnections.map((c) => [c.id, c.code ?? c.name]));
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
  // «P01 · Camaronera»: P01 se repite entre camaroneras.
  const farmOf = new Map(farms.map((f) => [f.id, f.name]));
  const pondName = new Map(ponds.map((p) => [p.id, farms.length > 1 && p.farm_id && farmOf.get(p.farm_id) ? `${p.name} · ${farmOf.get(p.farm_id)}` : p.name]));
  const cycles = (cyclesRes.data ?? []) as { id: string; pond_id: string }[];
  const pondOfCycle = new Map(cycles.map((c) => [c.id, c.pond_id]));

  const farmId = farms.some((f) => f.id === sp.camaronera) ? sp.camaronera! : "";
  const pondId = ponds.some((p) => p.id === sp.piscina && (!farmId || p.farm_id === farmId)) ? sp.piscina! : "";
  const pondFilter = pondId ? new Set([pondId]) : farmId ? new Set(ponds.filter((p) => p.farm_id === farmId).map((p) => p.id)) : null;
  const cycleIds = pondFilter ? cycles.filter((c) => pondFilter.has(c.pond_id)).map((c) => c.id) : null;

  const read = async (kind: Kind): Promise<{ rows: Row[]; numbered: boolean }> => {
    if (cycleIds && cycleIds.length === 0) return { rows: [], numbered: true };
    const dateCol = kind === "water_readings" ? "taken_at" : "date";
    const isIsolated = kind === "feedings" || kind === "harvests";
    const connCols = isIsolated ? ", doc_prefix, connection_id" : "";
    const q = (cols: string, numbered: boolean) => {
      let query = db.from(kind).select(`id, cycle_id, created_at, ${cols}${numbered ? `, doc_number, voided_at${connCols}` : ""}`).eq("company_id", cid);
      // Muestreos y agua siempre globales; alimento y cosechas filtrados por conexión activa (o todos en consolidado).
      if (isIsolated && scopeInfo.filterConnId) query = query.eq("connection_id", scopeInfo.filterConnId);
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
      doc: docLabel(kind, r.doc_number, r.doc_prefix),
      connection_id: r.connection_id ?? null,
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

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            Historial{" "}
            {scopeInfo.isConsolidated
              ? <ConnectionBadge code={allCodes.join(" + ")} tone="all" size="md" />
              : connectionCode
                ? <ConnectionBadge code={connectionCode} name={activeConnection?.name} connections={connections} connectionId={connectionId} size="md" />
                : null}
          </h1>
          <p className="page-sub">{scopeInfo.label} (muestreos y agua globales) · del {fmtDate(desde)} al {fmtDate(hasta)} · {items.length} {items.length === 1 ? "registro" : "registros"}</p>
        </div>
        <div className="page-actions">
          <ScopeToggle
            basePath="/historial"
            params={{ tipo: sp.tipo, camaronera: sp.camaronera, piscina: sp.piscina, desde: sp.desde, hasta: sp.hasta, anulados: sp.anulados }}
            scope={scopeInfo.scope}
            activeCode={connectionCode ?? "ERP"}
            allCodes={allCodes}
          />
        </div>
      </div>

      <FilterForm key={[tipo, farmId, pondId, desde, hasta, withVoided, ambitoParam ?? ""].join("|")} label="Filtrar el historial">
        {ambitoParam && <input type="hidden" name="ambito" value={ambitoParam} />}
        <label>Tipo
          <select name="tipo" defaultValue={tipo ?? ""}>
            <option value="">Todos</option>
            {KINDS.map((k) => <option key={k} value={k}>{RECORD_LABEL[k]}</option>)}
          </select>
        </label>
        <FarmPondSelects
          farms={farms.map((f) => ({ id: f.id, label: f.name || f.code }))}
          ponds={ponds.map((p) => ({ id: p.id, name: p.name, farmId: p.farm_id ?? null }))}
          farmId={farmId} pondId={pondId}
        />
        <label>Desde<input type="date" name="desde" defaultValue={desde} max={today} /></label>
        <label>Hasta<input type="date" name="hasta" defaultValue={hasta} max={today} /></label>
        <label className="check-row filter-check"><input type="checkbox" name="anulados" value="1" defaultChecked={withVoided} /><span>Ver anulados</span></label>
        {(tipo || farmId || pondId || sp.desde || sp.hasta || withVoided) && <div className="form-end"><Link href={ambitoParam ? "/historial?ambito=todos" : "/historial"} scroll={false} className="btn btn-ghost">Quitar filtros</Link></div>}
      </FilterForm>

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
                      {scopeInfo.isConsolidated && it.connection_id && (
                        <> <ConnectionBadge code={connCodeById.get(it.connection_id)} connections={allConnections} connectionId={it.connection_id} /></>
                      )}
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
