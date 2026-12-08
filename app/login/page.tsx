import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo } from "@/components/BrandLogo";
import { APP_NAME } from "@/lib/brand";
import { SITE_URL } from "@/lib/site";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { IconField, IconPonds, IconHome } from "@/components/icons";
import { ThemeToggle } from "@/components/ThemeToggle";
import { signIn, signUp } from "./actions";

// Pantalla principal: se ve en la raíz del sitio (/) para quien no ha iniciado sesión.
const DESC = "Sistema de gestión para camaroneras: registro de campo sin señal, alertas de calidad de agua, FCR, supervivencia y costo por libra de cada piscina.";
export const metadata: Metadata = {
  title: { absolute: `${APP_NAME} · Ingresar` },
  description: DESC,
  alternates: { canonical: "/" },
  openGraph: { title: `${APP_NAME} · Gestión de camaroneras`, description: DESC, url: SITE_URL, siteName: APP_NAME, locale: "es_EC", type: "website" },
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string; modo?: string; email?: string }> }) {
  const { error, ok, modo, email } = await searchParams;
  // Después de confirmar el correo llega con ?email=: queda escrito y solo falta la contraseña.
  const knownEmail = !modo && email && email.includes("@") ? email.slice(0, 254) : undefined;
  const signup = modo === "registro";
  return (
    <div className="auth">
      <ThemeToggle floating />
      <section className="auth-brand" aria-label={`Qué es ${APP_NAME}`}>
        <Link href="/" className="auth-logo-link" title="Ir al inicio"><BrandLogo size="lg" /></Link>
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
            {signup && (
              <label>
                Cédula
                <input name="cedula" type="text" required inputMode="numeric" pattern="\d{10}" minLength={10} maxLength={10} autoComplete="off" aria-describedby="ced-help" />
                <span id="ced-help" className="help">10 dígitos, sin guion. Debe estar registrada en el ERP Jireh.</span>
              </label>
            )}
            <label>Correo<input name="email" type="email" required autoComplete="email" inputMode="email" defaultValue={knownEmail} /></label>
            <label>
              Contraseña
              <input name="password" type="password" required minLength={8} autoFocus={!!knownEmail} autoComplete={signup ? "new-password" : "current-password"} aria-describedby={signup ? "pw-help" : undefined} />
              {signup && <span id="pw-help" className="help">Mínimo 8 caracteres.</span>}
            </label>
            <SubmitButton pending={signup ? "Creando…" : "Ingresando…"}>{signup ? "Crear cuenta" : "Ingresar"}</SubmitButton>
          </form>
          {signup ? (
            <p className="muted small">Con tu cédula traemos tu nombre del ERP. Confirma el correo que te enviaremos y podrás ingresar con perfil Campo.</p>
          ) : (
            <p className="small"><Link href="/login/recuperar">¿Olvidaste tu contraseña?</Link></p>
          )}
        </div>
      </main>
    </div>
  );
}
