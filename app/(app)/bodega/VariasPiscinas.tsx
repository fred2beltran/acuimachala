"use client";
// Agregar un producto a varias piscinas en un paso: se marcan las piscinas (agrupadas por camaronera)
// y la cantidad va por piscina, igual para todas o repartida de un total. Crea una línea por piscina,
// que luego se corrige o se quita como cualquier otra; los controles del descargo no cambian.
import { useMemo, useState } from "react";
import { available, KIND_LABEL, kgPerUnitFromName, kindOf, num, splitTotal, type StockItem } from "@/lib/bodega";
import type { CycleOption, Option } from "./DescargoForm";

type Mode = "cada" | "igual" | "total";
export type MultiPick = { cycle_id: string; qty: number }[];

const fmtN = (n: number, d = 3) => n.toLocaleString("es-EC", { maximumFractionDigits: d });

export function VariasPiscinas({ item, cycles, farms, used, onAdd, onCancel }: {
  item: StockItem;
  /** Piscinas con corrida activa que se pueden elegir (ya filtradas por la camaronera del descargo). */
  cycles: CycleOption[];
  farms: Option[];
  /** Cantidad de este producto que ya piden otras líneas del descargo. */
  used: number;
  onAdd: (picks: MultiPick, kgPerUnit: number | null) => void;
  onCancel: () => void;
}) {
  const kind = kindOf(item);
  const needsKg = kind !== "insumo" && item.unit !== "kg";
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<Mode>("cada");
  const [each, setEach] = useState<Record<string, string>>({});
  const [same, setSame] = useState("");
  const [total, setTotal] = useState("");
  const [byArea, setByArea] = useState(false);
  const [kgUnit, setKgUnit] = useState(() => { const k = kgPerUnitFromName(item.unitName); return k == null ? "" : String(k); });
  const [tried, setTried] = useState(false);

  const groups = useMemo(() => {
    const m = new Map<string, CycleOption[]>();
    for (const c of cycles) m.set(c.farm_id ?? "", [...(m.get(c.farm_id ?? "") ?? []), c]);
    return [...m].map(([fid, cs]) => ({ fid, label: farms.find((f) => f.id === fid)?.label ?? "Sin camaronera", cs }));
  }, [cycles, farms]);

  const chosen = cycles.filter((c) => checked.has(c.id));
  const qtyOf = useMemo(() => {
    const out = new Map<string, number>();
    if (mode === "cada") for (const c of chosen) out.set(c.id, num(each[c.id]) ?? 0);
    else if (mode === "igual") for (const c of chosen) out.set(c.id, num(same) ?? 0);
    else {
      const parts = splitTotal(num(total) ?? 0, chosen.map((c) => (byArea ? c.hectares ?? 0 : 1)));
      chosen.forEach((c, i) => out.set(c.id, parts[i]));
    }
    return out;
  }, [mode, chosen, each, same, total, byArea]);

  const sum = chosen.reduce((s, c) => s + (qtyOf.get(c.id) ?? 0), 0);
  const av = available(item);
  const over = av != null && sum + used > av + 0.0005;
  const missingQty = chosen.filter((c) => !((qtyOf.get(c.id) ?? 0) > 0));
  const kgPer = num(kgUnit);
  const noArea = byArea && mode === "total" && chosen.some((c) => !(c.hectares && c.hectares > 0));
  const problems = [
    !chosen.length && "Marca al menos una piscina",
    chosen.length > 0 && missingQty.length > 0 && `Falta la cantidad de ${missingQty.map((c) => c.pond).join(", ")}`,
    needsKg && !(kgPer != null && kgPer > 0) && `Escribe los kg por ${item.unitName}`,
    noArea && "Hay piscinas sin hectáreas: reparte en partes iguales",
  ].filter(Boolean) as string[];

  const toggle = (id: string, on: boolean) => setChecked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const toggleGroup = (ids: string[], on: boolean) => setChecked((s) => { const n = new Set(s); for (const id of ids) if (on) n.add(id); else n.delete(id); return n; });

  function add() {
    setTried(true);
    if (problems.length) return;
    onAdd(chosen.map((c) => ({ cycle_id: c.id, qty: qtyOf.get(c.id) ?? 0 })), needsKg ? kgPer : null);
  }

  return (
    <section className="multi-pond" aria-labelledby="multi-title">
      <div className="multi-head">
        <h3 id="multi-title">{item.name} <span className="muted">· {item.code} · {item.unitName} · {KIND_LABEL[kind]}</span></h3>
        <p className="help">Disponible en el ERP: <b>{av == null ? "—" : `${fmtN(av)} ${item.unitName}`}</b>{used > 0 && <> · otras líneas ya piden {fmtN(used)}</>}</p>
      </div>

      <fieldset className="multi-mode">
        <legend>Cantidad</legend>
        <label><input type="radio" name="multi-mode" checked={mode === "cada"} onChange={() => setMode("cada")} /> Una por piscina</label>
        <label><input type="radio" name="multi-mode" checked={mode === "igual"} onChange={() => setMode("igual")} /> La misma para todas</label>
        <label><input type="radio" name="multi-mode" checked={mode === "total"} onChange={() => setMode("total")} /> Repartir un total</label>
        {mode === "igual" && <label className="multi-num">{item.unitName} por piscina<input inputMode="decimal" value={same} onChange={(e) => setSame(e.target.value)} autoFocus /></label>}
        {mode === "total" && (
          <>
            <label className="multi-num">Total en {item.unitName}<input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} autoFocus /></label>
            <label><input type="radio" name="multi-split" checked={!byArea} onChange={() => setByArea(false)} /> Partes iguales</label>
            <label><input type="radio" name="multi-split" checked={byArea} onChange={() => setByArea(true)} /> Según hectáreas</label>
          </>
        )}
        {needsKg && <label className="multi-num">kg por {item.unitName}<input inputMode="decimal" value={kgUnit} onChange={(e) => setKgUnit(e.target.value)} /></label>}
      </fieldset>

      {groups.length > 1 && (
        <label className="multi-all">
          <input type="checkbox" checked={cycles.length > 0 && cycles.every((c) => checked.has(c.id))}
            onChange={(e) => toggleGroup(cycles.map((c) => c.id), e.target.checked)} />
          <b>Todas las piscinas</b> <span className="muted">· {groups.length} camaroneras, {cycles.length} piscinas</span>
        </label>
      )}
      <div className="multi-groups">
        {groups.map((g) => {
          const ids = g.cs.map((c) => c.id);
          const all = ids.every((id) => checked.has(id));
          return (
            <fieldset key={g.fid || "-"} className="multi-group">
              <legend>
                <label><input type="checkbox" checked={all} onChange={(e) => toggleGroup(ids, e.target.checked)} /> <b>{g.label}</b> <span className="muted">· todas ({g.cs.length})</span></label>
              </legend>
              <ul>
                {g.cs.map((c) => {
                  const on = checked.has(c.id);
                  const q = qtyOf.get(c.id) ?? 0;
                  return (
                    <li key={c.id} className={on ? "is-on" : ""}>
                      <label className="multi-pond-name">
                        <input type="checkbox" checked={on} onChange={(e) => toggle(c.id, e.target.checked)} />
                        <span>{c.pond}<span className="cell-sub">{g.label}{c.hectares ? ` · ${fmtN(c.hectares, 2)} ha` : ""}</span></span>
                      </label>
                      {on && (mode === "cada" ? (
                        <input className="multi-qty" inputMode="decimal" aria-label={`Cantidad para ${c.pond} (${g.label})`} value={each[c.id] ?? ""}
                          aria-invalid={(tried && !(q > 0)) || undefined} onChange={(e) => setEach((x) => ({ ...x, [c.id]: e.target.value }))} />
                      ) : <span className="multi-qty calc">{fmtN(q)}</span>)}
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          );
        })}
        {!groups.length && <p className="muted">No hay piscinas con corrida activa{farms.length ? " en esta camaronera" : ""}.</p>}
      </div>

      <div className="multi-foot">
        <p className={over ? "error" : ""} role="status">
          {chosen.length} piscina{chosen.length === 1 ? "" : "s"} · {fmtN(sum)} {item.unitName}
          {needsKg && kgPer ? ` · ${fmtN(sum * kgPer, 2)} kg` : ""}
          {over && ` · supera el disponible (${fmtN(Math.max((av ?? 0) - used, 0))})`}
        </p>
        {tried && problems.length > 0 && <ul className="issue-errors">{problems.map((m) => <li key={m}>{m}</li>)}</ul>}
        <div className="issue-actions">
          <button type="button" className="secondary" onClick={onCancel}>Cancelar</button>
          <button type="button" onClick={add}>Agregar {chosen.length || ""} línea{chosen.length === 1 ? "" : "s"}</button>
        </div>
      </div>
    </section>
  );
}
