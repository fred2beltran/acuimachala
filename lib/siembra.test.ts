import { describe, expect, it } from "vitest";
import { checkSowing, countsLarvae, isLarvaLine, larvaItems, type SowingForm } from "./siembra";
import type { StockItem } from "./bodega";

const item = (p: Partial<StockItem>): StockItem => ({ code: "L1", name: "LARVA PL12", line: "01-ACTIVOS BIOLOGICOS", erpStock: 500000, unit: "saco", unitName: "UNIDAD", unitCost: 0.0021, ...p });
const form = (p: Partial<SowingForm> = {}): SowingForm => ({ date: "2026-12-04", warehouse_id: "w", farm_id: "", pond_id: "p1", item_code: "L1", qty: "300000", larvae: "", weight_g: "", hatchery: "", ...p });
const opts = { today: "2026-12-04", freePonds: new Map([["p1", "f1"]]) };

describe("siembra", () => {
  it("filtra la línea 01-ACTIVOS BIOLOGICOS", () => {
    expect(isLarvaLine("01-ACTIVOS BIOLOGICOS")).toBe(true);
    expect(isLarvaLine(" 01 - Activos Biológicos ")).toBe(true);
    expect(isLarvaLine("ACTIVOS BIOLOGICOS")).toBe(true);
    expect(isLarvaLine("02-ALIMENTOS")).toBe(false);
    expect(isLarvaLine(null)).toBe(false);
    expect(larvaItems([item({}), item({ code: "A", line: "02-ALIMENTOS" })]).map((i) => i.code)).toEqual(["L1"]);
  });

  it("con unidad por larva, las larvas son la cantidad y el total es cantidad × costo del ERP", () => {
    expect(countsLarvae("UNIDAD")).toBe(true);
    expect(countsLarvae("MILLAR")).toBe(false);
    const c = checkSowing(form(), new Map([["L1", item({})]]), opts);
    expect(c.errors).toEqual([]);
    expect(c.larvae).toBe(300000);
    expect(c.usd).toBe(630);
  });

  it("con otra unidad pide las larvas, sin convertir", () => {
    const it2 = item({ unitName: "MILLAR", erpStock: 800, unitCost: 2.1 });
    expect(checkSowing(form({ qty: "300" }), new Map([["L1", it2]]), opts).field.larvae).toBe("Escribe las larvas sembradas");
    const ok = checkSowing(form({ qty: "300", larvae: "300000" }), new Map([["L1", it2]]), opts);
    expect(ok.errors).toEqual([]);
    expect(ok.usd).toBe(630);
  });

  it("bloquea stock insuficiente, otra línea y piscina con corrida", () => {
    expect(checkSowing(form({ qty: "600000" }), new Map([["L1", item({})]]), opts).field.qty).toMatch(/Stock insuficiente/);
    expect(checkSowing(form(), new Map([["L1", item({ line: "02-ALIMENTOS" })]]), opts).field.item_code).toMatch(/no es de la línea/);
    expect(checkSowing(form({ pond_id: "p2" }), new Map([["L1", item({})]]), opts).field.pond_id).toMatch(/corrida abierta/);
    expect(checkSowing(form({ farm_id: "f2" }), new Map([["L1", item({})]]), opts).field.pond_id).toMatch(/camaronera/);
    expect(checkSowing(form({ date: "2026-12-10" }), new Map([["L1", item({})]]), opts).field.date).toMatch(/futura/);
  });

  it("no siembra antes del inicio de la corrida", () => {
    const starts = new Map([["p1", "2026-12-03"]]);
    expect(checkSowing(form({ date: "2026-12-02" }), new Map([["L1", item({})]]), { ...opts, starts }).field.date).toMatch(/empezó el 03\/12\/2026/);
    expect(checkSowing(form({ date: "2026-12-03" }), new Map([["L1", item({})]]), { ...opts, starts }).field.date).toBeUndefined();
  });
});
