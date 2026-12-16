"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { buildRow, isConnectionScopedKind, KIND_LABEL, load, QUEUE_KEY, save, syncQueue, type Pending } from "@/lib/offline-queue";
import { isMissingColumn, withoutDetail } from "@/lib/registro";
import { ACCIONES, accionHref, FEED_HREF, feedRef, harvestSummary, parseAccion, type Accion } from "@/lib/acciones";
import { HarvestForm } from "./HarvestForm";
import { BulkEntry, ctxOf } from "./BulkEntry";
import type { ActionCycle, FarmOption } from "@/lib/acciones-data";
import { confirmRecord, formValues, RecordFields } from "@/components/RecordFields";
import type { WaterRanges } from "@/lib/kpis";
import { Ruta } from "@/components/Ruta";
import { sendHarvestsToErpAction } from "../actions";
import { corridaLabel, etapaActual } from "@/lib/estructura";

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
/** Qué se anota en cada acción, en palabras simples. */
const QUE_SE_ANOTA: Record<Accion, string> = {
  alimento: "Sacos o kilos de balanceado que se dieron hoy en cada piscina.",
  agua: "Oxígeno, pH y temperatura medidos en la piscina.",
  muestreos: "Grameo (peso del camarón) cada semana y población con atarraya cada 2 a 4 semanas. Elige arriba qué vas a registrar: uno de los dos o ambos.",
  cosechas: "Libras que salen de la piscina, por raleo o cosecha final.",
};
const daysSince = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);


export default function RegistrarClient({ companyId, companyName, connectionId, connectionCode, cycles: serverCycles, farms: serverFarms, ranges, isAdmin }: {
  companyId: string; companyName?: string; connectionId?: string | null; connectionCode?: string | null; cycles: ActionCycle[]; farms: FarmOption[]; ranges?: WaterRanges; isAdmin: boolean;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const [accion, setAccion] = useState<Accion>(() => parseAccion(params.get("accion")));
  const [mode, setMode] = useState<Mode>("varias");
  const [online, setOnline] = useState(true);
  const [cycles, setCycles] = useState(serverCycles);
  const [farms, setFarms] = useState(serverFarms);
  const [listDate, setListDate] = useState<string | null>(null);
  const [farmId, setFarmId] = useState("");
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
    if (useServer) {
      save(CACHE_KEY, { companyId, cycles: serverCycles, farms: serverFarms, at: new Date().toISOString() } satisfies Cached);
      // Al refrescar (por ejemplo, tras subir una cosecha) la lista se pone al día.
      setCycles(serverCycles); setFarms(serverFarms); setListDate(null);
    }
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
    let supabase: ReturnType<(typeof import("@/lib/supabase/browser"))["supabaseBrowser"]>;
    try {
      const { supabaseBrowser } = await import("@/lib/supabase/browser");
      supabase = supabaseBrowser();
    } catch {
      syncing.current = false;
      setBusy(false);
      setMsg({ text: "Sin conexión. Se enviarán cuando vuelva la señal." });
      return;
    }
    const result = await syncQueue(items, async (k, row) => {
      let { error } = await supabase.from(k).insert(row);
      // Sin las migraciones 0010/0011, el registro se guarda sin las columnas nuevas.
      if (error && isMissingColumn(error)) ({ error } = await supabase.from(k).insert(withoutDetail(row, k)));
      return { error };
    }, connectionId);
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
    // Cosechas subidas: entran al ERP como ingreso de producción y aquí se dice si llegaron (antes no se enviaban).
    const left = new Set(result.remaining.map((p) => p.id));
    const harvests = items.filter((p) => p.kind === "harvests" && !left.has(p.id)).map((p) => p.id);
    if (harvests.length > 0) {
      const erp = await sendHarvestsToErpAction(harvests).catch(() => [{ ok: false, message: "La cosecha se guardó, pero no se pudo consultar el envío al ERP: revisa Bodega › En el ERP" }]);
      if (erp.length > 0) setMsg({ text: erp.map((r) => r.message).join(" · "), error: erp.some((r) => !r.ok) });
      // Trae la cosecha guardada (número, cosecha final) para que la pantalla no ofrezca otra.
      router.refresh();
    }
  }, [router, connectionId]);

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
  const visible = cycles.filter((c) => !farmId || c.farm_id === farmId);
  const farmLabel = (id: string | null) => farms.find((f) => f.id === id)?.label;
  /** «P01 · Camaronera»: P01 se repite entre camaroneras. */
  const pondText = (c: { pond: string; farm_id: string | null }) => (farmLabel(c.farm_id) ? `${c.pond} · ${farmLabel(c.farm_id)}` : c.pond);
  const selected = visible.find((c) => c.id === cycleId);
  const queuedToday = new Set(queue.filter((p) => p.kind === "feedings" && p.row.date === today).map((p) => p.cycle_id));
  const fedToday = (c: ActionCycle) => c.feeds.some((f) => f.date === today) || queuedToday.has(c.id);

  function enqueue(items: Pending[]) {
    const tagged = items.map((item) =>
      isConnectionScopedKind(item.kind) && connectionId
        ? { ...item, connection_id: item.connection_id ?? connectionId, connection_code: item.connection_code ?? connectionCode ?? null }
        : item,
    );
    const next = [...load<Pending[]>(QUEUE_KEY, []), ...tagged];
    if (!save(QUEUE_KEY, next)) { setMsg({ text: "No se pudo guardar en el teléfono (memoria llena o modo privado).", error: true }); return false; }
    setQueue(next);
    if (navigator.onLine) sync();
    return true;
  }

  function onSubmitOne(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return setMsg({ text: "Elige la piscina", error: true });
    const fields = formValues(e.currentTarget);
    if (kind === "harvests" && harvestSummary(selected.harvests, queue.filter((p) => p.kind === "harvests" && p.cycle_id === selected.id)).final)
      return setMsg({ text: `${selected.pond} ya tiene cosecha final: no se puede registrar otra cosecha.`, error: true });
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
      {(Object.keys(ACCIONES) as Accion[]).filter((a) => a !== "alimento" && (isAdmin || !ACCIONES[a].adminOnly)).map((a) => (
        <Link key={a} href={accionHref(a)} prefetch={false} aria-current={a === accion ? "page" : undefined}>{ACCIONES[a].label}</Link>
      ))}
    </nav>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{meta.label}</h1>
          <p className="page-sub explica hide-sm"><b>{QUE_SE_ANOTA[accion]}</b></p>
          <p className="page-sub">
            {accion === "alimento" && cycles.length > 0 && <>Hoy: {cycles.filter(fedToday).length} de {cycles.length} piscinas con alimento · </>}
            <span className={`status ${online ? (queue.length ? "amarillo" : "verde") : "amarillo"}`}>
              {online ? (queue.length ? `Con señal · ${queue.length} por enviar` : "Con señal") : `Sin señal${queue.length ? ` · ${queue.length} en el teléfono` : ""}`}
            </span>
            <span className="explica"> {online ? "Se envía al guardar." : "Se envía al volver la conexión."}</span>
          </p>
        </div>
        {meta.bulk && accion !== "alimento" && (
          <div className="seg-switch" role="group" aria-label="Cuántas piscinas">
            <button type="button" aria-pressed={mode === "una"} onClick={() => setMode("una")}>Una piscina</button>
            <button type="button" aria-pressed={mode === "varias"} onClick={() => setMode("varias")}>Varias piscinas</button>
          </div>
        )}
      </div>
      {actionNav}
      {listDate && <p className="page-sub">Lista de piscinas guardada el {fmtDateTime(listDate)}</p>}
      {msg && <p className={`flash ${msg.error ? "flash-error" : "flash-ok"}`} role="status">{msg.text}</p>}

      {accion === "alimento" ? (
        <div className="panel empty">
          <h2>El alimento se registra con un descargo de bodega</h2>
          <p>Así sale de la bodega del ERP con su stock, su costo y su diario contable. Elige los productos y las piscinas en el descargo.</p>
          <Link className="btn" href={FEED_HREF}>Nuevo descargo de bodega</Link>
        </div>
      ) : meta.adminOnly && !isAdmin ? (
        <div className="panel empty"><h2>Solo para administradores</h2><p>Las cosechas las registra la administración. Pide a un administrador que la registre.</p></div>
      ) : cycles.length === 0 ? (
        <div className="panel empty"><h2>No hay piscinas en cultivo</h2><p>Registra una siembra en <Link href="/piscinas">Piscinas</Link> (con señal) para empezar a registrar.</p></div>
      ) : (
        <>
          {(farms.length > 1 || !bulk) && <div className="filter-bar">
            {farms.length > 1 && (
              <label>Camaronera
                <select value={farmId} onChange={(e) => setFarmId(e.target.value)}>
                  <option value="">Todas</option>
                  {farms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </label>
            )}
            {!bulk && (
              <label className="filter-wide">Piscina
                <select value={selected ? cycleId : ""} onChange={(e) => setCycleId(e.target.value)}>
                  <option value="">Elegir…</option>
                  {farms.length > 1 && !farmId
                    // Con «Todas», agrupadas por camaronera: P01 se repite entre camaroneras.
                    ? [...new Set(visible.map((c) => c.farm_id ?? ""))].map((fid) => (
                        <optgroup key={fid || "-"} label={farmLabel(fid || null) ?? "Sin camaronera"}>
                          {visible.filter((c) => (c.farm_id ?? "") === fid).map((c) => <option key={c.id} value={c.id}>{pondText(c)}</option>)}
                        </optgroup>
                      ))
                    : visible.map((c) => <option key={c.id} value={c.id}>{pondText(c)}</option>)}
                </select>
              </label>
            )}
          </div>}

          {bulk ? (
            <BulkEntry accion={accion as Exclude<Accion, "cosechas">} farmLabel={farmLabel} cycles={visible} today={today} ranges={ranges} companyId={companyId} enqueue={enqueue} setMsg={setMsg} online={online} />
          ) : (
            <section className="panel">
              {selected ? (
                <>
                  <div className="record-ctx">
                    <Ruta niveles={[
                      { valor: companyName }, { valor: farmLabel(selected.farm_id) }, { valor: selected.pond },
                      { valor: corridaLabel(selected.start_date ?? selected.stocking_date) },
                      { valor: etapaActual({ sown: true, harvested: selected.has_harvest }).label },
                    ]} />
                    <span>Sembrada <b>{fmtDate(selected.stocking_date)}</b> · {Math.max(0, daysSince(selected.stocking_date, today))} días</span>
                  </div>
                  {kind === "feedings" && <FeedRefLine cycle={selected} today={today} />}
                  {kind === "harvests" ? (
                    <HarvestForm
                      key={`${formKey}-${selected.id}`}
                      pond={selected.pond}
                      cycleId={selected.id}
                      ctx={ctxOf(selected, ranges)}
                      summary={harvestSummary(selected.harvests, queue.filter((p) => p.kind === "harvests" && p.cycle_id === selected.id))}
                      today={today}
                      onSubmit={onSubmitOne}
                    />
                  ) : (
                    <form key={`${formKey}-${kind}-${selected.id}`} onSubmit={onSubmitOne} className="inline record-form panel-body" noValidate>
                      <RecordFields kind={kind} ctx={ctxOf(selected, ranges)} />
                      <button>Guardar en {selected.pond}</button>
                    </form>
                  )}
                </>
              ) : (
                <p className="panel-body muted">{visible.length ? "Elige la piscina para registrar." : "Ninguna piscina cumple los filtros."}</p>
              )}
            </section>
          )}
        </>
      )}

      {queue.length > 0 && <section className="panel">
        <div className="panel-head"><h2>Pendientes de enviar</h2><span className="count">{queue.length}</span></div>
        {(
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
      </section>}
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
