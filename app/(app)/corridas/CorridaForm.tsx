"use client";
import { useMemo, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { corridaBloqueo, corridaNombre } from "@/lib/corridas";
import { startCycle } from "../actions";

export type FarmOpt = { id: string; code: string; label: string };
export type PondOpt = { id: string; name: string; number: number | null; hectares: number; farm_id: string; open: boolean; months: string[] };

/**
 * Nueva corrida en tres pasos cortos: camaronera → piscinas libres → fecha de inicio.
 * Se pueden marcar varias piscinas; abajo se ve el nombre que tendrá cada corrida y lo que no se puede.
 */
export function CorridaForm({ farms, ponds, today, preselect }: { farms: FarmOpt[]; ponds: PondOpt[]; today: string; preselect?: string }) {
  const first = ponds.find((p) => p.id === preselect)?.farm_id ?? farms.find((f) => ponds.some((p) => p.farm_id === f.id && !p.open))?.id ?? farms[0]?.id ?? "";
  const [farmId, setFarmId] = useState(first);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(preselect ? [preselect] : []));
  const [start, setStart] = useState(today);

  const farm = farms.find((f) => f.id === farmId);
  const inFarm = useMemo(() => ponds.filter((p) => p.farm_id === farmId), [ponds, farmId]);
  const free = inFarm.filter((p) => !p.open);
  const busy = inFarm.length - free.length;
  const chosen = free.filter((p) => picked.has(p.id));
  const rows = chosen.map((p) => ({ p, nombre: corridaNombre(farm?.code, p.number, start), bloqueo: corridaBloqueo(p, start, today) }));
  const blocked = rows.filter((r) => r.bloqueo);
  const all = free.length > 0 && chosen.length === free.length;

  const toggle = (id: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const changeFarm = (id: string) => { setFarmId(id); setPicked(new Set()); };

  return (
    <form action={startCycle} className="form-stack corrida-form">
      {farms.length > 1 ? (
        <label>Camaronera
          <select value={farmId} onChange={(e) => changeFarm(e.target.value)}>
            {farms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
      ) : <p className="small-note">Camaronera <b>{farm?.label}</b></p>}

      <fieldset className="corrida-ponds">
        <legend>
          Piscinas libres
          {free.length > 1 && (
            <label className="corrida-all"><input type="checkbox" checked={all} onChange={(e) => setPicked(e.target.checked ? new Set(free.map((p) => p.id)) : new Set())} /> Todas</label>
          )}
        </legend>
        {free.length === 0 ? (
          <p className="muted small-note">Todas las piscinas de esta camaronera tienen una corrida abierta.</p>
        ) : (
          <ul>
            {free.map((p) => (
              <li key={p.id} className={picked.has(p.id) ? "is-on" : ""}>
                <label>
                  <input type="checkbox" name="pond_id" value={p.id} checked={picked.has(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} />
                  <span>{p.name}<span className="cell-sub">{p.hectares.toLocaleString("es-EC", { maximumFractionDigits: 2 })} ha</span></span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {busy > 0 && <p className="muted small-note">{busy} {busy === 1 ? "piscina tiene" : "piscinas tienen"} corrida abierta y no se muestran.</p>}
      </fieldset>

      <label>Fecha de inicio<input name="start_date" type="date" required value={start} max={today} onChange={(e) => setStart(e.target.value)} /></label>

      {rows.length > 0 && (
        <div className="corrida-preview" role="status">
          <p className="small-note"><b>{rows.length === 1 ? "Se crea" : `Se crean ${rows.length} corridas`}</b></p>
          <ul>
            {rows.map(({ p, nombre, bloqueo }) => (
              <li key={p.id} className={bloqueo ? "error" : undefined}>{nombre}{bloqueo && <> · {bloqueo}</>}</li>
            ))}
          </ul>
        </div>
      )}

      <SubmitButton disabled={!rows.length || blocked.length > 0}>
        {rows.length > 1 ? `Iniciar ${rows.length} corridas` : "Iniciar corrida"}
      </SubmitButton>
    </form>
  );
}
