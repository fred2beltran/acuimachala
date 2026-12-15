import { describe, expect, it } from "vitest";
import { batchSources, DEFAULT_INTEGRACION, DEFAULT_TIDU, entryReference, integracionDe, isBatch, journalReference, toPedidoAsiento } from "./diarios-erp";

const S = { mode: "activo" as const, tidu: DEFAULT_TIDU, estado: "MY", integracion: DEFAULT_INTEGRACION };
const CONN = { erp_company: "1", erp_branch: "1" };
const LINES = [
  { line_no: 1, account_code: "1.2.03.01.001", account_name: "ANIMALES VIVOS", cost_center_code: "1.12.001.2612.30", debit: 80, credit: 0 },
  { line_no: 2, account_code: "1.1.03.01.001", account_name: "INV. MPD", cost_center_code: null, debit: 0, credit: 80 },
];

describe("diarios al ERP", () => {
  it("solo el descargo va en lote mensual", () => {
    expect(isBatch("descargo")).toBe(true);
    expect(isBatch("siembra") || isBatch("cosecha") || isBatch("prorrateo")).toBe(false);
  });
  it("la tabla de integración manda: cada tipo en línea o en lote", () => {
    const cfg = { integracion: integracionDe({ descargo: "linea", siembra: "lote", cosecha: "x", otro: "lote" }) };
    expect(isBatch("descargo", cfg)).toBe(false);
    expect(isBatch("siembra", cfg)).toBe(true);
    expect(isBatch("cosecha", cfg)).toBe(false);
    expect(batchSources(cfg)).toEqual(["siembra"]);
    expect(batchSources(null)).toEqual(["descargo"]);
  });
  it("referencia por tipo, mes y parte", () => {
    expect(journalReference("2026-12", "descargo", 1)).toBe("ACUIMACHALA DIARIO DESCARGO 2026-12");
    expect(journalReference("2026-12", "valor_razonable", 2)).toBe("ACUIMACHALA DIARIO VALOR RAZONABLE 2026-12 P2");
  });
  it("la referencia de un movimiento lleva su id: dos siembras con el mismo documento no se confunden", () => {
    const a = entryReference("siembra", "Siembra PISCINA 01", "11111111-1111-1111-1111-111111111111");
    const b = entryReference("siembra", "Siembra PISCINA 01", "22222222-2222-2222-2222-222222222222");
    expect(a).toBe("ACUIMACHALA SIEMBRA Siembra PISCINA 01 #11111111-1111-1111-1111-111111111111");
    expect(a).not.toBe(b);
    expect(entryReference("valor_razonable", "x".repeat(200), "22222222-2222-2222-2222-222222222222").length).toBeLessThanOrEqual(120);
  });
  it("arma el pedido con el tipo de diario del movimiento y el último día del mes", () => {
    const p = toPedidoAsiento(CONN, S, { month: "2026-12", source: "cosecha", part: 1, lines: LINES, cedula: "0924973191", preview: false });
    expect(typeof p).toBe("object");
    if (typeof p === "string") return;
    expect(p).toMatchObject({ tidu: "009", fecha: "2026-12-31", modo: "activo", estado: "MY", referencia: "ACUIMACHALA DIARIO COSECHA 2026-12" });
    expect(p.lineas[0]).toMatchObject({ cuenta: "1.2.03.01.001", centro: "1.12.001.2612.30", debe: 80, haber: 0, detalle: "Diario Cosecha 12/2026" });
  });
  it("un movimiento: su fecha, su documento y los comprobantes de inventario que mayoriza", () => {
    const p = toPedidoAsiento(CONN, S, { month: "2026-12", source: "siembra", part: 1, lines: LINES, cedula: "0924973191", preview: false,
      entry: { id: "e1", date: "2026-12-05", doc: "SI-000003", description: "Siembra P01" }, comprobantes: [{ transaccion: "C001", num_comp: 4390 }] });
    if (typeof p === "string") throw new Error(p);
    expect(p).toMatchObject({ tidu: "010", fecha: "2026-12-05", referencia: "ACUIMACHALA SIEMBRA SI-000003 #e1", documento: "SI-000003", transaccion: "C001",
      comprobantes: [{ transaccion: "C001", num_comp: 4390 }] });
    expect(p.detalle).toBe("Siembra · SI-000003 · Siembra P01 · Acuimachala");
  });
  it("no envía líneas sin cuenta", () => {
    const p = toPedidoAsiento(CONN, S, { month: "2026-12", source: "descargo", part: 1, lines: [{ ...LINES[0], account_code: null }, LINES[1]], cedula: "0924973191", preview: true });
    expect(p).toMatch(/sin cuenta/);
  });
});
