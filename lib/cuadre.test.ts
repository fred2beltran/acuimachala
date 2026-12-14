import { describe, expect, it } from "vitest";
import { agruparElementos, cuadreCorrida, cuadreCosecha, cadenaActivo, estadoCuadre, libroPorCamaronera, sumarCuadre, type CuadreRpc, type DiarioIn, type ErpIn } from "./cuadre";
import type { InvSettings } from "./descargos-erp";

const activo: InvSettings = { mode: "activo", tran: "C001", ingMode: "activo", ingTran: "005", ingBodega: "4" };
const rpc = (o: Partial<CuadreRpc> = {}): CuadreRpc => ({
  cycle_id: "c1", cargado: "1000", por_elemento: { LARVA: 200, ALIM: "700", INSUM: 50, IND: 50 }, a_cosechas: "1000", mortalidad: 0, cierre: 0,
  saldo: 0, diario_saldo: 0, diarios_incompletos: 0, lineas_cosecha: { h1: "1000" }, ...o,
});
const h1 = { id: "h1", doc_number: 7, date: "2026-12-10", pounds: "5000", harvest_type: "final", presentation: "entero", cost: "1000", legacy: false, voided_at: null };
const diario = (v: number, status = "listo"): Map<string, DiarioIn> => new Map([["h1", { source_id: "h1", total_debit: v, status }]]);
const erp = (total: number, lb = 5000, status: ErpIn["status"] = "enviado"): Map<string, ErpIn> => new Map([["h1", {
  harvest_id: "h1", status, message: null, erp_tran: "005", erp_num_sec: "00000011", erp_num_comp: 4381, erp_voided_at: null, erp_total: total, erp_lines: [{ cantidad: lb }],
}]]);

describe("agruparElementos", () => {
  it("junta larva y juveniles, y los indirectos", () => {
    expect(agruparElementos({ LARVA: 100, JUVEN: "50", ALIM: 10, INSUM: 5, MO: 3, DEPR: 2, XYZ: 1 })).toEqual({ larva: 150, alimento: 10, insumos: 5, indirectos: 5, otros: 1 });
    expect(agruparElementos(null)).toEqual({ larva: 0, alimento: 0, insumos: 0, indirectos: 0, otros: 0 });
  });
});

describe("cuadreCorrida", () => {
  it("cerrada, liquidada y con diario y ERP iguales: cuadra", () => {
    const c = cuadreCorrida({ rpc: rpc(), cerrada: true, cosechas: [h1], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1000 });
    expect(c.diferencias).toEqual([]);
    expect(c.costoLb).toBeCloseTo(0.2);
    expect(c.elementos.alimento).toBe(700);
    expect(estadoCuadre(c)).toEqual({ cls: "verde", text: "Cuadra" });
  });

  it("cerrada con saldo: falta el ajuste de cierre", () => {
    const c = cuadreCorrida({ rpc: rpc({ cargado: 1100, saldo: 100, diario_saldo: 100 }), cerrada: true, cosechas: [h1], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1100 });
    expect(c.diferencias.map((d) => d.texto)).toEqual(["Corrida cerrada con saldo en la piscina: falta el ajuste de cierre"]);
    expect(c.diferencias[0].monto).toBe(100);
  });

  it("la ecuación no cierra y el libro no iguala a los diarios", () => {
    const c = cuadreCorrida({ rpc: rpc({ cargado: 1200, saldo: 150, diario_saldo: 100 }), cerrada: false, cosechas: [{ ...h1, harvest_type: "raleo" }], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1200 });
    const t = c.diferencias.map((d) => d.texto);
    expect(c.descuadre).toBe(50);
    expect(t).toContain("Lo cargado no es igual a cosechas + ajustes + saldo");
    expect(t).toContain("Los diarios no dan el mismo saldo que el libro de costos: falta o sobra un diario");
  });

  it("final con costos posteriores en una corrida abierta: solo aviso", () => {
    const c = cuadreCorrida({ rpc: rpc({ cargado: 1080, saldo: 80, diario_saldo: 80 }), cerrada: false, cosechas: [h1], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1080 });
    expect(c.diferencias).toHaveLength(1);
    expect(c.diferencias[0].nivel).toBe("aviso");
  });

  it("Producción con otro costo que el libro: aviso con la diferencia", () => {
    const c = cuadreCorrida({ rpc: rpc(), cerrada: true, cosechas: [h1], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1300 });
    expect(c.diferencias).toEqual([{ nivel: "aviso", texto: expect.stringContaining("Producción"), monto: 300 }]);
  });

  it("anulada no cuenta y las históricas solo avisan", () => {
    const c = cuadreCorrida({
      rpc: rpc({ cargado: 500, a_cosechas: 0, saldo: 500, diario_saldo: 500, lineas_cosecha: {} }), cerrada: false,
      cosechas: [{ ...h1, legacy: true, cost: null }, { ...h1, id: "h2", voided_at: "2026-12-11" }], diarios: new Map(), erp: new Map(), settings: activo, operacional: 500,
    });
    expect(c.cosechas).toHaveLength(1);
    expect(c.lbValoradas).toBe(0);
    expect(c.costoLb).toBeNull();
    expect(c.diferencias.every((d) => d.nivel === "aviso")).toBe(true);
  });
});

describe("cuadreCosecha", () => {
  it("diario y ERP con otro valor, y otras libras en el ERP", () => {
    const c = cuadreCosecha(h1, 1000, diario(990).get("h1"), erp(1010, 4990).get("h1"), activo);
    expect(c.diferencias.map((d) => [d.texto, d.monto])).toEqual([
      ["El diario no tiene el mismo valor que la cosecha", 10],
      ["El ingreso en el ERP tiene otro valor", -10],
      ["El ingreso en el ERP tiene 4.990 lb y la cosecha 5.000 lb", undefined],
    ]);
  });

  it("sin valorar, sin diario y sin ERP", () => {
    const c = cuadreCosecha({ ...h1, cost: null }, null, undefined, undefined, activo);
    expect(c.diferencias.map((d) => d.nivel)).toEqual(["error", "error"]);
    expect(c.diferencias[0].texto).toBe("Cosecha sin valorar: no tiene costo");
  });

  it("valorada sin diario ni bitácora: dos diferencias", () => {
    const c = cuadreCosecha(h1, 1000, undefined, undefined, activo);
    expect(c.diferencias.map((d) => d.texto)).toEqual(["No tiene diario de cosecha", expect.stringContaining("No entró al ERP")]);
  });

  it("líneas por etapa distintas del costo", () => {
    const c = cuadreCosecha(h1, 900, diario(1000).get("h1"), erp(1000).get("h1"), activo);
    expect(c.diferencias).toEqual([{ nivel: "error", texto: "Las líneas por etapa no suman el costo de la cosecha", monto: 100 }]);
  });

  it("en vista previa: pendiente es aviso; ya existía en el ERP: aviso para confirmar", () => {
    const vp = { ...activo, ingMode: "vista_previa" as const };
    const p = cuadreCosecha(h1, 1000, diario(1000).get("h1"), erp(0, 5000, "pendiente").get("h1"), vp);
    expect(p.diferencias.map((d) => d.nivel)).toEqual(["aviso"]);
    const e = cuadreCosecha(h1, 1000, diario(1000).get("h1"), { ...erp(0, 5000, "existia").get("h1")!, erp_lines: [] }, activo);
    expect(e.erpValor).toBeNull();
    expect(e.diferencias.map((d) => d.texto)).toEqual(["Ya existía en el ERP: confirma allá su valor y libras"]);
  });

  it("redondeo de centavos no es diferencia", () => {
    const c = cuadreCosecha(h1, 1000.03, diario(999.98).get("h1"), erp(1000.01).get("h1"), activo);
    expect(c.diferencias).toEqual([]);
  });
});

describe("sumarCuadre", () => {
  it("suma y pondera el costo por libra", () => {
    const a = cuadreCorrida({ rpc: rpc(), cerrada: true, cosechas: [h1], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1000 });
    const b = cuadreCorrida({ rpc: rpc({ cycle_id: "c2", cargado: 600, saldo: 100, diario_saldo: 100, a_cosechas: 500, lineas_cosecha: { h1: 500 } }), cerrada: true,
      cosechas: [{ ...h1, cost: 500, pounds: 1000 }], diarios: diario(500), erp: erp(500, 1000), settings: activo, operacional: 600 });
    const t = sumarCuadre([a, b]);
    expect(t.cargado).toBe(1600);
    expect(t.saldo).toBe(100);
    expect(t.costoLb).toBeCloseTo(1500 / 6000);
    expect(t.conDiferencias).toBe(1);
  });
});

describe("libroPorCamaronera", () => {
  it("suma corridas + indirectos = costo de la camaronera y el total = libro (caso de Freddy)", () => {
    const names: Record<string, string> = { a: "CAM 12", b: "CAM 22" };
    const { filas, total } = libroPorCamaronera([
      { farm_id: "a", kind: "corridas", saldo: "6000.00" },
      { farm_id: "a", kind: "indirectos", saldo: "754.52" },
      { farm_id: "b", kind: "corridas", saldo: 3071.13 },
      { farm_id: "b", kind: "indirectos", saldo: "423.03" },
    ], (id) => names[id]);
    expect(filas.map((f) => [f.label, f.total])).toEqual([["CAM 12", 6754.52], ["CAM 22", 3494.16]]);
    expect(total.corridas).toBe(9071.13);
    expect(total.indirectos).toBe(1177.55);
    expect(total.total).toBe(10248.68);
  });
  it("lo que no es de una camaronera va al final y otros tipos a «otros»", () => {
    const { filas } = libroPorCamaronera([{ farm_id: null, kind: "otros", saldo: 5 }, { farm_id: "a", kind: "x", saldo: 2 }], () => "A");
    expect(filas.map((f) => [f.label, f.otros])).toEqual([["A", 2], ["Empresa (sin camaronera)", 5]]);
  });
});

describe("cadenaActivo", () => {
  it("activo biológico = inventario + ajustes + piscinas, y diario = 005 = inventario", () => {
    const a = cuadreCorrida({ rpc: rpc(), cerrada: true, cosechas: [h1], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1000 });
    const b = cuadreCorrida({ rpc: rpc({ cargado: 1200, saldo: 200, diario_saldo: 200 }), cerrada: false, cosechas: [h1], diarios: diario(1000), erp: erp(1000), settings: activo, operacional: 1200 });
    const c = cadenaActivo([a, b], 50);
    expect(c.activo).toBe(2200);
    expect(c.inventario).toBe(c.diarios);
    expect(c.piscinas).toBe(200);
    expect(c.diferencia).toBe(0);
    expect(c.diarioVsInventario).toBe(0);
    expect(c.cifFuera).toBe(50);
  });
});
