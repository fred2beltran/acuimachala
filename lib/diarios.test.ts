import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { consolidateMonth, entryStatus, entryTotals, isSource, journalsBySource, monthDoc, monthRange, monthStatus, SOURCES, sourceDoc } from "./diarios";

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

describe("consolidateMonth", () => {
  it("suma el mes: debe por cuenta y centro, haber sin centro por cuenta", () => {
    const L = (a: string, cc: string | null, d: number, c: number) => ({ account_code: a, account_name: a === "1.1.03.01.001" ? "INV" : "AVC", cost_center_code: cc, debit: d, credit: c });
    const out = consolidateMonth([
      L("1.2.03.01.001", "1.12.002.2601.20", 1000, 0), L("1.1.03.01.001", null, 0, 1000),
      L("1.2.03.01.001", "1.12.002.2601.30", 100.55, 0), L("1.2.03.01.001", "1.12.002.2601.20", 50, 0), L("1.1.03.01.001", null, 0, 150.55),
    ]);
    expect(out).toEqual([
      { line_no: 1, account_code: "1.2.03.01.001", account_name: "AVC", cost_center_code: "1.12.002.2601.20", debit: 1050, credit: 0 },
      { line_no: 2, account_code: "1.2.03.01.001", account_name: "AVC", cost_center_code: "1.12.002.2601.30", debit: 100.55, credit: 0 },
      { line_no: 3, account_code: "1.1.03.01.001", account_name: "INV", cost_center_code: null, debit: 0, credit: 1150.55 },
    ]);
  });
  it("orden numérico de centros (2601.9 antes que 2601.10)", () => {
    const out = consolidateMonth([
      { account_code: "1", account_name: null, cost_center_code: "1.12.010", debit: 1, credit: 0 },
      { account_code: "1", account_name: null, cost_center_code: "1.12.9", debit: 1, credit: 0 },
    ]);
    expect(out.map((l) => l.cost_center_code)).toEqual(["1.12.9", "1.12.010"]);
  });
});

describe("monthStatus", () => {
  it("incompleto si algún movimiento vivo lo está", () => {
    expect(monthStatus([{ status: "listo", exported_at: null }, { status: "incompleto", exported_at: null }]).text).toBe("Incompleto");
    expect(monthStatus([{ status: "listo", exported_at: null }, { status: "anulado", exported_at: null }]).text).toBe("Listo");
    expect(monthStatus([{ status: "listo", exported_at: "x" }]).text).toBe("Exportado");
    expect(monthStatus([]).text).toBe("Sin movimientos");
  });
  it("monthDoc", () => expect(monthDoc("2026-12")).toBe("Diario 12/2026"));
});

describe("diarios por tipo de movimiento", () => {
  const L = (source: string, a: string, cc: string | null, d: number, c: number) => ({ source, account_code: a, account_name: null, cost_center_code: cc, debit: d, credit: c });
  it("un diario por tipo, en el orden descargo, siembra, …, prorrateo, cada uno cuadrado", () => {
    const out = journalsBySource([
      L("prorrateo", "1.2.03.01.001", "1.12.001.2611.30", 294.39, 0), L("prorrateo", "5.1.01.04.022", null, 0, 294.39),
      L("descargo", "1.2.03.01.001", "1.12.001.2611.30", 239.4, 0), L("descargo", "1.1.03.01.001", null, 0, 239.4),
      L("siembra", "1.2.03.01.001", "1.12.001.2611.20", 1632.8, 0), L("siembra", "1.1.03.01.001", null, 0, 1632.8),
      L("descargo", "1.2.03.01.001", "1.12.001.2611.30", 255.36, 0), L("descargo", "1.1.03.01.001", null, 0, 255.36),
    ]);
    expect(out.map((d) => d.source)).toEqual(["descargo", "siembra", "prorrateo"]);
    expect(out[0].lines).toEqual([
      { line_no: 1, account_code: "1.2.03.01.001", account_name: null, cost_center_code: "1.12.001.2611.30", debit: 494.76, credit: 0 },
      { line_no: 2, account_code: "1.1.03.01.001", account_name: null, cost_center_code: null, debit: 0, credit: 494.76 },
    ]);
    for (const d of out) expect(entryTotals(d.lines).balanced).toBe(true);
  });
  it("el haber conserva su centro de costo (transferencias)", () => {
    const [d] = journalsBySource([
      L("transferencia", "1.2.03.01.002", "1.12.010.2611.20", 100, 0), L("transferencia", "1.2.03.01.003", "1.12.501.2610.40", 0, 60),
      L("transferencia", "1.2.03.01.003", "1.12.502.2610.40", 0, 40),
    ]);
    expect(d.lines.filter((l) => l.credit).map((l) => [l.cost_center_code, l.credit])).toEqual([["1.12.501.2610.40", 60], ["1.12.502.2610.40", 40]]);
  });
  it("sourceDoc e isSource", () => {
    expect(sourceDoc("2026-12", "descargo")).toBe("Diario Descargo de bodega 12/2026");
    expect(isSource("prorrateo")).toBe(true);
    expect(isSource("otro")).toBe(false);
  });
  it("accounting_rebuild en migración 0068 cubre todos los SOURCES canónicos", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/0068_indices_rls_performance.sql"), "utf8");
    for (const src of Object.keys(SOURCES)) {
      expect(sql).toContain(`'${src}' = any(p_sources)`);
    }
  });
});
