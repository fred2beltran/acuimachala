import type { NextConfig } from "next";
import { readdirSync } from "node:fs";
import pkg from "./package.json";

// Versión de la app (package.json) y commit desplegado (Vercel), visibles en el menú y en Ajustes.
// La lista de migraciones del repositorio permite mostrar en Ajustes cuáles faltan en Supabase.
const migrations = readdirSync("supabase/migrations").filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version,
    NEXT_PUBLIC_APP_COMMIT: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7),
    APP_MIGRATIONS: migrations.map((f) => f.replace(/\.sql$/, "")).join(","),
  },
};
export default nextConfig;
