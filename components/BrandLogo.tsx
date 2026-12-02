import Image from "next/image";
import mark from "@/assets/acuimachala-mark.png";
import { APP_SLOGAN } from "@/lib/brand";

type Props = {
  /** lg: ingreso. md: cabeceras. sm: pie de página y pantallas sueltas. */
  size?: "sm" | "md" | "lg";
  /** dark: sobre azul marino. light: sobre blanco o gris claro. */
  tone?: "dark" | "light";
  /** El eslogan solo se muestra donde se lee a 10 px o más. */
  slogan?: boolean;
  className?: string;
};

/**
 * Logo de Acuimachala: el camarón (imagen) a la izquierda y, alineados a su izquierda,
 * el nombre y el eslogan como texto con las fuentes del proyecto. Única forma de mostrar
 * la marca: no uses otra imagen del logo ni otro tipo de letra (ver DESIGN_SYSTEM.md).
 */
export function BrandLogo({ size = "md", tone = "dark", slogan = true, className }: Props) {
  const [first, second] = splitSlogan(APP_SLOGAN);
  return (
    <span className={["brand-lockup", `brand-lockup-${size}`, `brand-lockup-${tone}`, className].filter(Boolean).join(" ")}>
      {/* Sin optimizar: se sirve desde /_next/static y queda guardado para usar sin señal. */}
      <Image src={mark} alt="" className="brand-mark" priority unoptimized />
      <span className="brand-words">
        <span className="brand-name">Acui<span className="brand-name-accent">machala</span></span>
        {slogan && (
          <span className="brand-slogan">
            <span>{first}</span> <span>{second}</span>
          </span>
        )}
      </span>
    </span>
  );
}

// "Control total, dentro y fuera de la piscina" → dos líneas parejas, cortando en la coma.
function splitSlogan(s: string): [string, string] {
  const i = s.indexOf(",");
  return i > 0 ? [s.slice(0, i + 1), s.slice(i + 1).trim()] : [s, ""];
}
