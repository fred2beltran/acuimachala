import Link from "next/link";
import { notFound } from "next/navigation";
import { computeCycleKpis } from "@/lib/kpis";
import { fmt, loadCycleData, requireCompany, today } from "@/lib/data";
import { cycleSheets, kpiRows, type Column } from "@/lib/export";
import { dailyFeed, rangesOf, waterSeries, weightSeries } from "@/lib/series";
import { LineChart } from "@/components/LineChart";
import { PrintButton } from "@/components/PrintButton";
import { APP_NAME } from "@/lib/brand";

const digits = (numFmt?: string) => (numFmt?.includes(".00") ? 2 : numFmt?.includes(".0") ? 1 : 0);
function cell(c: Column, v: unknown) {
  if (v == null || v === "") return "";
  if (c.date && typeof v === "string") {
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T12:00:00" : v);
    return c.numFmt?.includes("hh")
      ? d.toLocaleString("es-EC", { timeZone: "America/Guayaquil", dateStyle: "short", timeStyle: "short" })
      : d.toLocaleDateString("es-EC", { timeZone: "America/Guayaquil" });
  }
  return typeof v === "number" ? fmt(v, digits(c.numFmt)) : String(v);
}

export default async function ReportePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, membership: active, memberships } = await requireCompany();
  const loaded = await loadCycleData(supabase, id, { allWater: true });
  if (!loaded) notFound();
  const { raw, data } = loaded;
  const membership = memberships.find((m) => m.company_id === raw.cycle.company_id) ?? active;
  const k = computeCycleKpis(data, today());
  const ranges = rangesOf(membership.companies);
  // En el reporte impreso van solo los registros vigentes y las columnas que tienen algún dato.
  const [, ...sheets] = cycleSheets(membership.companies.name, { ...raw, all: undefined }, k);
  const detail = sheets.map((s) => ({
    ...s,
    columns: s.columns.filter((c) => c.key !== "estado" && s.rows.some((r) => r[c.key] != null && r[c.key] !== "")),
  }));

  return (
    <article className="report">
      <div className="no-print report-actions">
        <Link href={`/ciclos/${id}`}>← Volver al ciclo</Link>
        <PrintButton />
        <a href={`/ciclos/${id}/excel`}>Descargar Excel</a>
      </div>
      <header>
        <p className="muted">{APP_NAME} · {membership.companies.name} · reporte del {new Date().toLocaleDateString("es-EC", { timeZone: "America/Guayaquil" })}</p>
        <h1>Piscina {raw.cycle.ponds.name} · ciclo sembrado el {raw.cycle.stocking_date}{raw.cycle.closed_at ? `, cerrado el ${raw.cycle.closed_at}` : " (en curso)"}</h1>
        <p className="muted">{fmt(Number(raw.cycle.ponds.hectares), 2)} ha · {fmt(Number(raw.cycle.larvae_stocked))} larvas sembradas{raw.cycle.hatchery ? ` · laboratorio ${raw.cycle.hatchery}` : ""}</p>
      </header>

      <h2>Indicadores</h2>
      <div className="grid">
        {kpiRows(k).map((r) => (
          <div key={r.indicador} className="kpi"><span>{r.indicador}</span><b>{fmt(r.valor, digits(r.fmt))}</b></div>
        ))}
      </div>

      <h2>Tendencias</h2>
      <div className="charts">
        <LineChart title="Peso promedio" unit="g" points={weightSeries(data.samplings)} />
        <LineChart title="Alimento por día" unit="kg" points={dailyFeed(data.feedings)} digits={0} />
        <LineChart title="Oxígeno disuelto" unit="mg/L" points={waterSeries(raw.water, "oxygen_mg_l")} thresholds={[{ value: ranges.oxygenMin, label: `mín. ${ranges.oxygenMin}` }]} band={{ from: ranges.oxygenMin }} />
        <LineChart title="Temperatura" unit="°C" points={waterSeries(raw.water, "temp_c")} thresholds={[{ value: ranges.tempMin, label: `mín. ${ranges.tempMin}` }, { value: ranges.tempMax, label: `máx. ${ranges.tempMax}` }]} band={{ from: ranges.tempMin, to: ranges.tempMax }} />
      </div>

      {detail.map((s) => (
        <section key={s.name} className="report-table">
          <h2>{s.name} <span className="muted">({s.rows.length})</span></h2>
          {s.rows.length === 0 ? <p className="muted">Sin registros.</p> : (
            <table>
              <thead><tr>{s.columns.map((c) => <th key={c.key}>{c.header}</th>)}</tr></thead>
              <tbody>{s.rows.map((r, i) => <tr key={i}>{s.columns.map((c) => <td key={c.key} className={c.numFmt && !c.date ? "num" : ""}>{cell(c, r[c.key])}</td>)}</tr>)}</tbody>
            </table>
          )}
        </section>
      ))}
    </article>
  );
}
