import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { APP_NAME } from "@/lib/brand";
import { CONTACT_EMAIL, CONTACT_WHATSAPP, SITE_URL } from "@/lib/site";
import { supabaseServer } from "@/lib/supabase/server";
import { IconAdmin, IconField, IconHome, IconPlan, IconPonds, IconTeam } from "@/components/icons";

// Página pública. Se ve en la raíz del sitio (/) para quien no ha iniciado sesión.
const DESC = "Software para camaroneras: registro de campo sin señal, alertas de calidad de agua, FCR, supervivencia y costo por libra de cada piscina.";
export const metadata: Metadata = {
  title: { absolute: `${APP_NAME} · Gestión de camaroneras desde el celular` },
  description: DESC,
  alternates: { canonical: "/" },
  openGraph: { title: `${APP_NAME} · Gestión de camaroneras`, description: DESC, url: SITE_URL, siteName: APP_NAME, locale: "es_EC", type: "website" },
};

type Plan = { code: string; name: string; pond_limit: number; price_month: number | string | null; description: string | null };

const FEATURES = [
  { icon: <IconField />, title: "Registro en el muelle, sin señal", text: "El equipo anota alimento, agua y muestreos en el celular. Si no hay cobertura, se guarda en el teléfono y se envía solo al volver la señal." },
  { icon: <IconHome />, title: "Alertas de calidad de agua", text: "Cada mañana ves qué piscina necesita atención: oxígeno, pH o temperatura fuera del rango que definas con tu biólogo." },
  { icon: <IconPonds />, title: "Los números de cada ciclo", text: "Peso promedio, crecimiento semanal, supervivencia, biomasa, FCR, costo por libra y costo por hectárea y día, calculados al instante." },
  { icon: <IconPlan />, title: "Reportes en Excel y PDF", text: "Descarga todo el historial o imprime el reporte de un ciclo para el dueño, el banco o el comprador." },
  { icon: <IconTeam />, title: "Todo el equipo, con permisos", text: "Invita a administradores y personal de campo. El personal de campo registra a diario; los administradores además registran cosechas, gastos y cierres de ciclo." },
  { icon: <IconAdmin />, title: "Tus datos, solo tuyos", text: "Cada camaronera ve únicamente su información. Nada de hojas sueltas ni cuadernos que se mojan." },
];

const FAQ = [
  { q: "¿Necesito instalar algo?", a: "No. Se abre en el navegador del celular o la computadora. En el celular puedes agregarla a la pantalla de inicio y se usa como una app." },
  { q: "¿Funciona en la camaronera sin internet?", a: "Sí, la pantalla de Campo guarda los registros en el teléfono y los envía cuando vuelve la señal. Para ver reportes y gráficos sí se necesita conexión." },
  { q: "¿Cuánto cuesta empezar?", a: "Nada. El plan gratis permite hasta 3 piscinas sin límite de tiempo. Cuando necesites más, cambias de plan." },
  { q: "¿Cómo se paga?", a: "Por transferencia bancaria mensual. Al confirmar el pago se activa tu plan." },
];

// Si la base de datos no responde, la página igual muestra los planes (sin precios pagados).
const FALLBACK_PLANS: Plan[] = [
  { code: "gratis", name: "Gratis", pond_limit: 3, price_month: 0, description: "Hasta 3 piscinas. Para empezar." },
  { code: "basico", name: "Básico", pond_limit: 15, price_month: null, description: "Hasta 15 piscinas y todo el equipo." },
  { code: "pro", name: "Pro", pond_limit: 200, price_month: null, description: "Camaroneras grandes y varias fincas." },
];

const price = (p: Plan) => {
  if (p.price_month == null) return null;
  const n = Number(p.price_month);
  return `USD ${n.toLocaleString("es-EC", { maximumFractionDigits: 2 })}`;
};

export default async function LandingPage() {
  const supabase = await supabaseServer();
  const [{ data: auth }, { data: plans }] = await Promise.all([
    supabase.auth.getUser(),
    supabase.from("plans").select("code, name, pond_limit, price_month, description").order("sort_order"),
  ]);
  const signedIn = !!auth?.user;
  const whatsapp = CONTACT_WHATSAPP ? `https://wa.me/${CONTACT_WHATSAPP}?text=${encodeURIComponent(`Hola, quiero conocer ${APP_NAME} para mi camaronera.`)}` : null;

  return (
    <div className="lp">
      <a href="#contenido" className="skip-link">Saltar al contenido</a>
      <header className="lp-top">
        <Link href="/" className="lp-brand" title="Ir al inicio"><BrandLogo size="md" /></Link>
        <nav aria-label="Secciones">
          <a href="#funciones">Funciones</a>
          <a href="#precios">Precios</a>
          <a href="#preguntas">Preguntas</a>
        </nav>
        {signedIn ? (
          <div className="lp-actions">
            <ThemeToggle />
            <Link href="/" className="btn">Ir a mi cuenta</Link>
          </div>
        ) : (
          <div className="lp-actions">
            <Link href="/login" className="lp-login">Ingresar</Link>
            <ThemeToggle />
            <Link href="/login?modo=registro" className="btn">Probar gratis</Link>
          </div>
        )}
      </header>

      <main id="contenido">
        <section className="lp-hero">
          <div>
            <p className="lp-kicker">Software para camaroneras</p>
            <h1>Cada piscina bajo control, desde el celular y con o sin señal.</h1>
            <p className="lp-lead">{APP_NAME} reemplaza el cuaderno y las hojas de cálculo: tu equipo registra en el muelle y tú ves cada mañana qué piscina necesita atención y cuánto te cuesta cada libra.</p>
            <div className="lp-cta">
              <Link href="/login?modo=registro" className="btn btn-lg">Crear cuenta gratis</Link>
              {whatsapp ? <a href={whatsapp} className="btn btn-lg btn-ghost" target="_blank" rel="noopener noreferrer">Escríbenos por WhatsApp</a> : <a href="#funciones" className="btn btn-lg btn-ghost">Ver funciones</a>}
            </div>
            <p className="lp-note">Gratis hasta 3 piscinas. Sin tarjeta.</p>
          </div>
          <div className="lp-phone" aria-hidden="true">
            <div className="lp-screen">
              <p className="lp-screen-title">Inicio</p>
              <div className="lp-mini attention-mini"><span className="status rojo">Atender ya</span><span><b>P3</b> Oxígeno bajo: 2,4 mg/L</span></div>
              <div className="lp-mini rojo"><b>P3</b><span>64 días · 14,2 g · FCR 1,18</span></div>
              <div className="lp-mini amarillo"><b>P5</b><span>Último muestreo hace 12 días</span></div>
              <div className="lp-mini verde"><b>P1</b><span>52 días · 11,8 g · FCR 1,09</span></div>
              <div className="lp-mini verde"><b>P2</b><span>38 días · 7,5 g · FCR 1,02</span></div>
            </div>
          </div>
        </section>

        <section id="funciones" className="lp-section">
          <h2>Lo que necesitas para producir mejor</h2>
          <div className="lp-features">
            {FEATURES.map((f) => (
              <article key={f.title} className="lp-feature">
                <span className="lp-icon">{f.icon}</span>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="lp-section lp-steps-wrap">
          <h2>Empieza hoy en 3 pasos</h2>
          <ol className="lp-steps">
            <li><b>Crea tu cuenta</b> y registra tu camaronera. Toma un minuto.</li>
            <li><b>Agrega tus piscinas</b> con su área y registra la siembra de cada una.</li>
            <li><b>Invita a tu equipo</b>: desde ese día anotan en el celular y tú ves todo en el Inicio.</li>
          </ol>
        </section>

        <section id="precios" className="lp-section">
          <h2>Precios simples, por número de piscinas</h2>
          <div className="lp-plans">
            {((plans as Plan[] | null)?.length ? (plans as Plan[]) : FALLBACK_PLANS).map((p) => {
              const pr = price(p);
              return (
                <article key={p.code} className={`lp-plan${p.code === "basico" ? " featured" : ""}`}>
                  <h3>{p.name}</h3>
                  <p className="lp-price">{pr ?? "Consultar"}{pr && Number(p.price_month) > 0 && <small> / mes</small>}</p>
                  <p className="muted">Hasta {p.pond_limit} piscinas</p>
                  {p.description && !p.description.includes(`${p.pond_limit} piscinas`) && <p>{p.description}</p>}
                  <Link href="/login?modo=registro" className={`btn${p.code === "basico" ? "" : " btn-ghost"}`}>{p.code === "gratis" ? "Empezar gratis" : "Empezar"}</Link>
                </article>
              );
            })}
          </div>
          <p className="muted small">Todos los planes incluyen registro sin señal, alertas, reportes y usuarios sin costo adicional. Pago mensual por transferencia.</p>
        </section>

        <section id="preguntas" className="lp-section">
          <h2>Preguntas frecuentes</h2>
          <div className="lp-faq">
            {FAQ.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="lp-final">
          <h2>Prueba {APP_NAME} en tu camaronera</h2>
          <p>Crea tu cuenta, agrega tres piscinas y úsala con tu equipo. Sin costo.</p>
          <div className="lp-cta">
            <Link href="/login?modo=registro" className="btn btn-lg btn-light">Crear cuenta gratis</Link>
            {whatsapp && <a href={whatsapp} className="btn btn-lg btn-outline-light" target="_blank" rel="noopener noreferrer">WhatsApp</a>}
            {CONTACT_EMAIL && <a href={`mailto:${CONTACT_EMAIL}`} className="btn btn-lg btn-outline-light">{CONTACT_EMAIL}</a>}
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <BrandLogo size="sm" tone="light" slogan={false} />
        <span>Hecho en Ecuador para el sector camaronero.</span>
        <Link href="/login">Ingresar</Link>
      </footer>
    </div>
  );
}
