import { describe, expect, it } from "vitest";
import { modeFor, toPedido, type InvSettings, type IssuePayload } from "./descargos-erp";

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
