import { describe, expect, it } from "vitest";
import { avgWeightG, checkTransfer, costToTransfer, pondKindLabel, previewTransfer, sharesPct, splitByWeight, transferLabel } from "./transferencias";

describe("transferencias", () => {
  it("caso 1: 1 a 1 lleva todo el costo", () => {
    const p = previewTransfer([{ origin: "pc1", dest: "p2", juveniles: "900000", pounds: "" }], "juveniles", new Map([["pc1", 2500]]));
    expect(p).toEqual([{ index: 0, origin: "pc1", dest: "p2", juveniles: 900000, pounds: null, pct: 100, cost: 2500 }]);
  });

  it("caso 2: 1 a 3 con redondeo, el último lleva el centavo", () => {
    expect(splitByWeight(1000, [1, 1, 1])).toEqual([333.33, 333.33, 333.34]);
    const p = previewTransfer(
      ["p3", "p4", "p5"].map((dest) => ({ origin: "pc2", dest, juveniles: "300000", pounds: "" })), "juveniles", new Map([["pc2", 1000]]));
    expect(p.map((l) => l.cost)).toEqual([333.33, 333.33, 333.34]);
    expect(p.reduce((a, l) => a + l.pct, 0)).toBeCloseTo(100, 9);
  });

  it("N a 1 y reparto por libras", () => {
    const p = previewTransfer([
      { origin: "a", dest: "p6", juveniles: "400000", pounds: "40" },
      { origin: "b", dest: "p6", juveniles: "350000", pounds: "38" },
    ], "libras", new Map([["a", 400], ["b", 400]]));
    expect(p.map((l) => [l.pct, l.cost])).toEqual([[100, 400], [100, 400]]);
    expect(splitByWeight(100, [60, 40])).toEqual([60, 40]);
    expect(sharesPct([1, 2])).toEqual([33.333333, 66.666667]);
  });

  it("sin costo (no administración) no muestra montos", () => {
    expect(previewTransfer([{ origin: "a", dest: "b", juveniles: "10", pounds: "" }], "juveniles")[0].cost).toBeNull();
  });

  it("revisa el formulario", () => {
    expect(checkTransfer({ date: "2026-12-08", basis: "juveniles", isFinal: true, lines: [] }, "2026-12-07")).toEqual(["La fecha no puede ser futura", "Agrega al menos un destino"]);
    expect(checkTransfer({ date: "2026-12-07", basis: "libras", isFinal: true, lines: [
      { origin: "a", dest: "b", juveniles: "10,5", pounds: "" },
      { origin: "a", dest: "b", juveniles: "10", pounds: "3" },
    ] }, "2026-12-07")).toEqual([
      "Línea 1: escribe los juveniles (número entero)", "Línea 1: escribe las libras", "Línea 2: ese pre-criadero y esa piscina ya están en otra línea",
    ]);
  });

  it("parcial y vaciado final (adendum)", () => {
    // Parcial: 400.000 de 1.000.000 disponibles se llevan el 40 % del saldo.
    expect(costToTransfer(1000, false, 400000, 1000000)).toBe(400);
    // Vaciado final con mortalidad: se va todo el saldo, repartido por lo pescado.
    expect(costToTransfer(900, true, 365000, 600000)).toBe(900);
    const p = previewTransfer([
      { origin: "pc5", dest: "p8", juveniles: "200000", pounds: "" },
      { origin: "pc5", dest: "p9", juveniles: "165000", pounds: "" },
    ], "juveniles", new Map([["pc5", 900]]), { isFinal: true });
    expect(p.map((l) => l.cost)).toEqual([493.15, 406.85]);
    const q = previewTransfer([{ origin: "pc5", dest: "p7", juveniles: "400000", pounds: "" }], "juveniles", new Map([["pc5", 1000]]), { isFinal: false, available: new Map([["pc5", 1000000]]) });
    expect(q[0].cost).toBe(400);
    expect(checkTransfer({ date: "2026-12-07", basis: "juveniles", isFinal: false, available: new Map([["a", 10]]), lines: [{ origin: "a", dest: "b", juveniles: "10", pounds: "" }] }, "2026-12-07"))
      .toEqual(["Ese pre-criadero tiene 10 juveniles disponibles: si pasan todos, es vaciado final"]);
    expect(checkTransfer({ date: "2026-12-07", basis: "juveniles", isFinal: null, lines: [{ origin: "a", dest: "b", juveniles: "10", pounds: "" }] }, "2026-12-07"))
      .toEqual(["Indica si es parcial o vaciado final"]);
  });

  it("nombres", () => {
    expect(transferLabel(7)).toBe("TRB-000007");
    expect(pondKindLabel("precriadero", 501)).toBe("Pre-criadero 01");
    expect(pondKindLabel("piscina", 2)).toBe("Piscina 02");
    expect(avgWeightG(1000, 1)).toBeCloseTo(0.4536, 4);
  });
});
