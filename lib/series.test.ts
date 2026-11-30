import { describe, expect, it } from "vitest";
import { dailyFeed, rangesOf, waterSeries, weightSeries } from "./series";

describe("series", () => {
  it("suma el alimento por día y ordena", () => {
    expect(dailyFeed([{ date: "2026-10-02", kg: 10 }, { date: "2026-10-01", kg: 5 }, { date: "2026-10-02", kg: 2.5 }]))
      .toEqual([{ x: "2026-10-01", y: 5 }, { x: "2026-10-02", y: 12.5 }]);
  });
  it("ordena los muestreos", () => {
    expect(weightSeries([{ date: "2026-10-15", avg_weight_g: 9 }, { date: "2026-10-01", avg_weight_g: 5 }]).map((p) => p.y)).toEqual([5, 9]);
  });
  it("omite lecturas vacías de agua", () => {
    const r = [
      { taken_at: "2026-10-02T06:00:00Z", oxygen_mg_l: 3.1, ph: null, temp_c: 28 },
      { taken_at: "2026-10-01T06:00:00Z", oxygen_mg_l: null, ph: 7.9, temp_c: 27 },
    ];
    expect(waterSeries(r, "oxygen_mg_l")).toEqual([{ x: "2026-10-02", y: 3.1 }]);
    expect(waterSeries(r, "temp_c").map((p) => p.y)).toEqual([27, 28]);
  });
  it("usa los rangos de la empresa y completa los que faltan", () => {
    expect(rangesOf({ oxygen_min: "4", ph_max: null })).toEqual({ oxygenMin: 4, phMin: 7.5, phMax: 8.5, tempMin: 26, tempMax: 32 });
  });
});
