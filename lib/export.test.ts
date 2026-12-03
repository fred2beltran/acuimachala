import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { computeCycleKpis } from "./kpis";
import { cycleSheets, fileName, summarySheet, toExcelDate } from "./export";
import { toXlsx } from "./xlsx";

const raw = {
  cycle: { stocking_date: "2026-09-28", closed_at: null, larvae_stocked: 1_000_000, stocking_weight_g: 0.002, larvae_cost: 3000, hatchery: "Lab X", ponds: { name: "PS-03", hectares: "7.5" } },
  feedings: [{ date: "2026-10-02", kg: "20.5", brand: "A", cost: "25" }, { date: "2026-10-01", kg: "10", brand: null, cost: "12" }],
  water: [{ taken_at: "2026-10-01T11:00:00Z", oxygen_mg_l: "4.2", ph: "8.1", temp_c: "28", salinity_ppt: null, water_exchange_pct: null }],
  samplings: [{ date: "2026-10-20", avg_weight_g: "2.5", estimated_population: 800000, mortality_count: 0, notes: "ok" }],
  harvests: [],
  expenses: [{ date: "2026-10-05", category: "energia", amount: "300", note: null }],
};
const data = {
  cycle: raw.cycle, hectares: 7.5,
  feedings: raw.feedings.map((f) => ({ ...f, kg: Number(f.kg), cost: Number(f.cost) })),
  samplings: [{ date: "2026-10-20", avg_weight_g: 2.5, estimated_population: 800000 }],
  harvests: [], expenses: [{ amount: 300 }],
};
const k = computeCycleKpis(data as any, "2026-11-01");

describe("cycleSheets", () => {
  const sheets = cycleSheets("Camaronera 56", raw as any, k);
  it("arma resumen y una hoja por tipo de registro", () => {
    expect(sheets.map((s) => s.name)).toEqual(["Resumen", "Alimentación", "Calidad de agua", "Muestreos", "Cosechas", "Costos"]);
    expect(sheets[0].rows[0]).toEqual({ indicador: "Empresa", valor: "Camaronera 56" });
    expect(sheets[0].rows.find((r) => r.indicador === "Alimento (kg)")?.valor).toBe(30.5);
  });
  it("ordena por fecha, convierte números y traduce categorías", () => {
    expect(sheets[1].rows.map((r) => r.date)).toEqual(["2026-10-01", "2026-10-02"]);
    expect(sheets[1].rows[1].kg).toBe(20.5);
    expect(sheets[1].rows[0].brand).toBe("");
    expect(sheets[2].rows[0].salinity_ppt).toBeNull();
    expect(sheets[5].rows[0].category).toBe("Energía");
  });
  it("genera un .xlsx que Excel puede abrir, con fechas reales", async () => {
    const buf = await toXlsx(sheets, "prueba");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const ws = wb.getWorksheet("Alimentación")!;
    expect(ws.getRow(1).getCell(1).value).toBe("Fecha");
    expect(ws.getRow(2).getCell(1).value).toBeInstanceOf(Date);
    expect(ws.getRow(3).getCell(2).value).toBe(20.5);
    expect(wb.worksheets).toHaveLength(6);
  });
});

describe("utilidades", () => {
  it("summarySheet redondea y deja vacío lo que no aplica", () => {
    const s = summarySheet([{ pond: "PS-03", stocking_date: "2026-09-28", closed_at: null, hectares: 7.5, k }]);
    expect(s.rows[0]).toMatchObject({ pond: "PS-03", closed_at: "", feed: 30.5 });
  });
  it("las horas se pasan a hora de Ecuador", () => {
    expect(toExcelDate("2026-10-01T11:00:00Z")!.toISOString()).toBe("2026-10-01T06:00:00.000Z");
    expect(toExcelDate("2026-10-01")!.toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });
  it("nombre de archivo sin tildes ni espacios", () => {
    expect(fileName("Acuimachala", "Camaronera Ñandú 56", "2026-12-01")).toBe("Acuimachala-Camaronera-Nandu-56-2026-12-01");
  });
});
