"use client";
// Carga masiva: una fila por piscina, lo común arriba y un registro numerado por fila.
// Misma validación que el registro individual (lib/registro.ts), más avisos propios de la tabla (lib/acciones.ts).
import { useEffect, useMemo, useState } from "react";
import type { Pending, Kind } from "@/lib/offline-queue";
import { FIELDS, SAMPLING_WHAT, samplingMode, WEIGHT_INPUT, type RecordContext } from "@/lib/registro";
import { loadSamplingPref, saveSamplingPref } from "@/components/RecordFields";
import {
  addDays, bulkTotals, checkFeedLine, checkSamplingLine, checkWaterLine, feedRef, samplingPreview, waterOutOfRange,
  type Accion, type BulkCheck,
} from "@/lib/acciones";
import type { ActionCycle } from "@/lib/acciones-data";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { WaterRanges } from "@/lib/kpis";

type Line = Record<string, string>;
type Common = Record<string, string>;
type Msg = { text: string; error?: boolean } | null;
type BulkAccion = Exclude<Accion, "cosechas">;

const fmtN = (n: number, d = 0) => n.toLocaleString("es-EC", { maximumFractionDigits: d });
const daysSince = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
const toLocal = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
const METHODS = FIELDS.feedings.find((f) => f.name === "method")!.options!;
const uuid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (Math.random() * 16) >> (+c / 4)).toString(16));

export const ctxOf = (c: ActionCycle | undefined, ranges?: WaterRanges): RecordContext =>
  c ? { stockingDate: c.stocking_date, larvaeStocked: c.larvae_stocked, hectares: c.hectares, lastWeightG: c.last_weight_g, lastSamplingDate: c.last_sampling_date, ranges } : { ranges };

type Input = { name: string; label: string; mode: "decimal" | "numeric" };
type Info = { label: string; v: (c: ActionCycle, day: string) => string };
type Calc = { label: string; v: (values: Line, common: Common, c: ActionCycle) => string };
type Config = {
  kind: Kind;
  title: string;
  info: Info[];
  inputs: Input[];
  calc: Calc[];
  /** Columnas según lo elegido arriba (muestreo: grameo, población o ambos). */
  inputsFor?: (common: Common) => Input[];
  calcFor?: (common: Common) => Calc[];
  check: (values: Line, common: Common, c: ActionCycle, today: string, ranges?: WaterRanges) => BulkCheck;
  /** Casillas a pintar en rojo por fuera de rango (agua). */
  badCells?: (values: Line, ranges?: WaterRanges) => Set<string>;
  /** Fecha (YYYY-MM-DD) del registro de la fila, para avisar si ya hay uno ese día. */
  dayOf: (common: Common) => string;
  hasRecordOn: (c: ActionCycle, day: string) => boolean;
  total: (rows: { check: BulkCheck }[], all: number) => React.ReactNode;
  saved: (n: number) => string;
};

const samplingCommon = (common: Common) => ({ date: common.date, cast_area_m2: common.cast_area_m2, registra: common.registra, forma_peso: common.forma_peso });

const lastSamplingInfo: Info = { label: "Último grameo", v: (c) => (c.last_weight_g != null ? `${fmtN(c.last_weight_g, 1)} g · ${fmtDate(c.last_sampling_date, { year: false })}` : "—") };

const CONFIG: Record<BulkAccion, Config> = {
  alimento: {
    kind: "feedings",
    title: "Alimento por piscina",
    info: [
      { label: "Días", v: (c, d) => String(Math.max(0, daysSince(c.stocking_date, d))) },
      { label: "Peso", v: (c) => (c.last_weight_g != null ? `${fmtN(c.last_weight_g, 1)} g` : "—") },
      { label: "Ayer", v: (c, d) => { const y = feedRef(c.feeds, d).yesterday; return y ? `${fmtN(y.kg)} kg` : "—"; } },
    ],
    inputs: [{ name: "bags", label: "Sacos de 25 kg", mode: "decimal" }, { name: "kg", label: "kg", mode: "decimal" }, { name: "rations", label: "Raciones", mode: "numeric" }],
    calc: [],
    check: (v, common, c, today, ranges) => checkFeedLine(v, { date: common.date, ...common }, { ...ctxOf(c, ranges), today }, feedRef(c.feeds, common.date || today).avg7),
    dayOf: (common) => common.date,
    hasRecordOn: (c, day) => c.feeds.some((f) => f.date === day),
    total: (rows, all) => {
      const t = bulkTotals(rows);
      return <>Total: <b>{fmtN(t.bags, 1)} sacos</b> · <b>{fmtN(t.kg, 1)} kg</b>{t.cost > 0 && <> · <b>USD {fmtN(t.cost, 2)}</b></>} · {t.count} de {all} piscinas</>;
    },
    saved: (n) => `${n} registro${n === 1 ? "" : "s"} de alimento`,
  },
  muestreos: {
    kind: "samplings",
    title: "Grameo y población por piscina",
    info: [lastSamplingInfo],
    inputs: [],
    inputsFor: (common) => {
      const m = samplingMode(common);
      return [
        ...(m.weight && m.form !== "promedio" ? [{ name: "sample_weight_g", label: "Peso total g", mode: "decimal" as const }, { name: "sample_count", label: "Cantidad", mode: "numeric" as const }] : []),
        ...(m.weight && m.form !== "total" ? [{ name: "avg_weight_g", label: "Peso prom. g", mode: "decimal" as const }] : []),
        ...(m.pop ? [{ name: "cast_count", label: "Lances", mode: "numeric" as const }, { name: "cast_animals", label: "Capturados", mode: "numeric" as const }] : []),
      ];
    },
    calc: [],
    calcFor: (common) => {
      const m = samplingMode(common);
      const prev = (v: Line, c: ActionCycle) => samplingPreview(v, samplingCommon(common), ctxOf(c));
      return [
        ...(m.weight && m.form !== "promedio" ? [{ label: "Peso prom.", v: (v: Line, _: Common, c: ActionCycle) => { const p = prev(v, c); return p.avgWeightG != null ? `${fmtN(p.avgWeightG, 2)} g` : ""; } }] : []),
        ...(m.weight ? [{ label: "Crec./sem.", v: (v: Line, _: Common, c: ActionCycle) => { const p = prev(v, c); return p.perWeek != null ? `${p.perWeek >= 0 ? "+" : ""}${fmtN(p.perWeek, 1)} g` : ""; } }] : []),
        ...(m.pop ? [{ label: "Superv.", v: (v: Line, _: Common, c: ActionCycle) => { const p = prev(v, c); return p.survival != null ? `${fmtN(p.survival)} %` : ""; } }] : []),
      ];
    },
    check: (v, common, c, today, ranges) => checkSamplingLine(v, samplingCommon(common), { ...ctxOf(c, ranges), today }),
    dayOf: (common) => common.date,
    hasRecordOn: (c, day) => c.last_sampling_date === day,
    total: (rows, all) => {
      const n = rows.filter((r) => r.check.status === "listo" || r.check.status === "aviso").length;
      return <>{n} de {all} piscinas con muestreo</>;
    },
    saved: (n) => `${n} muestreo${n === 1 ? "" : "s"}`,
  },
  agua: {
    kind: "water_readings",
    title: "Parámetros por piscina",
    info: [{ label: "Última medición", v: (c) => (c.last_water ? `${c.last_water.oxygen_mg_l != null ? `${fmtN(c.last_water.oxygen_mg_l, 1)} mg/L · ` : ""}${fmtDateTime(c.last_water.taken_at)}` : "—") }],
    inputs: [
      { name: "oxygen_mg_l", label: "O₂ mg/L", mode: "decimal" },
      { name: "ph", label: "pH", mode: "decimal" },
      { name: "temp_c", label: "°C", mode: "decimal" },
      { name: "salinity_ppt", label: "Sal. ‰", mode: "decimal" },
      { name: "secchi_cm", label: "Secchi cm", mode: "numeric" },
    ],
    calc: [],
    check: (v, common, c, today, ranges) => checkWaterLine(v, { taken_at: common.taken_at }, { ...ctxOf(c, ranges), today }),
    badCells: (v, ranges) => waterOutOfRange(v, ranges),
    dayOf: (common) => (common.taken_at ?? "").slice(0, 10),
    hasRecordOn: (c, day) => !!c.last_water && toLocal(new Date(c.last_water.taken_at)).slice(0, 10) === day,
    total: (rows, all) => {
      const n = rows.filter((r) => r.check.status === "listo" || r.check.status === "aviso").length;
      return <>{n} de {all} piscinas medidas</>;
    },
    saved: (n) => `${n} lectura${n === 1 ? "" : "s"} de agua`,
  },
};

const STATUS: Record<BulkCheck["status"], [string, string]> = {
  vacio: ["neutral", "Sin dato"], listo: ["verde", "Listo"], aviso: ["amarillo", "Confirmar"], error: ["rojo", "Corregir"],
};

/** Lo común al abrir. Con `pref` (ya en el teléfono, no en el servidor) repite la última elección del muestreo. */
function initialCommon(accion: BulkAccion, today: string, pref = false): Common {
  if (accion === "agua") {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    return { taken_at: toLocal(d).slice(0, 16) };
  }
  if (accion === "muestreos") {
    const p = pref ? loadSamplingPref() : {};
    return { date: today, registra: p.registra ?? "grameo", forma_peso: p.forma_peso ?? "total" };
  }
  return { date: today };
}

export function BulkEntry({ accion, cycles, today, ranges, companyId, enqueue, setMsg, online, farmLabel }: {
  accion: BulkAccion; farmLabel?: (id: string | null) => string | undefined; cycles: ActionCycle[]; today: string; ranges?: WaterRanges; companyId: string;
  enqueue: (items: Pending[]) => boolean; setMsg: (m: Msg) => void; online: boolean;
}) {
  const cfg = CONFIG[accion];
  const [common, setCommon] = useState<Common>(() => initialCommon(accion, today));
  const [lines, setLines] = useState<Record<string, Line>>({});
  // Al cambiar de acción, lo escrito de la otra no sirve.
  useEffect(() => { setCommon(initialCommon(accion, today, true)); setLines({}); }, [accion, today]);

  const rows = useMemo(
    () => cycles.map((c) => {
      const values = lines[c.id] ?? {};
      return { c, values, check: cfg.check(values, common, c, today, ranges), bad: cfg.badCells?.(values, ranges) };
    }),
    [cycles, lines, common, today, ranges, cfg],
  );
  const inputs = cfg.inputsFor?.(common) ?? cfg.inputs;
  const calc = cfg.calcFor?.(common) ?? cfg.calc;
  const ready = rows.filter((r) => r.check.status === "listo" || r.check.status === "aviso");
  const problems = rows.filter((r) => r.check.status === "error" || r.check.status === "aviso");
  const day = cfg.dayOf(common);

  const setCell = (id: string, name: string, v: string) => setLines((l) => ({ ...l, [id]: { ...l[id], [name]: v } }));
  const setC = (name: string, v: string) => setCommon((c) => ({ ...c, [name]: v }));
  const setChoice = (name: "registra" | "forma_peso", v: string) => { setC(name, v); saveSamplingPref({ [name]: v }); };

  function copyYesterday() {
    const d = common.date || today;
    const next: Record<string, Line> = { ...lines };
    let n = 0;
    for (const { c } of rows) {
      const y = feedRef(c.feeds, d).yesterday;
      if (!y || next[c.id]?.bags || next[c.id]?.kg) continue;
      next[c.id] = { ...next[c.id], ...(y.bags ? { bags: String(y.bags) } : { kg: String(y.kg) }), ...(y.rations ? { rations: String(y.rations) } : {}) };
      n++;
    }
    setLines(next);
    setMsg({ text: n ? `Se copió el alimento de ayer en ${n} piscina(s). Corrige lo que cambió.` : "No hay alimento de ayer para copiar en las filas vacías." });
  }

  function saveAll() {
    const errors = rows.filter((r) => r.check.status === "error");
    if (errors.length) return setMsg({ text: `Corrige ${errors.length === 1 ? "la fila marcada" : `las ${errors.length} filas marcadas`} (${errors.map((r) => r.c.pond).join(", ")}).`, error: true });
    if (!ready.length) return setMsg({ text: "Escribe los datos de al menos una piscina.", error: true });
    const warn = ready.filter((r) => r.check.status === "aviso");
    if (warn.length && !window.confirm(`Revisa antes de guardar:\n\n${warn.map((r) => `• ${r.c.pond}: ${r.check.warnings.join(" ")}`).join("\n")}\n\n¿Guardar de todas formas?`)) return;
    const already = ready.filter((r) => cfg.hasRecordOn(r.c, day));
    if (already.length && !window.confirm(`${already.map((r) => r.c.pond).join(", ")} ya ${already.length === 1 ? "tiene" : "tienen"} un registro ese día. Se agregará otro. ¿Seguir?`)) return;
    const at = new Date().toISOString();
    const items: Pending[] = ready.map((r) => ({ id: uuid(), kind: cfg.kind, company_id: companyId, cycle_id: r.c.id, pond: r.c.pond, row: r.check.result!.row!, saved_at: at }));
    if (!enqueue(items)) return;
    setLines({});
    setMsg({ text: `Se guardaron ${cfg.saved(items.length)}${online ? "" : " en el teléfono"}.` });
  }

  if (!cycles.length) return <div className="panel empty"><p>Ninguna piscina cumple los filtros.</p></div>;

  return (
    <section className="panel">
      <div className="bulk-common">
        {accion === "agua" ? (
          <label>Fecha y hora<input type="datetime-local" value={common.taken_at ?? ""} onChange={(e) => setC("taken_at", e.target.value)} /></label>
        ) : (
          <label>Fecha<input type="date" value={common.date ?? ""} max={addDays(today, 1)} onChange={(e) => setC("date", e.target.value)} /></label>
        )}
        {accion === "alimento" && (
          <>
            <label>Marca<input value={common.brand ?? ""} placeholder="Ej. Nicovita" onChange={(e) => setC("brand", e.target.value)} /></label>
            <label>Tipo o etapa<input value={common.feed_type ?? ""} placeholder="Ej. engorde 2,0 mm" onChange={(e) => setC("feed_type", e.target.value)} /></label>
            <label>Forma de alimentar
              <select value={common.method ?? ""} onChange={(e) => setC("method", e.target.value)}>
                {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label>Precio por kg (USD)<input inputMode="decimal" value={common.price_kg ?? ""} placeholder="Opcional" onChange={(e) => setC("price_kg", e.target.value)} /></label>
            <label>Egreso de bodega<input value={common.warehouse_doc ?? ""} placeholder="Opcional" onChange={(e) => setC("warehouse_doc", e.target.value)} /></label>
          </>
        )}
        {accion === "muestreos" && (
          <>
            <label>¿Qué vas a registrar?
              <select value={common.registra ?? "grameo"} onChange={(e) => setChoice("registra", e.target.value)}>
                {SAMPLING_WHAT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            {samplingMode(common).weight && (
              <label>Forma de entrada
                <select value={common.forma_peso ?? "total"} onChange={(e) => setChoice("forma_peso", e.target.value)}>
                  {WEIGHT_INPUT.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            )}
            {samplingMode(common).pop && (
              <label>Área de la atarraya (m²)<input inputMode="decimal" value={common.cast_area_m2 ?? ""} placeholder="Ej. 7" onChange={(e) => setC("cast_area_m2", e.target.value)} /></label>
            )}
          </>
        )}
      </div>
      <div className="panel-head">
        <h2>{cfg.title}</h2><span className="count">{cycles.length}</span>
        <span className="panel-meta hide-sm">Se guarda en el ciclo abierto de cada piscina. Las filas vacías no se guardan.</span>
        {accion === "alimento" && <button type="button" className="secondary small" onClick={copyYesterday}>Copiar de ayer</button>}
      </div>
      <div className="bulk-scroll">
        <table className="data bulk-table">
          <thead>
            <tr>
              <th>Piscina</th>
              {cfg.info.map((i) => <th key={i.label} className="num">{i.label}</th>)}
              {inputs.map((i) => <th key={i.name} className="num">{i.label}</th>)}
              {calc.map((i) => <th key={i.label} className="num">{i.label}</th>)}
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ c, values, check, bad }) => {
              const [cls, label] = STATUS[check.status];
              const kgHint = accion === "alimento" && !values.kg && values.bags && check.result?.row?.kg ? fmtN(Number(check.result.row.kg), 1) : undefined;
              return (
                <tr key={c.id} className={check.status === "error" ? "is-bad" : check.status === "aviso" ? "is-warn" : ""}>
                  <th scope="row">{c.pond}{farmLabel?.(c.farm_id) && <span className="cell-sub">{farmLabel(c.farm_id)}</span>}{day && cfg.hasRecordOn(c, day) && <span className="row-note">ya tiene ese día</span>}</th>
                  {cfg.info.map((i) => <td key={i.label} className="num" data-l={i.label}>{i.v(c, today)}</td>)}
                  {inputs.map((i) => (
                    <td key={i.name} className={`num${bad?.has(i.name) ? " cell-bad" : ""}`} data-l={i.label}>
                      <input
                        aria-label={`${i.label} en ${c.pond}`}
                        inputMode={i.mode}
                        value={values[i.name] ?? ""}
                        placeholder={i.name === "kg" ? kgHint : undefined}
                        aria-invalid={bad?.has(i.name) || undefined}
                        onChange={(e) => setCell(c.id, i.name, e.target.value)}
                      />
                    </td>
                  ))}
                  {calc.map((i) => <td key={i.label} className="num calc" data-l={i.label}>{i.v(values, common, c)}</td>)}
                  <td data-l="Estado"><span className={`status ${cls}`}>{label}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {problems.length > 0 && (
        <ul className="bulk-msgs" aria-live="polite">
          {problems.map((r) => (
            <li key={r.c.id} className={r.check.status === "error" ? "error" : "warn"}>
              <b>{r.c.pond}:</b> {r.check.error ?? r.check.warnings.join(" ")}{r.check.status === "aviso" ? " Se guarda si confirmas." : ""}
            </li>
          ))}
        </ul>
      )}
      <div className="bulk-foot">
        <span>{cfg.total(rows, cycles.length)}</span>
        <button type="button" onClick={saveAll} disabled={ready.length === 0}>
          {ready.length === 1 ? "Guardar 1 registro" : `Guardar ${ready.length} registros`}
        </button>
      </div>
    </section>
  );
}
