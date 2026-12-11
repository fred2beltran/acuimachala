import { describe, expect, it } from "vitest";
import { buildRecord, categoryLabel, docLabel, isMissingColumn, samplingChoice, samplingDerived, withoutDetail, type RecordContext } from "./registro";

const ctx: RecordContext = { today: "2026-12-03", stockingDate: "2026-10-01", larvaeStocked: 1_000_000, hectares: 10, lastWeightG: 10, lastSamplingDate: "2026-11-26" };

describe("fechas", () => {
  it("rechaza fechas futuras y anteriores a la siembra", () => {
    expect(buildRecord("feedings", { date: "2026-12-10", kg: "200" }, ctx).error).toMatch(/futuro/);
    expect(buildRecord("feedings", { date: "2026-09-01", kg: "200" }, ctx).error).toMatch(/siembra/);
    expect(buildRecord("feedings", { date: "2026-12-03", kg: "200" }, ctx).row).toBeTruthy();
  });
});

describe("alimentación", () => {
  it("rechaza kg imposibles por hectárea y avisa lo raro", () => {
    expect(buildRecord("feedings", { date: "2026-12-03", kg: "9000" }, ctx).error).toMatch(/kg\/ha/);
    expect(buildRecord("feedings", { date: "2026-12-03", kg: "2000" }, ctx).warnings[0]).toMatch(/por hectárea/);
    expect(buildRecord("feedings", { date: "2026-12-03", kg: "300" }, ctx).warnings).toEqual([]);
  });
  it("avisa si el costo parece precio por kg", () => {
    const r = buildRecord("feedings", { date: "2026-12-03", kg: "300", cost: "1,2" }, ctx);
    expect(r.row).toBeTruthy();
    expect(r.warnings[0]).toMatch(/por kg/);
  });
});

describe("calidad de agua", () => {
  it("rechaza valores imposibles", () => {
    expect(buildRecord("water_readings", { taken_at: "2026-12-03T05:30", ph: "78" }, ctx).error).toMatch(/pH/);
    expect(buildRecord("water_readings", { taken_at: "2026-12-03T05:30", oxygen_mg_l: "-1" }, ctx).error).toMatch(/Oxígeno/);
  });
  it("avisa lo poco común y el oxígeno bajo", () => {
    const r = buildRecord("water_readings", { taken_at: "2026-12-03T05:30", oxygen_mg_l: "2,5", temp_c: "38" }, ctx);
    expect(r.row).toMatchObject({ oxygen_mg_l: 2.5, temp_c: 38 });
    expect(r.warnings.some((w) => /mínimo/.test(w))).toBe(true);
    expect(r.warnings.some((w) => /Temperatura/.test(w))).toBe(true);
  });
});

describe("muestreo (grameo y población)", () => {
  it("calcula el peso promedio de la muestra", () => {
    const r = buildRecord("samplings", { date: "2026-12-03", sample_count: "100", sample_weight_g: "1150" }, ctx);
    expect(r.error).toBeUndefined();
    expect(r.row).toMatchObject({ avg_weight_g: 11.5, sample_count: 100, sample_weight_g: 1150, mortality_count: 0 });
    expect(r.row).not.toHaveProperty("cast_count");
  });
  it("estima la población con la atarraya", () => {
    // 1.200 animales en 12 lances de 7 m² = 14,29 por m²; en 10 ha = 1.428.571 → mayor que lo sembrado
    expect(buildRecord("samplings", { date: "2026-12-03", avg_weight_g: "11", cast_count: "12", cast_area_m2: "7", cast_animals: "1200" }, ctx).error).toMatch(/mayor que las larvas/);
    const r = buildRecord("samplings", { date: "2026-12-03", avg_weight_g: "11", cast_count: "12", cast_area_m2: "7", cast_animals: "600" }, ctx);
    expect(r.row!.estimated_population).toBe(714_286);
    expect(samplingDerived({ cast_count: "12", cast_area_m2: "7", cast_animals: "600" }, 10).densityPerM2).toBeCloseTo(7.14, 2);
  });
  it("pide los tres datos de la atarraya", () => {
    expect(buildRecord("samplings", { date: "2026-12-03", avg_weight_g: "11", cast_count: "12" }, ctx).error).toMatch(/atarraya/);
  });
  it("avisa crecimientos imposibles (gramos mal escritos)", () => {
    expect(buildRecord("samplings", { date: "2026-12-03", avg_weight_g: "25" }, ctx).warnings[0]).toMatch(/por semana/);
    expect(buildRecord("samplings", { date: "2026-12-03", avg_weight_g: "8" }, ctx).warnings[0]).toMatch(/bajó/);
    expect(buildRecord("samplings", { date: "2026-12-03", avg_weight_g: "11,8" }, ctx).warnings).toEqual([]);
  });
  it("rechaza pesos promedio imposibles", () => {
    expect(buildRecord("samplings", { date: "2026-12-03", avg_weight_g: "1150" }, ctx).error).toMatch(/no es posible/);
    expect(buildRecord("samplings", { date: "2026-12-03", sample_count: "10", sample_weight_g: "1150" }, ctx).error).toMatch(/no es posible/);
  });
});

describe("cosecha", () => {
  it("avisa libras por hectárea fuera de lo normal", () => {
    const fin = { harvest_type: "final", presentation: "entero" };
    expect(buildRecord("harvests", { date: "2026-12-03", pounds: "400000", avg_weight_g: "22", price_per_lb: "2", ...fin }, ctx).warnings[0]).toMatch(/lb por hectárea/);
    expect(buildRecord("harvests", { date: "2026-12-03", pounds: "40000", avg_weight_g: "22", price_per_lb: "2", ...fin }, ctx).warnings).toEqual([]);
  });
  it("pide tipo y presentación (0048)", () => {
    expect(buildRecord("harvests", { date: "2026-12-03", pounds: "4000", presentation: "entero" }, ctx).error).toMatch(/tipo de cosecha/);
    expect(buildRecord("harvests", { date: "2026-12-03", pounds: "4000", harvest_type: "final" }, ctx).error).toMatch(/presentación/);
  });
  it("raleo: población solo en raleo y no más que la biomasa", () => {
    const r = buildRecord("harvests", { date: "2026-12-03", pounds: "9000", avg_weight_g: "15", harvest_type: "raleo", presentation: "cola", population_est: "950000", emergency: "on" }, ctx);
    expect(r.error).toBeUndefined();
    expect(r.row).toMatchObject({ population_est: 950000, emergency: true, presentation: "cola" });
    expect(buildRecord("harvests", { date: "2026-12-03", pounds: "9000", avg_weight_g: "15", harvest_type: "final", presentation: "entero", population_est: "950000" }, ctx).row?.population_est).toBeUndefined();
    expect(buildRecord("harvests", { date: "2026-12-03", pounds: "40000", avg_weight_g: "15", harvest_type: "raleo", presentation: "entero", population_est: "950000" }, ctx).error).toMatch(/biomasa/);
  });
});

describe("migración pendiente", () => {
  it("reconoce la columna faltante y la quita", () => {
    expect(isMissingColumn({ code: "PGRST204", message: "Could not find the 'cast_count' column" })).toBe(true);
    expect(isMissingColumn({ code: "23514", message: "check" })).toBe(false);
    expect(withoutDetail({ avg_weight_g: 1, sample_count: 3 })).toEqual({ avg_weight_g: 1 });
  });
});

describe("formularios completos", () => {
  it("calcula los kg con los sacos y avisa si no cuadran", () => {
    expect(buildRecord("feedings", { date: "2026-12-03", bags: "10" }, ctx).row).toMatchObject({ kg: 250, bags: 10 });
    expect(buildRecord("feedings", { date: "2026-12-03", bags: "10", kg: "400" }, ctx).warnings[0]).toMatch(/sacos/);
    expect(buildRecord("feedings", { date: "2026-12-03", method: "lanzado" }, ctx).error).toMatch(/opción/);
  });
  it("gastos: monto y categoría obligatorios, pueden ser de antes de la siembra", () => {
    expect(buildRecord("expenses", { date: "2026-12-01", category: "energia" }, ctx).error).toMatch(/monto/);
    expect(buildRecord("expenses", { date: "2026-12-01", amount: "50" }, ctx).error).toMatch(/categoría/);
    const r = buildRecord("expenses", { date: "2026-09-20", category: "insumos", amount: "180", supplier: "Agripac", invoice_number: "001-001-1" }, ctx);
    expect(r.row).toMatchObject({ category: "insumos", amount: 180, supplier: "Agripac" });
    expect(r.row).not.toHaveProperty("phase_code"); // automática
    expect(buildRecord("expenses", { date: "2026-12-01", category: "energia", amount: "50", phase_code: "40" }, ctx).row).toMatchObject({ phase_code: "40" });
    expect(buildRecord("expenses", { date: "2026-12-01", category: "energia", amount: "50", phase_code: "35" }, ctx).error).toMatch(/opción/);
  });
  it("al crear omite columnas nuevas vacías; al editar las manda vacías", () => {
    expect(buildRecord("feedings", { date: "2026-12-03", kg: "200" }, ctx).row).not.toHaveProperty("bags");
    expect(buildRecord("feedings", { date: "2026-12-03", kg: "200" }, ctx, { update: true }).row).toMatchObject({ bags: null, notes: null });
  });
  it("sin la migración 0011 quita las columnas nuevas (y notas donde no existían)", () => {
    expect(withoutDetail({ kg: 1, bags: 2, notes: "x" }, "feedings")).toEqual({ kg: 1 });
    expect(withoutDetail({ avg_weight_g: 1, molting_pct: 2, notes: "x" }, "samplings")).toEqual({ avg_weight_g: 1, notes: "x" });
  });
  it("costos: recurrente, forma de pago y cantidad sin unidad", () => {
    const r = buildRecord("expenses", { date: "2026-12-01", category: "Diesel", amount: "120", payment_method: "transferencia", recurring: "on", quantity: "40" }, ctx);
    expect(r.row).toMatchObject({ category: "Diesel", payment_method: "transferencia", recurring: true, quantity: 40 });
    expect(r.warnings[0]).toMatch(/unidad/);
    expect(buildRecord("expenses", { date: "2026-12-01", category: "Diesel", amount: "120" }, ctx).row).not.toHaveProperty("recurring");
    expect(buildRecord("expenses", { date: "2026-12-01", category: "Diesel", amount: "120" }, ctx, { update: true }).row).toMatchObject({ recurring: false, payment_method: null });
    expect(buildRecord("expenses", { date: "2026-12-01", category: "Diesel", amount: "120", payment_method: "trueque" }, ctx).error).toMatch(/opción/);
    expect(categoryLabel("mano_obra")).toBe("Mano de obra");
    expect(categoryLabel("Aireador")).toBe("Aireador");
  });
  it("número de documento", () => {
    expect(docLabel("feedings", 123)).toBe("ALI-000123");
    expect(docLabel("expenses", null)).toBe("");
  });
});

describe("muestreo: qué se registra y forma de entrada", () => {
  const d = "2026-12-03";
  it("grameo con peso total y cantidad calcula el promedio e ignora la atarraya", () => {
    const r = buildRecord("samplings", { date: d, registra: "grameo", forma_peso: "total", sample_weight_g: "1150", sample_count: "100", cast_count: "12" }, ctx);
    expect(r.error).toBeUndefined();
    expect(r.row?.avg_weight_g).toBe(11.5);
    expect(r.row?.cast_count).toBeUndefined();
    expect(r.row).not.toHaveProperty("registra");
    expect(r.row).not.toHaveProperty("forma_peso");
    expect(buildRecord("samplings", { date: d, registra: "grameo", forma_peso: "total", sample_count: "100" }, ctx).error).toMatch(/peso total/);
    expect(buildRecord("samplings", { date: d, registra: "grameo", forma_peso: "total", sample_weight_g: "1150" }, ctx).error).toMatch(/cantidad/);
  });
  it("grameo con peso promedio no usa la muestra", () => {
    const r = buildRecord("samplings", { date: d, registra: "grameo", forma_peso: "promedio", avg_weight_g: "11,2", sample_count: "100", sample_weight_g: "900" }, ctx);
    expect(r.row?.avg_weight_g).toBe(11.2);
    expect(r.warnings).toEqual([]);
    expect(buildRecord("samplings", { date: d, registra: "grameo", forma_peso: "promedio" }, ctx).error).toMatch(/peso promedio/);
  });
  it("solo población: sin peso, con atarraya obligatoria", () => {
    const r = buildRecord("samplings", { date: d, registra: "poblacion", avg_weight_g: "11", cast_count: "12", cast_area_m2: "7", cast_animals: "600" }, ctx);
    expect(r.error).toBeUndefined();
    expect(r.row?.avg_weight_g).toBeNull();
    expect(r.row?.estimated_population).toBe(714286);
    expect(r.warnings).toEqual([]);
    expect(buildRecord("samplings", { date: d, registra: "poblacion" }, ctx).error).toMatch(/lances/);
    expect(buildRecord("samplings", { date: d, registra: "poblacion", estimated_population: "700000" }, ctx).row?.estimated_population).toBe(700000);
  });
  it("ambos pide peso y población", () => {
    expect(buildRecord("samplings", { date: d, registra: "ambos", forma_peso: "promedio", avg_weight_g: "11" }, ctx).error).toMatch(/lances/);
    const r = buildRecord("samplings", { date: d, registra: "ambos", forma_peso: "promedio", avg_weight_g: "11", cast_count: "12", cast_area_m2: "7", cast_animals: "600" }, ctx);
    expect(r.row?.avg_weight_g).toBe(11);
    expect(r.row?.estimated_population).toBe(714286);
  });
  it("al corregir, lo oculto queda vacío", () => {
    const r = buildRecord("samplings", { date: d, registra: "grameo", forma_peso: "promedio", avg_weight_g: "11", cast_count: "12" }, ctx, { update: true });
    expect(r.row?.cast_count).toBeNull();
    expect(r.row?.sample_count).toBeNull();
  });
  it("elige los selectores de un muestreo guardado", () => {
    expect(samplingChoice({ avg_weight_g: 11, sample_count: 100 })).toEqual({ registra: "grameo", forma_peso: "total" });
    expect(samplingChoice({ avg_weight_g: 11 })).toEqual({ registra: "grameo", forma_peso: "promedio" });
    expect(samplingChoice({ avg_weight_g: null, estimated_population: 5 })).toEqual({ registra: "poblacion", forma_peso: "total" });
    expect(samplingChoice({ avg_weight_g: 11, estimated_population: 5 }).registra).toBe("ambos");
  });
});
