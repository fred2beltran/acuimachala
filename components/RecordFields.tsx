"use client";
import { useEffect, useRef, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buildRecord, FIELDS, KG_PER_BAG, parseNum, samplingChoice, samplingDerived, type RecordContext, type RecordKind } from "@/lib/registro";

const fmtN = (n: number, d = 1) => n.toLocaleString("es-EC", { maximumFractionDigits: d });
const toLocal = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
const localDate = () => toLocal(new Date()).slice(0, 10);
const localDateTime = () => toLocal(new Date()).slice(0, 16);

/** Lo escrito en un formulario, como texto por campo. */
export const formValues = (form: HTMLFormElement) =>
  Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v)]));

/** Pide confirmar los avisos. Devuelve false si hay error o el usuario no confirma. */
export function confirmRecord(kind: RecordKind, values: Record<string, string>, ctx: RecordContext, update = false): { ok: boolean; error?: string } {
  const r = buildRecord(kind, values, { ...ctx, today: localDate() }, { update });
  if (r.error) return { ok: false, error: r.error };
  if (r.warnings.length > 0 && !window.confirm(`Revisa antes de guardar:\n\n• ${r.warnings.join("\n• ")}\n\n¿Guardar de todas formas?`)) return { ok: false };
  return { ok: true };
}

const str = (v: unknown) => (v == null ? "" : String(v));

/** Última elección del muestreo (qué se registra y forma de entrada), para no elegirla cada vez. */
export const SAMPLING_PREF = "acui.muestreo.v1";
export function loadSamplingPref(): { registra?: string; forma_peso?: string } {
  try { return JSON.parse(localStorage.getItem(SAMPLING_PREF) ?? "{}") ?? {}; } catch { return {}; }
}
export function saveSamplingPref(p: { registra?: string; forma_peso?: string }) {
  try { localStorage.setItem(SAMPLING_PREF, JSON.stringify({ ...loadSamplingPref(), ...p })); } catch { /* sin almacenamiento */ }
}
/** Valores iniciales de los selectores que no se guardan (muestreo). */
const virtualDefaults = (kind: RecordKind, initial?: Record<string, unknown>): Record<string, string> =>
  kind === "samplings" ? samplingChoice(initial) : {};

/**
 * Campos de un registro de producción con unidad, ejemplo y ayuda, más lo que la app calcula
 * (peso promedio, población, kg de los sacos, precios unitarios) y los avisos mientras se escribe.
 * Va dentro de un <form>. Con `initial`, sirve para editar un registro.
 */
export function RecordFields({ kind, ctx, submitError, initial }: { kind: RecordKind; ctx: RecordContext; submitError?: string | null; initial?: Record<string, unknown> }) {
  const [values, setValues] = useState<Record<string, string>>(() => virtualDefaults(kind, initial));
  const box = useRef<HTMLDivElement>(null);
  const editing = initial != null;

  // Registro nuevo: se repite la última elección de qué registrar y cómo escribir el peso.
  useEffect(() => {
    if (kind !== "samplings" || editing) return;
    const p = loadSamplingPref();
    setValues((v) => ({ ...v, ...(p.registra ? { registra: p.registra } : {}), ...(p.forma_peso ? { forma_peso: p.forma_peso } : {}) }));
  }, [kind, editing]);

  // Fechas en la hora del teléfono (el servidor está en otra zona horaria): se ponen al abrir.
  useEffect(() => {
    const form = box.current?.closest("form");
    if (!form) return;
    for (const f of FIELDS[kind]) {
      const el = form.elements.namedItem(f.name) as HTMLInputElement | null;
      if (!el || el.value) continue;
      if (f.type === "date") el.value = localDate();
      if (f.type === "datetime-local") {
        const iso = initial?.[f.name];
        el.value = iso ? toLocal(new Date(String(iso))).slice(0, 16) : localDateTime();
      }
    }
    if (editing) setValues((v) => ({ ...v, ...formValues(form) }));
  }, [kind, initial, editing]);

  const onInput = (e: React.FormEvent<HTMLDivElement>) => {
    const form = (e.target as HTMLInputElement).form;
    if (form) setValues((v) => ({ ...v, ...formValues(form) }));
  };
  const setVirtual = (name: string, v: string) => {
    setValues((old) => {
      const next = { ...old, [name]: v };
      // Lo escrito en casillas que se ocultan ya no cuenta (al volver a mostrarse salen vacías).
      for (const f of FIELDS[kind]) if (f.when && !f.when(next)) delete next[f.name];
      return next;
    });
    if (kind === "samplings" && !editing) saveSamplingPref({ [name]: v });
  };
  const virtual = new Set(FIELDS[kind].filter((f) => f.virtual).map((f) => f.name));
  const touched = Object.entries(values).some(([k, v]) => v.trim() !== "" && k !== "date" && k !== "taken_at" && k !== "category" && !virtual.has(k));
  const check = touched ? buildRecord(kind, values, { ...ctx, today: localDate() }, { update: editing }) : null;
  const derived = kind === "samplings" ? samplingDerived(values, ctx.hectares) : null;
  const bags = parseNum(values.bags);
  const kg = parseNum(values.kg) ?? (bags ? bags * KG_PER_BAG : null);
  const cost = parseNum(values.cost);
  const qty = parseNum(values.quantity);
  const amount = parseNum(values.amount);

  return (
    <div className="record-fields" onInput={onInput} ref={box}>
      {FIELDS[kind].filter((f) => !f.when || f.when(values)).map((f) => {
        const describedBy = f.hint ? `${kind}-${f.name}-ayuda` : undefined;
        const init = f.type === "datetime-local" ? undefined : str(initial?.[f.name]);
        return (
          <FieldGroup key={f.name} group={f.group} lab={f.lab}>
            <label className={`field${f.wide ? " field-wide" : ""}${f.lab ? " lab-field" : ""}`}>
              <span className="field-label">{f.label}{f.unit && <span className="unit">{f.unit}</span>}{f.required && <span className="sr-only"> (obligatorio)</span>}</span>
              {f.virtual ? (
                <select name={f.name} value={values[f.name] ?? f.options![0][0]} onChange={(e) => setVirtual(f.name, e.target.value)} aria-describedby={describedBy}>
                  {f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              ) : f.type === "select" ? (
                <select name={f.name} required={f.required} defaultValue={init || undefined} aria-describedby={describedBy}>
                  {f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              ) : (
                <input
                  name={f.name}
                  type={f.type ?? "number"}
                  inputMode={f.type === "text" || f.type === "date" || f.type === "datetime-local" ? undefined : f.integer ? "numeric" : "decimal"}
                  step={f.step}
                  min={f.type === "number" || !f.type ? f.min : undefined}
                  max={f.type === "number" || !f.type ? f.max : undefined}
                  required={f.required}
                  placeholder={f.placeholder}
                  defaultValue={init}
                  aria-describedby={describedBy}
                />
              )}
              {f.hint && <span className="field-hint" id={describedBy}>{f.hint}</span>}
            </label>
            {kind === "feedings" && f.name === "kg" && bags != null && bags > 0 && !values.kg && (
              <p className="field-calc" role="status">{fmtN(bags)} sacos = <b>{fmtN(bags * KG_PER_BAG)} kg</b></p>
            )}
            {kind === "feedings" && f.name === "cost" && cost != null && cost > 0 && kg != null && kg > 0 && (
              <p className="field-calc" role="status">Precio: <b>USD {fmtN(cost / kg, 2)} por kg</b></p>
            )}
            {kind === "expenses" && f.name === "unit" && qty != null && qty > 0 && amount != null && amount > 0 && (
              <p className="field-calc" role="status">Precio unitario: <b>USD {fmtN(amount / qty, 2)}{values.unit ? ` por ${values.unit}` : ""}</b></p>
            )}
            {derived && f.name === "avg_weight_g" && derived.avgWeightG != null && (
              <p className="field-calc" role="status">Peso promedio de la muestra: <b>{fmtN(derived.avgWeightG, 2)} g</b></p>
            )}
            {derived && f.name === "estimated_population" && derived.densityPerM2 != null && (
              <p className="field-calc" role="status">
                Densidad: <b>{fmtN(derived.densityPerM2, 1)} animales por m²</b>
                {derived.population != null && <> · población: <b>{fmtN(derived.population, 0)}</b>
                  {ctx.larvaeStocked ? <> · supervivencia: <b>{fmtN((derived.population / ctx.larvaeStocked) * 100, 0)} %</b></> : null}</>}
              </p>
            )}
          </FieldGroup>
        );
      })}
      {(check?.error ?? submitError) && <p className="field-check error" role="alert">{check?.error ?? submitError}</p>}
      {check && !check.error && check.warnings.length > 0 && (
        <ul className="field-check warn" role="status">{check.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
      )}
    </div>
  );
}

function FieldGroup({ group, lab, children }: { group?: string; lab?: boolean; children: React.ReactNode }) {
  return group ? <><p className={`field-group${lab ? " lab-field" : ""}`}>{group}</p>{children}</> : <>{children}</>;
}

/**
 * Formulario de un registro: valida y pide confirmar avisos antes de llamar al servidor.
 * Con `initial` edita un registro existente (manda su id).
 */
export function RecordForm({
  kind, ctx, action, initial, submitLabel = "Guardar", className = "inline record-form",
}: {
  kind: RecordKind;
  ctx: RecordContext;
  action: (f: FormData) => void | Promise<void>;
  initial?: Record<string, unknown>;
  submitLabel?: string;
  className?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      action={action}
      className={className}
      noValidate
      onInput={() => setError(null)}
      onSubmit={(e) => {
        const res = confirmRecord(kind, formValues(e.currentTarget), ctx, initial != null);
        setError(res.error ?? null);
        if (!res.ok) e.preventDefault();
      }}
    >
      {initial?.id != null && <input type="hidden" name="id" value={String(initial.id)} />}
      <RecordFields kind={kind} ctx={ctx} submitError={error} initial={initial} />
      <SubmitButton>{submitLabel}</SubmitButton>
    </form>
  );
}
