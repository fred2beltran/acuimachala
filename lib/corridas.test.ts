import { describe, expect, it } from "vitest";
import { corridaBloqueo, corridaCodigo, corridaNombre } from "./corridas";

describe("corridas", () => {
  it("nombra la corrida como el centro de costo", () => {
    expect(corridaNombre("80", 2, "2026-12-07")).toBe("CAM 80. PISCINA 02. CORRIDA 07-12-2026");
    expect(corridaNombre("63", 105, "2026-01-31")).toBe("CAM 63. PISCINA 105. CORRIDA 31-01-2026");
    expect(corridaNombre("12", 501, "2026-01-05")).toBe("CAM 12. PRE-CRIADERO 01. LOTE/CORRIDA 01-2026");
  });
  it("arma el código de nivel 4 con año y mes del inicio", () => {
    expect(corridaCodigo("80", 2, "2026-12-07")).toBe("1.80.002.2612");
  });
  it("bloquea corrida abierta, fecha futura y mismo mes", () => {
    const hoy = "2026-12-07";
    expect(corridaBloqueo({ open: false, months: [] }, "2026-12-01", hoy)).toBeNull();
    expect(corridaBloqueo({ open: true, months: [] }, "2026-12-01", hoy)).toMatch(/abierta/);
    expect(corridaBloqueo({ open: false, months: [] }, "2026-12-08", hoy)).toMatch(/futura/);
    expect(corridaBloqueo({ open: false, months: ["2026-12"] }, "2026-12-01", hoy)).toMatch(/mes/);
    expect(corridaBloqueo({ open: false, months: ["2026-11"] }, "2026-12-01", hoy)).toBeNull();
  });
});
