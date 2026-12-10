import { describe, expect, it } from "vitest";
import { farmTotals, feedByDay, feedSignals, pctChange, survivalSignals } from "./dashboard";
import type { CycleKpis } from "./kpis";

const k = (o: Partial<CycleKpis>): CycleKpis => ({ daysOfCulture: 0, stocked: 0, densityPerM2: null, population: 0, populationSource: "conteo", survivalPct: 0, yieldLbHa: null, avgWeightG: null, biomassLb: 0, feedKg: 0, fcr: null, weeklyGrowthG: null, harvestedLb: 0, revenue: 0, totalCost: 0, costPerLb: null, costPerHaDay: null, margin: 0, ...o });
const days = (from: number, to: number, kg: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ date: `2026-11-${String(from + i).padStart(2, "0")}`, kg }));

describe("feedByDay", () => {
  it("rellena con ceros los días sin registro", () => {
    expect(feedByDay([{ date: "2026-11-29", kg: 5 }, { date: "2026-11-29", kg: 2 }], "2026-11-30", 3)).toEqual([
      { x: "2026-11-28", y: 0 }, { x: "2026-11-29", y: 7 }, { x: "2026-11-30", y: 0 },
    ]);
  });
});

describe("feedSignals", () => {
  it("sin avisos si se alimenta normal", () => expect(feedSignals(days(1, 30, 100), "2026-10-01", "2026-11-30")).toEqual([]));
  it("avisa días sin registro", () => expect(feedSignals(days(1, 26, 100), "2026-10-01", "2026-11-30")[0].reason).toBe("Sin registro de alimento hace 4 días"));
  it("avisa caída fuerte del consumo", () => {
    const s = feedSignals([...days(20, 29, 100), { date: "2026-11-30", kg: 50 }], "2026-10-01", "2026-11-30");
    expect(s[0].reason).toBe("Alimento bajó 50 % frente al promedio de 7 días");
  });
  it("no avisa en los primeros días del ciclo", () => expect(feedSignals([], "2026-11-29", "2026-11-30")).toEqual([]));
});

describe("survivalSignals", () => {
  it("rojo si cae 10 puntos o más", () => {
    const s = survivalSignals([{ date: "2026-11-01", estimated_population: 800 }, { date: "2026-11-15", estimated_population: 680 }], 1000);
    expect(s).toEqual([{ level: "rojo", reason: "Supervivencia cayó 12 puntos en el último muestreo" }]);
  });
  it("nada con una caída normal", () => expect(survivalSignals([{ date: "2026-11-01", estimated_population: 800 }, { date: "2026-11-15", estimated_population: 760 }], 1000)).toEqual([]));
});

describe("farmTotals", () => {
  it("pondera FCR y costo por lo producido y supervivencia por lo sembrado", () => {
    const t = farmTotals([
      { k: k({ feedKg: 1200, fcr: 1.2, totalCost: 1000, costPerLb: 1, biomassLb: 1000, survivalPct: 80, stocked: 1_000_000 }), hectares: 10 },
      { k: k({ feedKg: 300, fcr: 1.5, totalCost: 400, costPerLb: 2, biomassLb: 200, survivalPct: 50, stocked: 3_000_000 }), hectares: 5 },
      // sin conteo de población: no entra en la supervivencia
      { k: k({ survivalPct: null, stocked: 2_000_000 }), hectares: 8 },
    ]);
    expect(t.fcr).toBeCloseTo(1500 / 1200, 5); // 1000 + 200 kg ganados
    expect(t.costPerLb).toBeCloseTo(1400 / 1200, 5);
    // por larvas sembradas: (800.000 + 1.500.000) / 4.000.000
    expect(t.survivalPct).toBeCloseTo(57.5, 5);
  });
  it("libras por hectárea ponderadas por área, sin las piscinas sin dato", () => {
    const t = farmTotals([
      { k: k({ yieldLbHa: 2000 }), hectares: 10 },
      { k: k({ yieldLbHa: 500 }), hectares: 5 },
      { k: k({ yieldLbHa: null }), hectares: 8 },
    ]);
    expect(t.lbHa).toBeCloseTo((20_000 + 2_500) / 15, 5);
    expect(farmTotals([{ k: k({}), hectares: 3 }]).lbHa).toBeNull();
  });
  it("pctChange", () => { expect(pctChange(110, 100)).toBeCloseTo(10); expect(pctChange(5, 0)).toBeNull(); });
});

import { todoFor } from "./pond-status";
describe("todoFor", () => {
  it("da una acción para cada motivo del semáforo", () => {
    expect(todoFor("Oxígeno bajo: 2.5 mg/L (mín. 3)").accion).toBe("agua");
    expect(todoFor("Supervivencia cayó 20 puntos en el último muestreo").accion).toBe("muestreos");
    expect(todoFor("Alimento bajó 40 % frente al promedio de 7 días").text).toMatch(/charolas/);
    expect(todoFor("Sin registros de alimento").accion).toBe("alimento");
    expect(todoFor("Sin lecturas de agua").accion).toBe("agua");
    expect(todoFor("Último muestreo hace 12 días").accion).toBe("muestreos");
  });
});
