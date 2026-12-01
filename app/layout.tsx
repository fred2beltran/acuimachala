import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Inter, Plus_Jakarta_Sans } from "next/font/google";
import { APP_NAME } from "@/lib/brand";
import { RegisterSW } from "@/components/RegisterSW";
import { SITE_URL } from "@/lib/site";

// Inter (licencia SIL OFL): muy legible en pantallas chicas y con cifras tabulares para métricas.
// Next la descarga al compilar y la sirve desde el mismo sitio (sin depender de Google al abrir la app).
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-sans" });
// Plus Jakarta Sans (SIL OFL) para títulos y logotipo de la marca Pacífico; las cifras siguen en Inter.
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], display: "swap", weight: ["600", "700", "800"], variable: "--font-heading" });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: APP_NAME, template: `%s · ${APP_NAME}` },
  description: "Gestión de camaroneras: piscinas, alimentación, calidad de agua, muestreos y costos, desde el celular y sin señal.",
  manifest: "/manifest.webmanifest",
  icons: { icon: [{ url: "/icon.svg", type: "image/svg+xml" }, { url: "/icon-192.png", sizes: "192x192" }], apple: "/apple-icon.png" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0B2A4A" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={`${inter.variable} ${jakarta.variable}`} suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("zoraaqua-theme");if(t==="dark"||(t!== "light"&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.dataset.theme="dark";else document.documentElement.dataset.theme="light"}catch(e){document.documentElement.dataset.theme="light"}})();`,
          }}
        />
      </head>
      <body>
        {children}
        <RegisterSW />
      </body>
    </html>
  );
}
