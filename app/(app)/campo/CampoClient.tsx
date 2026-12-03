"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { buildRow, CYCLES_KEY, KIND_LABEL, load, QUEUE_KEY, save, syncQueue, type Kind, type Pending } from "@/lib/offline-queue";
import { isMissingColumn, withoutDetail, type RecordContext } from "@/lib/registro";
import { confirmRecord, formValues, RecordFields } from "@/components/RecordFields";
import type { WaterRanges } from "@/lib/kpis";

export type OpenCycle = {
  id: string;
  pond: string;
  stocking_date: string;
  // Para validar (pueden faltar en una lista guardada por una versión anterior).
  larvae_stocked?: number;
  hectares?: number;
  last_weight_g?: number | null;
  last_sampling_date?: string | null;
};
const ctxOf = (c: OpenCycle | undefined, ranges?: WaterRanges): RecordContext =>
  c ? { stockingDate: c.stocking_date, larvaeStocked: c.larvae_stocked, hectares: c.hectares, lastWeightG: c.last_weight_g, lastSamplingDate: c.last_sampling_date, ranges } : { ranges };
type Cached = { companyId: string; cycles: OpenCycle[]; at: string };
/** Última piscina y tipo de registro usados en este teléfono, para no elegirlos cada vez. */
const LAST_KEY = "zora.campo.ultimo.v1";
type Last = { companyId: string; cycleId: string; kind: Kind };

const localDate = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const uuid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (Math.random() * 16) >> (+c / 4)).toString(16));

export default function CampoClient({ companyId, cycles: serverCycles, ranges }: { companyId: string; cycles: OpenCycle[]; ranges?: WaterRanges }) {
  const [online, setOnline] = useState(true);
  const [cycles, setCycles] = useState<OpenCycle[]>(serverCycles);
  const [listDate, setListDate] = useState<string | null>(null);
  const [cycleId, setCycleId] = useState("");
  const [kind, setKind] = useState<Kind>("feedings");
  const [queue, setQueue] = useState<Pending[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const syncing = useRef(false);

  // La lista de piscinas que llegó del servidor se guarda para usarla sin señal.
  useEffect(() => {
    setOnline(navigator.onLine);
    setQueue(load<Pending[]>(QUEUE_KEY, []));
    const cached = load<Cached | null>(CYCLES_KEY, null);
    if (navigator.onLine || !cached || cached.companyId !== companyId) {
      save(CYCLES_KEY, { companyId, cycles: serverCycles, at: new Date().toISOString() });
    } else {
      setCycles(cached.cycles);
      setListDate(cached.at);
    }
    // Pide al service worker que deje esta pantalla lista para abrirla sin señal.
    navigator.serviceWorker?.controller?.postMessage("guardar-campo");
    const last = load<Last | null>(LAST_KEY, null);
    const list = navigator.onLine || !cached || cached.companyId !== companyId ? serverCycles : cached.cycles;
    // Desde el Inicio se puede llegar con ?ciclo=<id> para registrar en esa piscina.
    // Se lee en el navegador para que la copia guardada sin señal no dependa del enlace.
    const wanted = new URLSearchParams(window.location.search).get("ciclo");
    if (wanted && list.some((c) => c.id === wanted)) setCycleId(wanted);
    else if (last && last.companyId === companyId) {
      if (list.some((c) => c.id === last.cycleId)) setCycleId(last.cycleId);
      setKind(last.kind);
    } else if (list.length === 1) setCycleId(list[0].id);
  }, [companyId, serverCycles]);

  // Recordar la elección para el próximo registro.
  useEffect(() => {
    if (cycleId) save(LAST_KEY, { companyId, cycleId, kind } satisfies Last);
  }, [companyId, cycleId, kind]);

  const sync = useCallback(async () => {
    if (syncing.current) return;
    const items = load<Pending[]>(QUEUE_KEY, []);
    if (items.length === 0) return;
    syncing.current = true;
    setBusy(true);
    const supabase = supabaseBrowser();
    const result = await syncQueue(items, async (k, row) => {
      let { error } = await supabase.from(k).insert(row);
      // Sin la migración 0010, el muestreo se guarda sin el detalle de la muestra.
      if (error && k === "samplings" && isMissingColumn(error)) ({ error } = await supabase.from(k).insert(withoutDetail(row)));
      return { error };
    });
    // Se relee por si se guardó otro registro mientras se enviaba.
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

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cycle = cycles.find((c) => c.id === cycleId);
    if (!cycle) return setMsg({ text: "Elige la piscina", error: true });
    const fields = formValues(e.currentTarget);
    const ctx = ctxOf(cycle, ranges);
    const check = confirmRecord(kind, fields, ctx);
    if (!check.ok) return check.error ? setMsg({ text: check.error, error: true }) : undefined;
    const { row, error } = buildRow(kind, fields, { ...ctx, today: localDate() });
    if (!row) return setMsg({ text: error!, error: true });
    const item: Pending = { id: uuid(), kind, company_id: companyId, cycle_id: cycle.id, pond: cycle.pond, row, saved_at: new Date().toISOString() };
    const next = [...load<Pending[]>(QUEUE_KEY, []), item];
    if (!save(QUEUE_KEY, next)) return setMsg({ text: "No se pudo guardar en el teléfono (memoria llena o modo privado).", error: true });
    setQueue(next);
    setFormKey((k) => k + 1);
    setMsg({ text: `Registro de ${KIND_LABEL[kind].toLowerCase()} de ${cycle.pond} guardado en el teléfono.` });
    if (navigator.onLine) sync();
  }

  function remove(id: string) {
    if (!window.confirm("¿Borrar este registro del teléfono? No se enviará.")) return;
    const next = load<Pending[]>(QUEUE_KEY, []).filter((p) => p.id !== id);
    save(QUEUE_KEY, next);
    setQueue(next);
  }

  return (
    <>
      <h1>Registro de campo</h1>
      <p className={online ? "muted" : "alert"}>
        {online ? "Con señal: lo que guardes se envía de inmediato." : "Sin señal: lo que guardes queda en el teléfono y se envía solo al volver la conexión."}
      </p>
      {listDate && <p className="muted">Lista de piscinas guardada el {fmtDateTime(listDate)}</p>}
      {msg && <p className={msg.error ? "error" : "ok"} role="status">{msg.text}</p>}

      <div className="card">
        {cycles.length === 0 ? (
          <p>No hay piscinas con ciclo abierto. Inicia un ciclo en Piscinas (con señal).</p>
        ) : (
          <form key={formKey} onSubmit={onSubmit} className="campo" noValidate>
            <label>Piscina
              <select value={cycleId} onChange={(e) => setCycleId(e.target.value)} required>
                <option value="">Elegir…</option>
                {cycles.map((c) => <option key={c.id} value={c.id}>{c.pond} (sembrada el {fmtDate(c.stocking_date)})</option>)}
              </select>
            </label>
            <div className="tabs" role="tablist">
              {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? "" : "secondary"} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>
              ))}
            </div>
            <RecordFields key={kind} kind={kind} ctx={ctxOf(cycles.find((c) => c.id === cycleId), ranges)} />
            <div className="save-bar"><button>Guardar{cycleId ? ` en ${cycles.find((c) => c.id === cycleId)?.pond ?? ""}` : ""}</button></div>
          </form>
        )}
      </div>

      <h2>Pendientes de enviar ({queue.length})</h2>
      <div className="card">
        {queue.length === 0 ? (
          <p className="muted">Todo está enviado.</p>
        ) : (
          <>
            <ul className="pending">
              {queue.map((p) => (
                <li key={p.id}>
                  <span><b>{p.pond}</b> · {KIND_LABEL[p.kind]} · {fmtDateTime(p.saved_at)}</span>
                  {p.error && <span className="error">Rechazado: {p.error}</span>}
                  <button type="button" className="secondary" onClick={() => remove(p.id)}>Borrar</button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={sync} disabled={busy || !online}>{busy ? "Enviando…" : "Enviar ahora"}</button>
          </>
        )}
      </div>
    </>
  );
}
