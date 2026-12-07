import { INDICADORES, type IndicadorKey } from "@/lib/indicadores";

/**
 * Botón «+» junto a un indicador: abre una tarjeta con qué es, cómo lo calcula la app y un
 * ejemplo. Usa el popover nativo del navegador (sin JavaScript): se cierra con ×, Esc o tocando fuera.
 * Todo va en <span> para poder ponerlo dentro de un <p> o un <dt>.
 * `ejemplo`: la cuenta con los números reales de la piscina o finca (lib/ejemplos.ts); sin él,
 * se muestra el ejemplo fijo.
 */
export function IndicatorInfo({ k, scope = "m", ejemplo }: { k: IndicadorKey; scope?: string; ejemplo?: string }) {
  const d = INDICADORES[k];
  const id = `ind-${scope}-${k}`;
  return (
    <>
      <button type="button" className="ind-btn" popoverTarget={id} aria-label={`Qué es y cómo se calcula: ${d.title}`} title="Cómo se calcula">+</button>
      <span id={id} popover="auto" className="ind-pop" role="dialog" aria-label={d.title}>
        <span className="ind-pop-head">
          <b>{d.title}</b>
          <button type="button" className="ind-close" popoverTarget={id} popoverTargetAction="hide" aria-label="Cerrar">×</button>
        </span>
        <span className="ind-sec"><b>Qué es</b>{d.que}</span>
        <span className="ind-sec"><b>Cómo lo calcula la app</b>{d.calculo}</span>
        <span className="ind-sec ind-ej"><b>{ejemplo ? "Con tus datos" : "Ejemplo"}</b>{ejemplo ?? d.ejemplo}</span>
        {"tip" in d && d.tip && <span className="ind-sec"><b>Para qué sirve</b>{d.tip}</span>}
      </span>
    </>
  );
}
