import { IconCheck } from "./icons";
import Link from "next/link";

/**
 * Los pasos de una piscina, siempre en el mismo orden, para que cualquiera sepa dónde está
 * y qué sigue: 1 Preparar → 2 Sembrar → 3 Engorde (registro diario) → 4 Cosechar y cerrar.
 * `current` es el paso en curso; 5 = ciclo terminado. Los costos y la contabilidad no son un
 * paso: se calculan solos con lo que se registra aquí.
 */
export type Step = 1 | 2 | 3 | 4 | 5;

const STEPS: { n: Exclude<Step, 5>; title: string; what: string }[] = [
  { n: 1, title: "Preparar", what: "Corrida iniciada: limpieza, encalado y llenado" },
  { n: 2, title: "Sembrar", what: "Larvas y fecha de siembra" },
  { n: 3, title: "Engorde", what: "Alimento y agua cada día, muestreo cada semana" },
  { n: 4, title: "Cosechar y cerrar", what: "Libras cosechadas y cierre del ciclo" },
];

export function CycleSteps({ current, next, label = "Pasos del ciclo" }: {
  current: Step;
  /** Qué hacer ahora: un texto y, si hay, a dónde ir. */
  next?: { text: string; href?: string; cta?: string };
  label?: string;
}) {
  return (
    <section className="cycle-steps" aria-label={label}>
      <ol>
        {STEPS.map((s) => {
          const state = s.n < current ? "is-done" : s.n === current ? "is-current" : undefined;
          return (
            <li key={s.n} className={state} aria-current={s.n === current ? "step" : undefined}>
              <span className="cycle-step-n" aria-hidden="true">{s.n < current ? <IconCheck size={14} /> : s.n}</span>
              <span className="cycle-step-text">
                <b>{s.title}</b>
                <span>{s.what}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {next && (
        <p className="cycle-steps-next">
          <span><b>{current === 5 ? "Ciclo terminado." : "Qué sigue:"}</b> {next.text}</span>
          {next.href && <Link href={next.href} prefetch={false} className="btn btn-sm">{next.cta ?? "Ir"}</Link>}
        </p>
      )}
    </section>
  );
}
