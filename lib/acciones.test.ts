import { describe, expect, it } from "vitest";
import { addDays, bulkTotals, checkFeedLine, checkSamplingLine, checkWaterLine, samplingPreview, waterOutOfRange, dayIn, feedDropWarning, feedRef, accionHref, parseAccion, pendingCounts, stageOf, harvestSummary } from "./acciones";

describe("parseAccion", () => {
  it("acepta las acciones conocidas y por defecto es agua (el alimento va por descargo)", () => {
    expect(parseAccion("agua")).toBe("agua");
    expect(parseAccion("muestreos")).toBe("muestreos");
    expect(parseAccion("otra")).toBe("agua");
    expect(parseAccion(null)).toBe("agua");
  });
  it("el alimento lleva al descargo de bodega", () => {
    expect(accionHref("alimento", "c1")).toBe("/bodega/descargo/nuevo");
    expect(accionHref("agua", "c1")).toBe("/registrar?accion=agua&ciclo=c1");
  });
});

describe("stageOf", () => {
  it("preparación antes de sembrar, engorde después, cosecha con raleo", () => {
    expect(stageOf("2026-12-10", "2026-12-03", false)).toBe("10");
    expect(stageOf("2026-10-01", "2026-12-03", false)).toBe("30");
    expect(stageOf("2026-10-01", "2026-12-03", true)).toBe("40");
  });
});

describe("fechas", () => {
  it("dayIn usa la hora de Ecuador", () => {
    // 03:00 UTC del 4 dic = 22:00 del 3 dic en Guayaquil.
    expect(dayIn(new Date("2026-12-04T03:00:00Z"))).toBe("2026-12-03");
  });
  it("addDays cruza meses", () => {
    expect(addDays("2026-12-01", -1)).toBe("2026-11-30");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("feedRef", () => {
  it("suma el día de ayer y promedia los días con registro de la última semana", () => {
    const r = feedRef([
      { date: "2026-12-02", kg: 300, bags: 12 },
      { date: "2026-12-02", kg: 200, bags: 8 },
      { date: "2026-11-30", kg: 500 },
      { date: "2026-11-20", kg: 9999 },
    ], "2026-12-03");
    expect(r.yesterday?.kg).toBe(500);
    expect(r.yesterday?.bags).toBe(20);
    expect(r.avg7).toBe(500);
  });
  it("sin registros no hay referencia", () => {
    expect(feedRef([], "2026-12-03")).toEqual({ yesterday: null, avg7: null });
  });
});

describe("pendingCounts", () => {
  it("cuenta solo piscinas sembradas sin registro", () => {
    const cycles = [{ id: "a", stocking_date: "2026-10-01" }, { id: "b", stocking_date: "2026-10-01" }, { id: "c", stocking_date: "2026-12-20" }];
    expect(pendingCounts(cycles, { feedToday: ["a"], waterToday: [], sampledWeek: ["a", "b"] }, "2026-12-03"))
      .toEqual({ alimento: 1, agua: 2, muestreos: 0 });
  });
});

describe("checkFeedLine", () => {
  const ctx = { stockingDate: "2026-10-01", hectares: 5, today: "2026-12-03" };
  const common = { date: "2026-12-03", brand: "Nicovita", price_kg: "0,9" };
  it("una fila vacía no se guarda", () => {
    expect(checkFeedLine({}, common, ctx).status).toBe("vacio");
    expect(checkFeedLine({ rations: "4" }, common, ctx).status).toBe("error");
  });
  it("convierte sacos a kg, aplica lo común y calcula el costo", () => {
    const c = checkFeedLine({ bags: "20", rations: "4" }, common, ctx);
    expect(c.status).toBe("listo");
    expect(c.result?.row).toMatchObject({ kg: 500, bags: 20, rations: 4, brand: "Nicovita", date: "2026-12-03", cost: 450 });
  });
  it("marca error lo imposible y aviso la caída frente a la semana", () => {
    expect(checkFeedLine({ bags: "2000" }, common, ctx).status).toBe("error");
    const c = checkFeedLine({ kg: "200" }, common, ctx, 500);
    expect(c.status).toBe("aviso");
    expect(c.warnings.join(" ")).toMatch(/60 % menos/);
  });
  it("totales solo de filas que se guardan", () => {
    const rows = [checkFeedLine({ bags: "20" }, common, ctx), checkFeedLine({}, common, ctx), checkFeedLine({ bags: "2000" }, common, ctx)].map((check) => ({ check }));
    expect(bulkTotals(rows)).toMatchObject({ count: 1, kg: 500, bags: 20 });
  });
});

describe("feedDropWarning", () => {
  it("avisa solo con cambios grandes", () => {
    expect(feedDropWarning(480, 500)).toBeNull();
    expect(feedDropWarning(1000, 500)).toMatch(/más/);
  });
});

describe("checkSamplingLine", () => {
  const ctx = { stockingDate: "2026-10-01", hectares: 5, larvaeStocked: 600000, lastWeightG: 12, lastSamplingDate: "2026-11-26", today: "2026-12-03" };
  it("vacía, incompleta o lista", () => {
    expect(checkSamplingLine({}, { date: "2026-12-03" }, ctx).status).toBe("vacio");
    expect(checkSamplingLine({ sample_count: "100" }, { date: "2026-12-03" }, ctx).status).toBe("error");
    const c = checkSamplingLine({ sample_count: "100", sample_weight_g: "1350" }, { date: "2026-12-03" }, ctx);
    expect(c.status).toBe("listo");
    expect(c.result?.row?.avg_weight_g).toBe(13.5);
  });
  it("según lo elegido: peso promedio, solo población", () => {
    const prom = checkSamplingLine({ avg_weight_g: "13" }, { date: "2026-12-03", registra: "grameo", forma_peso: "promedio" }, ctx);
    expect(prom.status).toBe("listo");
    expect(prom.result?.row?.avg_weight_g).toBe(13);
    expect(checkSamplingLine({ sample_count: "100" }, { date: "2026-12-03", registra: "grameo", forma_peso: "promedio" }, ctx).status).toBe("vacio");
    const pop = { cast_count: "20", cast_animals: "1000" };
    expect(checkSamplingLine(pop, { date: "2026-12-03", registra: "poblacion" }, ctx).error).toMatch(/área de la atarraya/);
    const ok = checkSamplingLine(pop, { date: "2026-12-03", registra: "poblacion", cast_area_m2: "7" }, ctx);
    expect(ok.status).not.toBe("error");
    expect(ok.result?.row?.avg_weight_g).toBeNull();
    expect(samplingPreview({ avg_weight_g: "13,4" }, { date: "2026-12-03", registra: "grameo", forma_peso: "promedio" }, ctx).perWeek).toBeCloseTo(1.4, 5);
  });
  it("la atarraya necesita el área común", () => {
    const v = { sample_count: "100", sample_weight_g: "1350", cast_count: "20", cast_animals: "1000" };
    expect(checkSamplingLine(v, { date: "2026-12-03" }, ctx).error).toMatch(/área de la atarraya/);
    const c = checkSamplingLine(v, { date: "2026-12-03", cast_area_m2: "5" }, ctx);
    expect(c.result?.row?.estimated_population).toBe(500000);
  });
  it("vista previa: peso, crecimiento semanal y supervivencia", () => {
    const p = samplingPreview({ sample_count: "100", sample_weight_g: "1350", cast_count: "20", cast_animals: "1000" }, { date: "2026-12-03", cast_area_m2: "5" }, ctx);
    expect(p.avgWeightG).toBe(13.5);
    expect(p.perWeek).toBeCloseTo(1.5);
    expect(p.survival).toBeCloseTo(83.33, 1);
  });
});

describe("checkWaterLine", () => {
  const ranges = { oxygenMin: 3, phMin: 7.5, phMax: 8.5, tempMin: 26, tempMax: 32 };
  const ctx = { stockingDate: "2026-10-01", ranges, today: "2026-12-03" };
  it("marca fuera de rango y avisa", () => {
    expect(checkWaterLine({}, { taken_at: "2026-12-03T05:00" }, ctx).status).toBe("vacio");
    expect([...waterOutOfRange({ oxygen_mg_l: "2,1", ph: "9", temp_c: "28" }, ranges)].sort()).toEqual(["oxygen_mg_l", "ph"]);
    const c = checkWaterLine({ oxygen_mg_l: "2,1", ph: "9" }, { taken_at: "2026-12-03T05:00" }, ctx);
    expect(c.status).toBe("aviso");
    expect(c.warnings.join(" ")).toMatch(/pH fuera del rango/);
    expect(checkWaterLine({ oxygen_mg_l: "5" }, { taken_at: "2026-12-03T05:00" }, ctx).status).toBe("listo");
  });
});

describe("harvestSummary", () => {
  it("sin cosechas no hay final", () => {
    expect(harvestSummary([], [])).toEqual({ final: null, raleos: 0, raleoPounds: 0 });
  });
  it("cuenta raleos y encuentra la final guardada", () => {
    const s = harvestSummary([
      { doc_number: 3, date: "2026-12-01", harvest_type: "raleo", pounds: 4000 },
      { doc_number: 7, date: "2026-12-12", harvest_type: "final", pounds: 12500 },
    ]);
    expect(s.raleos).toBe(1);
    expect(s.raleoPounds).toBe(4000);
    expect(s.final).toEqual({ doc_number: 7, date: "2026-12-12", pounds: 12500, pending: false });
  });
  it("una final en el teléfono por enviar también bloquea; la rechazada no", () => {
    const ok = harvestSummary([], [{ row: { date: "2026-12-14", harvest_type: "final", pounds: 9000 } }]);
    expect(ok.final).toMatchObject({ pending: true, pounds: 9000 });
    const rejected = harvestSummary([], [{ row: { date: "2026-12-14", harvest_type: "final", pounds: 9000 }, error: "ya tiene final" }]);
    expect(rejected.final).toBeNull();
  });
  it("una cosecha vieja sin tipo no es final", () => {
    expect(harvestSummary([{ date: "2026-10-01", harvest_type: null, pounds: 100 }]).final).toBeNull();
  });
});
