// Versión de la app y migraciones de la base. Los valores los fija next.config.ts al compilar.

export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";
export const APP_COMMIT = process.env.NEXT_PUBLIC_APP_COMMIT ?? "";
/** «v0.9.0 · 1a2b3c4» (sin commit en desarrollo). */
export const versionLabel = (version = APP_VERSION, commit = APP_COMMIT) => `v${version}${commit ? ` · ${commit}` : ""}`;

export type Migration = { version: string; name: string };
/** "0026_modo_explicativo" → { version: "0026", name: "modo_explicativo" }. */
export function parseMigration(file: string): Migration | null {
  const m = /^(\d{4})_(.+?)(\.sql)?$/.exec(file.trim());
  return m ? { version: m[1], name: m[2] } : null;
}
export const migrationFiles = (list = process.env.APP_MIGRATIONS ?? ""): Migration[] =>
  list.split(",").map(parseMigration).filter((m): m is Migration => m != null);

/** Migraciones del repositorio que aún no están registradas como aplicadas en Supabase. */
export function pendingMigrations(files: Migration[], applied: Iterable<string>): Migration[] {
  const done = new Set(applied);
  return files.filter((f) => !done.has(f.version));
}
