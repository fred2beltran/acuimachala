// Egreso de bodega hacia el ERP (saeminv/saedmov): validación del pedido y lógica con un cliente simulado.
import { describe, expect, it } from "vitest";
import {
  MI_ANULAR_BUSCAR_SQL, MI_ANULAR_CABECERA_SQL, MI_ANULAR_LINEAS_SQL, anularEgreso, anularParams, MI_COSTOS_CABECERA_SQL, MI_COSTOS_LINEAS_SQL, costosEgresos, costosParams,
  MI_CABECERA_SQL, MI_MAX_COMP_SQL, MI_CENTROS_SQL, MI_EJERCICIO_SQL, MI_LINEA_SQL, MI_SECUENCIAL_SQL, MI_SECUENCIAL_UPDATE_SQL, MI_STOCK_SQL,
  MI_PERIODO_SQL, MI_MONEDA_SQL, MI_TCAMBIO_SQL, MI_STOCK_UPDATE_SQL, MI_KARDEX_MAX_SQL, MI_KARDEX_SQL, MI_ANULAR_STOCK_SQL, MI_ANULAR_KARDEX_SQL, MI_ANULAR_COLUMNAS_SQL, copiaSql, MI_ANULAR_AUDITORIA_SQL, MI_ANULAR_AUDITORIA_ID_SQL, MI_ANULAR_ID_AUDITORIA_SQL, tieneAsiento,
  MI_ULTIMO_SEC_SQL, MI_USUARIO_SQL, MI_YA_SQL, movimientoInventario, movimientoParams, siguienteSecuencial,
  MI_SECUENCIAL_INGRESO_SQL, MI_SECUENCIAL_INGRESO_UPDATE_SQL, MI_INGRESO_STOCK_UPDATE_SQL, MI_UNIDAD_SQL, MI_KARDEX_INGRESO_SQL, MI_ANULAR_STOCK_INGRESO_SQL, MI_ANULAR_KARDEX_INGRESO_SQL,
} from "./movimientos-inventario.mjs";

const PEDIDO = {
  empresa: "1", sucursal: "1", bodega: "3", modo: "activo", transaccion: "c001", referencia: "ACUIMACHALA DA-000012",
  fecha: "2026-12-09", cedula: "0924973191", observacion: "Alimento piscina 01",
  lineas: [
    { producto: "BAL-35", cantidad: 10, centro: "1.12.001.2612.30", cuenta: "1.1.03.01.001", detalle: "DA-000012 · 1.12.001.2612.30" },
    { producto: "BAL-35", cantidad: 5, centro: "1.12.002.2612.30", cuenta: "1.1.03.01.001" },
    { producto: "CAL-01", cantidad: 2.5, centro: null, cuenta: "1.1.03.01.002" },
  ],
};

/** pg.Client simulado con el ERP de ejemplo. */
function fakeClient({ ya = null, stock = { "BAL-35": 40, "CAL-01": 3 }, centros = ["1.12.001.2612.30", "1.12.002.2612.30"], secuencial = "000123", ultimo = "000123", usuario = true, maxComp = [], repetidos = 0, ejer = "A", prdo = "A", moneda = 1, sinPermisoMoneda = false, tcam = 34, kardex = { "BAL-35": 26 } } = {}) {
  const log = [];
  const base = (sql) => sql.replace(/ FOR UPDATE$/, "");
  return {
    log,
    async query(sql, values) {
      log.push({ sql, values });
      const s = base(sql);
      if (s === MI_YA_SQL) return { rows: ya ? [ya] : [] };
      if (s === MI_USUARIO_SQL) return { rows: usuario ? [{ codigo_usuario: 45, usuario_web: 7 }] : [] };
      if (s === MI_ULTIMO_SEC_SQL) return { rows: ultimo ? [{ secuencial: ultimo }] : [] };
      if (s === MI_EJERCICIO_SQL) return { rows: [{ ejercicio: 9, estado: ejer }] };
      if (s === MI_PERIODO_SQL) return { rows: prdo == null ? [] : [{ estado: prdo }] };
      if (s === MI_MONEDA_SQL) {
        if (sinPermisoMoneda) throw Object.assign(new Error("permission denied for table saemone"), { code: "42501" });
        return { rows: moneda == null ? [] : [{ moneda }] };
      }
      if (s === MI_TCAMBIO_SQL) return { rows: tcam == null ? [] : [{ codigo: tcam }] };
      if (s === MI_KARDEX_MAX_SQL) return { rows: [{ maximo: kardex[values[0]] ?? null }] };
      if (s === MI_SECUENCIAL_SQL) return { rows: secuencial == null ? [] : [{ secuencial, formato: "16" }] };
      if (s === MI_STOCK_SQL) return { rows: Object.entries(stock).filter(([p]) => values[3].includes(p)).map(([producto, st]) => ({ producto, stock: String(st), costo: producto === "BAL-35" ? "1.234567" : "0.5", unidad: 4 })) };
      if (s === MI_CENTROS_SQL) return { rows: centros.filter((c) => values[1].includes(c)).map((codigo) => ({ codigo })) };
      if (s === MI_MAX_COMP_SQL) return { rows: [{ num_comp: maxComp.shift() ?? 98765 }] };
      if (s === MI_CABECERA_SQL && repetidos-- > 0) throw Object.assign(new Error("llave duplicada viola restricción de unicidad «ix446_2»"), { code: "23505", constraint: "ix446_2" });
      if (s === MI_CABECERA_SQL) return { rows: [], rowCount: 1 };
      return { rows: [] };
    },
  };
}

describe("siguienteSecuencial", () => {
  it("suma uno y conserva los ceros", () => {
    expect(siguienteSecuencial("000123")).toBe("000124");
    expect(siguienteSecuencial(" 99 ")).toBe("100");
    expect(siguienteSecuencial("A12")).toBeNull();
    expect(siguienteSecuencial("123", 9)).toBe("000000124");
    expect(siguienteSecuencial("999", 3)).toBe("1000");
  });
});

describe("movimientoParams", () => {
  it("acepta el pedido y normaliza la transacción", () => {
    const p = movimientoParams(PEDIDO);
    expect(typeof p).toBe("object");
    expect(p.transaccion).toBe("C001");
    expect(p.bodega).toBe(3);
    expect(p.lineas).toHaveLength(3);
  });
  it("rechaza datos que no respetan las reglas", () => {
    expect(movimientoParams({ ...PEDIDO, modo: "borrar" })).toMatch(/modo/);
    expect(movimientoParams({ ...PEDIDO, transaccion: "C001'; --" })).toMatch(/transacción/);
    expect(movimientoParams({ ...PEDIDO, cedula: "" })).toMatch(/cédula/);
    expect(movimientoParams({ ...PEDIDO, fecha: "09/12/2026" })).toMatch(/Fecha/);
    expect(movimientoParams({ ...PEDIDO, bodega: "B1" })).toMatch(/bodega/);
    expect(movimientoParams({ ...PEDIDO, lineas: [] })).toMatch(/líneas/);
    expect(movimientoParams({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], cantidad: 0 }] })).toMatch(/cantidad/);
    expect(movimientoParams({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], cuenta: "" }] })).toMatch(/cuenta/);
    expect(movimientoParams({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], centro: "1.12.'--" }] })).toMatch(/centro/);
  });
});

describe("movimientoInventario", () => {
  const p = movimientoParams(PEDIDO);

  it("graba cabecera y líneas con el secuencial + 1 y lo guarda en saedefi", async () => {
    const c = fakeClient();
    const r = await movimientoInventario(c, p);
    expect(r).toMatchObject({ ok: true, estado: "enviado", num_comp: 98765, num_sec: "000124" });
    expect(r.total).toBe(19.77); // 12.35 + 6.17 + 1.25
    const sqls = c.log.map((x) => x.sql);
    expect(sqls[0]).toBe("BEGIN");
    expect(sqls.at(-1)).toBe("COMMIT");
    // Se bloquean el secuencial de saedefi y el stock de saeprbo (1.8.0: el egreso descuenta el stock).
    expect(sqls.filter((s) => s.endsWith("FOR UPDATE"))).toEqual([MI_SECUENCIAL_SQL + " FOR UPDATE", MI_STOCK_SQL + " FOR UPDATE"]);
    // saedefi por empresa, sucursal, módulo 10, tipo 1 y transacción.
    expect(c.log.find((x) => x.sql.startsWith(MI_SECUENCIAL_SQL)).values).toEqual([1, 1, "C001"]);
    expect(MI_SECUENCIAL_SQL).toMatch(/defi_cod_sucu = \$2 AND defi_cod_modu = 10 AND defi_tip_defi = '1'/);
    const upd = c.log.find((x) => x.sql === MI_SECUENCIAL_UPDATE_SQL);
    expect(upd.values).toEqual([1, 1, "C001", "000124"]);
    // El secuencial se guarda después de usarlo.
    expect(c.log.findIndex((x) => x.sql === MI_SECUENCIAL_UPDATE_SQL)).toBeGreaterThan(c.log.findLastIndex((x) => x.sql === MI_LINEA_SQL));
    const cab = c.log.find((x) => x.sql === MI_CABECERA_SQL).values;
    expect(cab.slice(0, 7)).toEqual(["000124", 1, 1, "C001", "0924973191", "2026-12-09", 45]);
    expect(cab.slice(7, 15)).toEqual([12, 9, 19.77, "Alimento piscina 01", "ACUIMACHALA DA-000012", "2026", "12", 7]);
    // Último tipo de cambio de saetcam y forma de saedefi.
    expect(cab.slice(16, 18)).toEqual([34, "16"]);
    expect(MI_CABECERA_SQL).toMatch(/minv_fec_entr, minv_fec_regc/);
    const lineas = c.log.filter((x) => x.sql === MI_LINEA_SQL).map((x) => x.values);
    expect(lineas).toHaveLength(3);
    // El saldo corre entre líneas del mismo producto y va en dinero (saldo × costo), como el ERP.
    expect(lineas[0].slice(14, 16)).toEqual([49.38268, 37.03701]);
    expect(lineas[1].slice(14, 16)).toEqual([37.03701, 30.864175]);
    expect(lineas[2].slice(14, 16)).toEqual([1.5, 0.25]);
    expect(lineas[0][18]).toBe("DA-000012 · 1.12.001.2612.30");
    expect(MI_LINEA_SQL).toMatch(/LOCALTIMESTAMP\(0\)/);
    // Stock descontado en saeprbo y kardex en saecost por línea.
    const stockUpd = c.log.filter((x) => x.sql === MI_STOCK_UPDATE_SQL).map((x) => x.values);
    expect(stockUpd).toEqual([[1, 1, 3, "BAL-35", 10], [1, 1, 3, "BAL-35", 5], [1, 1, 3, "CAL-01", 2.5]]);
    const kx = c.log.filter((x) => x.sql === MI_KARDEX_SQL).map((x) => x.values);
    expect(kx.map((v) => [v[0], v[1], v[2], v[3], v[10], v[11]])).toEqual([
      [27, "BAL-35", 98765, 1, 30, 1.234567], [28, "BAL-35", 98765, 2, 25, 1.234567], [1, "CAL-01", 98765, 3, 0.5, 0.5],
    ]);
    expect(c.log.filter((x) => x.sql === MI_KARDEX_MAX_SQL)).toHaveLength(2);
    expect(lineas[2][4]).toBeNull();
    expect(lineas[0][8]).toBe(98765);
    // Comprobante explícito (máximo + 1) y número de línea en dmov_cod_dmov.
    expect(cab[15]).toBe(98765);
    expect(lineas.map((v) => v[17])).toEqual([1, 2, 3]);
  });

  it("en vista previa no escribe nada", async () => {
    const c = fakeClient();
    const r = await movimientoInventario(c, { ...p, modo: "vista_previa" });
    expect(r).toMatchObject({ ok: true, estado: "se_enviaria", num_comp: null, num_sec: "000124" });
    expect(r.lineas.map((l) => l.saldo_nuevo)).toEqual([30, 25, 0.5]);
    const sqls = c.log.map((x) => x.sql);
    expect(sqls[0]).toBe("BEGIN READ ONLY");
    expect(sqls.at(-1)).toBe("ROLLBACK");
    expect(sqls.some((s) => /INSERT|UPDATE public|FOR UPDATE|advisory/.test(s))).toBe(false);
  });

  it("si el comprobante se repite (otro egreso del ERP en ese instante), toma el siguiente", async () => {
    const c = fakeClient({ maxComp: [500, 501], repetidos: 1 });
    const r = await movimientoInventario(c, p);
    expect(r).toMatchObject({ estado: "enviado", num_comp: 501 });
    expect(c.log.map((x) => x.sql)).toContain("ROLLBACK TO SAVEPOINT cabecera");
    expect(c.log.filter((x) => x.sql === MI_LINEA_SQL).every((x) => x.values[8] === 501)).toBe(true);
  });

  it("tras tres números repetidos se rinde y explica cuál", async () => {
    const r = await movimientoInventario(fakeClient({ repetidos: 3 }), p);
    expect(r).toMatchObject({ ok: false, code: "23505", message: expect.stringMatching(/ix446_2/) });
  });

  it("pone los ceros del último egreso aunque saedefi guarde el número sin ceros", async () => {
    const c = fakeClient({ secuencial: "123", ultimo: "000000123" });
    const r = await movimientoInventario(c, p);
    expect(r.num_sec).toBe("000000124");
    expect(c.log.find((x) => x.sql === MI_SECUENCIAL_UPDATE_SQL).values[3]).toBe("000000124");
  });

  it("no graba dos veces el mismo descargo", async () => {
    const c = fakeClient({ ya: { num_comp: 555, num_sec: "000100" } });
    const r = await movimientoInventario(c, p);
    expect(r).toMatchObject({ estado: "existia", num_comp: 555, num_sec: "000100" });
    expect(c.log.some((x) => x.sql === MI_CABECERA_SQL)).toBe(false);
  });

  it("periodo o ejercicio cerrado en el ERP: no escribe y lo dice", async () => {
    const mes = await movimientoInventario(fakeClient({ prdo: "C" }), p);
    expect(mes).toMatchObject({ estado: "error", num_comp: null, mensaje: expect.stringMatching(/periodo 12\/2026 está cerrado/) });
    const anio = await movimientoInventario(fakeClient({ ejer: "C" }), p);
    expect(anio.mensaje).toMatch(/ejercicio 2026 está cerrado/);
    // Sin fila de periodo el ERP deja grabar; sin tipo de cambio queda 16.
    const c = fakeClient({ prdo: null, tcam: null });
    expect(await movimientoInventario(c, p)).toMatchObject({ estado: "enviado" });
    expect(c.log.find((x) => x.sql === MI_CABECERA_SQL).values[16]).toBe(16);
  });

  it("si falta stock, centro o usuario, no escribe y explica", async () => {
    const sinStock = await movimientoInventario(fakeClient({ stock: { "BAL-35": 12, "CAL-01": 3 } }), p);
    expect(sinStock.estado).toBe("error");
    expect(sinStock.mensaje).toMatch(/Línea 2: no alcanza el stock de BAL-35/);
    const sinCentro = await movimientoInventario(fakeClient({ centros: ["1.12.001.2612.30"] }), p);
    expect(sinCentro.mensaje).toMatch(/1\.12\.002\.2612\.30 aún no está creado/);
    const sinUsuario = await movimientoInventario(fakeClient({ usuario: false }), p);
    expect(sinUsuario.mensaje).toMatch(/no tiene usuario/);
    const sinSec = await movimientoInventario(fakeClient({ secuencial: null }), p);
    expect(sinSec.mensaje).toMatch(/saedefi/);
    for (const r of [sinStock, sinCentro, sinUsuario, sinSec]) expect(r.num_comp).toBeNull();
  });

  it("si el ERP falla, deshace y devuelve el código", async () => {
    const c = fakeClient();
    const q = c.query;
    c.query = async (sql, v) => { if (sql === MI_LINEA_SQL) throw Object.assign(new Error("permission denied for table saedmov"), { code: "42501" }); return q(sql, v); };
    const r = await movimientoInventario(c, p);
    expect(r).toMatchObject({ ok: false, code: "42501" });
    expect(c.log.at(-1).sql).toBe("ROLLBACK");
  });

  it("resuelve moneda (saemone) y tipo de cambio (saetcam) por empresa, ej. empresa 14 PL (moneda 27, tcam 354)", async () => {
    const pPl = movimientoParams({ ...PEDIDO, empresa: "14", sucursal: "15", referencia: "ACUIMACHALA PL-DA-000001" });
    const c = fakeClient({ moneda: 27, tcam: 354 });
    const r = await movimientoInventario(c, pPl);
    expect(r).toMatchObject({ ok: true, estado: "enviado" });
    expect(c.log.find((x) => x.sql === MI_MONEDA_SQL).values).toEqual([14]);
    expect(c.log.find((x) => x.sql === MI_TCAMBIO_SQL).values).toEqual([14, 27]);
    const cab = c.log.find((x) => x.sql === MI_CABECERA_SQL).values;
    expect(cab[16]).toBe(354);
    expect(cab[18]).toBe(27);

    // En otra empresa sin tipo de cambio en saetcam, no inventa 16: avisa con error controlado.
    const sinTcam = await movimientoInventario(fakeClient({ moneda: 27, tcam: null }), pPl);
    expect(sinTcam).toMatchObject({ ok: true, estado: "error", num_comp: null, mensaje: expect.stringMatching(/empresa 14 y moneda 27/) });
  });

  it("si el usuario ERP aún no tiene permiso sobre saemone, retrocede el savepoint y usa moneda 1", async () => {
    const c = fakeClient({ sinPermisoMoneda: true, tcam: 34 });
    const r = await movimientoInventario(c, p);
    expect(r).toMatchObject({ ok: true, estado: "enviado" });
    expect(c.log.map((x) => x.sql)).toContain("ROLLBACK TO SAVEPOINT moneda");
    expect(c.log.find((x) => x.sql === MI_TCAMBIO_SQL).values).toEqual([1, 1]);
    expect(c.log.find((x) => x.sql === MI_CABECERA_SQL).values[18]).toBe(1);
  });
});

describe("anularEgreso", () => {
  const p = anularParams({ empresa: "1", modo: "activo", transaccion: "C001", num_comp: 98765, referencia: "ACUIMACHALA DA-000012" });
  const cliente = (estado, rowCount = 1, conStock = false, asiento = null, idAuto = true) => {
    const log = [];
    return { log, async query(sql, values) {
      log.push({ sql, values });
      if (sql === MI_ANULAR_ID_AUDITORIA_SQL) return { rows: [{ automatico: idAuto }] };
      if (sql.startsWith(MI_ANULAR_BUSCAR_SQL)) return { rows: estado == null ? [] : [{ num_comp: 98765, num_sec: "000000124", estado, asiento, sucursal: "1", ejercicio: 7, usuario: 55 }] };
      if (sql === MI_ANULAR_COLUMNAS_SQL) return { rows: (values[0] === "saeminv" ? ["minv_num_comp", "minv_est_minv"] : ["dmov_num_comp", "dmov_est_dmov"]).map((columna) => ({ columna })) };
      if (sql === MI_USUARIO_SQL) return { rows: values[0] === "0912345678" ? [{ codigo_usuario: 12, usuario_web: 3 }] : [] };
      if (sql === MI_ANULAR_CABECERA_SQL) return { rows: [], rowCount };
      if (sql === MI_ANULAR_STOCK_SQL) return { rows: conStock ? [{ producto: "BAL-35 ", sucursal: "1", bodega: "3", cantidad: "10.000000" }, { producto: "CAL-01", sucursal: 1, bodega: 3, cantidad: "2.5" }] : [] };
      return { rows: [], rowCount: 0 };
    } };
  };

  it("valida el pedido", () => {
    expect(anularParams({ empresa: 1, modo: "activo", transaccion: "C001", num_comp: "x", referencia: "r" })).toMatch(/comprobante/);
    expect(anularParams({ empresa: 1, modo: "activo", transaccion: "C001", num_comp: 5, referencia: "" })).toMatch(/referencia/);
  });

  it("pendiente en el ERP (estado 1): estado 0 y cantidades y costos en cero", async () => {
    const c = cliente("1");
    expect(await anularEgreso(c, p)).toMatchObject({ ok: true, estado: "anulado" });
    expect(c.log.find((x) => x.sql === MI_ANULAR_CABECERA_SQL).values).toEqual([1, "C001", 98765]);
    expect(c.log.find((x) => x.sql === MI_ANULAR_LINEAS_SQL).values).toEqual([1, 98765]);
    for (const c of ["dmov_can_dmov = 0", "dmov_can_entr = 0", "dmov_cun_dmov = 0", "dmov_cto_dmov = 0", "dmov_con_dmov = '0'", "dmov_pun_dmov = 0",
      "dmov_pto_dmov = 0", "dmov_ds1_dmov = 0", "dmov_ds4_dmov = 0", "dmov_des_tota = 0", "dmov_imp_dmov = 0", "dmov_iva_dmov = 0",
      "dmov_ice_dmov = 0", "dmov_pto1_dmov = 0", "dmov_est_dmov = '0'", "dmov_cod_lote = NULL"]) expect(MI_ANULAR_LINEAS_SQL).toContain(c);
    for (const c of ["minv_est_minv = '0'", "minv_tot_minv = 0", "minv_con_iva = 0", "minv_sin_iva = 0", "minv_iva_valo = 0", "minv_otr_valo = 0",
      "minv_fle_minv = 0", "minv_imp_tot = 0", "minv_dge_valo = 0"]) expect(MI_ANULAR_CABECERA_SQL).toContain(c);
    expect(c.log.at(-1).sql).toBe("COMMIT");
  });

  it("como el ERP: copia a saeminv_an y saedmov_an (columnas comunes) antes de poner en cero", async () => {
    const c = cliente("1");
    await anularEgreso(c, p);
    const i = (re) => c.log.findIndex((x) => re.test(x.sql));
    const cab = c.log[i(/INSERT INTO public\.saeminv_an/)];
    const lin = c.log[i(/INSERT INTO public\.saedmov_an/)];
    expect(cab.sql).toBe('INSERT INTO public.saeminv_an ("minv_num_comp", "minv_est_minv")\nSELECT "minv_num_comp", "minv_est_minv" FROM public.saeminv\nWHERE minv_cod_empr = $1 AND minv_cod_tran = $2 AND minv_num_comp = $3');
    expect(cab.values).toEqual([1, "C001", 98765]);
    expect(lin.values).toEqual([1, 98765]);
    expect(i(/INSERT INTO public\.saeminv_an/)).toBeLessThan(c.log.findIndex((x) => x.sql === MI_ANULAR_CABECERA_SQL));
    expect(i(/INSERT INTO public\.saedmov_an/)).toBeLessThan(c.log.findIndex((x) => x.sql === MI_ANULAR_LINEAS_SQL));
    expect(copiaSql("saedmov", ['a"b'], "x")).toContain('"a""b"');
  });

  it("registra la anulación en saeuminv_an con el usuario_id (web) de quien anula (o el que grabó)", async () => {
    const c = cliente("1");
    await anularEgreso(c, { ...p, cedula: "0912345678" });
    expect(c.log.find((x) => x.sql === MI_ANULAR_AUDITORIA_SQL).values).toEqual([1, 1, 7, 98765, 3]);
    expect(MI_ANULAR_AUDITORIA_SQL).toMatch(/'AN'\)/);
    const sin = cliente("1");
    await anularEgreso(sin, p);
    expect(sin.log.find((x) => x.sql === MI_ANULAR_AUDITORIA_SQL).values).toEqual([1, 1, 7, 98765, 55]);
    expect(sin.log.some((x) => x.sql === MI_USUARIO_SQL)).toBe(false);
    expect(anularParams({ empresa: 1, modo: "activo", transaccion: "C001", num_comp: 5, referencia: "r", cedula: "12" })).toMatch(/cédula/);
    // uminv_cod_uminv sin valor por defecto: mayor + 1.
    const conId = cliente("1", 1, false, null, false);
    await anularEgreso(conId, p);
    expect(conId.log.find((x) => x.sql === MI_ANULAR_AUDITORIA_ID_SQL).values).toEqual([1, 1, 7, 98765, 55]);
    expect(conId.log.some((x) => x.sql === MI_ANULAR_AUDITORIA_SQL)).toBe(false);
  });

  it("con asiento contable (minv_comp_cont) no se anula", async () => {
    expect([tieneAsiento(null), tieneAsiento(" "), tieneAsiento("0"), tieneAsiento("000"), tieneAsiento("D-123")]).toEqual([false, false, false, false, true]);
    const c = cliente("1", 1, false, "4521");
    expect(await anularEgreso(c, p)).toMatchObject({ estado: "error", mensaje: expect.stringMatching(/asiento contable/) });
    expect(c.log.some((x) => /^\s*(UPDATE|INSERT)/.test(x.sql))).toBe(false);
    expect(c.log.at(-1).sql).toBe("ROLLBACK");
  });

  it("si el egreso descontó stock (1.8.0), lo devuelve y anula su kardex", async () => {
    const c = cliente("1", 1, true);
    expect(await anularEgreso(c, p)).toMatchObject({ estado: "anulado" });
    const i = (sql) => c.log.findIndex((x) => x.sql === sql);
    expect(i(MI_ANULAR_STOCK_SQL)).toBeLessThan(i(MI_ANULAR_LINEAS_SQL));
    expect(c.log.filter((x) => x.sql === MI_STOCK_UPDATE_SQL).map((x) => x.values)).toEqual([[1, 1, 3, "BAL-35", -10], [1, 1, 3, "CAL-01", -2.5]]);
    expect(c.log.find((x) => x.sql === MI_ANULAR_KARDEX_SQL).values).toEqual([1, 98765]);
    // Egreso anterior a 1.8.0 (sin kardex): no toca el stock.
    const viejo = cliente("1");
    await anularEgreso(viejo, p);
    expect(viejo.log.some((x) => x.sql === MI_STOCK_UPDATE_SQL || x.sql === MI_ANULAR_KARDEX_SQL)).toBe(false);
  });

  it("contabilizado en el ERP (MY): no se toca", async () => {
    const c = cliente("M");
    const r = await anularEgreso(c, p);
    expect(r).toMatchObject({ estado: "error", mensaje: expect.stringMatching(/contabilizado/) });
    expect(c.log.some((x) => x.sql === MI_ANULAR_CABECERA_SQL)).toBe(false);
    expect(c.log.at(-1).sql).toBe("ROLLBACK");
  });

  it("ya anulado o no encontrado", async () => {
    expect(await anularEgreso(cliente("0"), p)).toMatchObject({ estado: "ya_anulado" });
    expect(await anularEgreso(cliente(null), p)).toMatchObject({ estado: "error", mensaje: expect.stringMatching(/No se encontró/) });
  });

  it("en vista previa no escribe", async () => {
    const c = cliente("1");
    expect(await anularEgreso(c, { ...p, modo: "vista_previa" })).toMatchObject({ estado: "se_anularia" });
    expect(c.log[0].sql).toBe("BEGIN READ ONLY");
    expect(c.log.some((x) => /^\s*UPDATE/.test(x.sql))).toBe(false);
  });
});

describe("costosEgresos (1.7)", () => {
  it("valida el pedido", () => {
    expect(costosParams({ empresa: 1, transaccion: "C001", egresos: [] })).toMatch(/No hay egresos/);
    expect(costosParams({ empresa: 1, transaccion: "C001", egresos: [{ num_comp: 0, referencia: "x" }] })).toMatch(/comprobante/);
    expect(costosParams({ empresa: 1, transaccion: "c001", egresos: [{ num_comp: "5", referencia: " ACUIMACHALA DA-000001 " }] }))
      .toEqual({ empresa: 1, transaccion: "C001", egresos: [{ num_comp: 5, referencia: "ACUIMACHALA DA-000001" }] });
  });

  it("lee en solo lectura el costo de cada línea y descarta otra referencia", async () => {
    const log = [];
    const client = { async query(sql, values) {
      log.push(sql);
      if (sql === MI_COSTOS_CABECERA_SQL) {
        expect(values).toEqual([1, "C001", [10, 11, 12]]);
        return { rows: [{ num_comp: 10, referencia: "ACUIMACHALA DA-000001", estado: "M", total: "315.00" }, { num_comp: 11, referencia: "OTRO", estado: "1", total: "1" }] };
      }
      if (sql === MI_COSTOS_LINEAS_SQL) return { rows: [
        { num_comp: 10, linea: 1, producto: "BAL-35 ", cantidad: "10.000000", costo: "31.500000", total: "300.00", precio: "31.5", costo_promedio: "31.5", estado: "1" },
        { num_comp: 11, linea: 1, producto: "X", cantidad: "1", costo: "1", total: "1", precio: "1", costo_promedio: "1", estado: "1" },
      ] };
      return { rows: [] };
    } };
    const p = costosParams({ empresa: 1, transaccion: "C001", egresos: [
      { num_comp: 10, referencia: "ACUIMACHALA DA-000001" }, { num_comp: 11, referencia: "ACUIMACHALA DA-000002" }, { num_comp: 12, referencia: "ACUIMACHALA DA-000003" },
    ] });
    const r = await costosEgresos(client, p);
    expect(log[0]).toBe("BEGIN READ ONLY");
    expect(log.at(-1)).toBe("ROLLBACK");
    expect(r.ok).toBe(true);
    expect(r.egresos[0]).toMatchObject({ num_comp: 10, encontrado: true, estado: "M", total: 315, lineas: [{ linea: 1, producto: "BAL-35", cantidad: 10, costo: 31.5, total: 315 }] });
    expect(r.egresos[1]).toMatchObject({ num_comp: 11, encontrado: false, lineas: [] });
    expect(r.egresos[2]).toMatchObject({ num_comp: 12, encontrado: false });
  });

  it("devuelve el error del ERP", async () => {
    const client = { async query(sql) { if (sql === MI_COSTOS_CABECERA_SQL) throw Object.assign(new Error("permiso denegado"), { code: "42501" }); return { rows: [] }; } };
    const r = await costosEgresos(client, costosParams({ empresa: 1, transaccion: "C001", egresos: [{ num_comp: 1, referencia: "r" }] }));
    expect(r).toMatchObject({ ok: false, code: "42501" });
  });
});

// ---------------------------------------------------------------------------------------------------------
// Ingreso de producción (1.10.0): la cosecha entra a la bodega 4 como ingreso 005.
describe("ingreso de producción (cosecha)", () => {
  const ING = {
    empresa: "1", sucursal: "1", bodega: "4", modo: "activo", tipo: "ingreso", transaccion: "005", referencia: "ACUIMACHALA COS-000007",
    fecha: "2026-12-12", cedula: "0924973191", observacion: "Cosecha final P01",
    lineas: [{ producto: "001-VTA-CAM-CAM-0001", cantidad: 30000, total: 40500, centro: "1.12.001.2612.40", cuenta: "1.1.07.01.001", detalle: "COS-000007 · 1.12.001.2612.40" }],
  };
  const cli = ({ fila = { stock: "1000", costo: "1.5", unidad: 73 }, unidadOtra = 73 } = {}) => {
    const log = [];
    const base = (sql) => sql.replace(/ FOR UPDATE$/, "");
    return { log, async query(sql, values) {
      log.push({ sql, values });
      const s = base(sql);
      if (s === MI_USUARIO_SQL) return { rows: [{ codigo_usuario: 45, usuario_web: 7 }] };
      if (s === MI_EJERCICIO_SQL) return { rows: [{ ejercicio: 9, estado: "A" }] };
      if (s === MI_PERIODO_SQL) return { rows: [{ estado: "A" }] };
      if (s === MI_MONEDA_SQL) return { rows: [{ moneda: 1 }] };
      if (s === MI_TCAMBIO_SQL) return { rows: [{ codigo: 34 }] };
      if (s === MI_SECUENCIAL_INGRESO_SQL) return { rows: [{ secuencial: "00000009", formato: "22" }] };
      if (s === MI_STOCK_SQL) return { rows: fila ? [{ producto: "001-VTA-CAM-CAM-0001", ...fila }] : [] };
      if (s === MI_UNIDAD_SQL) return { rows: unidadOtra == null ? [] : [{ unidad: unidadOtra }] };
      if (s === MI_CENTROS_SQL) return { rows: [{ codigo: "1.12.001.2612.40" }] };
      if (s === MI_MAX_COMP_SQL) return { rows: [{ num_comp: 5000 }] };
      if (s === MI_KARDEX_MAX_SQL) return { rows: [{ maximo: 10 }] };
      if (s === MI_CABECERA_SQL) return { rows: [], rowCount: 1 };
      return { rows: [] };
    } };
  };

  it("valida el tipo y exige el valor de cada línea", () => {
    expect(movimientoParams(ING)).toMatchObject({ tipo: "ingreso", transaccion: "005", bodega: 4, lineas: [{ total: 40500 }] });
    expect(movimientoParams({ ...ING, tipo: "otro" })).toMatch(/egreso o ingreso/);
    expect(movimientoParams({ ...ING, lineas: [{ ...ING.lineas[0], total: undefined }] })).toMatch(/valor del ingreso/);
    expect(movimientoParams({ ...ING, tipo: undefined }).tipo).toBe("egreso");
    expect(MI_SECUENCIAL_INGRESO_SQL).toMatch(/defi_tip_defi = '0'/);
    expect(MI_KARDEX_INGRESO_SQL).toMatch(/1, 'I'\)/);
  });

  it("suma el stock, recalcula el costo promedio y graba kardex I con el secuencial de tipo 0", async () => {
    const c = cli();
    const r = await movimientoInventario(c, movimientoParams(ING));
    expect(r).toMatchObject({ ok: true, estado: "enviado", num_comp: 5000, num_sec: "00000010", total: 40500 });
    const l = r.lineas[0];
    expect([l.costo, l.saldo_anterior, l.saldo_nuevo, l.costo_promedio]).toEqual([1.35, 1000, 31000, 1.354839]);
    expect(c.log.find((x) => x.sql === MI_INGRESO_STOCK_UPDATE_SQL).values).toEqual([1, 1, 4, "001-VTA-CAM-CAM-0001", 30000, 1.354839]);
    expect(c.log.some((x) => x.sql === MI_STOCK_UPDATE_SQL)).toBe(false);
    const kx = c.log.find((x) => x.sql === MI_KARDEX_INGRESO_SQL).values;
    expect([kx[0], kx[10], kx[11]]).toEqual([11, 31000, 1.35]);
    expect(c.log.find((x) => x.sql === MI_SECUENCIAL_INGRESO_UPDATE_SQL).values).toEqual([1, 1, "005", "00000010"]);
    const lin = c.log.find((x) => x.sql === MI_LINEA_SQL).values;
    expect([lin[5], lin[6], lin[11], lin[12], lin[14], lin[15]]).toEqual(["1.1.07.01.001", 73, 1.35, 40500, 1500, 42000.009]);
    expect(c.log.find((x) => x.sql === MI_CABECERA_SQL).values.slice(16, 18)).toEqual([34, "22"]);
  });

  it("bodega sin saldo o en negativo: el costo promedio es el del ingreso; unidad de otra bodega", async () => {
    const c = cli({ fila: { stock: null, costo: null, unidad: null } });
    const r = await movimientoInventario(c, movimientoParams({ ...ING, modo: "vista_previa" }));
    expect(r).toMatchObject({ estado: "se_enviaria", mensaje: expect.stringMatching(/ingreso 005/) });
    expect(r.lineas[0]).toMatchObject({ unidad: 73, saldo_anterior: 0, saldo_nuevo: 30000, costo_promedio: 1.35 });
    expect(c.log.at(-1).sql).toBe("ROLLBACK");
  });

  it("producto sin fila en la bodega del ERP: no graba y lo dice", async () => {
    const r = await movimientoInventario(cli({ fila: null }), movimientoParams(ING));
    expect(r).toMatchObject({ estado: "error", mensaje: expect.stringMatching(/no está creado en la bodega 4/) });
  });

  it("anular un ingreso resta el stock si aún está en la bodega; si ya salió, no anula", async () => {
    const p = anularParams({ empresa: "1", modo: "activo", tipo: "ingreso", transaccion: "005", num_comp: 5000, referencia: "ACUIMACHALA COS-000007" });
    const anul = (stock) => {
      const log = [];
      return { log, async query(sql, values) {
        log.push({ sql, values });
        if (sql.startsWith(MI_ANULAR_BUSCAR_SQL)) return { rows: [{ num_comp: 5000, num_sec: "00000010", estado: "1", asiento: null, sucursal: "1", ejercicio: 9, usuario: 7 }] };
        if (sql === MI_ANULAR_STOCK_INGRESO_SQL) return { rows: [{ producto: "001-VTA-CAM-CAM-0001", sucursal: "1", bodega: "4", cantidad: "30000", stock }] };
        if (sql === MI_ANULAR_COLUMNAS_SQL) return { rows: (values[0] === "saeminv" ? ["minv_num_comp"] : ["dmov_num_comp"]).map((columna) => ({ columna })) };
        if (sql === MI_ANULAR_CABECERA_SQL) return { rows: [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      } };
    };
    const ok = anul("31000");
    expect(await anularEgreso(ok, p)).toMatchObject({ estado: "anulado" });
    expect(ok.log.find((x) => x.sql === MI_STOCK_UPDATE_SQL).values).toEqual([1, 1, 4, "001-VTA-CAM-CAM-0001", 30000]);
    expect(ok.log.some((x) => x.sql === MI_ANULAR_KARDEX_INGRESO_SQL)).toBe(true);
    const vendido = anul("12000");
    expect(await anularEgreso(vendido, p)).toMatchObject({ estado: "error", mensaje: expect.stringMatching(/ya salió camarón/) });
    expect(vendido.log.some((x) => x.sql === MI_ANULAR_CABECERA_SQL)).toBe(false);
    expect(vendido.log.at(-1).sql).toBe("ROLLBACK");
  });
});
