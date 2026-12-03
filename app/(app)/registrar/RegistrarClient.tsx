"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { buildRow, KIND_LABEL, load, QUEUE_KEY, save, syncQueue, type Pending } from "@/lib/offline-queue";
import { FIELDS, isMissingColumn, withoutDetail, type RecordContext } from "@/lib/registro";
import {
  ACCIONES, accionHref, addDays, bulkTotals, checkFeedLine, feedRef, parseAccion, stageOf, STAGE_LABEL,
  type Accion, type BulkCheck, type FeedCommon, type Stage,
} from "@/lib/acciones";
import type { ActionCycle, FarmOption } from "@/lib/acciones-data";
import { confirmRecord, formValues, RecordFields } from "@/components/RecordFields";
import type { WaterRanges } from "@/lib/kpis";

/** Lista de piscinas guardada en el teléfono para registrar sin señal. */
const CACHE_KEY = "zora.registrar.v1";
/** Camaronera, piscina y modo usados la última vez en este teléfono. */
const PREF_KEY = "zora.registrar.pref.v1";
type Cached = { companyId: string; cycles: ActionCycle[]; farms: FarmOption[]; at: string };
type Pref = { companyId: string; farmId: string; cycleId: string; bulk: boolean };
type Mode = "una" | "varias";

const toLocal = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
const localDate = () => toLocal(new Date()).slice(0, 10);
const fmtN = (n: number, d = 0) => n.toLocaleString("es-EC", { maximumFractionDigits: d });
const uuid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (Math.random() * 16) >> (+c / 4)).toString(16));
const daysSince = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

const ctxOf = (c: ActionCycle | undefined, ranges?: WaterRanges): RecordContext =>
  c ? { stockingDate: c.stocking_date, larvaeStocked: c.larvae_stocked, hectares: c.hectares, lastWeightG: c.last_weight_g, lastSamplingDate: c.last_sampling_date, ranges } : { ranges };
const METHODS = FIELDS.feedings.find((f) => f.name === "method")!.options!;

export default function RegistrarClient({ companyId, cycles: serverCycles, farms: serverFarms, ranges }: {
  companyId: string; cycles: ActionCycle[]; farms: FarmOption[]; ranges?: WaterRanges;
}) {
  const params = useSearchParams();
  const [accion, setAccion] = useState<Accion>(() => parseAccion(params.get("accion")));
  const [mode, setMode] = useState<Mode>("varias");
  const [online, setOnline] = useState(true);
  const [cycles, setCycles] = useState(serverCycles);
  const [farms, setFarms] = useState(serverFarms);
  const [listDate, setListDate] = useState<string | null>(null);
  const [farmId, setFarmId] = useState("");
  const [stage, setStage] = useState<"" | Stage>("");
  const [cycleId, setCycleId] = useState("");
  const [queue, setQueue] = useState<Pending[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [day, setDay] = useState("");
  const syncing = useRef(false);
  const ready = useRef(false);

  // La acción y la piscina se leen de la dirección en el navegador: así la copia guardada sin señal
  // sirve para cualquier acción.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setAccion(parseAccion(q.get("accion")));
    setMsg(null);
  }, [params]);

  useEffect(() => {
    setDay(localDate());
    setOnline(navigator.onLine);
    setQueue(load<Pending[]>(QUEUE_KEY, []));
    const cached = load<Cached | null>(CACHE_KEY, null);
    const useServer = navigator.onLine || !cached || cached.companyId !== companyId;
    if (useServer) save(CACHE_KEY, { companyId, cycles: serverCycles, farms: serverFarms, at: new Date().toISOString() } satisfies Cached);
    else { setCycles(cached.cycles); setFarms(cached.farms ?? []); setListDate(cached.at); }
    navigator.serviceWorker?.controller?.postMessage("guardar-campo");
    const list = useServer ? serverCycles : cached!.cycles;
    const pref = load<Pref | null>(PREF_KEY, null);
    const wanted = new URLSearchParams(window.location.search).get("ciclo");
    const target = list.find((c) => c.id === wanted);
    if (target) {
      setCycleId(target.id);
      setMode("una");
      setFarmId(target.farm_id ?? "");
    } else if (pref && pref.companyId === companyId) {
      if (list.some((c) => c.id === pref.cycleId)) setCycleId(pref.cycleId);
      if (pref.farmId && list.some((c) => c.farm_id === pref.farmId)) setFarmId(pref.farmId);
      setMode(pref.bulk ? "varias" : "una");
    } else if (list.length === 1) { setCycleId(list[0].id); setMode("una"); }
    ready.current = true;
  }, [companyId, serverCycles, serverFarms]);

  useEffect(() => {
    if (ready.current) save(PREF_KEY, { companyId, farmId, cycleId, bulk: mode === "varias" } satisfies Pref);
  }, [companyId, farmId, cycleId, mode]);

  const sync = useCallback(async () => {
    if (syncing.current) return;
    const items = load<Pending[]>(QUEUE_KEY, []);
    if (items.length === 0) return;
    syncing.current = true;
    setBusy(true);
    const supabase = supabaseBrowser();
    const result = await syncQueue(items, async (k, row) => {
      let { error } = await supabase.from(k).insert(row);
      // Sin las migraciones 0010/0011, el registro se guarda sin las columnas nuevas.
      if (error && isMissingColumn(error)) ({ error } = await supabase.from(k).insert(withoutDetail(row, k)));
      return { error };
    });
    const latest = load<Pending[]>(QUEUE_KEY, []);
    const done = new Set(items.map((p) => p.id));
    const remaining = [...result.remaining, ...latest.filter((p) => !done.has(p.id))];
    save(QUEUE_KEY, remaining);
    setQueue(remaining);
    syncing.current = false;
    setBusy(false);
    if (result.sent > 0) setMsg({ text: `Se enviaron ${result.sent} registro(s).` });
    else if (result.offline) setMsg({ text: "Sin conexión. Se enviarán cuando vuelva la señal." });
    if (result.remaining.some((p) => p.error)) setMsg({ text: "Algunos registros fueron rechazados. Revísalos abajo.", error: true });
  }, []);

  useEffect(() => {
    const up = () => { setOnline(true); sync(); };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    if (navigator.onLine) sync();
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, [sync]);

  const meta = ACCIONES[accion];
  const kind = meta.kind;
  const bulk = meta.bulk && mode === "varias";
  const today = day || localDate();
  const stageFor = (c: ActionCycle) => stageOf(c.stocking_date, today, c.has_harvest);
  const visible = cycles.filter((c) => (!farmId || c.farm_id === farmId) && (!stage || stageFor(c) === stage));
  const farmLabel = (id: string | null) => farms.find((f) => f.id === id)?.label;
  const selected = visible.find((c) => c.id === cycleId);
  const queuedToday = new Set(queue.filter((p) => p.kind === "feedings" && p.row.date === today).map((p) => p.cycle_id));
  const fedToday = (c: ActionCycle) => c.feeds.some((f) => f.date === today) || queuedToday.has(c.id);

  function enqueue(items: Pending[]) {
    const next = [...load<Pending[]>(QUEUE_KEY, []), ...items];
    if (!save(QUEUE_KEY, next)) { setMsg({ text: "No se pudo guardar en el teléfono (memoria llena o modo privado).", error: true }); return false; }
    setQueue(next);
    if (navigator.onLine) sync();
    return true;
  }

  function onSubmitOne(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return setMsg({ text: "Elige la piscina", error: true });
    const fields = formValues(e.currentTarget);
    const ctx = ctxOf(selected, ranges);
    const check = confirmRecord(kind, fields, ctx);
    if (!check.ok) return check.error ? setMsg({ text: check.error, error: true }) : undefined;
    const { row, error } = buildRow(kind, fields, { ...ctx, today: localDate() });
    if (!row) return setMsg({ text: error!, error: true });
    if (!enqueue([{ id: uuid(), kind, company_id: companyId, cycle_id: selected.id, pond: selected.pond, row, saved_at: new Date().toISOString() }])) return;
    setFormKey((k) => k + 1);
    setMsg({ text: `${KIND_LABEL[kind]} de ${selected.pond} guardado${online ? "" : " en el teléfono"}.` });
  }

  const actionNav = (
    <nav className="page-tabs action-tabs" aria-label="Qué registrar">
      {(Object.keys(ACCIONES) as Accion[]).map((a) => (
        <Link key={a} href={accionHref(a)} prefetch={false} aria-current={a === accion ? "page" : undefined}>{ACCIONES[a].label}</Link>
      ))}
    </nav>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{meta.label}</h1>
          <p className="page-sub">
            {accion === "alimento" && cycles.length > 0 && <>Hoy: {cycles.filter(fedToday).length} de {cycles.length} piscinas con alimento · </>}
            {online ? "Con señal: se envía al guardar." : "Sin señal: queda en el teléfono y se envía al volver la conexión."}
          </p>
        </div>
        {meta.bulk && (
          <div className="seg-switch" role="group" aria-label="Cuántas piscinas">
            <button type="button" aria-pressed={mode === "una"} onClick={() => setMode("una")}>Una piscina</button>
            <button type="button" aria-pressed={mode === "varias"} onClick={() => setMode("varias")}>Varias piscinas</button>
          </div>
        )}
      </div>
      {actionNav}
      {listDate && <p className="page-sub">Lista de piscinas guardada el {fmtDateTime(listDate)}</p>}
      {msg && <p className={`flash ${msg.error ? "flash-error" : "flash-ok"}`} role="status">{msg.text}</p>}

      {cycles.length === 0 ? (
        <div className="panel empty"><h2>No hay piscinas en cultivo</h2><p>Registra una siembra en <Link href="/piscinas">Piscinas</Link> (con señal) para empezar a registrar.</p></div>
      ) : (
        <>
          <div className="filter-bar">
            {farms.length > 1 && (
              <label>Camaronera
                <select value={farmId} onChange={(e) => setFarmId(e.target.value)}>
                  <option value="">Todas</option>
                  {farms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </label>
            )}
            <label>Etapa de la corrida
              <select value={stage} onChange={(e) => setStage(e.target.value as "" | Stage)}>
                <option value="">Todas</option>
                {(Object.keys(STAGE_LABEL) as Stage[]).map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
              </select>
            </label>
            {!bulk && (
              <label className="filter-wide">Piscina
                <select value={selected ? cycleId : ""} onChange={(e) => setCycleId(e.target.value)}>
                  <option value="">Elegir…</option>
                  {visible.map((c) => <option key={c.id} value={c.id}>{c.pond}{farms.length > 1 && !farmId ? ` · ${farmLabel(c.farm_id) ?? ""}` : ""}</option>)}
                </select>
              </label>
            )}
          </div>

          {bulk ? (
            <FeedBulk cycles={visible} today={today} stageFor={stageFor} ranges={ranges} companyId={companyId} enqueue={enqueue} setMsg={setMsg} online={online} fedToday={fedToday} />
          ) : (
            <section className="panel">
              {selected ? (
                <>
                  <div className="record-ctx">
                    {farmLabel(selected.farm_id) && <span>Camaronera <b>{farmLabel(selected.farm_id)}</b></span>}
                    <span>Piscina <b>{selected.pond}</b></span>
                    <span>Sembrada <b>{fmtDate(selected.stocking_date)}</b> · {Math.max(0, daysSince(selected.stocking_date, today))} días</span>
                    <span className="stage-chip">Etapa {STAGE_LABEL[stageFor(selected)]}</span>
                  </div>
                  {kind === "feedings" && <FeedRefLine cycle={selected} today={today} />}
                  <form key={`${formKey}-${kind}-${selected.id}`} onSubmit={onSubmitOne} className="inline record-form panel-body" noValidate>
                    <RecordFields kind={kind} ctx={ctxOf(selected, ranges)} />
                    <button>Guardar en {selected.pond}</button>
                  </form>
                </>
              ) : (
                <p className="panel-body muted">{visible.length ? "Elige la piscina para registrar." : "Ninguna piscina cumple los filtros."}</p>
              )}
            </section>
          )}
        </>
      )}

      <section className="panel">
        <div className="panel-head"><h2>Pendientes de enviar</h2><span className="count">{queue.length}</span></div>
        {queue.length === 0 ? (
          <p className="panel-body muted">Todo está enviado.</p>
        ) : (
          <div className="panel-body">
            <ul className="pending">
              {queue.map((p) => (
                <li key={p.id}>
                  <span><b>{p.pond}</b> · {KIND_LABEL[p.kind]} · {fmtDateTime(p.saved_at)}</span>
                  {p.error && <span className="error">Rechazado: {p.error}</span>}
                  <button type="button" className="secondary small" onClick={() => {
                    if (!window.confirm("¿Borrar este registro del teléfono? No se enviará.")) return;
                    const next = load<Pending[]>(QUEUE_KEY, []).filter((x) => x.id !== p.id);
                    save(QUEUE_KEY, next);
                    setQueue(next);
                  }}>Borrar</button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={sync} disabled={busy || !online}>{busy ? "Enviando…" : "Enviar ahora"}</button>
          </div>
        )}
      </section>
    </>
  );
}

function FeedRefLine({ cycle, today }: { cycle: ActionCycle; today: string }) {
  const ref = feedRef(cycle.feeds, today);
  if (!ref.yesterday && ref.avg7 == null) return null;
  return (
    <p className="panel-note">
      {ref.yesterday ? <>Ayer: <b>{fmtN(ref.yesterday.kg)} kg</b></> : "Ayer: sin registro"}
      {ref.avg7 != null && <> · promedio de 7 días: <b>{fmtN(ref.avg7)} kg</b></>}
    </p>
  );
}

type Line = Record<string, string>;
const STATUS: Record<BulkCheck["status"], [string, string]> = {
  vacio: ["neutral", "Sin dato"], listo: ["verde", "Listo"], aviso: ["amarillo", "Confirmar"], error: ["rojo", "Corregir"],
};

/** Alimento del día de varias piscinas: una fila por piscina, lo común arriba, un registro por fila. */
function FeedBulk({ cycles, today, stageFor, ranges, companyId, enqueue, setMsg, online, fedToday }: {
  cycles: ActionCycle[]; today: string; stageFor: (c: ActionCycle) => Stage; ranges?: WaterRanges; companyId: string;
  enqueue: (items: Pending[]) => boolean; setMsg: (m: { text: string; error?: boolean } | null) => void; online: boolean;
  fedToday: (c: ActionCycle) => boolean;
}) {
  const [common, setCommon] = useState<FeedCommon>({ date: today });
  const [lines, setLines] = useState<Record<string, Line>>({});
  useEffect(() => setCommon((c) => (c.date ? c : { ...c, date: today })), [today]);

  const rows = useMemo(() => cycles.map((c) => {
    const ref = feedRef(c.feeds, common.date || today);
    const values = lines[c.id] ?? {};
    const check = checkFeedLine(values, common, { ...ctxOf(c, ranges), today }, ref.avg7);
    return { c, ref, values, check };
  }), [cycles, lines, common, today, ranges]);
  const totals = bulkTotals(rows);
  const problems = rows.filter((r) => r.check.status === "error" || r.check.status === "aviso");

  const setCell = (id: string, name: string, v: string) => setLines((l) => ({ ...l, [id]: { ...l[id], [name]: v } }));
  const setC = (name: keyof FeedCommon, v: string) => setCommon((c) => ({ ...c, [name]: v }));

  function copyYesterday() {
    const day = common.date || today;
    const next: Record<string, Line> = { ...lines };
    let n = 0;
    for (const { c } of rows) {
      const y = feedRef(c.feeds, day).yesterday;
      if (!y || next[c.id]?.bags || next[c.id]?.kg) continue;
      next[c.id] = { ...next[c.id], ...(y.bags ? { bags: String(y.bags) } : { kg: String(y.kg) }), ...(y.rations ? { rations: String(y.rations) } : {}) };
      n++;
    }
    setLines(next);
    setMsg({ text: n ? `Se copió el alimento de ayer en ${n} piscina(s). Corrige lo que cambió.` : "No hay alimento de ayer para copiar en las filas vacías." });
  }

  function saveAll() {
    if (!common.date) return setMsg({ text: "Falta la fecha", error: true });
    const errors = rows.filter((r) => r.check.status === "error");
    if (errors.length) return setMsg({ text: `Corrige ${errors.length === 1 ? "la fila marcada" : `las ${errors.length} filas marcadas`} (${errors.map((r) => r.c.pond).join(", ")}).`, error: true });
    const ok = rows.filter((r) => r.check.status === "listo" || r.check.status === "aviso");
    if (!ok.length) return setMsg({ text: "Escribe los sacos o los kg de al menos una piscina.", error: true });
    const warn = ok.filter((r) => r.check.status === "aviso");
    if (warn.length && !window.confirm(`Revisa antes de guardar:\n\n${warn.map((r) => `• ${r.c.pond}: ${r.check.warnings.join(" ")}`).join("\n")}\n\n¿Guardar de todas formas?`)) return;
    const already = ok.filter((r) => r.c.feeds.some((f) => f.date === common.date));
    if (already.length && !window.confirm(`${already.map((r) => r.c.pond).join(", ")} ya ${already.length === 1 ? "tiene" : "tienen"} alimento registrado ese día. Se agregará otro registro. ¿Seguir?`)) return;
    const at = new Date().toISOString();
    const items: Pending[] = ok.map((r) => ({ id: uuid(), kind: "feedings", company_id: companyId, cycle_id: r.c.id, pond: r.c.pond, row: r.check.result!.row!, saved_at: at }));
    if (!enqueue(items)) return;
    setLines({});
    setMsg({ text: `Se guardaron ${items.length} registros de alimento${online ? "" : " en el teléfono"}.` });
  }

  if (!cycles.length) return <div className="panel empty"><p>Ninguna piscina cumple los filtros.</p></div>;

  return (
    <section className="panel">
      <div className="bulk-common">
        <label>Fecha<input type="date" value={common.date} max={addDays(today, 1)} onChange={(e) => setC("date", e.target.value)} /></label>
        <label>Marca<input value={common.brand ?? ""} placeholder="Ej. Nicovita" onChange={(e) => setC("brand", e.target.value)} /></label>
        <label>Tipo o etapa<input value={common.feed_type ?? ""} placeholder="Ej. engorde 2,0 mm" onChange={(e) => setC("feed_type", e.target.value)} /></label>
        <label>Forma de alimentar
          <select value={common.method ?? ""} onChange={(e) => setC("method", e.target.value)}>
            {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label>Precio por kg (USD)<input inputMode="decimal" value={common.price_kg ?? ""} placeholder="Opcional" onChange={(e) => setC("price_kg", e.target.value)} /></label>
        <label>Egreso de bodega<input value={common.warehouse_doc ?? ""} placeholder="Opcional" onChange={(e) => setC("warehouse_doc", e.target.value)} /></label>
      </div>
      <div className="panel-head">
        <h2>Alimento por piscina</h2><span className="count">{cycles.length}</span>
        <span className="panel-meta">La corrida y la etapa son las de cada piscina. Las filas vacías no se guardan.</span>
        <button type="button" className="secondary small" onClick={copyYesterday}>Copiar de ayer</button>
      </div>
      <div className="bulk-scroll">
        <table className="data bulk-table">
          <thead>
            <tr><th>Piscina</th><th>Etapa</th><th className="num">Días</th><th className="num">Peso</th><th className="num">Ayer</th><th className="num">Sacos de 25 kg</th><th className="num">kg</th><th className="num">Raciones</th><th>Estado</th></tr>
          </thead>
          <tbody>
            {rows.map(({ c, ref, values, check }) => {
              const bad = check.status === "error" ? "is-bad" : check.status === "aviso" ? "is-warn" : "";
              const kgHint = !values.kg && values.bags && check.result?.row?.kg ? fmtN(Number(check.result.row.kg), 1) : "";
              const [cls, label] = STATUS[check.status];
              return (
                <tr key={c.id} className={bad}>
                  <th scope="row">{c.pond}{fedToday(c) && <span className="row-note">ya tiene hoy</span>}</th>
                  <td data-l="Etapa"><span className="stage-chip">{STAGE_LABEL[stageFor(c)]}</span></td>
                  <td className="num" data-l="Días">{Math.max(0, daysSince(c.stocking_date, today))}</td>
                  <td className="num" data-l="Peso">{c.last_weight_g != null ? `${fmtN(c.last_weight_g, 1)} g` : "—"}</td>
                  <td className="num" data-l="Ayer">{ref.yesterday ? `${fmtN(ref.yesterday.kg)} kg` : "—"}</td>
                  <td className="num" data-l="Sacos"><input aria-label={`Sacos en ${c.pond}`} inputMode="decimal" value={values.bags ?? ""} onChange={(e) => setCell(c.id, "bags", e.target.value)} /></td>
                  <td className="num" data-l="kg"><input aria-label={`Kg en ${c.pond}`} inputMode="decimal" value={values.kg ?? ""} placeholder={kgHint} onChange={(e) => setCell(c.id, "kg", e.target.value)} /></td>
                  <td className="num" data-l="Raciones"><input aria-label={`Raciones en ${c.pond}`} inputMode="numeric" value={values.rations ?? ""} onChange={(e) => setCell(c.id, "rations", e.target.value)} /></td>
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
        <span>Total: <b>{fmtN(totals.bags, 1)} sacos</b> · <b>{fmtN(totals.kg, 1)} kg</b>{totals.cost > 0 && <> · <b>USD {fmtN(totals.cost, 2)}</b></>} · {totals.count} de {cycles.length} piscinas</span>
        <button type="button" onClick={saveAll} disabled={totals.count === 0}>
          {totals.count === 1 ? "Guardar 1 registro" : `Guardar ${totals.count} registros`}
        </button>
      </div>
    </section>
  );
}
