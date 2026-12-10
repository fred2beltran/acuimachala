import { describe, expect, it } from "vitest";
import { countPerLb, DEFAULT_HARVEST_TARGET_G, harvestProjection, harvestTarget } from "./proyeccion";

describe("countPerLb", () => {
  it("camarones por libra con el peso promedio", () => expect(countPerLb(12)).toBeCloseTo(453.592 / 12, 5));
  it("sin peso no hay talla", () => { expect(countPerLb(null)).toBeNull(); expect(countPerLb(0)).toBeNull(); });
});

describe("harvestTarget", () => {
  it("usa el valor cargado si es válido", () => expect(harvestTarget("22.5")).toBe(22.5));
  it("vuelve al de por defecto si falta o está fuera de rango", () => {
    expect(harvestTarget(null)).toBe(DEFAULT_HARVEST_TARGET_G);
    expect(harvestTarget(0)).toBe(DEFAULT_HARVEST_TARGET_G);
    expect(harvestTarget(80)).toBe(DEFAULT_HARVEST_TARGET_G);
  });
});

describe("harvestProjection", () => {
  const base = { targetG: 20, today: "2026-12-10", lastSamplingDate: "2026-12-08" };
  it("estima la fecha desde el último muestreo con el crecimiento semanal", () => {
    // faltan 8 g a 1,4 g/sem → 40 días desde el 8 de diciembre
    expect(harvestProjection({ ...base, avgWeightG: 12, weeklyGrowthG: 1.4 })).toEqual({ kind: "fecha", targetG: 20, date: "2027-01-17", daysLeft: 38 });
  });
  it("lista si ya llegó al peso objetivo", () => expect(harvestProjection({ ...base, avgWeightG: 21, weeklyGrowthG: 1 }).kind).toBe("lista"));
  it("sin datos si falta peso, crecimiento o no crece", () => {
    expect(harvestProjection({ ...base, avgWeightG: null, weeklyGrowthG: null }).kind).toBe("sin-datos");
    expect(harvestProjection({ ...base, avgWeightG: 10, weeklyGrowthG: null }).kind).toBe("sin-datos");
    expect(harvestProjection({ ...base, avgWeightG: 10, weeklyGrowthG: -0.2 }).kind).toBe("sin-datos");
  });
  it("una fecha ya pasada queda con 0 días", () => {
    const p = harvestProjection({ ...base, today: "2027-03-01", avgWeightG: 19, weeklyGrowthG: 1.4 });
    expect(p.kind === "fecha" && p.daysLeft).toBe(0);
  });
});
