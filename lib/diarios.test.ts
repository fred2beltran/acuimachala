import { describe, expect, it } from "vitest";
import { entryStatus, entryTotals, monthRange } from "./diarios";

describe("monthRange", () => {
  it("primer y último día del mes", () => {
    expect(monthRange("2026-02")).toEqual({ month: "2026-02", from: "2026-02-01", to: "2026-02-28" });
    expect(monthRange("2028-02-15")).toMatchObject({ to: "2028-02-29" });
    expect(monthRange("2026-12")).toMatchObject({ to: "2026-12-31" });
  });
  it("sin valor usa el mes de hoy", () => {
    expect(monthRange("", "2026-12-05").month).toBe("2026-12");
  });
});

describe("entryTotals", () => {
  it("partida doble del asiento modelo", () => {
    expect(entryTotals([{ debit: "1000.00", credit: 0 }, { debit: 0, credit: 1000 }])).toEqual({ debit: 1000, credit: 1000, balanced: true });
    expect(entryTotals([{ debit: 0.1, credit: 0 }, { debit: 0.2, credit: 0 }, { debit: 0, credit: 0.3 }]).balanced).toBe(true);
    expect(entryTotals([{ debit: 10, credit: 0 }]).balanced).toBe(false);
  });
});

describe("entryStatus", () => {
  it("exportado manda sobre el estado", () => {
    expect(entryStatus({ status: "listo", exported_at: "2026-12-05" }).text).toBe("Exportado");
    expect(entryStatus({ status: "incompleto", exported_at: null }).cls).toBe("amarillo");
  });
});
