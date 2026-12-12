import { describe, expect, it } from "vitest";
import { computeCycleKpis, type CycleData } from "./kpis";
import { corridaProd, librasPorTipo, resumenCosechas, sumarCorridas, type CosechaProd } from "./produccion";

const base = (over: Partial<CycleData> = {}, closed: string | null = "2026-06-09"): CycleData => ({
  cycle: { stocking_date: "2026-03-01", larvae_stocked: 800_000, stocking_weight_g: 0.01, larvae_cost: 1000, closed_at: closed },
  hectares: 8,
  feedings: [{ date: "2026-04-01", kg: 12_000, cost: 9000 }],
  samplings: [{ date: "2026-05-01", avg_weight_g: 12, estimated_population: 600_000 }, { date: "2026-05-08", avg_weight_g: 13.4, estimated_population: null }],
  harvests: [],
  expenses: [],
  ...over,
});

describe("librasPorTipo", () => {
  it("separa entero/cola y raleo/final; sin datos cuenta como entero y raleo", () => {
    const t = librasPorTipo([
      { date: "2026-05-01", pounds: 3000, harvest_type: "raleo", presentation: "entero" },
      { date: "2026-06-01", pounds: 12000, harvest_type: "final", presentation: "entero" },
      { date: "2026-06-01", pounds: 800, harvest_type: "final", presentation: "cola" },
      { date: "2026-04-01", pounds: 200 },
    ]);
    expect(t).toMatchObject({ total: 16000, entero: 15200, cola: 800, final: 12800, raleo: 3200, finales: 2, raleos: 2 });
  });
});

describe("corridaProd", () => {
  it("corrida cerrada: produce lo cosechado, lb/ha/día y crecimiento de toda la corrida", () => {
    const hs: CosechaProd[] = [{ date: "2026-06-09", pounds: 16_000, harvest_type: "final", presentation: "entero", avg_weight_g: 20 }];
    const d = base({ harvests: hs.map((h) => ({ date: h.date, pounds: h.pounds, price_per_lb: 0, avg_weight_g: h.avg_weight_g })) });
    const k = computeCycleKpis(d, "2026-12-12");
    const c = corridaProd(d, k, hs);
    expect(c.days).toBe(100);
    expect(c.producedLb).toBe(16_000);
    expect(c.lbHa).toBe(2000);
    expect(c.lbHaDia).toBe(20);
    expect(c.avgWeightG).toBeCloseTo(20, 5);
    expect(c.weeklyGrowthG).toBeCloseTo(((20 - 0.01) / 100) * 7, 5);
    expect(c.lbEntero).toBe(16_000);
    expect(c.gainKg).toBeGreaterThan(0);
  });

  it("corrida abierta: en pie + cosechado y crecimiento entre los dos últimos muestreos", () => {
    const d = base({}, null);
    const k = computeCycleKpis(d, "2026-05-10");
    const c = corridaProd(d, k, []);
    expect(c.closed).toBe(false);
    expect(c.producedLb).toBeCloseTo(k.biomassLb, 5);
    expect(c.weeklyGrowthG).toBeCloseTo(1.4, 5);
  });
});

describe("sumarCorridas", () => {
  const row = (o: Partial<ReturnType<typeof corridaProd>>) => ({
    closed: true, days: 100, hectares: 10, stocked: 1_000_000, densityPerM2: 10, survivalPct: 60, avgWeightG: 20, weeklyGrowthG: 1.4,
    feedKg: 10_000, gainKg: 8_000, fcr: 1.25, biomassLb: 0, harvestedLb: 20_000, lbEntero: 20_000, lbCola: 0, lbRaleo: 0, lbFinal: 20_000,
    raleos: 0, finales: 1, producedLb: 20_000, lbHa: 2000, lbHaDia: 20, totalCost: 16_000, costPerLb: 0.8, ...o,
  });

  it("pondera en vez de promediar promedios", () => {
    const t = sumarCorridas([
      row({}),
      row({ hectares: 5, days: 50, stocked: 500_000, survivalPct: 80, feedKg: 3000, gainKg: 3000, harvestedLb: 5000, producedLb: 5000, totalCost: 5000, avgWeightG: 10 }),
    ]);
    expect(t.corridas).toBe(2);
    expect(t.survivalPct).toBeCloseTo(((600_000 + 400_000) / 1_500_000) * 100, 5);
    expect(t.fcr).toBeCloseTo(13_000 / 11_000, 5);
    expect(t.lbHa).toBeCloseTo(25_000 / 15, 5);
    expect(t.lbHaDia).toBeCloseTo(25_000 / (10 * 100 + 5 * 50), 5);
    expect(t.costPerLb).toBeCloseTo(21_000 / 25_000, 5);
    expect(t.avgWeightG).toBeCloseTo((20 * 20_000 + 10 * 5000) / 25_000, 5);
    expect(t.days).toBe(75);
  });

  it("sin conteo ni FCR deja vacío en vez de cero", () => {
    const t = sumarCorridas([row({ survivalPct: null, fcr: null, gainKg: null })]);
    expect(t.survivalPct).toBeNull();
    expect(t.fcr).toBeNull();
    expect(sumarCorridas([]).lbHa).toBeNull();
  });
});

describe("resumenCosechas", () => {
  it("peso por animales, talla y costo solo de las valoradas", () => {
    const r = resumenCosechas([
      { date: "2026-06-01", pounds: 10_000, avg_weight_g: 20, cost: 8000, harvest_type: "final" },
      { date: "2026-05-01", pounds: 5000, avg_weight_g: 25, cost: null },
    ]);
    const animals = (10_000 * 453.592) / 20 + (5000 * 453.592) / 25;
    expect(r.avgWeightG).toBeCloseTo((15_000 * 453.592) / animals, 5);
    expect(r.talla).toBeCloseTo(453.592 / r.avgWeightG!, 5);
    expect(r.costPerLb).toBeCloseTo(0.8, 5);
    expect(r.valuedLb).toBe(10_000);
    expect(r.cosechas).toBe(2);
  });
});
