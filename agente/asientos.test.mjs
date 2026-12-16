// Diario contable hacia el ERP (saeasto/saedasi): validación del pedido y lógica con un cliente simulado.
import { describe, expect, it } from "vitest";
import {
  AS_CABECERA_SQL, AS_CENTROS_SQL, AS_CUENTAS_SQL, AS_EJERCICIO_SQL, AS_LINEAS_SQL, AS_LOCK_SQL, AS_MAX_SQL, AS_MONEDA_SQL, AS_PERIODO_SQL, AS_TIDU_SQL,
  AS_USUARIO_SQL, AS_YA_SQL, AS_SECU_SQL, AS_SECU_UPDATE_SQL, AS_SECU_INSERT_SQL, AS_MAYORIZAR_MINV_SQL, AS_INFO_SQL, AS_DESMAYORIZAR_MINV_SQL, anularParams, anularAsiento, consultaParams, consultarAsientos, asientoParams, grabarAsiento, siguienteCodigo, numeroAsiento, siguienteTexto,
} from "./asientos.mjs";

const PEDIDO = {
  empresa: "1", sucursal: "1", modo: "activo", tidu: "010", estado: "my", referencia: "ACUIMACHALA DIARIO DESCARGO 2026-12",
  fecha: "2026-12-31", cedula: "0924973191", detalle: "Diario Descargo de bodega 12/2026 · Acuimachala",
  lineas: [
    { cuenta: "1.2.03.01.001", nombre: "ANIMALES VIVOS", centro: "1.12.001.2612.30", debe: 100.5, haber: 0 },
    { cuenta: "1.2.03.01.001", centro: "1.12.002.2612.30", debe: "50.25", haber: 0 },
    { cuenta: "1.1.03.01.001", centro: null, debe: 0, haber: 150.75 },
  ],
};

function fakeClient({ ya = null, usuario = true, ejer = "A", prdo = "A", tidu = true, moneda = 1, sinPermisoMoneda = false, centros = ["1.12.001.2612.30", "1.12.002.2612.30"],
  cuentas = ["1.2.03.01.001", "1.1.03.01.001"], sinPlan = false, ultimo = "0101200000007", repetidos = 0, secu = { asiento: "00000005", diario: "00000005" }, sinSecu = false, pendientes = [4400] } = {}) {
  const log = [];
  return {
    log,
    async query(sql, values) {
      log.push({ sql, values });
      if (sql === AS_YA_SQL) return { rows: ya ? [ya] : [] };
      if (sql === AS_INFO_SQL) return { rows: values[2].filter((c) => c === "0101200000003").map((codigo) => ({ codigo, tipo: "010", tipo_nombre: "INVENTARIOS - EGRESOS",
        fecha: new Date("2026-12-31T00:00:00Z"), estado: "MY", total: "150.75", detalle: "X | Y", usuario: "FBELTRAN", grabado: new Date("2026-12-15T17:00:00Z"), lineas: "3", mayorizados: "25" })) };
      if (sql === AS_USUARIO_SQL) return { rows: usuario ? [{ codigo_usuario: 38, usuario_web: 42, usuario: "fbeltran" }] : [] };
      if (sql === AS_EJERCICIO_SQL) return { rows: [{ ejercicio: 27, estado: ejer }] };
      if (sql === AS_PERIODO_SQL) return { rows: [{ estado: prdo }] };
      if (sql === AS_TIDU_SQL) return { rows: tidu ? [{ modulo: 10, tipo: "DI", nombre: "INVENTARIOS - EGRESOS" }] : [] };
      if (sql === AS_MONEDA_SQL) {
        if (sinPermisoMoneda) throw Object.assign(new Error("permission denied for table saemone"), { code: "42501" });
        return { rows: moneda == null ? [] : [{ moneda }] };
      }
      if (sql === AS_CENTROS_SQL) return { rows: centros.filter((c) => values[1].includes(c)).map((codigo) => ({ codigo })) };
      if (sql === AS_CUENTAS_SQL) {
        if (sinPlan) throw Object.assign(new Error('relation "public.saecuen" does not exist'), { code: "42P01" });
        return { rows: cuentas.filter((c) => values[1].includes(c)).map((codigo) => ({ codigo, nombre: `CUENTA ${codigo}` })) };
      }
      if (sql === AS_MAX_SQL) return { rows: [{ codigo: ultimo }] };
      if (sql.replace(/ FOR UPDATE$/, "") === AS_SECU_SQL) {
        if (sinSecu) throw Object.assign(new Error('relation "public.saesecu" does not exist'), { code: "42P01" });
        return { rows: secu ? [secu] : [] };
      }
      if (sql === AS_MAYORIZAR_MINV_SQL) return { rows: [], rowCount: pendientes.includes(values[3]) ? 1 : 0 };
      if (sql === AS_CABECERA_SQL && repetidos-- > 0) throw Object.assign(new Error("duplicada"), { code: "23505" });
      return { rows: [] };
    },
  };
}

describe("asientoParams", () => {
  it("normaliza el pedido y revisa que cuadre", () => {
    const p = asientoParams(PEDIDO);
    expect(typeof p).toBe("object");
    expect(p).toMatchObject({ empresa: 1, sucursal: 1, tidu: "010", estado: "MY", fecha: "2026-12-31" });
    expect(p.lineas[1]).toEqual({ cuenta: "1.2.03.01.001", nombre: null, centro: "1.12.002.2612.30", debe: 50.25, haber: 0, detalle: null });
  });
  it("rechaza un diario que no cuadra", () => {
    expect(asientoParams({ ...PEDIDO, lineas: [PEDIDO.lineas[0], { ...PEDIDO.lineas[2], haber: 100 }] })).toMatch(/no cuadra/);
  });
  it("rechaza una línea con debe y haber, o en cero", () => {
    expect(asientoParams({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], haber: 1 }, PEDIDO.lineas[2]] })).toMatch(/debe o al haber/);
    expect(asientoParams({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], debe: 0 }, PEDIDO.lineas[2]] })).toMatch(/debe o al haber/);
  });
  it("pide tipo de 3 dígitos, cuenta, cédula y centro válido", () => {
    expect(asientoParams({ ...PEDIDO, tidu: "51" })).toMatch(/3 dígitos/);
    expect(asientoParams({ ...PEDIDO, cedula: "" })).toMatch(/cédula/);
    expect(asientoParams({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], cuenta: "" }, PEDIDO.lineas[2]] })).toMatch(/cuenta/);
    expect(asientoParams({ ...PEDIDO, lineas: [{ ...PEDIDO.lineas[0], centro: "X" }, PEDIDO.lineas[2]] })).toMatch(/centro/);
  });
  it("quita la barra de la referencia (separa la referencia del detalle en el ERP)", () => {
    expect(asientoParams({ ...PEDIDO, referencia: "A | B" }).referencia).toBe("A / B");
  });
});

describe("siguienteCodigo", () => {
  it("tipo + mes + 8 dígitos, como el ERP", () => {
    expect(siguienteCodigo("010", 12, "0101200000007")).toBe("0101200000008");
    expect(siguienteCodigo("051", 3, null)).toBe("0510300000001");
    expect(siguienteCodigo("010", 12, "0361200000009")).toBe("0101200000001");
  });
});

describe("secuencial de saesecu", () => {
  it("lee el número con o sin el código completo y suma con ceros", () => {
    expect(numeroAsiento("00000012")).toBe(12);
    expect(numeroAsiento("0101200000012")).toBe(12);
    expect(numeroAsiento(null)).toBe(0);
    expect(siguienteTexto("00000009")).toBe("00000010");
    expect(siguienteTexto(null)).toBe("00000001");
  });
});

describe("grabarAsiento", () => {
  it("graba cabecera y líneas en una transacción", async () => {
    const c = fakeClient();
    const r = await grabarAsiento(c, asientoParams(PEDIDO));
    expect(r).toMatchObject({ ok: true, estado: "enviado", codigo: "0101200000008", total: 150.75, lineas: 3 });
    const sqls = c.log.map((x) => x.sql);
    expect(sqls[0]).toBe("BEGIN");
    expect(sqls[1]).toBe(AS_LOCK_SQL);
    expect(sqls.at(-1)).toBe("COMMIT");
    const cab = c.log.find((x) => x.sql === AS_CABECERA_SQL).values;
    expect(cab.slice(0, 7)).toEqual(["0101200000008", 1, 1, 27, 12, 38, 10]);
    expect(cab[10]).toBe("ACUIMACHALA DIARIO DESCARGO 2026-12 | Diario Descargo de bodega 12/2026 · Acuimachala");
    expect(cab[11]).toBe("MY");
    expect(cab.slice(12)).toEqual(["DI", "0924973191", "010", "FBELTRAN", 42, null, 1]);
    const lin = c.log.find((x) => x.sql === AS_LINEAS_SQL).values;
    expect(lin.slice(0, 6)).toEqual(["0101200000008", 1, 1, 12, 27, 42]);
    expect(lin[8]).toEqual([100.5, 50.25, 0]);
    expect(lin.slice(12)).toEqual([null, null]);
    expect(lin[9]).toEqual([0, 0, 150.75]);
    expect(lin[11][2]).toBe("CUENTA 1.1.03.01.001");
  });
  it("vista previa en solo lectura: no inserta", async () => {
    const c = fakeClient();
    const r = await grabarAsiento(c, asientoParams({ ...PEDIDO, modo: "vista_previa" }));
    expect(r).toMatchObject({ estado: "se_enviaria", codigo: "0101200000008" });
    expect(c.log[0].sql).toBe("BEGIN READ ONLY");
    expect(c.log.some((x) => x.sql === AS_CABECERA_SQL || x.sql === AS_LINEAS_SQL)).toBe(false);
  });
  it("no graba dos veces el mismo diario", async () => {
    const c = fakeClient({ ya: { codigo: "0101200000003", estado: "MY", total: "150.75" } });
    const r = await grabarAsiento(c, asientoParams(PEDIDO));
    expect(r).toMatchObject({ estado: "existia", codigo: "0101200000003", lineas: 3,
      info: { tipo: "010", tipo_nombre: "INVENTARIOS - EGRESOS", fecha: "2026-12-31", estado_nombre: "Mayorizado", mayorizados: 25 } });
    expect(c.log.some((x) => x.sql === AS_CABECERA_SQL)).toBe(false);
  });
  it("no graba si falta un centro o una cuenta en el ERP", async () => {
    let r = await grabarAsiento(fakeClient({ centros: ["1.12.001.2612.30"] }), asientoParams(PEDIDO));
    expect(r).toMatchObject({ estado: "error" });
    expect(r.mensaje).toMatch(/1\.12\.002\.2612\.30/);
    r = await grabarAsiento(fakeClient({ cuentas: ["1.2.03.01.001"] }), asientoParams(PEDIDO));
    expect(r.mensaje).toMatch(/1\.1\.03\.01\.001/);
  });
  it("sin tabla de plan de cuentas, sigue y lo avisa", async () => {
    const c = fakeClient({ sinPlan: true });
    const r = await grabarAsiento(c, asientoParams(PEDIDO));
    expect(r.estado).toBe("enviado");
    expect(r.mensaje).toMatch(/saecuen/);
    expect(c.log.some((x) => x.sql === "ROLLBACK TO SAVEPOINT cuentas")).toBe(true);
  });
  it("periodo o ejercicio cerrados, o tipo de diario inexistente: no graba", async () => {
    expect((await grabarAsiento(fakeClient({ prdo: "C" }), asientoParams(PEDIDO))).mensaje).toMatch(/periodo 12\/2026 está cerrado/);
    expect((await grabarAsiento(fakeClient({ ejer: "C" }), asientoParams(PEDIDO))).mensaje).toMatch(/ejercicio 2026 está cerrado/);
    expect((await grabarAsiento(fakeClient({ tidu: false }), asientoParams(PEDIDO))).mensaje).toMatch(/010 no existe/);
    expect((await grabarAsiento(fakeClient({ usuario: false }), asientoParams(PEDIDO))).mensaje).toMatch(/no tiene usuario/);
  });
  it("toma el secuencial de saesecu si va adelante y lo guarda", async () => {
    const c = fakeClient({ secu: { asiento: "00000020", diario: "00000020" } });
    const r = await grabarAsiento(c, asientoParams(PEDIDO));
    expect(r.codigo).toBe("0101200000021");
    expect(c.log.find((x) => x.sql === AS_SECU_UPDATE_SQL).values).toEqual(["1", 1, "010", 10, 27, 12, "00000021", "00000021"].map((v, i) => (i === 0 ? 1 : v)));
  });
  it("sin fila en saesecu la crea con el número usado", async () => {
    const c = fakeClient({ secu: null });
    const r = await grabarAsiento(c, asientoParams(PEDIDO));
    expect(r.codigo).toBe("0101200000008");
    expect(c.log.find((x) => x.sql === AS_SECU_INSERT_SQL).values.slice(6)).toEqual(["0101200000008", "0101200000008"]);
  });
  it("saesecu con el código completo (como en el ERP de Freddy): guarda el código en los dos", async () => {
    const c = fakeClient({ secu: { asiento: "0101200000016", diario: "0101200000016" } });
    const r = await grabarAsiento(c, asientoParams(PEDIDO));
    expect(r.codigo).toBe("0101200000017");
    expect(c.log.find((x) => x.sql === AS_SECU_UPDATE_SQL).values.slice(6)).toEqual(["0101200000017", "0101200000017"]);
  });
  it("sin saesecu legible: activo no graba, vista previa avisa", async () => {
    expect((await grabarAsiento(fakeClient({ sinSecu: true }), asientoParams(PEDIDO))).mensaje).toMatch(/saesecu/);
    const v = await grabarAsiento(fakeClient({ sinSecu: true }), asientoParams({ ...PEDIDO, modo: "vista_previa" }));
    expect(v).toMatchObject({ estado: "se_enviaria" });
    expect(v.mensaje).toMatch(/saesecu/);
  });
  it("marca mayorizados los egresos que contabiliza, como el ERP", async () => {
    const c = fakeClient();
    const r = await grabarAsiento(c, asientoParams({ ...PEDIDO, transaccion: "c001", documento: "DIARIO 12/2026", comprobantes: [{ transaccion: "C001", num_comp: 4400 }, { transaccion: "C001", num_comp: 4401 }] }));
    expect(r.mensaje).toMatch(/1 de 2 movimientos de inventario quedaron mayorizados/);
    const upd = c.log.filter((x) => x.sql === AS_MAYORIZAR_MINV_SQL);
    expect(upd.map((x) => x.values)).toEqual([[1, 1, "C001", 4400, "0101200000008"], [1, 1, "C001", 4401, "0101200000008"]]);
    const lin = c.log.find((x) => x.sql === AS_LINEAS_SQL).values;
    expect(lin.slice(12)).toEqual(["C001", "DIARIO 12/2026"]);
    expect(c.log.find((x) => x.sql === AS_CABECERA_SQL).values[17]).toBe("C001");
  });

  it("al grabar devuelve lo que el usuario ve del asiento", async () => {
    const r = await grabarAsiento(fakeClient(), asientoParams({ ...PEDIDO, comprobantes: [{ transaccion: "C001", num_comp: 4400 }] }));
    expect(r.info).toMatchObject({ codigo: "0101200000008", tipo: "010", tipo_nombre: "INVENTARIOS - EGRESOS", fecha: "2026-12-31", estado: "MY",
      estado_nombre: "Mayorizado", usuario: "FBELTRAN", lineas: 3, mayorizados: 1 });
  });

  it("código repetido: toma el siguiente", async () => {
    const c = fakeClient({ repetidos: 1 });
    const r = await grabarAsiento(c, asientoParams(PEDIDO));
    expect(r.codigo).toBe("0101200000009");
    expect(c.log.find((x) => x.sql === AS_LINEAS_SQL).values[0]).toBe("0101200000009");
  });

  it("resuelve la moneda de la empresa desde saemone (ej. empresa 14 PL -> moneda 27) y cae en 1 sin permiso", async () => {
    const cPl = fakeClient({ moneda: 27 });
    const rPl = await grabarAsiento(cPl, asientoParams({ ...PEDIDO, empresa: "14", sucursal: "15" }));
    expect(rPl.estado).toBe("enviado");
    expect(cPl.log.find((x) => x.sql === AS_MONEDA_SQL).values).toEqual([14]);
    expect(cPl.log.find((x) => x.sql === AS_CABECERA_SQL).values[18]).toBe(27);

    const cSin = fakeClient({ sinPermisoMoneda: true });
    const rSin = await grabarAsiento(cSin, asientoParams(PEDIDO));
    expect(rSin.estado).toBe("enviado");
    expect(cSin.log.map((x) => x.sql)).toContain("ROLLBACK TO SAVEPOINT moneda");
    expect(cSin.log.find((x) => x.sql === AS_CABECERA_SQL).values[18]).toBe(1);
  });
});

describe("consultarAsientos", () => {
  it("valida los códigos", () => {
    expect(consultaParams({ empresa: 1, sucursal: 1, codigos: ["0101200000003"] })).toEqual({ empresa: 1, sucursal: 1, codigos: ["0101200000003"] });
    expect(consultaParams({ empresa: 1, sucursal: 1, codigos: ["x"] })).toMatch(/no válido/);
  });
  it("lee en solo lectura y marca los que no están", async () => {
    const c = fakeClient();
    const r = await consultarAsientos(c, { empresa: 1, sucursal: 1, codigos: ["0101200000003", "0101200000009"] });
    expect(c.log[0].sql).toBe("BEGIN READ ONLY");
    expect(r.asientos[0]).toMatchObject({ codigo: "0101200000003", estado_nombre: "Mayorizado", grabado: "2026-12-15T17:00:00.000Z" });
    expect(r.asientos[1]).toEqual({ codigo: "0101200000009", encontrado: false });
  });
});

describe("anularAsiento", () => {
  const P = { empresa: 1, sucursal: 1, modo: "activo", codigo: "0101200000002", cedula: "0924973191" };
  function anulClient({ asiento = { codigo: "0101200000002", ejercicio: 27, periodo: 12, estado: "MY", detalle: "ACUIMACHALA SIEMBRA X #id | Siembra", total: "816.4" },
    ejer = "A", prdo = "A", tablas = true, minv = 1 } = {}) {
    const log = [];
    return {
      log,
      async query(sql, values) {
        log.push({ sql, values });
        if (sql.startsWith("\nSELECT asto_cod_asto AS codigo, asto_cod_ejer")) return { rows: asiento ? [asiento] : [] };
        if (sql.includes("FROM public.saeejer WHERE ejer_cod_empr = $1 AND ejer_cod_ejer")) return { rows: [{ estado: ejer }] };
        if (sql === AS_PERIODO_SQL) return { rows: [{ estado: prdo }] };
        if (sql === AS_USUARIO_SQL) return { rows: [{ codigo_usuario: 38, usuario_web: 42, usuario: "fbeltran" }] };
        if (sql.includes("information_schema.columns a")) return { rows: tablas ? [{ columna: "asto_cod_asto" }, { columna: "asto_cod_empr" }] : [] };
        if (sql.includes("SELECT count(*) AS n FROM public.saeminv")) return { rows: [{ n: String(minv) }] };
        if (sql === AS_DESMAYORIZAR_MINV_SQL) return { rows: [], rowCount: minv };
        return { rows: [], rowCount: 1 };
      },
    };
  }
  it("valida el pedido", () => {
    expect(anularParams({ empresa: 1, sucursal: 1, codigo: "123" })).toMatch(/no válido/);
    expect(anularParams({ empresa: "1", sucursal: "1", codigo: " 0101200000002 ", modo: "activo", cedula: "0924973191" })).toEqual(P);
    expect(anularParams({ empresa: 1, sucursal: 1, codigo: "0101200000002", cedula: "0924973191" }).modo).toBe("vista_previa");
    expect(anularParams({ empresa: 1, sucursal: 1, codigo: "0101200000002" })).toMatch(/cédula/);
  });
  it("copia a _an, deja AN y devuelve el inventario a pendiente, en una transacción", async () => {
    const c = anulClient();
    const r = await anularAsiento(c, P);
    expect(r).toMatchObject({ ok: true, estado: "anulado", liberados: 1 });
    const sqls = c.log.map((x) => x.sql);
    expect(sqls[0]).toBe("BEGIN");
    expect(sqls.some((s) => s.startsWith("INSERT INTO public.saeasto_an"))).toBe(true);
    expect(sqls.some((s) => s.startsWith("INSERT INTO public.saedasi_an"))).toBe(true);
    expect(sqls.some((s) => s.includes("SET dasi_dml_dasi = 0, dasi_cml_dasi = 0"))).toBe(true);
    const cab = c.log.find((x) => x.sql.includes("SET asto_est_asto = 'AN', asto_vat_asto = 0, asto_usu_modi = $5"));
    expect(cab.values).toEqual([1, 1, 27, "0101200000002", 42]);
    expect(sqls.at(-1)).toBe("COMMIT");
  });
  it("vista previa: solo lectura, no escribe", async () => {
    const c = anulClient();
    const r = await anularAsiento(c, { ...P, modo: "vista_previa" });
    expect(r.estado).toBe("se_anularia");
    expect(c.log[0].sql).toBe("BEGIN READ ONLY");
    expect(c.log.some((x) => /^(INSERT|\nUPDATE)/.test(x.sql))).toBe(false);
    expect(c.log.some((x) => x.sql.includes("FOR UPDATE"))).toBe(false);
  });
  it("no anula asientos ajenos, ya anulados, ni con periodo o ejercicio cerrado", async () => {
    expect((await anularAsiento(anulClient({ asiento: null }), P)).estado).toBe("error");
    expect((await anularAsiento(anulClient({ asiento: { codigo: "x", ejercicio: 27, periodo: 12, estado: "AN", detalle: "ACUIMACHALA X" } }), P)).estado).toBe("ya_anulado");
    expect((await anularAsiento(anulClient({ asiento: { codigo: "x", ejercicio: 27, periodo: 12, estado: "MY", detalle: "LIQ. COMP." } }), P)).mensaje).toMatch(/no lo grabó la app/);
    expect((await anularAsiento(anulClient({ prdo: "C" }), P)).mensaje).toMatch(/cerrado/);
    expect((await anularAsiento(anulClient({ ejer: "C" }), P)).mensaje).toMatch(/cerrado/);
    expect((await anularAsiento(anulClient({ tablas: false }), P)).mensaje).toMatch(/saeasto_an/);
  });
  it("el asiento anulado ya no cuenta como «ya estaba» al volver a enviar", () => {
    expect(AS_YA_SQL).toMatch(/<> 'AN'/);
  });
});
