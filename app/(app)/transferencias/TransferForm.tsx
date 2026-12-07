"use client";
import { useMemo, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { checkTransfer, previewTransfer, type Basis, type TransferLine } from "@/lib/transferencias";
import { createTransfer } from "./actions";

export type FarmOpt = { id: string; label: string };
/** Pre-criadero sembrado con su corrida abierta. */
export type OriginOpt = { id: string; farm_id: string; label: string; larvae: number | null; cost: number; available: number };
/** Piscina con corrida abierta, sin sembrar o que ya recibió juveniles. */
export type DestOpt = { id: string; farm_id: string; label: string; received: boolean };

const blank = (origin = ""): TransferLine => ({ origin, dest: "", juveniles: "", pounds: "" });
const usd = (n: number) => n.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Transferencia: camaronera → una línea por cada pre-criadero y piscina (1 a 1, 1 a N, N a 1) con juveniles y libras.
 * Abajo, cuánto del lote y del costo va a cada piscina. El pre-criadero queda cerrado al grabar.
 */
export function TransferForm({ farms, origins, dests, today, preselect, farmPre, errorMsg }: {
  farms: FarmOpt[]; origins: OriginOpt[]; dests: DestOpt[]; today: string; preselect?: string; farmPre?: string; errorMsg?: string;
}) {
  const startFarm = origins.find((o) => o.id === preselect)?.farm_id ?? (farms.some((f) => f.id === farmPre) ? farmPre! : farms.find((f) => origins.some((o) => o.farm_id === f.id))?.id ?? farms[0]?.id ?? "");
  const [farmId, setFarmId] = useState(startFarm);
  const [date, setDate] = useState(today);
  const [basis, setBasis] = useState<Basis>("juveniles");
  // Obligatorio: parcial (queda camarón) o vaciado final (última pesca). Adendum de Freddy.
  const [isFinal, setIsFinal] = useState<boolean | null>(null);
  const [lines, setLines] = useState<TransferLine[]>(() => [blank(origins.some((o) => o.id === preselect) ? preselect : "")]);

  const myOrigins = origins.filter((o) => o.farm_id === farmId);
  const myDests = dests.filter((d) => d.farm_id === farmId);
  const costs = useMemo(() => new Map(origins.map((o) => [o.id, o.cost])), [origins]);
  const available = useMemo(() => new Map(origins.map((o) => [o.id, o.available])), [origins]);
  const preview = previewTransfer(lines, basis, costs, { isFinal: isFinal ?? true, available });
  const errors = checkTransfer({ date, basis, lines, isFinal, available }, today);
  const touched = lines.some((l) => l.origin || l.dest || l.juveniles || l.pounds);
  const label = (id: string, list: { id: string; label: string }[]) => list.find((x) => x.id === id)?.label ?? "—";
  const set = (i: number, patch: Partial<TransferLine>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const origins_used = [...new Set(lines.map((l) => l.origin).filter(Boolean))];

  return (
    <form action={createTransfer} className="form-stack transfer-form">
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      <input type="hidden" name="farm_id" value={farmId} />
      {errorMsg && <p className="alert" role="alert">{errorMsg}</p>}
      {farms.length > 1 ? (
        <label>Camaronera
          <select value={farmId} onChange={(e) => { setFarmId(e.target.value); setLines([blank()]); }}>
            {farms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
      ) : <p className="small-note">Camaronera <b>{farms[0]?.label}</b></p>}

      <label>Fecha<input name="date" type="date" required value={date} max={today} onChange={(e) => setDate(e.target.value)} /></label>

      {myOrigins.length === 0 ? (
        <p className="muted small-note">No hay pre-criaderos sembrados en esta camaronera.</p>
      ) : myDests.length === 0 ? (
        <p className="muted small-note">No hay piscinas con corrida iniciada para recibir. Inicia la corrida de la piscina en Corridas.</p>
      ) : (
        <div className="table-wrap">
          <table className="transfer-lines">
            <thead>
              <tr><th scope="col">Pre-criadero</th><th scope="col">Piscina</th><th scope="col" className="num">Juveniles</th><th scope="col" className="num">Libras</th><th scope="col"><span className="sr-only">Quitar</span></th></tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td data-l="Pre-criadero">
                    <select aria-label={`Pre-criadero de la línea ${i + 1}`} value={l.origin} onChange={(e) => set(i, { origin: e.target.value })}>
                      <option value="">Elegir…</option>
                      {myOrigins.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                    </select>
                  </td>
                  <td data-l="Piscina">
                    <select aria-label={`Piscina de la línea ${i + 1}`} value={l.dest} onChange={(e) => set(i, { dest: e.target.value })}>
                      <option value="">Elegir…</option>
                      {myDests.map((d) => <option key={d.id} value={d.id}>{d.label}{d.received ? " · ya recibió" : ""}</option>)}
                    </select>
                  </td>
                  <td data-l="Juveniles" className="num">
                    <input inputMode="numeric" aria-label={`Juveniles de la línea ${i + 1}`} value={l.juveniles} onChange={(e) => set(i, { juveniles: e.target.value })} />
                  </td>
                  <td data-l="Libras" className="num">
                    <input inputMode="decimal" aria-label={`Libras de la línea ${i + 1}`} value={l.pounds} placeholder={basis === "libras" ? "" : "Opcional"} onChange={(e) => set(i, { pounds: e.target.value })} />
                  </td>
                  <td className="row-actions">
                    {lines.length > 1 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} aria-label={`Quitar la línea ${i + 1}`}>Quitar</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLines((ls) => [...ls, blank(ls[ls.length - 1]?.origin ?? "")])}>Agregar piscina</button>
        </div>
      )}

      <fieldset className="corrida-ponds">
        <legend>¿Queda camarón en el pre-criadero?</legend>
        <ul>
          <li className={isFinal === false ? "is-on" : ""}><label><input type="radio" name="is_final" value="false" required checked={isFinal === false} onChange={() => setIsFinal(false)} /> <span>Sí, es parcial</span></label></li>
          <li className={isFinal === true ? "is-on" : ""}><label><input type="radio" name="is_final" value="true" required checked={isFinal === true} onChange={() => setIsFinal(true)} /> <span>No, vaciado final</span></label></li>
        </ul>
        <p className="muted small-note">
          {isFinal === false ? "Lleva la parte del costo de los juveniles que salen sobre los disponibles; el pre-criadero sigue abierto."
            : isFinal === true ? "Lleva todo el costo que queda, aunque salgan menos juveniles por la mortalidad; el pre-criadero se cierra."
            : "Elige una opción."}
        </p>
      </fieldset>

      <label>Repartir el costo por
        <select name="basis" value={basis} onChange={(e) => setBasis(e.target.value === "libras" ? "libras" : "juveniles")}>
          <option value="juveniles">Juveniles</option>
          <option value="libras">Libras</option>
        </select>
      </label>

      {preview.some((p) => p.origin && p.dest) && (
        <div className="corrida-preview" role="status">
          <ul>
            {preview.filter((p) => p.origin && p.dest).map((p) => (
              <li key={p.index}>
                {label(p.origin, myOrigins)} → {label(p.dest, myDests)}: {p.pct.toLocaleString("es-EC", { maximumFractionDigits: 2 })} % de lo que sale
                {p.cost != null && <> · USD {usd(p.cost)}</>}
              </li>
            ))}
          </ul>
          <p className="muted small-note">
            {isFinal === false
              ? <>Disponibles: {origins_used.map((o) => `${label(o, myOrigins)} ${(available.get(o) ?? 0).toLocaleString("es-EC")}`).join(", ")}. El pre-criadero sigue abierto con el resto.</>
              : <>{origins_used.length === 1 ? "El pre-criadero queda cerrado" : "Los pre-criaderos quedan cerrados"} y en 0.</>} Cada piscina queda sembrada con lo que recibe.
          </p>
        </div>
      )}

      <label>Observaciones<input name="notes" autoComplete="off" /></label>

      {touched && errors.length > 0 && <p className="muted small-note">{errors[0]}</p>}
      <SubmitButton disabled={errors.length > 0} confirm={isFinal ? "¿Registrar el vaciado final? El pre-criadero se cierra." : "¿Registrar la transferencia parcial?"}>Registrar transferencia</SubmitButton>
    </form>
  );
}
