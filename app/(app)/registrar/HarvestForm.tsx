"use client";
import Link from "next/link";
import { useState } from "react";
import { fmtDate } from "@/lib/format";
import { buildRecord, docLabel, parseNum, type RecordContext } from "@/lib/registro";
import type { HarvestSummary } from "@/lib/acciones";
import { formValues } from "@/components/RecordFields";
import { IconCheck } from "@/components/icons";

const fmtN = (n: number, d = 0) => n.toLocaleString("es-EC", { maximumFractionDigits: d, minimumFractionDigits: 0 });
const LB_G = 453.59237;

/**
 * Registrar › Cosechas, una piscina: primero el tipo (raleo o final) y después solo los campos de ese tipo,
 * en tres bloques (pesca, despacho, notas) con lo que la app calcula al lado. Las ayudas llevan `.explica`
 * (el modo explicativo apagado las oculta). Si la corrida ya tiene cosecha final, no hay formulario.
 * Los nombres de los campos son los de lib/registro.ts: la validación y la cola sin señal no cambian.
 */
export function HarvestForm({ pond, cycleId, ctx, summary, today, onSubmit }: {
  pond: string;
  cycleId: string;
  ctx: RecordContext;
  summary: HarvestSummary;
  today: string;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const type = values.harvest_type ?? "";

  if (summary.final) {
    const f = summary.final;
    return (
      <div className="hv-closed" role="status">
        <span className="hv-closed-icon" aria-hidden="true"><IconCheck size={20} /></span>
        <div>
          <h3>{pond} ya tiene cosecha final</h3>
          <p className="hv-closed-data">
            {f.pending ? "En el teléfono, por enviar" : docLabel("harvests", f.doc_number) || "Cosecha final"} · {fmtDate(f.date)} · <b>{fmtN(f.pounds)} lb</b>
            {summary.raleos > 0 && <> · antes {summary.raleos === 1 ? "1 raleo" : `${summary.raleos} raleos`} ({fmtN(summary.raleoPounds)} lb)</>}
          </p>
          <p className="hv-closed-text">No se pueden registrar más cosechas en esta corrida. Lo que sigue es cerrarla.</p>
          <p className="hv-closed-text explica">Si la cosecha final tiene un error, anúlala en el Historial y vuelve a registrarla.</p>
          <div className="hv-closed-actions">
            <Link className="btn" href={`/ciclos/${cycleId}?tab=registrar`}>Cerrar la corrida</Link>
            <Link className="btn btn-ghost" href={`/ciclos/${cycleId}`}>Ver la corrida</Link>
          </div>
        </div>
      </div>
    );
  }

  const onInput = (e: React.FormEvent<HTMLFormElement>) => setValues(formValues(e.currentTarget));
  const lb = parseNum(values.pounds);
  const w = parseNum(values.avg_weight_g);
  const pop = parseNum(values.population_est);
  const price = parseNum(values.price_per_lb);
  const animals = lb && w ? (lb * LB_G) / w : null;
  const touched = !!type && lb != null;
  const built = touched ? buildRecord("harvests", values, { ...ctx, today }) : null;
  // La presentación se pide al guardar, no mientras se escribe.
  const check = built && !(built.error && !values.presentation && /presentación/.test(built.error)) ? built : null;

  const calc: { label: string; value: string }[] = [];
  if (animals) calc.push({ label: "Animales cosechados", value: fmtN(animals) });
  if (type === "raleo" && pop && w && lb) calc.push({ label: "Del total en la piscina", value: `${fmtN((lb / ((pop * w) / LB_G)) * 100, 1)} %` });
  if (type === "final" && animals && ctx.larvaeStocked) calc.push({ label: "Supervivencia final", value: `${fmtN((animals / ctx.larvaeStocked) * 100, 1)} %` });
  if (lb && ctx.hectares) calc.push({ label: "Por hectárea", value: `${fmtN(lb / ctx.hectares)} lb` });
  if (lb && price) calc.push({ label: "Venta estimada", value: `USD ${fmtN(lb * price, 2)}` });

  return (
    <form onSubmit={onSubmit} onInput={onInput} className="hv-form" noValidate>
      {summary.raleos > 0 && (
        <p className="hv-prev">
          Esta corrida ya tiene {summary.raleos === 1 ? "1 raleo" : `${summary.raleos} raleos`} · <b>{fmtN(summary.raleoPounds)} lb</b>
        </p>
      )}

      <fieldset className="hv-type">
        <legend>Tipo de cosecha</legend>
        <label className="hv-option">
          <input type="radio" name="harvest_type" value="raleo" required />
          <span><b>Raleo</b><small>Parcial: quedan animales</small></span>
        </label>
        <label className="hv-option">
          <input type="radio" name="harvest_type" value="final" required />
          <span><b>Cosecha final</b><small>Vacía la piscina</small></span>
        </label>
        <p className="field-hint explica">El raleo se lleva su parte del costo según la biomasa; la final se lleva todo lo que queda y deja la corrida lista para cerrar.</p>
      </fieldset>

      {!type ? (
        <p className="muted hv-wait">Elige el tipo para continuar.</p>
      ) : (
        <>
          <section className="hv-block" aria-labelledby="hv-pesca">
            <h3 id="hv-pesca">Pesca</h3>
            <div className="hv-grid">
              <label>Fecha
                <input name="date" type="date" required defaultValue={today} max={today} />
              </label>
              <label><span className="field-label">Libras pescadas <span className="unit">lb</span></span>
                <input name="pounds" type="number" inputMode="decimal" step="0.01" min={0.01} required placeholder="12500" />
                <span className="field-hint explica">Las de la guía de remisión. La merma se descarga al liquidar.</span>
              </label>
              <label><span className="field-label">Peso promedio <span className="unit">g</span></span>
                <input name="avg_weight_g" type="number" inputMode="decimal" step="0.01" min={0.5} max={60} placeholder="22" />
              </label>
              {type === "raleo" && (
                <label><span className="field-label">Población antes del raleo <span className="unit">animales</span></span>
                  <input name="population_est" type="number" inputMode="numeric" step="1" min={1} placeholder="Del último muestreo" />
                  <span className="field-hint explica">Vacía: sale del último muestreo de población menos lo ya cosechado.</span>
                </label>
              )}
            </div>
            {calc.length > 0 && (
              <dl className="hv-calc" role="status">
                {calc.map((c) => <div key={c.label}><dt>{c.label}</dt><dd>{c.value}</dd></div>)}
              </dl>
            )}
          </section>

          <section className="hv-block" aria-labelledby="hv-despacho">
            <h3 id="hv-despacho">Despacho</h3>
            <div className="hv-grid">
              <fieldset className="hv-seg">
                <legend>Presentación</legend>
                <div className="seg-switch">
                  <label><input type="radio" name="presentation" value="entero" required /><span>Entero</span></label>
                  <label><input type="radio" name="presentation" value="cola" required /><span>Cola</span></label>
                </div>
              </fieldset>
              <label>Empacadora
                <input name="buyer" type="text" autoComplete="organization" />
              </label>
              <label>Guía de remisión
                <input name="remission_guide" type="text" placeholder="001-002-000004567" />
              </label>
              <label><span className="field-label">Precio estimado <span className="unit">USD/lb</span></span>
                <input name="price_per_lb" type="number" inputMode="decimal" step="0.01" min={0} max={20} placeholder="2,10" />
                <span className="field-hint explica">Solo para indicadores. El valor contable sale del costo de la corrida.</span>
              </label>
            </div>
          </section>

          <section className="hv-block hv-last">
            <div className="hv-grid">
              <label className="hv-wide">Notas
                <input name="notes" type="text" placeholder="3 % de basura, flácido bajo" />
              </label>
              <label className="check-row hv-wide">
                <input type="checkbox" name="emergency" />
                <span>Cosecha de emergencia <span className="field-hint explica">Por enfermedad o mortalidad: la administración revisa si hubo mortalidad anormal.</span></span>
              </label>
            </div>
          </section>

          {check?.error && <p className="field-check error" role="alert">{check.error}</p>}
          {check && !check.error && check.warnings.length > 0 && (
            <ul className="field-check warn" role="status">{check.warnings.map((m) => <li key={m}>{m}</li>)}</ul>
          )}
          <div className="hv-foot">
            <button>{type === "final" ? `Guardar cosecha final de ${pond}` : `Guardar raleo de ${pond}`}</button>
          </div>
        </>
      )}
    </form>
  );
}
