import { describe, expect, it } from "vitest";
import {
  available, checkIssue, unitFromErp, findDuplicate, issueLabel, lineFromItem, lineKg, lineSubtotal, matchItems, mergeLines, num, scanLookup, toPayload, totals,
  type IssueHeader, type IssueLine, type StockItem,
} from "./bodega";
import { mergeStock } from "./inventario-erp";

const item = (o: Partial<StockItem> = {}): StockItem => ({
  code: "BAL35", name: "Balanceado 35% 2,0 mm", category: "BALANCEADOS", erpStock: 100, committed: 0, unit: "saco", unitName: "SACO", kgPerUnit: 25,
  unitCost: 30, barcode: "7861234500011", ...o,
});
const ITEMS = [item(), item({ code: "BAL28", name: "Balanceado 28% 1,2 mm", erpStock: 40, barcode: null }), item({ code: "CAL01", name: "Cal agrícola", unit: "kg", unitName: "KG", kgPerUnit: 1, erpStock: 500, barcode: null })];
const map = new Map(ITEMS.map((i) => [i.code, i]));
const H: IssueHeader = { date: "2026-12-03", warehouse_id: "w1", farm_id: "", area: "", consumption_type: "alimentacion", reference: "", notes: "" };
const line = (o: Partial<IssueLine> = {}): IssueLine => ({ key: Math.random().toString(36), item_code: "BAL35", item_name: "Balanceado 35%", unit: "saco", unit_name: "SACO", kg_per_unit: 25, cycle_id: "c1", qty: "10", kg: "", unit_cost: "30", ...o });
const OPTS = { today: "2026-12-03", isAdmin: false, limitUsd: null, openCycles: new Set(["c1", "c2"]) };

describe("números y cálculos", () => {
  it("lee números con coma o punto decimal", () => {
    expect(num("1.234,5")).toBe(1234.5);
    expect(num("12.5")).toBe(12.5);
    expect(num(" ")).toBeNull();
    expect(num("abc")).toBeNull();
  });
  it("kg de la línea: escritos o sacos × kg por saco", () => {
    expect(lineKg(line({ qty: "20" }))).toBe(500);
    expect(lineKg(line({ qty: "20", kg: "480" }))).toBe(480);
    expect(lineKg(line({ unit: "kg", kg_per_unit: 1, qty: "75,5" }))).toBe(75.5);
    expect(lineKg(line({ qty: "" }))).toBeNull();
  });
  it("subtotal y totales", () => {
    expect(lineSubtotal(line({ qty: "3", unit_cost: "29,99" }))).toBe(89.97);
    expect(totals([line({ qty: "10" }), line({ qty: "5", unit_cost: "28" }), line({ item_code: "" })])).toEqual({ count: 2, qty: 15, kg: 375, usd: 440 });
  });
  it("número del documento", () => {
    expect(issueLabel(42)).toBe("DA-000042");
    expect(issueLabel(null)).toBe("DA-nuevo");
  });
});

describe("búsqueda y escáner", () => {
  it("el código exacto va primero, luego el nombre", () => {
    expect(matchItems(ITEMS, "bal28")[0].code).toBe("BAL28");
    expect(matchItems(ITEMS, "balanceado").map((i) => i.code)).toEqual(["BAL28", "BAL35"]);
    expect(matchItems(ITEMS, "35 2,0")[0].code).toBe("BAL35");
    expect(matchItems(ITEMS, "cal agri")[0].code).toBe("CAL01");
    expect(matchItems(ITEMS, "")).toEqual([]);
  });
  it("el escáner encuentra por código de barras o código, sin parecidos", () => {
    expect(scanLookup(ITEMS, "7861234500011")?.code).toBe("BAL35");
    expect(scanLookup(ITEMS, " cal01 ")?.code).toBe("CAL01");
    expect(scanLookup(ITEMS, "786123")).toBeNull();
  });
  it("una línea nueva trae UM, kg por saco y el último costo", () => {
    expect(lineFromItem(item(), "k", "c1")).toMatchObject({ item_code: "BAL35", unit: "saco", kg_per_unit: 25, unit_cost: "30", cycle_id: "c1", qty: "" });
    expect(lineFromItem(item({ unitCost: null }), "k").unit_cost).toBe("");
  });
});

describe("duplicados", () => {
  it("detecta mismo producto y piscina, y suma las cantidades", () => {
    const a = line({ key: "a", qty: "10" }), b = line({ key: "b", qty: "5" });
    expect(findDuplicate([a], "BAL35", "c1", "b")?.key).toBe("a");
    expect(findDuplicate([a], "BAL35", "c2")).toBeNull();
    expect(mergeLines(a, b)).toMatchObject({ key: "a", qty: "15", kg: "" });
    expect(mergeLines(a, line({ qty: "2", kg: "60" })).kg).toBe("310");
  });
});

describe("validación del descargo", () => {
  it("un descargo completo y con stock no tiene bloqueos", () => {
    const r = checkIssue(H, [line(), line({ item_code: "CAL01", item_name: "Cal", unit: "kg", kg_per_unit: 1, qty: "50", unit_cost: "0,2", cycle_id: "c2" })], map, OPTS);
    expect(r.blocking).toEqual([]);
    expect(r.totals.usd).toBe(310);
  });
  it("campos obligatorios: bodega, líneas, piscina, cantidad y costo", () => {
    expect(checkIssue({ ...H, warehouse_id: "" }, [], map, OPTS).blocking).toEqual(["Elige la bodega", "Agrega al menos una línea"]);
    const l = line({ cycle_id: "", qty: "", unit_cost: "" });
    const r = checkIssue(H, [l], map, OPTS);
    expect(r.lines[l.key].field).toMatchObject({ cycle: "Elige la piscina", qty: "Escribe la cantidad", unit_cost: "Escribe el costo unitario" });
    expect(r.blocking).toHaveLength(1);
  });
  it("stock insuficiente suma todas las líneas del mismo producto y resta lo comprometido", () => {
    const m = new Map(map);
    m.set("BAL35", item({ erpStock: 100, committed: 70 }));
    expect(available(m.get("BAL35")!)).toBe(30);
    const r = checkIssue(H, [line({ qty: "20" }), line({ qty: "15", cycle_id: "c2" })], m, OPTS);
    expect(r.blocking.join(" ")).toMatch(/Stock insuficiente: disponible 30 SACO/);
    expect(checkIssue(H, [line({ qty: "30" })], m, OPTS).blocking).toEqual([]);
  });
  it("producto fuera de la bodega o sin stock en el ERP bloquea", () => {
    expect(checkIssue(H, [line({ item_code: "XX" })], map, OPTS).blocking[0]).toMatch(/no está en la bodega/);
    const m = new Map(map); m.set("BAL35", item({ erpStock: null }));
    expect(checkIssue(H, [line()], m, OPTS).blocking[0]).toMatch(/El ERP no dio el stock/);
  });
  it("dejar la bodega en cero y los duplicados avisan sin bloquear", () => {
    const m = new Map(map); m.set("BAL35", item({ erpStock: 7 }));
    const r = checkIssue(H, [line({ qty: "3" }), line({ qty: "4" })], m, OPTS);
    expect(r.blocking).toEqual([]);
    expect(r.warnings.join(" ")).toMatch(/sin stock en la bodega/);
    expect(r.warnings.join(" ")).toMatch(/puedes sumarlas/);
  });
  it("tope por monto para campo; la administración no tiene tope", () => {
    const ls = [line({ qty: "20" })]; // 600 USD
    expect(checkIssue(H, ls, map, { ...OPTS, limitUsd: 500 }).blocking[0]).toMatch(/supera tu tope/);
    expect(checkIssue(H, ls, map, { ...OPTS, limitUsd: 500, isAdmin: true }).blocking).toEqual([]);
  });
  it("período cerrado, fecha futura y corrida cerrada", () => {
    expect(checkIssue({ ...H, date: "2026-11-30" }, [line()], map, { ...OPTS, closedPeriods: ["2026-11"] }).header.date).toBe("Ese mes está cerrado en Costos");
    expect(checkIssue({ ...H, date: "2026-12-10" }, [line()], map, OPTS).header.date).toBe("La fecha no puede ser futura");
    expect(checkIssue(H, [line({ cycle_id: "cerrada" })], map, OPTS).blocking[0]).toMatch(/corrida ya está cerrada/);
  });
});

describe("datos al servidor", () => {
  it("toPayload manda números y kg calculados, sin líneas vacías", () => {
    const p = toPayload(null, "cid", H, [line({ qty: "2,5" }), line({ item_code: "" })]);
    expect(p.lines).toEqual([{ item_code: "BAL35", item_name: "Balanceado 35%", unit: "saco", unit_name: "SACO", kg_per_unit: 25, cycle_id: "c1", qty: 2.5, kg: 62.5, unit_cost: 30 }]);
  });
  it("toma producto, unidad y código de barras del ERP; de la app solo el último costo", () => {
    const s = mergeStock(
      [{ codigo: "BAL35", producto: " Balanceado 35% ", codigo_barras: " 786 ", unidad: "SACO 25 KG", linea: "ALIMENTO", grupo: null, categoria: null, marca: "X", bodega: "1", stock_actual: 120 }],
      [{ erp_code: "BAL35", unit_cost: 1.2 }],
      [{ item_code: "BAL35", qty: 20 }],
    );
    expect(s[0]).toMatchObject({ code: "BAL35", name: "Balanceado 35%", erpStock: 120, committed: 20, unit: "saco", unitName: "SACO 25 KG", kgPerUnit: 25, unitCost: 1.2, barcode: "786" });
    expect(mergeStock([{ codigo: "Z", producto: "Z", linea: null, grupo: null, categoria: null, marca: null, bodega: "1", stock_actual: null }], [], [])[0])
      .toMatchObject({ unit: "saco", unitName: "UNIDAD", kgPerUnit: 25, committed: 0, erpStock: null, barcode: null, unitCost: null });
  });
  it("pasa la unidad del ERP a kg", () => {
    expect(unitFromErp("KG")).toEqual({ unit: "kg", kgPerUnit: 1, unitName: "KG" });
    expect(unitFromErp("Kilos")).toMatchObject({ unit: "kg", kgPerUnit: 1 });
    expect(unitFromErp("SACO 40KG")).toMatchObject({ unit: "saco", kgPerUnit: 40 });
    expect(unitFromErp("QQ 45,36 KG")).toMatchObject({ unit: "saco", kgPerUnit: 45.36 });
    expect(unitFromErp("SACO")).toMatchObject({ unit: "saco", kgPerUnit: 25, unitName: "SACO" });
  });
});
