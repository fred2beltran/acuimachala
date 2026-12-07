import { describe, expect, it } from "vitest";
import { computeCycleKpis, type CycleData } from "./kpis";
import { farmTotals } from "./dashboard";
import { ejemplosCiclo, ejemplosFinca, feedWeeks } from "./ejemplos";

const base: CycleData = {
  cycle: { stocking_date: "2026-09-01", larvae_stocked: 800_000, stocking_weight_g: 0, larvae_cost: 1600, closed_at: null },
  hectares: 8,
  feedings: [],
  samplings: [],
  harvests: [],
  expenses: [],
};
const today = "2026-12-07";

describe("ejemplosCiclo", () => {
  it("sin registros solo da los que no dependen de muestreos (fijos para el resto)", () => {
    const e = ejemplosCiclo(base, computeCycleKpis(base, today));
    expect(e.biomasa).toBeUndefined();
    expect(e.fcr).toBeUndefined();
    expect(e.supervivencia).toBeUndefined();
    expect(e.crecimiento).toBeUndefined();
    expect(e.densidad).toBe("800.000 larvas en 8,00 ha (80.000 m²) → 800.000 ÷ 80.000 = 10,0 por m².");
  });

  it("hace la cuenta con los números reales y da el mismo valor del indicador", () => {
    const d: CycleData = {
      ...base,
      feedings: [{ date: "2026-11-28", kg: 4000, cost: 6000 }, { date: "2026-12-05", kg: 2000, cost: 3000 }],
      samplings: [
        { date: "2026-11-24", avg_weight_g: 10, estimated_population: null },
        { date: "2026-12-01", avg_weight_g: 11.8, estimated_population: 412_000 },
      ],
    };
    const k = computeCycleKpis(d, today);
    const e = ejemplosCiclo(d, k, { ...feedWeeks(d.feedings, today) });
    expect(e.biomasa).toBe("412.000 camarones × 11,8 g = 4.861.600 g ÷ 453,6 = 10.718 lb.");
    expect(Math.round(k.biomassLb)).toBe(10718);
    expect(e.supervivencia).toBe("Sembraste 800.000 y el conteo da 412.000 → 412.000 ÷ 800.000 × 100 = 51,5 %.");
    expect(e.crecimiento).toContain("(11,8 − 10,0) ÷ 7 días × 7 = 1,80 g por semana");
    expect(e.fcr).toContain(`6.000 ÷ 4.862 = ${k.fcr!.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    expect(e.alimento).toBe("2 registros de alimento suman 6.000 kg.");
    expect(e.alimento7).toBe("Esta semana 2.000 kg y la anterior 4.000 kg → ▼ −50 %.");
    expect(e.costoTotal).toBe("larva 1.600 + alimento 9.000 = USD 10.600.");
    expect(e.margen).toMatch(/^USD 0 − USD 10\.600 = USD .10\.600\.$/);
  });

  it("ciclo cerrado: biomasa y población salen de lo cosechado", () => {
    const d: CycleData = {
      ...base,
      cycle: { ...base.cycle, closed_at: "2026-12-01" },
      samplings: [{ date: "2026-11-20", avg_weight_g: 20, estimated_population: null }],
      harvests: [{ date: "2026-12-01", pounds: 10_000, price_per_lb: 1.2, avg_weight_g: 20 }],
    };
    const e = ejemplosCiclo(d, computeCycleKpis(d, today));
    expect(e.biomasa).toBe("Ciclo cerrado: cosechado 10.000 lb.");
    expect(e.poblacion).toMatch(/^10\.000 lb × 453,6 ÷ 20,0 g = 226\.796 camarones cosechados\.$/);
    expect(e.ventas).toBe("10.000 lb × USD 1,20 = USD 12.000.");
  });
});

describe("ejemplosFinca", () => {
  it("suma las piscinas", () => {
    const k1 = computeCycleKpis({ ...base, samplings: [{ date: "2026-12-01", avg_weight_g: 10, estimated_population: 400_000 }], feedings: [{ date: "2026-12-01", kg: 3000, cost: 0 }] }, today);
    const k2 = computeCycleKpis({ ...base, samplings: [{ date: "2026-12-01", avg_weight_g: 12, estimated_population: 500_000 }], feedings: [{ date: "2026-12-01", kg: 5000, cost: 0 }] }, today);
    const rows = [{ pond: "P01", k: k1, hectares: 8 }, { pond: "P02", k: k2, hectares: 8 }];
    const t = farmTotals(rows);
    const e = ejemplosFinca(rows, t, 0, 0);
    expect(e.biomasa).toBe(`P01 8.818 + P02 13.228 = ${Math.round(t.biomassLb).toLocaleString("es-EC")} lb.`);
    expect(e.supervivencia).toBe("Piscinas con conteo: 900.000 vivos ÷ 1.600.000 sembrados × 100 = 56,3 %.");
    expect(e.fcr).toMatch(/^Alimento de las piscinas 8\.000 kg ÷ camarón ganado 10\.000 kg = 0,80\.$/);
    expect(e.alimento7).toBeUndefined();
  });
});
