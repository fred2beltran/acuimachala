import { describe, expect, it } from "vitest";
import { coincide, filasDiarios } from "./diarios-lista";
import type { Source } from "./diarios";

const e = (id: string, source: Source, o: Partial<{ status: string; exported_at: string | null; total_debit: number; total_credit: number; doc: string; missing: string }> = {}) => ({
  id, source, date: "2026-12-10", doc: o.doc ?? `DOC-${id}`, description: `Detalle ${id}`, status: o.status ?? "listo", missing: o.missing ?? null,
  total_debit: o.total_debit ?? 100, total_credit: o.total_credit ?? o.total_debit ?? 100, exported_at: o.exported_at ?? null,
});
const base = { month: "2026-12", to: "2026-12-31", erpOn: true, isBatch: (s: Source) => s === "descargo", journalOf: () => undefined, batchJournals: () => [] };

describe("filasDiarios", () => {
  it("descargo: una fila por mes en la vista Diarios y una por movimiento en la vista Movimientos", () => {
    const f = filasDiarios({ ...base, entries: [e("1", "descargo"), e("2", "descargo", { total_debit: 50 }), e("3", "siembra")] });
    const diario = f.find((x) => x.key === "diario-descargo")!;
    expect(diario).toMatchObject({ vista: "diario", valor: 150, estado: "pendiente", estadoTexto: "Por enviar", fecha: "2026-12-31", doc: "Diario Descargo de bodega 12/2026" });
    expect(f.filter((x) => x.source === "descargo" && x.vista === "movimiento")).toHaveLength(2);
    expect(f.find((x) => x.key === "mov-3")!.vista).toBe("ambas");
  });

  it("estados: en el ERP, faltan cuentas, no cuadra, anulado y asiento no mayorizado", () => {
    const j = (code: string, estado = "MY") => ({ asto_code: code, status: "enviado", info: { estado, estado_nombre: estado === "MY" ? "Mayorizado" : "Pendiente" } });
    const journals: Record<string, ReturnType<typeof j>> = { a: j("0511200000001"), e: j("0511200000002", "PE") };
    const f = filasDiarios({
      ...base, journalOf: (id) => journals[id],
      entries: [
        e("a", "siembra", { exported_at: "2026-12-11" }), e("b", "cosecha", { status: "incompleto", missing: "Sin cuenta de cosecha" }),
        e("c", "prorrateo", { total_debit: 10, total_credit: 9 }), e("d", "siembra", { status: "anulado" }), e("e", "siembra", { exported_at: "2026-12-11" }),
      ],
    });
    const by = (k: string) => f.find((x) => x.key === `mov-${k}`)!;
    expect(by("a")).toMatchObject({ estado: "erp", estadoTexto: "En el ERP", asiento: "0511200000001", asientoNota: "Mayorizado" });
    expect(by("b")).toMatchObject({ estado: "revisar", motivo: "Sin cuenta de cosecha" });
    expect(by("c")).toMatchObject({ estado: "revisar", estadoTexto: "No cuadra" });
    expect(by("d")).toMatchObject({ estado: "anulado" });
    expect(by("e")).toMatchObject({ estado: "revisar", estadoTexto: "Revisar en el ERP" });
  });

  it("descargo con partes y movimientos aún sin enviar", () => {
    const f = filasDiarios({
      ...base, batchJournals: () => [{ asto_code: "0101200000001", status: "enviado" }, { asto_code: "0101200000005", status: "enviado" }],
      entries: [e("1", "descargo", { exported_at: "2026-12-12" }), e("2", "descargo")],
    });
    expect(f.find((x) => x.key === "diario-descargo")).toMatchObject({ estado: "pendiente", asiento: "0101200000005", asientoNota: "2 partes", detalle: "2 movimientos del mes · 1 sin enviar" });
  });

  it("sin envío al ERP: Por exportar y Exportado", () => {
    const f = filasDiarios({ ...base, erpOn: false, entries: [e("1", "siembra"), e("2", "siembra", { exported_at: "2026-12-12" })] });
    expect(f.map((x) => x.estadoTexto)).toEqual(["Por exportar", "Exportado"]);
  });
});

describe("coincide", () => {
  it("busca sin tildes en documento, tipo, asiento y valor", () => {
    const [x] = filasDiarios({ ...base, entries: [e("1", "transferencia", { doc: "TRF-000123", total_debit: 1173.63 })] });
    expect(coincide(x, "trf-000123")).toBe(true);
    expect(coincide(x, "juveniles")).toBe(true);
    expect(coincide(x, "1173.63")).toBe(true);
    expect(coincide(x, "cosecha")).toBe(false);
  });
});
