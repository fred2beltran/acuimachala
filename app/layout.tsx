import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { APP_NAME } from "@/lib/brand";
import { RegisterSW } from "@/components/RegisterSW";
import { SITE_URL } from "@/lib/site";

// Inter (licencia SIL OFL): muy legible en pantallas chicas y con cifras tabulares para métricas.
// Next la descarga al compilar y la sirve desde el mismo sitio (sin depender de Google al abrir la app).
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-sans" });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: APP_NAME, template: `%s · ${APP_NAME}` },
  description: "Gestión de camaroneras: piscinas, alimentación, calidad de agua, muestreos y costos, desde el celular y sin señal.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon-192.png", apple: "/icon-192.png" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0f766e" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={inter.variable}>
      <body>
        {children}
        <RegisterSW />
      </body>
    </html>
  );
}
