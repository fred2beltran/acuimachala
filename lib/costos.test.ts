import { describe, expect, it } from "vitest";
import {
  accountFor, buildJournalLines, centerCode, erpLabel, parseErpStructure, comparePaths, journalCsv, journalTotals, parsePeriod, periodEnd, periodLabel,
  postableCenters, recentPeriods, rollupTree, type Center, type Element, type Mapping, type Movement,
} from "./costos";
import { generateErpKey, hashErpKey, keyFromRequest } from "./erp-key";

const C = (id: string, parent: string | null, path: string, kind: Center["kind"], extra: Partial<Center> = {}): Center => ({
  id, parent_id: parent, code: path.split(".").pop()!, path, depth: path.split(".").length - 1, name: id, kind, ...extra,
});
const centers: Center[] = [
  C("emp", null, "EMP", "agrupador"),
  C("bomb", "emp", "EMP.BOMBEO", "servicio", { erp_code: "CC-900" }),
  C("p10", "emp", "EMP.P10", "productivo"),
  C("p10c", "p10", "EMP.P10.C202609", "productivo", { cycle_id: "y10" }),
  C("p10prep", "p10", "EMP.P10.PREP", "preparacion"),
  C("p2", "emp", "EMP.P2", "productivo"),
  C("p2c", "p2", "EMP.P2.C202609", "productivo", { cycle_id: "y2" }),
];
const elements: Element[] = [
  { id: "alim", code: "ALIM", name: "Alimento balanceado", behavior: "directo", sort_order: 20 },
  { id: "comb", code: "COMB", name: "Combustible y bombeo", behavior: "indirecto", sort_order: 50 },
];
const mappings: Mapping[] = [
  { cost_element_id: "alim", center_kind: null, debit_account: "1.1.05.01", credit_account: "1.1.04.01" },
  { cost_element_id: "comb", center_kind: null, debit_account: "1.1.05.01", credit_account: "2.1.01" },
  { cost_element_id: "comb", center_kind: "servicio", debit_account: "5.9.01", credit_account: "2.1.01" },
];

describe("períodos", () => {
  it("calcula fin de mes, etiqueta y lista", () => {
    expect(periodEnd("2028-02-01")).toBe("2028-02-29");
    expect(periodEnd("2026-09-01")).toBe("2026-09-30");
    expect(periodLabel("2026-09-01")).toBe("septiembre 2026");
    expect(recentPeriods("2026-02-15", 3)).toEqual(["2026-02-01", "2026-01-01", "2025-12-01"]);
    expect(parsePeriod("2026-13", "2026-12-02")).toBe("2026-12-01");
    expect(parsePeriod("2026-07", "2026-12-02")).toBe("2026-07-01");
  });
});

describe("árbol de centros", () => {
  it("ordena en orden natural y suma ramas", () => {
    expect(comparePaths("EMP.P2", "EMP.P10")).toBeLessThan(0);
    expect(comparePaths("EMP.P2", "EMP.P2.C1")).toBeLessThan(0);
    const rows = rollupTree(centers, [
      { cost_center_id: "p10c", period_amount: "100.10", total_amount: "250.10" },
      { cost_center_id: "p2c", period_amount: 50, total_amount: 50 },
      { cost_center_id: "bomb", period_amount: 0, total_amount: 30 },
    ]);
    expect(rows.map((r) => r.center.id)).toEqual(["emp", "bomb", "p2", "p2c", "p10", "p10c", "p10prep"]);
    const emp = rows.find((r) => r.center.id === "emp")!;
    expect(emp.rolled).toEqual({ period: 150.1, total: 330.1 });
    expect(emp.own).toEqual({ period: 0, total: 0 });
    expect(rows.find((r) => r.center.id === "p10")!.rolled.total).toBe(250.1);
    expect(postableCenters(rows).map((c) => c.id)).toEqual(["bomb", "p2c", "p10c", "p10prep"]);
  });
});

describe("asientos para el ERP", () => {
  const movements: Movement[] = [
    { id: "m1", cost_center_id: "p10c", cost_element_id: "alim", date: "2026-09-02", amount: "150.00", source_type: "feeding" },
    { id: "m2", cost_center_id: "p10c", cost_element_id: "alim", date: "2026-09-03", amount: 160, source_type: "feeding" },
    { id: "m3", cost_center_id: "bomb", cost_element_id: "comb", date: "2026-09-15", amount: 1000, source_type: "manual" },
    { id: "a0", cost_center_id: "bomb", cost_element_id: "comb", date: "2026-09-30", amount: -1000, source_type: "allocation" },
    { id: "a1", cost_center_id: "p10c", cost_element_id: "comb", date: "2026-09-30", amount: 772.73, source_type: "allocation" },
    { id: "a2", cost_center_id: "p2c", cost_element_id: "comb", date: "2026-09-30", amount: 227.27, source_type: "allocation" },
  ];

  it("elige el mapeo del tipo de centro antes que el general", () => {
    expect(accountFor(mappings, "comb", "servicio")?.debit_account).toBe("5.9.01");
    expect(accountFor(mappings, "comb", "productivo")?.debit_account).toBe("1.1.05.01");
    expect(accountFor(mappings, "otro", "productivo")).toBeUndefined();
  });

  it("arma el lote de consumos cuadrado, resumido por cuenta y centro", () => {
    const lines = buildJournalLines({ kind: "costos", period: "2026-09-01", movements, centers, elements, mappings });
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({ line_no: 1, date: "2026-09-30", account_code: "1.1.05.01", cost_center_code: "EMP.P10.C202609", debit: 310, credit: 0 });
    expect(lines[0].source_movement_ids).toEqual(["m1", "m2"]);
    expect(lines[1]).toMatchObject({ account_code: "1.1.04.01", debit: 0, credit: 310 });
    // El centro de servicio usa su código del ERP y su cuenta puente.
    expect(lines[2]).toMatchObject({ account_code: "5.9.01", cost_center_code: "CC-900", debit: 1000 });
    expect(lines[0].description).toBe("Alimento balanceado · septiembre 2026");
    expect(journalTotals(lines)).toEqual({ debit: 1310, credit: 1310, balanced: true, missingAccounts: 0 });
  });

  it("arma el lote de prorrateo sin contrapartida y cuadrado", () => {
    const lines = buildJournalLines({ kind: "prorrateo", period: "2026-09-01", movements, centers, elements, mappings });
    expect(lines.map((l) => [l.account_code, l.cost_center_code, l.debit, l.credit])).toEqual([
      ["5.9.01", "CC-900", 0, 1000],
      ["1.1.05.01", "EMP.P2.C202609", 227.27, 0],
      ["1.1.05.01", "EMP.P10.C202609", 772.73, 0],
    ]);
    expect(journalTotals(lines).balanced).toBe(true);
  });

  it("deja la cuenta vacía cuando falta el mapeo", () => {
    const lines = buildJournalLines({ kind: "costos", period: "2026-09-01", movements: movements.slice(0, 1), centers, elements, mappings: [] });
    expect(journalTotals(lines)).toMatchObject({ balanced: true, missingAccounts: 2 });
  });

  it("exporta CSV neutro con comillas cuando hace falta", () => {
    const csv = journalCsv([{ line_no: 1, date: "2026-09-30", account_code: "1.1", cost_center_code: "EMP.P1", debit: 10.5, credit: 0, description: 'Alimento, "lote"' }]);
    expect(csv.startsWith("\uFEFFlinea,fecha,cuenta,centro_costo,debe,haber,glosa\r\n")).toBe(true);
    expect(csv).toContain('1,2026-09-30,1.1,EMP.P1,10.50,0.00,"Alimento, ""lote"""');
  });
});

describe("clave de servicio del ERP", () => {
  it("genera, cifra y lee la clave de la cabecera", () => {
    const k = generateErpKey();
    expect(k.key.startsWith("acm_")).toBe(true);
    expect(k.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashErpKey(k.key)).toBe(k.hash);
    expect(keyFromRequest(new Request("http://x", { headers: { authorization: `Bearer ${k.key}` } }))).toBe(k.key);
    expect(keyFromRequest(new Request("http://x", { headers: { "x-api-key": k.key } }))).toBe(k.key);
    expect(keyFromRequest(new Request("http://x", { headers: { authorization: "Bearer otra" } }))).toBeNull();
  });
});

describe("estructura de centros del ERP", () => {
  it("agrega la fase al código de la corrida", () => {
    expect(centerCode({ erp_code: "1.12.001.2601", path: "EMP.P1.C202601", cycle_id: "y" }, "30")).toBe("1.12.001.2601.30");
    expect(centerCode({ erp_code: null, path: "EMP.P1.C202601", cycle_id: "y" }, "30")).toBe("EMP.P1.C202601");
    expect(centerCode({ erp_code: "1.12.903", path: "EMP.BOMBEO", cycle_id: null }, null)).toBe("1.12.903");
  });

  it("usa el código por fase en el asiento", () => {
    const cs = [{ ...centers[3], erp_code: "1.12.010.2609" }];
    const lines = buildJournalLines({
      kind: "costos", period: "2026-09-01", centers: cs, elements, mappings,
      movements: [
        { id: "x", cost_center_id: "p10c", cost_element_id: "alim", date: "2026-09-02", amount: 10, source_type: "feeding", phase_code: "30" },
        { id: "y", cost_center_id: "p10c", cost_element_id: "alim", date: "2026-09-02", amount: 5, source_type: "traspaso", phase_code: "10" },
      ],
    });
    expect(lines.map((l) => l.cost_center_code)).toEqual(["1.12.010.2609.30", "1.12.010.2609.30"]);
  });

  it("lee el Excel de centros del ERP", () => {
    expect(erpLabel("CAM 12. PISCINA 01. CIERRE DE CORRIDA")).toBe("Cierre de corrida");
    const s = parseErpStructure([
      ["Codigo", "Centro Costos"],
      ["1", "CAMARONERAS"],
      ["1.12", "CAMARONERA 12"],
      ["1.12.001", "CAM 12. PISCINA 01"],
      ["1.12.001.2601", "CAM 12. PISCINA 01. CORRIDA 01-2026"],
      ["1.12.001.2601.10", "CAM 12. PISCINA 01. PREPARACION"],
      ["1.12.001.2601.90", "CAM 12. PISCINA 01. AJUSTES AUTORIZADOS"],
      ["1.12.901", "CAM 12. ADMINISTRACION"],
      ["1.12.903", "CAM 12. BOMBEO Y CANALES"],
      ["1.22.002", "CAM 22. PISCINA 02"],
    ]);
    expect(s.root).toBe("1");
    expect(s.skipped).toBe(1);
    expect(s.farms.map((f) => [f.code, f.name, f.ponds.length, f.services.length])).toEqual([["1.12", "Camaronera 12", 1, 2], ["1.22", "Camaronera 22", 1, 0]]);
    expect(s.farms[0].services).toEqual([
      { code: "1.12.901", name: "Administracion", kind: "administrativo" },
      { code: "1.12.903", name: "Bombeo y canales", kind: "servicio" },
    ]);
    expect(s.farms[0].ponds[0]).toEqual({ code: "1.12.001", name: "Piscina 01", number: 1, hectares: null });
    expect(s.phases).toEqual([{ code: "10", name: "Preparacion" }, { code: "90", name: "Ajustes autorizados" }]);
  });
});

describe("centerRole", () => {
  it("nombra los 5 niveles", async () => {
    const { centerRole } = await import("./costos");
    expect(centerRole({ parent_id: null, kind: "agrupador" })).toBe("Empresa");
    expect(centerRole({ parent_id: "r", farm_id: "f", kind: "agrupador" })).toBe("Camaronera");
    expect(centerRole({ parent_id: "f", pond_id: "p", kind: "productivo" })).toBe("Piscina");
    expect(centerRole({ parent_id: "p", cycle_id: "c", kind: "productivo" })).toBe("Corrida");
    expect(centerRole({ parent_id: "c", kind: "etapa" })).toBe("Etapa");
    expect(centerRole({ parent_id: "f", kind: "servicio" })).toBe("Servicio");
  });
});

describe("piscinas del ERP", () => {
  it("lee hectáreas de la tercera columna y arma el nombre", async () => {
    const { parseErpStructure, pondNameFor, pondNumber } = await import("./costos");
    const s = parseErpStructure([["1.12", "CAMARONERA 12"], ["1.12.007", "CAM 12. PISCINA 07", "8,5"]]);
    expect(s.farms[0].ponds[0].hectares).toBe(8.5);
    expect(pondNameFor(7)).toBe("P07");
    expect(pondNumber("Piscina 12")).toBe(12);
    expect(pondNumber("P7")).toBe(7);
  });
});
