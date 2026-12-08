import type { NextConfig } from "next";
import { readdirSync } from "node:fs";
import pkg from "./package.json";

// Versión de la app (package.json) y commit desplegado (Vercel), visibles en el menú y en Ajustes.
// La lista de migraciones del repositorio permite mostrar en Ajustes cuáles faltan en Supabase.
const migrations = readdirSync("supabase/migrations").filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();

const nextConfig: NextConfig = {
  // Metadatos (título, descripción) siempre en <head> y no al final de la página: Lighthouse y los
  // buscadores los leen ahí. Son fijos, así que no retrasan la respuesta.
  htmlLimitedBots: /.*/,
  // Al volver a una opción del menú visitada hace menos de 30 s, el navegador la muestra al instante
  // en vez de pedirla de nuevo al servidor (Next 15 trae 0 s). Grabar algo (acciones del servidor con
  // revalidatePath) vacía esta memoria, así que lo recién registrado se ve igual.
  experimental: { staleTimes: { dynamic: 30 } },
  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version,
    NEXT_PUBLIC_APP_COMMIT: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7),
    APP_MIGRATIONS: migrations.map((f) => f.replace(/\.sql$/, "")).join(","),
  },
};
export default nextConfig;
