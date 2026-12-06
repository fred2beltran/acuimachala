import { describe, expect, it } from "vitest";
import { migrationFiles, parseMigration, pendingMigrations, versionLabel } from "./version";

describe("versión y migraciones", () => {
  it("arma la etiqueta de versión", () => {
    expect(versionLabel("0.9.0", "abc1234")).toBe("v0.9.0 · abc1234");
    expect(versionLabel("1.0.0", "")).toBe("v1.0.0");
  });
  it("lee el número y el nombre de cada migración", () => {
    expect(parseMigration("0026_modo_explicativo.sql")).toEqual({ version: "0026", name: "modo_explicativo" });
    expect(parseMigration("notas.txt")).toBeNull();
    expect(migrationFiles("0001_nucleo,0002_permisos").map((m) => m.version)).toEqual(["0001", "0002"]);
  });
  it("muestra las que faltan aplicar", () => {
    const files = migrationFiles("0024_diarios,0025_rendimiento,0026_modo,0027_registro");
    expect(pendingMigrations(files, ["0024", "0026", "0027"]).map((m) => m.version)).toEqual(["0025"]);
  });
});
