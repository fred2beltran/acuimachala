import { describe, expect, it } from "vitest";
import { computeCycleKpis, daysBetween, waterAlerts, GRAMS_PER_LB, type CycleData } from "./kpis";

const base: CycleData = {
  cycle: { stocking_date: "2026-09-01", larvae_stocked: 1_000_000, stocking_weight_g: 0, larvae_cost: 3500, closed_at: null },
  hectares: 10,
  feedings: [],
  samplings: [],
  harvests: [],
  expenses: [],
};

describe("daysBetween", () => {
  it("cuenta días de cultivo", () => {
    expect(daysBetween("2026-09-01", "2026-10-01")).toBe(30);
    expect(daysBetween("2026-10-01", "2026-09-01")).toBe(0);
  });
});

describe("computeCycleKpis", () => {
  it("sin muestreos: población = siembra, sin biomasa ni FCR", () => {
    const k = computeCycleKpis(base, "2026-09-11");
    expect(k.daysOfCulture).toBe(10);
    expect(k.population).toBe(1_000_000);
    expect(k.survivalPct).toBe(100);
    expect(k.biomassLb).toBe(0);
    expect(k.fcr).toBeNull();
    expect(k.costPerLb).toBeNull();
    expect(k.costPerHaDay).toBeCloseTo(35); // 3500 / 10 ha / 10 días
  });

  it("ciclo en curso con muestreos", () => {
    const d: CycleData = {
      ...base,
      feedings: [{ date: "2026-09-10", kg: 6000, cost: 7200 }, { date: "2026-10-10", kg: 4000, cost: 4800 }],
      samplings: [
        { date: "2026-10-01", avg_weight_g: 5, estimated_population: 900_000 },
        { date: "2026-10-15", avg_weight_g: 9, estimated_population: 850_000 },
      ],
      expenses: [{ amount: 1500 }],
    };
    const k = computeCycleKpis(d, "2026-10-31");
    expect(k.population).toBe(850_000);
    expect(k.survivalPct).toBeCloseTo(85);
    expect(k.avgWeightG).toBe(9);
    const lb = (850_000 * 9) / GRAMS_PER_LB;
    expect(k.biomassLb).toBeCloseTo(lb);
    expect(k.feedKg).toBe(10_000);
    expect(k.fcr).toBeCloseTo(10_000 / 7650); // 850.000 × 9 g = 7.650 kg
    expect(k.weeklyGrowthG).toBeCloseTo(2); // 4 g en 14 días
    expect(k.totalCost).toBe(3500 + 12_000 + 1500);
    expect(k.costPerLb).toBeCloseTo(17_000 / lb);
  });

  it("ciclo cerrado usa lo cosechado", () => {
    const d: CycleData = {
      ...base,
      cycle: { ...base.cycle, closed_at: "2026-12-10", stocking_weight_g: 0.01 },
      feedings: [{ date: "2026-10-01", kg: 20_000, cost: 24_000 }],
      samplings: [{ date: "2026-12-01", avg_weight_g: 20, estimated_population: 700_000 }],
      harvests: [
        { date: "2026-12-05", pounds: 10_000, price_per_lb: 2 },
        { date: "2026-12-10", pounds: 20_000, price_per_lb: 2.2 },
      ],
    };
    const k = computeCycleKpis(d, "2027-01-01");
    expect(k.daysOfCulture).toBe(100);
    expect(k.harvestedLb).toBe(30_000);
    expect(k.biomassLb).toBe(30_000);
    expect(k.revenue).toBeCloseTo(64_000);
    const gainedKg = 30_000 * (GRAMS_PER_LB / 1000) - 10; // 1M × 0.01 g = 10 kg sembrados
    expect(k.fcr).toBeCloseTo(20_000 / gainedKg);
    expect(k.costPerLb).toBeCloseTo(27_500 / 30_000);
    expect(k.margin).toBeCloseTo(64_000 - 27_500);
  });
});

describe("raleos (cosechas parciales)", () => {
  const conRaleo: CycleData = {
    ...base,
    feedings: [{ date: "2026-10-01", kg: 15_000, cost: 18_000 }],
    // raleo de 300.000 animales de 18 g; el muestreo posterior cuenta solo los que quedan
    harvests: [{ date: "2026-11-20", pounds: (300_000 * 18) / GRAMS_PER_LB, price_per_lb: 1.1, avg_weight_g: 18 }],
    samplings: [{ date: "2026-11-27", avg_weight_g: 20, estimated_population: 360_000 }],
  };

  it("ciclo abierto: la supervivencia, el FCR y el costo por libra incluyen lo raleado", () => {
    const k = computeCycleKpis(conRaleo, "2026-11-30");
    expect(k.survivalPct).toBeCloseTo(66); // 360.000 en pie + 300.000 raleados
    const standingLb = (360_000 * 20) / GRAMS_PER_LB;
    const raleoLb = (300_000 * 18) / GRAMS_PER_LB;
    expect(k.biomassLb).toBeCloseTo(standingLb);
    expect(k.fcr).toBeCloseTo(15_000 / (7200 + 5400));
    expect(k.costPerLb).toBeCloseTo((3500 + 18_000) / (standingLb + raleoLb));
  });

  it("un raleo anterior al último conteo no se cuenta dos veces", () => {
    const d = { ...conRaleo, samplings: [{ date: "2026-11-10", avg_weight_g: 17, estimated_population: 660_000 }] };
    expect(computeCycleKpis(d, "2026-11-30").survivalPct).toBeCloseTo(66);
  });

  it("ciclo cerrado: la supervivencia sale de los animales cosechados", () => {
    const d: CycleData = {
      ...conRaleo,
      cycle: { ...base.cycle, closed_at: "2026-12-10" },
      harvests: [...conRaleo.harvests, { date: "2026-12-10", pounds: (340_000 * 22) / GRAMS_PER_LB, price_per_lb: 1.3, avg_weight_g: 22 }],
    };
    expect(computeCycleKpis(d, "2026-12-31").survivalPct).toBeCloseTo(64);
  });
});

describe("waterAlerts", () => {
  it("marca solo lo que sale de rango", () => {
    const a = waterAlerts({ taken_at: "", oxygen_mg_l: 2.4, ph: 7.9, temp_c: 33, salinity_ppt: 20 });
    expect(a.map((x) => x.field)).toEqual(["oxygen", "temp"]);
  });
  it("ignora valores vacíos", () => {
    expect(waterAlerts({ taken_at: "", oxygen_mg_l: null, ph: null, temp_c: null, salinity_ppt: null })).toEqual([]);
  });
});
