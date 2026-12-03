"use client";
import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buildRecord, FIELDS, samplingDerived, type RecordContext, type RecordKind } from "@/lib/registro";

const fmtN = (n: number, d = 1) => n.toLocaleString("es-EC", { maximumFractionDigits: d });
const localDate = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const localDateTime = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** Lo escrito en un formulario, como texto por campo. */
export const formValues = (form: HTMLFormElement) =>
  Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v)]));

/** Pide confirmar los avisos. Devuelve false si hay error o el usuario no confirma. */
export function confirmRecord(kind: RecordKind, values: Record<string, string>, ctx: RecordContext): { ok: boolean; error?: string } {
  const r = buildRecord(kind, values, { ...ctx, today: localDate() });
  if (r.error) return { ok: false, error: r.error };
  if (r.warnings.length > 0 && !window.confirm(`Revisa antes de guardar:\n\n• ${r.warnings.join("\n• ")}\n\n¿Guardar de todas formas?`)) return { ok: false };
  return { ok: true };
}

/**
 * Campos de un registro de producción con unidad, ejemplo y ayuda, más lo que la app calcula
 * (peso promedio, población) y los avisos mientras se escribe. Va dentro de un <form>.
 */
export function RecordFields({ kind, ctx, submitError }: { kind: RecordKind; ctx: RecordContext; submitError?: string | null }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const onInput = (e: React.FormEvent<HTMLDivElement>) => {
    const form = (e.target as HTMLInputElement).form;
    if (form) setValues(formValues(form));
  };
  const touched = Object.entries(values).some(([k, v]) => v.trim() !== "" && k !== "date" && k !== "taken_at");
  const check = touched ? buildRecord(kind, values, { ...ctx, today: localDate() }) : null;
  const derived = kind === "samplings" ? samplingDerived(values, ctx.hectares) : null;

  return (
    <div className="record-fields" onInput={onInput}>
      {FIELDS[kind].map((f) => (
        <FieldGroup key={f.name} group={f.group}>
          <label className="field">
            <span className="field-label">{f.label}{f.unit && <span className="unit">{f.unit}</span>}{f.required && <span className="sr-only"> (obligatorio)</span>}</span>
            <input
              name={f.name}
              type={f.type ?? "number"}
              inputMode={f.type === "text" || f.type === "date" || f.type === "datetime-local" ? undefined : f.integer ? "numeric" : "decimal"}
              step={f.step}
              min={f.type === "number" || !f.type ? f.min : undefined}
              max={f.type === "number" || !f.type ? f.max : undefined}
              required={f.required}
              placeholder={f.placeholder}
              defaultValue={f.type === "date" ? localDate() : f.type === "datetime-local" ? localDateTime() : undefined}
              suppressHydrationWarning
              aria-describedby={f.hint ? `${kind}-${f.name}-ayuda` : undefined}
            />
            {f.hint && <span className="field-hint" id={`${kind}-${f.name}-ayuda`}>{f.hint}</span>}
          </label>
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
      ))}
      {(check?.error ?? submitError) && <p className="field-check error" role="alert">{check?.error ?? submitError}</p>}
      {check && !check.error && check.warnings.length > 0 && (
        <ul className="field-check warn" role="status">{check.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
      )}
    </div>
  );
}

function FieldGroup({ group, children }: { group?: string; children: React.ReactNode }) {
  return group ? <><p className="field-group">{group}</p>{children}</> : <>{children}</>;
}

/** Formulario de la pestaña Registrar: valida y pide confirmar avisos antes de llamar al servidor. */
export function RecordForm({ kind, ctx, action }: { kind: RecordKind; ctx: RecordContext; action: (f: FormData) => void | Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      action={action}
      className="inline record-form"
      noValidate
      onInput={() => setError(null)}
      onSubmit={(e) => {
        const res = confirmRecord(kind, formValues(e.currentTarget), ctx);
        setError(res.error ?? null);
        if (!res.ok) e.preventDefault();
      }}
    >
      <RecordFields kind={kind} ctx={ctx} submitError={error} />
      <SubmitButton>Guardar</SubmitButton>
    </form>
  );
}
