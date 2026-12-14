import { describe, expect, it } from "vitest";
import { erpDocText, harvestErpState, modeFor, sendHarvestToErp, toPedido, type HarvestErpRow, type InvSettings, type IssuePayload } from "./descargos-erp";

const S: InvSettings = { mode: "activo", tran: "C001", ingMode: "vista_previa", ingTran: "005", ingBodega: "4" };
const conn = { erp_company: "1", erp_branch: "1" } as Parameters<typeof toPedido>[0];
const COSECHA: IssuePayload = {
  sync_id: "s", source: "cosecha", harvest_id: "h", tipo: "ingreso", transaccion: "005", documento: "COS-000007", referencia: "ACUIMACHALA COS-000007",
  fecha: "2026-12-12", bodega: "4", bodega_nombre: "Productos terminados", cedula: "0924973191", observacion: "Cosecha final",
  lineas: [{ producto: "001-VTA-CAM-CAM-0001", nombre: "Camarón entero", cantidad: "30000.00", total: "40500.00", costo_app: 1.35, centro: "1.12.001.2612.40", cuenta: "1.1.07.01.001" }],
};

describe("cosecha al ERP como ingreso (0049)", () => {
  it("cada movimiento usa el modo de su tipo", () => {
    expect(modeFor(S, "descargo")).toBe("activo");
    expect(modeFor(S, "cosecha")).toBe("vista_previa");
    expect(modeFor({ ...S, ingMode: null }, "cosecha")).toBe("apagado");
  });

  it("arma el pedido de ingreso con su transacción y el valor de la línea", () => {
    const p = toPedido(conn, S, COSECHA, false);
    expect(p).toMatchObject({ tipo: "ingreso", transaccion: "005", bodega: 4, modo: "activo", lineas: [{ cantidad: 30000, total: 40500, detalle: "COS-000007 · 1.12.001.2612.40" }] });
  });

  it("sin producto o sin costo no se envía", () => {
    expect(toPedido(conn, S, { ...COSECHA, lineas: [{ ...COSECHA.lineas[0], producto: null }] }, true)).toMatch(/producto camarón/);
    expect(toPedido(conn, S, { ...COSECHA, lineas: [{ ...COSECHA.lineas[0], total: null }] }, true)).toMatch(/no tiene costo/);
  });

  it("un descargo sigue como egreso con la transacción de los descargos", () => {
    const d = toPedido(conn, S, { ...COSECHA, source: "descargo", tipo: undefined, transaccion: undefined, lineas: [{ ...COSECHA.lineas[0], total: undefined }] }, true);
    expect(d).toMatchObject({ tipo: "egreso", transaccion: "C001" });
    expect((d as { lineas: object[] }).lineas[0]).not.toHaveProperty("total");
  });
});

describe("estado de la cosecha en el ERP (COS-000007, 2026-12-14)", () => {
  const ACT: InvSettings = { ...S, ingMode: "activo" };
  const H = { legacy: false, cost: "40500", voided_at: null };
  const row = (o: Partial<HarvestErpRow>): HarvestErpRow => ({ harvest_id: "h", status: "pendiente", message: null, erp_tran: null, erp_num_sec: null, erp_num_comp: null, erp_voided_at: null, ...o });

  it("sin fila en la bitácora lo dice y deja enviarla", () => {
    expect(harvestErpState(undefined, H, ACT)).toMatchObject({ cls: "rojo", text: "No entró al ERP", canSend: true });
    expect(harvestErpState(undefined, { ...H, cost: null }, ACT).detail).toMatch(/no tiene costo/);
  });

  it("en vista previa o apagado dice que no se envió y por qué", () => {
    const v = harvestErpState(row({}), H, S);
    expect(v).toMatchObject({ text: "No se envió al ERP", canSend: false });
    expect(v.detail).toMatch(/vista previa/);
    expect(harvestErpState(row({}), H, { ...S, ingMode: "apagado" }).detail).toMatch(/apagado/);
  });

  it("sin la migración 0049 lo avisa", () => {
    expect(harvestErpState(undefined, H, { ...S, ingMode: null }).detail).toMatch(/0049/);
    expect(harvestErpState(undefined, H, null).detail).toMatch(/0049/);
  });

  it("error con su motivo, grabada con su comprobante, histórica sin ERP", () => {
    expect(harvestErpState(row({ status: "error", message: "No se pudo llegar al agente" }), H, ACT)).toMatchObject({ cls: "rojo", detail: "No se pudo llegar al agente", canSend: true });
    expect(harvestErpState(row({ status: "enviado", erp_tran: "005", erp_num_sec: "000012", erp_num_comp: 345 }), H, ACT))
      .toMatchObject({ cls: "verde", text: "En el ERP: 005 · n.º 000012 · comprobante 345", canCheck: true });
    expect(harvestErpState(undefined, { ...H, legacy: true }, ACT).text).toMatch(/Histórico/);
  });

  it("describe el comprobante leído en el ERP", () => {
    expect(erpDocText({ num_comp: 345, encontrado: true, estado: "1", total: 40500, lineas: [{ cantidad: 30000 } as never] }, "005"))
      .toMatch(/Comprobante 345 \(005\) en el ERP: pendiente de contabilizar, 30.000 lb, USD 40.500,00/);
    expect(erpDocText({ num_comp: 345, encontrado: true, estado: "M", total: null, lineas: [] }, "005")).toMatch(/contabilizado/);
    expect(erpDocText({ num_comp: 345, encontrado: false, estado: null, total: null, lineas: [] }, "005")).toMatch(/no está en el ERP/);
  });

  it("no envía en vista previa y lo dice", async () => {
    const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { erp_inv_mode: "activo", erp_inv_tran: "C001", erp_ing_mode: "vista_previa" }, error: null }) }) }) }) };
    const r = await sendHarvestToErp(db as never, "c", "h");
    expect(r).toMatchObject({ ok: false, sent: false });
    expect(r.message).toMatch(/vista previa/);
  });
});
