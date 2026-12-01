import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import logo from "@/assets/zoraaqua-logo.png";
import { APP_NAME } from "@/lib/brand";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { IconField, IconPonds, IconHome } from "@/components/icons";
import { signIn, signUp } from "./actions";

export const metadata: Metadata = { title: "Ingresar" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string; modo?: string }> }) {
  const { error, ok, modo } = await searchParams;
  const signup = modo === "registro";
  return (
    <div className="auth">
      <section className="auth-brand" aria-label={`Qué es ${APP_NAME}`}>
        <Link href="/" className="auth-logo-img" title="Ir al inicio"><Image src={logo} alt={`${APP_NAME}: control total, dentro y fuera de la piscina`} priority unoptimized sizes="240px" /></Link>
        <p className="auth-tagline">El control de tus piscinas, desde el celular y con o sin señal.</p>
        <ul className="auth-points">
          <li><IconField /><span>El equipo de campo registra alimento, agua y muestreos en el muelle, aunque no haya cobertura.</span></li>
          <li><IconHome /><span>Cada mañana ves qué piscina necesita atención, con alertas de oxígeno, pH y temperatura.</span></li>
          <li><IconPonds /><span>Peso, supervivencia, FCR y costo por libra de cada ciclo, listos en Excel o PDF.</span></li>
        </ul>
      </section>

      <main className="auth-form">
        <div className="card">
          <div className="seg" role="tablist" aria-label="Ingresar o crear cuenta">
            <Link role="tab" aria-selected={!signup} href="/login" replace>Ingresar</Link>
            <Link role="tab" aria-selected={signup} href="/login?modo=registro" replace>Crear cuenta</Link>
          </div>
          <h1>{signup ? "Crea tu cuenta" : "Bienvenido de nuevo"}</h1>
          <Flash ok={ok} error={error} />
          <form action={signup ? signUp : signIn} className="stack">
            <label>Correo<input name="email" type="email" required autoComplete="email" inputMode="email" /></label>
            <label>
              Contraseña
              <input name="password" type="password" required minLength={8} autoComplete={signup ? "new-password" : "current-password"} aria-describedby={signup ? "pw-help" : undefined} />
              {signup && <span id="pw-help" className="help">Mínimo 8 caracteres.</span>}
            </label>
            <SubmitButton pending={signup ? "Creando…" : "Ingresando…"}>{signup ? "Crear cuenta" : "Ingresar"}</SubmitButton>
          </form>
          {signup ? (
            <p className="muted small">Empiezas gratis con hasta 3 piscinas. Si te invitaron a una camaronera, usa el mismo correo de la invitación.</p>
          ) : (
            <p className="small"><Link href="/login/recuperar">¿Olvidaste tu contraseña?</Link></p>
          )}
        </div>
      </main>
    </div>
  );
}
