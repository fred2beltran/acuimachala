"use client";
// Siembra simplificada, con el estilo del descargo de bodega: cabecera, larva del ERP y totales como factura.
// Teclado: Ctrl+Enter graba.
import { corridaLabel } from "@/lib/estructura";
import Link from "next/link";
import { CycleSteps } from "@/components/CycleSteps";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { num, type StockItem } from "@/lib/bodega";
import { fmtDateTime } from "@/lib/format";
import { checkSowing, countsLarvae, LARVA_LINE, type SowingForm } from "@/lib/siembra";
import { larvaStockAction, sowAction } from "./actions";

/** start_date: inicio de la corrida ya iniciada (en preparación); la siembra va a esa corrida. */
export type PondOption = { id: string; name: string; hectares: number; farm_id: string | null; start_date?: string | null };
type Option = { id: string; label: string };

type Props = {
  companyId: string;
  today: string;
  warehouses: (Option & { farm_id: string | null })[];
  farms: Option[];
  ponds: PondOption[];
  /** Empresa, primer nivel de la estructura. */
  companyName?: string;
  closedPeriods: string[];
  initialStock: { items: StockItem[]; at: string } | { error: string } | null;
  initial: SowingForm;
};

const fmtN = (n: number, d = 2) => n.toLocaleString("es-EC", { minimumFractionDigits: 0, maximumFractionDigits: d });
const fmtUsd = (n: number) => n.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCost = (n: number) => n.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 6 });

export function SiembraForm(p: Props) {
  const router = useRouter();
  const prefKey = `acui.siembra.pref.${p.companyId}`;
  const [f, setF] = useState<SowingForm>(p.initial);
  const [items, setItems] = useState<StockItem[] | null>(p.initialStock && "items" in p.initialStock ? p.initialStock.items : null);
  const [stockAt, setStockAt] = useState<string | null>(p.initialStock && "at" in p.initialStock ? p.initialStock.at : null);
  const [stockMsg, setStockMsg] = useState<string | null>(p.initialStock && "error" in p.initialStock ? p.initialStock.error : null);
  const [stockBusy, setStockBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const loadedFor = useRef<string | null>(p.initialStock && "items" in p.initialStock ? p.initial.warehouse_id : null);

  const itemMap = useMemo(() => new Map((items ?? []).map((i) => [i.code, i])), [items]);
  const freePonds = useMemo(() => new Map(p.ponds.map((x) => [x.id, x.farm_id])), [p.ponds]);
  const starts = useMemo(() => new Map(p.ponds.flatMap((x) => (x.start_date ? [[x.id, x.start_date] as [string, string]] : []))), [p.ponds]);
  const check = useMemo(() => checkSowing(f, itemMap, { today: p.today, closedPeriods: p.closedPeriods, freePonds, starts }), [f, itemMap, p.today, p.closedPeriods, freePonds, starts]);
  const it = f.item_code ? itemMap.get(f.item_code) : undefined;
  const perLarva = it ? countsLarvae(it.unitName) : false;
  const farmPonds = f.farm_id ? p.ponds.filter((x) => x.farm_id === f.farm_id) : p.ponds;
  const pond = p.ponds.find((x) => x.id === f.pond_id);
  const farmName = (id: string | null) => p.farms.find((x) => x.id === id)?.label;

  const set = <K extends keyof SowingForm>(k: K, v: SowingForm[K]) => { setMsg(null); setF((x) => ({ ...x, [k]: v })); };

  // Última bodega y camaronera usadas.
  useEffect(() => {
    try {
      const pref = JSON.parse(localStorage.getItem(prefKey) ?? "null") as Partial<SowingForm> | null;
      if (pref) setF((x) => ({
        ...x,
        warehouse_id: x.warehouse_id || (p.warehouses.some((w) => w.id === pref.warehouse_id) ? pref.warehouse_id! : ""),
        farm_id: x.farm_id || (p.farms.some((y) => y.id === pref.farm_id) ? pref.farm_id! : ""),
      }));
    } catch { /* sin memoria local */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshStock = useCallback(async (warehouseId: string) => {
    if (!warehouseId) return;
    setStockBusy(true);
    const r = await larvaStockAction(warehouseId).catch(() => ({ ok: false as const, message: "No hubo respuesta del servidor al leer el stock" }));
    setStockBusy(false);
    loadedFor.current = warehouseId;
    if (r.ok) { setItems(r.items); setStockAt(r.at); setStockMsg(null); }
    else { setItems(null); setStockMsg(r.message); }
  }, []);

  useEffect(() => {
    if (f.warehouse_id && loadedFor.current !== f.warehouse_id) refreshStock(f.warehouse_id);
  }, [f.warehouse_id, refreshStock]);

  function pickItem(code: string) {
    const x = itemMap.get(code);
    // El laboratorio se propone con la marca del ERP, si la tiene.
    setF((y) => ({ ...y, item_code: code, hatchery: y.hatchery || x?.brand?.trim() || "" }));
    setMsg(null);
  }

  async function grabar() {
    if (busy) return;
    setTried(true);
    if (check.errors.length) { setMsg({ text: `Corrige antes de grabar: ${check.errors.join(" · ")}`, error: true }); return; }
    if (check.warnings.length && !window.confirm(`Revisa antes de grabar:\n\n${check.warnings.map((w) => `• ${w}`).join("\n")}\n\n¿Grabar de todas formas?`)) return;
    setBusy(true);
    setMsg(null);
    let r: Awaited<ReturnType<typeof sowAction>>;
    try { r = await sowAction(f); } catch {
      setBusy(false);
      setMsg({ text: "No hubo respuesta del servidor al grabar. Revisa en Piscinas si la siembra quedó antes de grabar de nuevo.", error: true });
      return;
    }
    setBusy(false);
    if (!r.ok) {
      if (r.items) { setItems(r.items); setStockAt(new Date().toISOString()); }
      setMsg({ text: r.message, error: true });
      return;
    }
    try { localStorage.setItem(prefKey, JSON.stringify({ warehouse_id: f.warehouse_id, farm_id: f.farm_id })); } catch { /* sin memoria local */ }
    router.replace(`/ciclos/${r.cycleId}?ok=${encodeURIComponent("Siembra grabada")}`);
    router.refresh();
  }

  const grabarRef = useRef(grabar);
  grabarRef.current = grabar;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); grabarRef.current(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Los faltantes se marcan al intentar grabar; el stock y los rangos, en vivo.
  const err = (k: keyof SowingForm) => {
    const e = check.field[k];
    return e && (tried || !/^(Escribe|Elige)/.test(e)) ? e : undefined;
  };
  const showErr = (k: keyof SowingForm) => err(k) && <span className="field-error">{err(k)}</span>;
  const qty = num(f.qty) ?? 0;

  return (
    <div className="issue">
      <div className="page-head">
        <div>
          <p className="crumbs"><Link href="/piscinas">Piscinas</Link> › Siembra</p>
          <h1>Nueva siembra</h1>
          <p className="page-sub">Elige la piscina, la larva de la bodega y cuántas se sembraron. Al grabar empieza el ciclo de la piscina y ya se puede registrar alimento y agua. El costo de la larva se carga solo.</p>
        </div>
      </div>
      <CycleSteps current={2} label="Pasos del ciclo: estás en la siembra" />

      {msg && <div className={`flash ${msg.error ? "flash-error" : "flash-ok"}`} role={msg.error ? "alert" : "status"}>{msg.text}</div>}

      <section className="panel">
        <fieldset className="bulk-common issue-head">
          <legend className="sr-only">Siembra</legend>
          <label>Fecha de siembra
            <input type="date" value={f.date} aria-invalid={!!err("date") || undefined} onChange={(e) => set("date", e.target.value)} />
            {showErr("date")}
          </label>
          <label>Bodega origen
            <select value={f.warehouse_id} aria-invalid={!!err("warehouse_id") || undefined}
              onChange={(e) => {
                const w = p.warehouses.find((x) => x.id === e.target.value);
                setF((x) => ({ ...x, warehouse_id: e.target.value, item_code: "", farm_id: x.farm_id || w?.farm_id || "" }));
              }}>
              <option value="">Elegir…</option>
              {p.warehouses.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
            {showErr("warehouse_id")}
          </label>
          <label>Camaronera
            <select value={f.farm_id} onChange={(e) => {
              const v = e.target.value;
              setF((x) => ({ ...x, farm_id: v, pond_id: v && p.ponds.find((y) => y.id === x.pond_id)?.farm_id !== v ? "" : x.pond_id }));
            }}>
              <option value="">Todas</option>
              {p.farms.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </label>
          <label>Piscina
            <select value={f.pond_id} aria-invalid={!!err("pond_id") || undefined} onChange={(e) => set("pond_id", e.target.value)}>
              <option value="">Elegir…</option>
              {f.farm_id
                ? farmPonds.map((x) => <option key={x.id} value={x.id}>{x.name} · {fmtN(x.hectares)} ha</option>)
                : [...new Set(farmPonds.map((x) => x.farm_id))].map((fid) => (
                  <optgroup key={fid ?? "-"} label={farmName(fid) ?? "Sin camaronera"}>
                    {farmPonds.filter((x) => x.farm_id === fid).map((x) => <option key={x.id} value={x.id}>{x.name} · {fmtN(x.hectares)} ha</option>)}
                  </optgroup>
                ))}
            </select>
            {showErr("pond_id")}
          </label>
          <label className="issue-notes">Ubicación
            <input readOnly tabIndex={-1} value={pond ? [p.companyName, farmName(pond.farm_id), pond.name, pond.start_date ? corridaLabel(pond.start_date) : "Corrida nueva", "Siembra"].filter(Boolean).join(" › ") : "Elige la piscina"} />
          </label>
        </fieldset>

        <div className="panel-head"><h2>Larva</h2></div>
        <fieldset className="bulk-common issue-head">
          <legend className="sr-only">Larva</legend>
          <label className="issue-notes">Producto
            <select value={f.item_code} aria-invalid={!!err("item_code") || undefined} disabled={!items} onChange={(e) => pickItem(e.target.value)}>
              <option value="">{items ? (items.length ? "Elegir…" : "No hay larvas con stock en esta bodega") : f.warehouse_id ? "Cargando stock del ERP…" : "Elige la bodega primero"}</option>
              {(items ?? []).map((x) => (
                <option key={x.code} value={x.code}>{x.name} · {x.code} · {x.erpStock == null ? "sin stock en ERP" : `${fmtN(x.erpStock, 3)} ${x.unitName}`}</option>
              ))}
            </select>
            {showErr("item_code")}
          </label>
          <label>Cantidad{it ? ` (${it.unitName})` : ""}
            <input inputMode="decimal" value={f.qty} aria-invalid={!!err("qty") || undefined} onChange={(e) => set("qty", e.target.value)} />
            {showErr("qty")}
          </label>
          <label>Larvas sembradas
            {perLarva
              ? <input readOnly tabIndex={-1} value={fmtN(qty, 0)} />
              : <input inputMode="numeric" value={f.larvae} aria-invalid={!!err("larvae") || undefined} onChange={(e) => set("larvae", e.target.value)} />}
            {showErr("larvae")}
          </label>
          <label>Peso de siembra (g)
            <input inputMode="decimal" value={f.weight_g} placeholder="0" aria-invalid={!!err("weight_g") || undefined} onChange={(e) => set("weight_g", e.target.value)} />
            {showErr("weight_g")}
          </label>
          <label>Laboratorio<input value={f.hatchery} placeholder="Opcional" onChange={(e) => set("hatchery", e.target.value)} /></label>
        </fieldset>

        <div className="scan-box">
          <p className="scan-meta">
            {stockMsg ? <span className="error">{stockMsg}</span>
              : stockAt ? <>Stock y costo del ERP leídos {fmtDateTime(stockAt)}, tal cual, en la unidad del ERP. Al grabar se vuelven a leer.</>
              : null}
            {" "}
            <button type="button" className="link-btn" disabled={!f.warehouse_id || stockBusy} onClick={() => refreshStock(f.warehouse_id)}>
              {stockBusy ? "Leyendo…" : "Actualizar stock"}
            </button>
          </p>
        </div>

        {/* Totales como en una factura: resumen a la derecha y el total en grande. */}
        <dl className="issue-totals" aria-label="Totales de la siembra">
          <div><dt>Cantidad</dt><dd>{fmtN(qty, 3)}{it ? ` ${it.unitName}` : ""}</dd></div>
          <div><dt>Costo unit. USD</dt><dd>{check.unitCost == null ? "—" : fmtCost(check.unitCost)}</dd></div>
          <div><dt>Larvas sembradas</dt><dd>{check.larvae == null ? "—" : fmtN(check.larvae, 0)}</dd></div>
          {it?.erpStock != null && <div><dt>Disponible</dt><dd>{fmtN(it.erpStock, 3)} {it.unitName}</dd></div>}
          <div className="issue-total"><dt>Total USD</dt><dd>{fmtUsd(check.usd)}</dd></div>
        </dl>

        <div className="bulk-foot issue-foot">
          <div className="issue-actions">
            <Link className="btn btn-ghost btn-lg" href="/piscinas">Cancelar</Link>
            <button type="button" className="btn-lg" disabled={busy || !items} onClick={grabar}>
              {busy ? <><span className="spinner" aria-hidden="true" />Grabando…</> : <>Grabar <kbd>Ctrl+Enter</kbd></>}
            </button>
          </div>
        </div>
        {check.warnings.length > 0 && <ul className="bulk-msgs" aria-live="polite">{check.warnings.map((w) => <li key={w} className="warn">{w}</li>)}</ul>}
      </section>
    </div>
  );
}
