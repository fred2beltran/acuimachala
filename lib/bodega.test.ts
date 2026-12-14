import { describe, expect, it } from "vitest";
import {
  available, checkIssue, filterAndSortIssues, lineStage, isOfflineError, kgPerUnitFromName, kindOf, linesForPonds, repeatLines, splitTotal, summarizeIssues, syncIssueQueue, unitFromErp, findDuplicate, issueLabel, lineFromItem, lineKg, lineSubtotal, matchItems, mergeLines, num, scanLookup, toPayload, totals,
  type IssueHeader, type IssueLine, type IssueListRow, type QueuedIssue, type StockItem,
} from "./bodega";
import { mergeStock } from "./inventario-erp";

const item = (o: Partial<StockItem> = {}): StockItem => ({
  code: "BAL35", name: "Balanceado 35% 2,0 mm", category: "BALANCEADOS", erpStock: 100, unit: "saco", unitName: "SACO",
  unitCost: 30, barcode: "7861234500011", ...o,
});
const ITEMS = [item(), item({ code: "BAL28", name: "Balanceado 28% 1,2 mm", erpStock: 40, barcode: null }), item({ code: "CAL01", name: "Cal agrícola", unit: "kg", unitName: "KG", erpStock: 500, barcode: null })];
const map = new Map(ITEMS.map((i) => [i.code, i]));
const H: IssueHeader = { date: "2026-12-03", warehouse_id: "w1", farm_id: "", area: "", consumption_type: "alimentacion", reference: "", notes: "" };
const line = (o: Partial<IssueLine> = {}): IssueLine => ({ key: Math.random().toString(36), item_code: "BAL35", item_name: "Balanceado 35%", unit: "saco", unit_name: "SACO", cycle_id: "c1", phase_code: "30", qty: "10", kg: "250", unit_cost: "30", ...o });
const OPTS = { today: "2026-12-03", isAdmin: false, limitUsd: null, openCycles: new Set(["c1", "c2"]) };

describe("números y cálculos", () => {
  it("lee números con coma o punto decimal", () => {
    expect(num("1.234,5")).toBe(1234.5);
    expect(num("12.5")).toBe(12.5);
    expect(num(" ")).toBeNull();
    expect(num("abc")).toBeNull();
  });
  it("kg de la línea: la cantidad si la unidad es kg; si no, los escritos (sin convertir)", () => {
    expect(lineKg(line({ qty: "20", kg: "" }))).toBeNull();
    expect(lineKg(line({ qty: "20", kg: "480" }))).toBe(480);
    expect(lineKg(line({ unit: "kg", qty: "75,5", kg: "" }))).toBe(75.5);
  });
  it("subtotal y totales", () => {
    expect(lineSubtotal(line({ qty: "3", unit_cost: "29,99" }))).toBe(89.97);
    expect(totals([line({ qty: "10" }), line({ qty: "5", kg: "125", unit_cost: "28" }), line({ item_code: "" })])).toEqual({ count: 2, qty: 15, kg: 375, usd: 440 });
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
  it("una línea nueva trae la unidad y el costo promedio del ERP", () => {
    expect(lineFromItem(item(), "k", "c1")).toMatchObject({ item_code: "BAL35", unit: "saco", unit_name: "SACO", unit_cost: "30", cycle_id: "c1", qty: "", kg: "" });
    expect(lineFromItem(item({ unitCost: null }), "k").unit_cost).toBe("");
  });
});

describe("duplicados", () => {
  it("detecta mismo producto y piscina, y suma las cantidades", () => {
    const a = line({ key: "a", qty: "10" }), b = line({ key: "b", qty: "5", kg: "125" });
    expect(findDuplicate([a], "BAL35", "c1", "b")?.key).toBe("a");
    expect(findDuplicate([a], "BAL35", "c2")).toBeNull();
    expect(mergeLines(a, b)).toMatchObject({ key: "a", qty: "15", kg: "375" });
    expect(mergeLines(line({ unit: "kg", qty: "10" }), line({ unit: "kg", qty: "2" }))).toMatchObject({ qty: "12", kg: "" });
  });
});

describe("validación del descargo", () => {
  it("un descargo completo y con stock no tiene bloqueos", () => {
    const r = checkIssue(H, [line(), line({ item_code: "CAL01", item_name: "Cal", unit: "kg", unit_name: "KG", qty: "50", kg: "", unit_cost: "0,2", cycle_id: "c2" })], map, OPTS);
    expect(r.blocking).toEqual([]);
    expect(r.totals.usd).toBe(310);
  });
  it("campos obligatorios: bodega, líneas, piscina, cantidad y costo", () => {
    expect(checkIssue({ ...H, warehouse_id: "" }, [], map, OPTS).blocking).toEqual(["Elige la bodega", "Agrega al menos una línea"]);
    const l = line({ cycle_id: "", qty: "", kg: "", unit_cost: "" });
    const r = checkIssue(H, [l], map, OPTS);
    expect(r.lines[l.key].field).toMatchObject({ cycle: "Elige la piscina", qty: "Escribe la cantidad", kg: "Escribe los kg de SACO", unit_cost: "Escribe el costo unitario" });
    expect(r.blocking).toHaveLength(1);
  });
  it("stock insuficiente suma las líneas del mismo producto contra el disponible del ERP, tal cual", () => {
    const m = new Map(map);
    m.set("BAL35", item({ erpStock: 30 }));
    expect(available(m.get("BAL35")!)).toBe(30);
    const r = checkIssue(H, [line({ qty: "20" }), line({ qty: "15", cycle_id: "c2" })], m, OPTS);
    expect(r.blocking.join(" ")).toMatch(/Stock insuficiente: disponible 30 SACO en el ERP/);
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
    expect(p.lines).toEqual([{ item_code: "BAL35", item_name: "Balanceado 35%", unit: "saco", unit_name: "SACO", kg_per_unit: 1, cycle_id: "c1", phase_code: "30", qty: 2.5, kg: 250, unit_cost: 30, kind: "alimento" }]);
    expect(p.client_id).toBeNull();
    expect(toPayload(null, "cid", H, [], "k1").client_id).toBe("k1");
    expect(toPayload("i1", "cid", H, [], "k1").client_id).toBeNull();
  });
  it("toma producto, unidad, código de barras, disponible y costo del ERP, sin cambiarlos", () => {
    const s = mergeStock([{ codigo: "BAL35", producto: " Balanceado 35% ", codigo_barras: " 786 ", unidad: "SACO 25 KG", linea: "ALIMENTO", grupo: null, categoria: null, marca: "X", bodega: "1", stock_actual: 120.5, costo_promedio_actual: 28.1234 }]);
    expect(s[0]).toEqual(expect.objectContaining({ code: "BAL35", name: "Balanceado 35%", erpStock: 120.5, unit: "saco", unitName: "SACO 25 KG", unitCost: 28.1234, barcode: "786" }));
    expect(mergeStock([{ codigo: "Z", producto: "Z", linea: null, grupo: null, categoria: null, marca: null, bodega: "1", stock_actual: -3, costo_promedio_actual: null }])[0])
      .toMatchObject({ unit: "saco", unitName: "UNIDAD", erpStock: -3, barcode: null, unitCost: null });
  });
  it("solo reconoce kg; no convierte otras unidades", () => {
    expect(unitFromErp("KG")).toEqual({ unit: "kg", unitName: "KG" });
    expect(unitFromErp("Kilos")).toEqual({ unit: "kg", unitName: "Kilos" });
    expect(unitFromErp("SACO 40KG")).toEqual({ unit: "saco", unitName: "SACO 40KG" });
    expect(unitFromErp("SACO")).toEqual({ unit: "saco", unitName: "SACO" });
  });
});

describe("camaronera", () => {
  it("la piscina debe ser de la camaronera elegida", () => {
    const cycleFarm = new Map([["c1", "f12"], ["c2", "f22"]]);
    expect(checkIssue({ ...H, farm_id: "f12" }, [line()], map, { ...OPTS, cycleFarm }).blocking).toEqual([]);
    expect(checkIssue({ ...H, farm_id: "f22" }, [line()], map, { ...OPTS, cycleFarm }).blocking[0]).toMatch(/no es de la camaronera elegida/);
    expect(checkIssue(H, [line()], map, { ...OPTS, cycleFarm }).blocking).toEqual([]);
  });
});

describe("insumos y descargo sin señal", () => {
  it("alimento si el ERP dice balanceado o alimento; lo demás es insumo", () => {
    expect(kindOf(item())).toBe("alimento");
    expect(kindOf(item({ category: null, line: "ALIMENTOS" }))).toBe("alimento");
    expect(kindOf(item({ name: "Cal agrícola", category: "QUÍMICOS", line: null }))).toBe("insumo");
    expect(lineFromItem(item({ name: "Probiótico", category: "INSUMOS" }), "k").kind).toBe("insumo");
  });
  it("el insumo no pide kg ni suma kilos", () => {
    const ins = { ...lineFromItem(item({ name: "Melaza", category: "INSUMOS", unit: "saco", unitName: "GALON" }), "i", "c1"), qty: "3" };
    expect(lineKg(ins)).toBeNull();
    const map = new Map([[ins.item_code, item({ unitName: "GALON" })]]);
    const c = checkIssue({ date: "2026-12-01", warehouse_id: "w", farm_id: "", area: "", consumption_type: "alimentacion", reference: "", notes: "" }, [ins], map,
      { today: "2026-12-01", isAdmin: true, limitUsd: null });
    expect(c.lines.i.field.kg).toBeUndefined();
    expect(c.totals.kg).toBe(0);
    expect(toPayload(null, "cid", { date: "2026-12-01", warehouse_id: "w", farm_id: "", area: "", consumption_type: "alimentacion", reference: "", notes: "" }, [ins]).lines[0])
      .toMatchObject({ kind: "insumo", kg: null });
  });
  it("envía en orden; sin respuesta se detiene y conserva el resto", async () => {
    const q = (k: string): QueuedIssue => ({ clientId: k, id: null, header: {} as IssueHeader, lines: [], at: "" });
    const r = await syncIssueQueue([q("a"), q("b"), q("c")], async (x) => {
      if (x.clientId === "b") throw new TypeError("Failed to fetch");
      return { ok: true, doc_number: 1 };
    });
    expect(r.done.map((d) => d.q.clientId)).toEqual(["a"]);
    expect(r.remaining.map((x) => x.clientId)).toEqual(["b", "c"]);
    expect(r.offline).toBe(true);
    const r2 = await syncIssueQueue([q("a"), q("b")], async (x) => (x.clientId === "a" ? { ok: false, message: "Stock insuficiente", id: "i", doc_number: 7 } : { ok: true, doc_number: 8 }));
    expect(r2.done).toHaveLength(2);
    expect(r2.remaining).toEqual([]);
  });
});

describe("varias piscinas", () => {
  it("lee los kg por unidad del nombre del ERP", () => {
    expect(kgPerUnitFromName("SACO 25 KG")).toBe(25);
    expect(kgPerUnitFromName("SACO 22,5KG")).toBe(22.5);
    expect(kgPerUnitFromName("SACO")).toBeNull();
  });
  it("reparte un total: enteros si el total es entero, y la suma es el total", () => {
    expect(splitTotal(40, [1, 1, 1])).toEqual([14, 13, 13]);
    expect(splitTotal(10, [5, 3, 2])).toEqual([5, 3, 2]);
    expect(splitTotal(10.5, [1, 1])).toEqual([5.25, 5.25]);
    expect(splitTotal(7, [0, 0])).toEqual([4, 3]);
    expect(splitTotal(0, [1, 1])).toEqual([0, 0]);
    const p = splitTotal(100, [8.5, 6.2, 3.1]);
    expect(p.reduce((a, b) => a + b, 0)).toBe(100);
  });
  it("crea una línea por piscina con kg calculados; el insumo no lleva kg", () => {
    let n = 0;
    const key = () => `k${++n}`;
    const ls = linesForPonds(item({ unitName: "SACO 25 KG" }), [{ cycle_id: "c1", qty: 4 }, { cycle_id: "c2", qty: 0 }, { cycle_id: "c3", qty: 2 }], 25, key);
    expect(ls.map((l) => [l.cycle_id, l.qty, l.kg])).toEqual([["c1", "4", "100"], ["c3", "2", "50"]]);
    const ins = linesForPonds(item({ name: "Cal", category: "QUIMICOS" }), [{ cycle_id: "c1", qty: 3 }], 25, key);
    expect(ins[0]).toMatchObject({ kind: "insumo", kg: "" });
  });
  it("repite un descargo con el costo de hoy y sin corridas cerradas ni productos ausentes", () => {
    const prev = [lineFromItem(item(), "a", "c1"), lineFromItem(item({ code: "BAL28" }), "b", "cerrada"), lineFromItem(item({ code: "NO" }), "c", "c1")]
      .map((l) => ({ ...l, qty: "5", unit_cost: "1" }));
    const r = repeatLines(prev, new Map([["BAL35", item({ unitCost: 31 })], ["BAL28", item({ code: "BAL28" })]]), new Set(["c1"]), () => "nuevo");
    expect(r.dropped).toBe(2);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ key: "nuevo", cycle_id: "c1", qty: "5", unit_cost: "31" });
  });
  it("avisa si el descargo mezcla piscinas de varias camaroneras", () => {
    const H2: IssueHeader = { date: "2026-12-01", warehouse_id: "w", farm_id: "", area: "", consumption_type: "alimentacion", reference: "", notes: "" };
    const ls = [{ ...lineFromItem(item(), "a", "c1"), qty: "1", kg: "25" }, { ...lineFromItem(item(), "b", "c2"), qty: "1", kg: "25" }];
    const c = checkIssue(H2, ls, new Map([["BAL35", item()]]), { today: "2026-12-01", isAdmin: true, limitUsd: null,
      cycleFarm: new Map([["c1", "f1"], ["c2", "f2"]]), farmName: new Map([["f1", "Norte"], ["f2", "Sur"]]) });
    expect(c.warnings.join(" ")).toMatch(/2 camaroneras \(Norte, Sur\)/);
    expect(c.blocking).toEqual([]);
  });
});

describe("sin señal o error del servidor", () => {
  it("solo la falta de red deja el descargo en el teléfono", () => {
    expect(isOfflineError(new TypeError("Failed to fetch"), true)).toBe(true);
    expect(isOfflineError(new Error("cualquier cosa"), false)).toBe(true);
    expect(isOfflineError(new Error("Server Action not found"), true)).toBe(false);
    expect(isOfflineError(new Error("An unexpected response was received from the server."), true)).toBe(false);
  });
  it("un error del servidor en la cola vuelve con su motivo y no detiene el resto", async () => {
    const q = (k: string): QueuedIssue => ({ clientId: k, id: null, header: {} as IssueHeader, lines: [], at: "" });
    const r = await syncIssueQueue([q("a"), q("b")], async (x) => {
      if (x.clientId === "a") throw new Error("An unexpected response was received from the server.");
      return { ok: true, doc_number: 2 };
    });
    expect(r.offline).toBe(false);
    expect(r.done[0].r).toMatchObject({ ok: false });
    expect((r.done[0].r as { message: string }).message).toMatch(/unexpected response/);
    expect(r.done[1].r).toMatchObject({ ok: true });
  });
});

describe("lineStage (0033)", () => {
  it("alimento solo a 30; insumo a 10 sin sembrar y a 10 o 30 sembrada", () => {
    expect(lineStage("alimento", true, "10")).toBe("30");
    expect(lineStage(undefined, false, "10")).toBe("30");
    expect(lineStage("insumo", false, "30")).toBe("10");
    expect(lineStage("insumo", true, "10")).toBe("10");
    expect(lineStage("insumo", true, "90")).toBe("30");
    expect(lineStage("insumo", true, "20")).toBe("30");
    expect(lineStage("insumo", true, "20", true)).toBe("20");
  });
  it("insumo de pesca a 40 Cosecha en una piscina sembrada, no en un pre-criadero (0048)", () => {
    expect(lineStage("insumo", true, "40")).toBe("40");
    expect(lineStage("insumo", true, "40", false, true)).toBe("30");
    expect(lineStage("insumo", false, "40")).toBe("10");
    expect(lineStage("alimento", true, "40")).toBe("30");
  });
});

describe("checkIssue con corrida sin sembrar (0033)", () => {
  it("no acepta alimento en una piscina en preparación", () => {
    const h: IssueHeader = { date: "2026-12-07", warehouse_id: "w", farm_id: "", area: "", consumption_type: "alimentacion", reference: "", notes: "" };
    const l: IssueLine = { key: "a", item_code: "B", item_name: "Bal", unit: "kg", unit_name: "KG", cycle_id: "c1", phase_code: "30", qty: "10", kg: "", unit_cost: "1", kind: "alimento" };
    const items = new Map<string, StockItem>([["B", { code: "B", name: "Bal", line: "", erpStock: 100, unit: "kg", unitName: "KG", unitCost: 1 } as StockItem]]);
    const r = checkIssue(h, [l], items, { today: "2026-12-07", isAdmin: true, limitUsd: null, unsownCycles: new Set(["c1"]) });
    expect(r.lines.a.field.cycle).toMatch(/aún no está sembrada/);
    const ins = checkIssue(h, [{ ...l, kind: "insumo" }], items, { today: "2026-12-07", isAdmin: true, limitUsd: null, unsownCycles: new Set(["c1"]) });
    expect(ins.lines.a.field.cycle).toBeUndefined();
  });
});

describe("checkIssue con productos que se prorratean (0036)", () => {
  const h: IssueHeader = { date: "2026-12-07", warehouse_id: "w", farm_id: "", area: "", consumption_type: "alimentacion", reference: "", notes: "" };
  const l: IssueLine = { key: "a", item_code: "G", item_name: "Gasolina", unit: "kg", unit_name: "GALON", cycle_id: "", phase_code: "30", qty: "5", kg: "", unit_cost: "4", kind: "insumo" };
  const items = new Map<string, StockItem>([["G", { code: "G", name: "Gasolina", line: "", erpStock: 100, unit: "kg", unitName: "GALON", unitCost: 4 } as StockItem]]);
  it("sin Prorratea la piscina es obligatoria", () => {
    const r = checkIssue(h, [l], items, { today: "2026-12-07", isAdmin: true, limitUsd: null });
    expect(r.lines.a.field.cycle).toBe("Elige la piscina");
  });
  it("con Prorratea se graba sin piscina (sin centro de costo)", () => {
    const r = checkIssue(h, [l], items, { today: "2026-12-07", isAdmin: true, limitUsd: null, prorratea: new Set(["G"]) });
    expect(r.lines.a.errors).toEqual([]);
    expect(r.blocking).toEqual([]);
  });
});

describe("reporte dinámico de descargos", () => {
  const ROWS: IssueListRow[] = [
    { id: "1", doc_number: 31, erp_num_sec: "00000105", date: "2026-12-11", status: "confirmado", total: 533.73, qty: 80, reference: "REF-A", warehouse_id: "w1", warehouse_name: "ACUIMACHALA", requester: "FBELTRAN" },
    { id: "2", doc_number: 30, erp_num_sec: "00000104", date: "2026-12-10", status: "anulado", total: 133.27, qty: 83.5, reference: null, warehouse_id: "w1", warehouse_name: "ACUIMACHALA", requester: "FBELTRAN" },
    { id: "3", doc_number: 29, erp_num_sec: null, date: "2026-12-09", status: "borrador", total: 25.57, qty: 15, reference: "REF-B", warehouse_id: "w2", warehouse_name: "BODEGA SUR", requester: "APEREZ" },
  ];
  const EMPTY = { status: "todos" as const, warehouseId: "", requester: "", from: "", to: "", query: "" };

  it("excluye anulados del total vigente en 'todos' pero los suma si se filtra por 'anulado'", () => {
    expect(summarizeIssues(ROWS, "todos")).toEqual({
      count: 3, activeCount: 2, voidedCount: 1, usd: 559.3, qty: 95, voidedUsd: 133.27,
    });
    const onlyVoided = filterAndSortIssues(ROWS, { ...EMPTY, status: "anulado" });
    expect(summarizeIssues(onlyVoided, "anulado")).toEqual({
      count: 1, activeCount: 0, voidedCount: 1, usd: 133.27, qty: 83.5, voidedUsd: 133.27,
    });
  });

  it("filtra por búsqueda (incluyendo Comp. ERP.), bodega, usuario y fechas, y ordena por columna", () => {
    expect(filterAndSortIssues(ROWS, { ...EMPTY, query: "da-000031" }).map((r) => r.id)).toEqual(["1"]);
    expect(filterAndSortIssues(ROWS, { ...EMPTY, query: "00000105" }).map((r) => r.id)).toEqual(["1"]);
    expect(filterAndSortIssues(ROWS, { ...EMPTY, warehouseId: "w2" }).map((r) => r.id)).toEqual(["3"]);
    expect(filterAndSortIssues(ROWS, { ...EMPTY, requester: "APEREZ" }).map((r) => r.id)).toEqual(["3"]);
    expect(filterAndSortIssues(ROWS, { ...EMPTY, from: "2026-12-10", to: "2026-12-11" }).map((r) => r.id)).toEqual(["1", "2"]);
    expect(filterAndSortIssues(ROWS, EMPTY, "total", "asc").map((r) => r.id)).toEqual(["3", "2", "1"]);
    expect(filterAndSortIssues(ROWS, EMPTY, "erp_num_sec", "desc").map((r) => r.id)).toEqual(["1", "2", "3"]);
  });

  it("incluye descargos de siembra en totales, búsqueda y orden por fecha", () => {
    const withSiembra: IssueListRow[] = [
      ...ROWS,
      { id: "siembra-c1", kind: "siembra", doc_number: 0, doc_label: "Siembra · PISCINA 02", href: "/ciclos/c1", erp_num_sec: "00000195", date: "2026-12-10", status: "confirmado", total: 612.3, qty: 300000, reference: "LARVAS", warehouse_id: "w1", warehouse_name: "ACUIMACHALA", requester: "FBELTRAN" },
    ];
    expect(filterAndSortIssues(withSiembra, { ...EMPTY, query: "siembra" }).map((r) => r.id)).toEqual(["siembra-c1"]);
    expect(filterAndSortIssues(withSiembra, { ...EMPTY, query: "piscina 02" }).map((r) => r.id)).toEqual(["siembra-c1"]);
    expect(summarizeIssues(withSiembra, "todos").usd).toBe(1171.6);
    expect(filterAndSortIssues(withSiembra, EMPTY, "date", "desc").map((r) => r.id)).toEqual(["1", "siembra-c1", "2", "3"]);
  });
});
