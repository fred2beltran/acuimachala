import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { APP_NAME } from "@/lib/brand";
import { CONTACT_EMAIL, CONTACT_WHATSAPP, SITE_URL } from "@/lib/site";
import { supabaseServer } from "@/lib/supabase/server";
import { IconAdmin, IconField, IconHome, IconPlan, IconPonds, IconSettings, IconTeam } from "@/components/icons";

// Página pública de presentación (/bienvenida). La raíz (/) muestra el ingreso.
const DESC = "Sistema de gestión para camaroneras: registro de campo sin señal, alertas de calidad de agua, FCR, supervivencia y costo por libra de cada piscina. Integrable con tu ERP.";
export const metadata: Metadata = {
  title: { absolute: `${APP_NAME} · Gestión de camaroneras desde el celular` },
  description: DESC,
  alternates: { canonical: "/bienvenida" },
  openGraph: { title: `${APP_NAME} · Gestión de camaroneras`, description: DESC, url: `${SITE_URL}/bienvenida`, siteName: APP_NAME, locale: "es_EC", type: "website" },
};

const FEATURES = [
  { icon: <IconField />, title: "Registro en el muelle, sin señal", text: "El equipo anota alimento, agua y muestreos en el celular. Si no hay cobertura, se guarda en el teléfono y se envía solo al volver la señal." },
  { icon: <IconHome />, title: "Alertas de calidad de agua", text: "Cada mañana ves qué piscina necesita atención: oxígeno, pH o temperatura fuera del rango que definas con tu biólogo." },
  { icon: <IconPonds />, title: "Los números de cada ciclo", text: "Peso promedio, crecimiento semanal, supervivencia, biomasa, FCR, costo por libra y costo por hectárea y día, calculados al instante." },
  { icon: <IconPlan />, title: "Reportes en Excel y PDF", text: "Descarga todo el historial o imprime el reporte de un ciclo para el dueño, el banco o el comprador." },
  { icon: <IconTeam />, title: "Todo el equipo, con permisos", text: "Invita a administradores y personal de campo. El personal de campo registra a diario; los administradores además registran cosechas, gastos y cierres de ciclo." },
  { icon: <IconAdmin />, title: "Tus datos, solo tuyos", text: "Cada camaronera ve únicamente su información. Nada de hojas sueltas ni cuadernos que se mojan." },
];

const INTEGRATION = [
  { icon: <IconAdmin />, title: "Datos abiertos", text: "Toda la información queda en PostgreSQL con API REST y seguridad por empresa, lista para leerse desde otras plataformas." },
  { icon: <IconPlan />, title: "Conexión con tu ERP", text: "Cosechas, gastos, alimento y costos por ciclo pueden alimentar la contabilidad, inventario o compras de tu ERP." },
  { icon: <IconSettings />, title: "Un solo sistema, adaptable", text: "Un monolito sencillo de desplegar y mantener, que crece con módulos propios según lo que pida la operación." },
];

const FAQ = [
  { q: "¿Necesito instalar algo?", a: "No. Se abre en el navegador del celular o la computadora. En el celular puedes agregarla a la pantalla de inicio y se usa como una app." },
  { q: "¿Funciona en la camaronera sin internet?", a: "Sí, la pantalla Registrar guarda los registros en el teléfono y los envía cuando vuelve la señal. Para ver reportes y gráficos sí se necesita conexión." },
  { q: "¿Se puede conectar con nuestro ERP?", a: "Sí. Los datos viven en una base PostgreSQL con API REST, y todo el historial se exporta a Excel. Se puede leer desde un ERP, un sistema contable o una herramienta de reportes." },
  { q: "¿Se puede adaptar a nuestra operación?", a: "Sí. Es un solo sistema, propio, que se ajusta a los procesos de la camaronera: rangos de agua, roles del equipo, reportes y nuevos módulos." },
];

export default async function LandingPage() {
  const supabase = await supabaseServer();
  const { data: auth } = await supabase.auth.getUser();
  const signedIn = !!auth?.user;
  const whatsapp = CONTACT_WHATSAPP ? `https://wa.me/${CONTACT_WHATSAPP}?text=${encodeURIComponent(`Hola, quiero conocer ${APP_NAME} para mi camaronera.`)}` : null;

  return (
    <div className="lp">
      <a href="#contenido" className="skip-link">Saltar al contenido</a>
      <header className="lp-top">
        <Link href="/" className="lp-brand" title="Ir al inicio"><BrandLogo size="md" /></Link>
        <nav aria-label="Secciones">
          <a href="#funciones">Funciones</a>
          <a href="#integracion">Integración</a>
          <a href="#preguntas">Preguntas</a>
        </nav>
        {signedIn ? (
          <div className="lp-actions">
            <ThemeToggle />
            <Link href="/" className="btn">Ir a mi cuenta</Link>
          </div>
        ) : (
          <div className="lp-actions">
            <ThemeToggle />
            <Link href="/login" className="btn">Ingresar</Link>
          </div>
        )}
      </header>

      <main id="contenido">
        <section className="lp-hero">
          <div>
            <p className="lp-kicker">Sistema de gestión camaronera</p>
            <h1>Cada piscina bajo control, desde el celular y con o sin señal.</h1>
            <p className="lp-lead">{APP_NAME} reemplaza el cuaderno y las hojas de cálculo: el equipo registra en el muelle, la administración ve cada mañana qué piscina necesita atención y cuánto cuesta cada libra, y los datos pueden integrarse con el ERP de la empresa.</p>
            <div className="lp-cta">
              <Link href="/login" className="btn btn-lg">Ingresar</Link>
              {whatsapp ? <a href={whatsapp} className="btn btn-lg btn-ghost" target="_blank" rel="noopener noreferrer">Escríbenos por WhatsApp</a> : <a href="#funciones" className="btn btn-lg btn-ghost">Ver funciones</a>}
            </div>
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
          <h2>Puesta en marcha en 3 pasos</h2>
          <ol className="lp-steps">
            <li><b>Registra la camaronera</b> con un usuario administrador. Toma un minuto.</li>
            <li><b>Agrega tus piscinas</b> con su área y registra la siembra de cada una.</li>
            <li><b>Invita al equipo</b>: desde ese día anotan en el celular y la administración ve todo en el Inicio.</li>
          </ol>
        </section>

        <section id="integracion" className="lp-section">
          <h2>Hecho para integrarse</h2>
          <div className="lp-features">
            {INTEGRATION.map((f) => (
              <article key={f.title} className="lp-feature">
                <span className="lp-icon">{f.icon}</span>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </article>
            ))}
          </div>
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
          <h2>{APP_NAME} en tu operación</h2>
          <p>Ingresa con tu usuario o escríbenos para adaptarlo e integrarlo con tus sistemas.</p>
          <div className="lp-cta">
            <Link href="/login" className="btn btn-lg btn-light">Ingresar</Link>
            {whatsapp && <a href={whatsapp} className="btn btn-lg btn-outline-light" target="_blank" rel="noopener noreferrer">WhatsApp</a>}
            {CONTACT_EMAIL && <a href={`mailto:${CONTACT_EMAIL}`} className="btn btn-lg btn-outline-light">{CONTACT_EMAIL}</a>}
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <BrandLogo size="sm" tone="light" slogan={false} />
        <span>Hecho en Ecuador para el sector camaronero.</span>
        <Link href="/login?modo=registro">Registrar camaronera</Link>
      </footer>
    </div>
  );
}
