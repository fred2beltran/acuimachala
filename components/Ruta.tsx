import Link from "next/link";
import { NIVELES } from "@/lib/estructura";

/** Un nivel de la ruta: su nombre y, si se puede ir ahí, el enlace. */
export type RutaNivel = { valor: string | null | undefined; href?: string };

/**
 * Ruta de la estructura: Empresa › Camaronera › Piscina › Corrida › Etapa, siempre en ese orden y con nombres.
 * Se pasan los niveles desde la empresa; los que faltan al final no se muestran.
 */
export function Ruta({ niveles, label = "Ubicación en la estructura" }: { niveles: RutaNivel[]; label?: string }) {
  const items = niveles.slice(0, NIVELES.length).map((n, i) => ({ ...n, nivel: NIVELES[i] }));
  while (items.length && !items[items.length - 1].valor) items.pop();
  return (
    <nav className="ruta" aria-label={label}>
      <ol>
        {items.map((n) => (
          <li key={n.nivel}>
            <span className="ruta-nivel">{n.nivel}</span>
            {n.href && n.valor ? <Link href={n.href}>{n.valor}</Link> : <b>{n.valor || "—"}</b>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
