// Pruebas del agente y de la llamada que hace la app (lib/conexiones-agente.ts), de punta a punta
// por HTTP en este equipo. La conexión a PostgreSQL se simula.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cedulaParam, createAgent, INVENTARIO_SQL, inventoryParams, inventoryRows, keyMatches, parseAllowList, USUARIO_SQL, usuarioRows } from "./agente.mjs";
import { USUARIO_SQL as APP_USUARIO_SQL } from "../lib/registro-erp";
import { testViaAgent, describeAgentResponse } from "../lib/conexiones-agente";
import { INVENTARIO_SQL as APP_SQL, readInventory } from "../lib/inventario-erp";
import { encryptSecret } from "../lib/conexiones-cifrado";
import { sendCentros } from "../lib/centros-erp";
import { checkErpCosts, costCheckDue, costCheckMessage, sendEgreso, toPedido } from "../lib/descargos-erp";

const CLAVE = "clave-del-agente-de-prueba-0123456789abcdef";
const seen = [];
const fakeTest = async (t) => {
  seen.push(t);
  if (t.password === "mala") return { ok: false, code: "28P01", message: "password authentication failed" };
  return { ok: true, version: "16.4" };
};
const invSeen = [];
const fakeInventory = async (t, values, codigos) => {
  invSeen.push({ t, values, codigos });
  const rows = [
    { codigo: "BAL35", producto: "Balanceado 35%", codigo_barras: "786", unidad: "SACO", linea: "ALIMENTO", grupo: null, categoria: null, marca: null, bodega: values[2], stock_actual: "80.000", costo_promedio_actual: "27.5000" },
    { codigo: "CAL01", producto: "Cal", codigo_barras: null, unidad: "KG", linea: null, grupo: null, categoria: null, marca: null, bodega: values[2], stock_actual: "5", costo_promedio_actual: "0.2" },
  ];
  return { ok: true, items: inventoryRows(rows, codigos) };
};
const userSeen = [];
const fakeUser = async (t, cedula) => {
  userSeen.push({ t, cedula });
  return { ok: true, items: cedula === "0705534477" ? usuarioRows([{ usuario_user: "pperez ", usuario_nombre: "Pedro", usuario_apellido: "Pérez" }]) : [] };
};
const miSeen = [];
const fakeEgreso = async (t, p) => {
  miSeen.push({ t, p });
  return { ok: true, estado: "se_enviaria", mensaje: "Se grabaría", num_comp: null, num_sec: "000123", total: 12.35, lineas: [] };
};
const ccSeen = [];
const fakeCenters = async (t, p) => {
  ccSeen.push({ t, p });
  return { ok: true, resultados: p.filas.map((f, i) => ({ codigo: f.codigo, estado: p.modo === "activo" ? "enviado" : "se_crearia", mensaje: "ok", orden: 45 + i })) };
};
const costSeen = [];
const fakeCosts = async (t, p) => {
  costSeen.push({ t, p });
  return { ok: true, egresos: p.egresos.map((e) => ({ ...e, encontrado: true, estado: "1", total: 315, lineas: [{ linea: 1, producto: "BAL-35", cantidad: 10, costo: 31.5, total: 315, precio: 31.5, costo_promedio: 31.5, estado: "1" }] })) };
};
const asSeen = [];
const fakeJournal = async (t, p) => {
  asSeen.push({ t, p });
  return { ok: true, estado: "se_enviaria", mensaje: "Se grabaría el asiento 0101200000001", codigo: "0101200000001", total: 80, lineas: 2 };
};
let server, url;

beforeAll(async () => {
  server = createAgent({ clave: CLAVE, permitir: parseAllowList("10.100.46.32:54320"), test: fakeTest, inventory: fakeInventory, user: fakeUser, costCenters: fakeCenters, inventoryMove: fakeEgreso, inventoryCosts: fakeCosts, journal: fakeJournal });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const target = { host: "10.100.46.32", port: 54320, database_name: "minesadco", username: "sisconti", password: "buena", ssl_mode: "disable" };

describe("agente", () => {
  it("compara la clave en tiempo constante y exige Bearer", () => {
    expect(keyMatches(`Bearer ${CLAVE}`, CLAVE)).toBe(true);
    expect(keyMatches(CLAVE, CLAVE)).toBe(false);
    expect(keyMatches("Bearer otra", CLAVE)).toBe(false);
    expect(keyMatches(`Bearer ${CLAVE}`, "")).toBe(false);
  });

  it("/salud responde sin clave", async () => {
    const r = await fetch(`${url}/salud`);
    expect(await r.json()).toMatchObject({ ok: true, agente: "acuimachala" });
  });

  it("la app prueba la conexión por el agente", async () => {
    const r = await testViaAgent({ url, key: CLAVE }, target);
    expect(r).toEqual({ ok: true, message: "Conexión correcta por el agente · PostgreSQL 16.4" });
    expect(seen.at(-1)).toMatchObject({ host: "10.100.46.32", port: 54320, database: "minesadco", user: "sisconti" });
  });

  it("traduce el error de PostgreSQL que devuelve el agente", async () => {
    expect((await testViaAgent({ url, key: CLAVE }, { ...target, password: "mala" })).message).toBe("Usuario o contraseña incorrectos");
  });

  it("rechaza una clave incorrecta y servidores no permitidos", async () => {
    expect((await testViaAgent({ url, key: CLAVE + "x" }, target)).message).toBe("Clave del agente incorrecta");
    const n = seen.length;
    const r = await testViaAgent({ url, key: CLAVE }, { ...target, host: "10.0.0.9" });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/PERMITIR/);
    expect(seen.length).toBe(n); // no intentó conectar
  });

  it("avisa si la URL no responde", async () => {
    const r = await testViaAgent({ url: "http://127.0.0.1:1", key: CLAVE }, target);
    expect(r.message).toMatch(/No se pudo llegar/);
  });
});

describe("respuestas de Cloudflare", () => {
  it("Access sin token y túnel caído", () => {
    expect(describeAgentResponse(403, null, "x").message).toMatch(/Cloudflare Access/);
    expect(describeAgentResponse(530, null, "x").message).toMatch(/túnel no responde/);
    expect(describeAgentResponse(502, null, "x").message).toMatch(/túnel no responde/);
  });
});

describe("inventario", () => {
  it("la consulta del agente y la de la app son la misma", () => {
    expect(INVENTARIO_SQL).toBe(APP_SQL);
    // La consulta de la empresa tal cual: desde saeprbo, con costo, sin saldo 0, y solo empresa, sucursal y bodega como parámetros.
    expect(INVENTARIO_SQL).toMatch(/FROM saeprbo pb/);
    expect(INVENTARIO_SQL).toMatch(/pb\.prbo_uco_prod   AS costo_promedio_actual/);
    expect(INVENTARIO_SQL).toMatch(/WHERE pb\.prbo_cod_empr = \$1\s+AND pb\.prbo_cod_sucu = \$2\s+AND pb\.prbo_cod_bode = \$3\s+AND pb\.prbo_est_prod = '1'\s+AND pb\.prbo_dis_prod <> 0/);
    expect(INVENTARIO_SQL).not.toMatch(/\$4|LIMIT/);
  });

  it("valida los parámetros y devuelve cantidades y costos tal cual, como números", () => {
    expect(inventoryParams({ empresa: "1", sucursal: "1", bodega: "1" })).toEqual({ values: ["1", "1", "1"], codigos: null });
    expect(inventoryRows([{ codigo: 12, bodega: 1, stock_actual: "3.500", costo_promedio_actual: "1.2345" }])).toEqual([{ codigo: "12", bodega: "1", codigo_barras: null, stock_actual: 3.5, costo_promedio_actual: 1.2345 }]);
    expect(inventoryParams({ empresa: "1; drop table x", sucursal: "1", bodega: "1" })).toMatch(/códigos cortos/);
    expect(inventoryParams({ empresa: "1", sucursal: "1", bodega: "1", codigos: "BAL" })).toMatch(/códigos/);
  });

  it("la app lee el inventario por el agente (sin mandar SQL)", async () => {
    const secret = "x".repeat(40);
    process.env.CONEXIONES_CLAVE = secret;
    const conn = {
      erp_company: "1", erp_branch: "1", confirm_limit_usd: null, mode: "agente", host: "10.100.46.32", port: 54320, database_name: "minesadco",
      username: "sisconti", password_enc: encryptSecret("buena", secret), ssl_mode: "disable", agent_url: url, agent_key_enc: encryptSecret(CLAVE, secret),
      cf_access_client_id: null, cf_access_secret_enc: null,
    };
    const r = await readInventory(conn, { empresa: "1", sucursal: "1", bodega: "3", codigos: ["BAL35"] });
    expect(r).toEqual({ ok: true, items: [expect.objectContaining({ codigo: "BAL35", stock_actual: 80, costo_promedio_actual: 27.5, bodega: "3", unidad: "SACO", codigo_barras: "786" })] });
    expect(invSeen.at(-1).values).toEqual(["1", "1", "3"]);
    expect(invSeen.at(-1).codigos).toEqual(["BAL35"]);
    expect(invSeen.at(-1).t).toMatchObject({ host: "10.100.46.32", port: 54320, password: "buena" });
  });

  it("no consulta servidores fuera de PERMITIR", async () => {
    const r = await fetch(`${url}/v1/inventario`, {
      method: "POST", headers: { authorization: `Bearer ${CLAVE}`, "content-type": "application/json" },
      body: JSON.stringify({ host: "10.0.0.9", port: 5432, database: "x", user: "y", empresa: "1", sucursal: "1", bodega: "1" }),
    });
    expect(r.status).toBe(403);
  });
});

describe("usuario por cédula", () => {
  it("la consulta del agente y la de la app son la misma", () => {
    expect(USUARIO_SQL).toBe(APP_USUARIO_SQL);
  });

  it("solo acepta 10 dígitos y devuelve las filas", async () => {
    expect(cedulaParam({ cedula: "0705534477" })).toBe("0705534477");
    expect(cedulaParam({ cedula: "0705534477' or 1=1 --" })).toMatch(/10 dígitos/);
    const post = (body) => fetch(`${url}/v1/usuario`, {
      method: "POST", headers: { authorization: `Bearer ${CLAVE}`, "content-type": "application/json" },
      body: JSON.stringify({ host: "10.100.46.32", port: 54320, database: "minesadco", user: "sisconti", password: "buena", ...body }),
    });
    const r = await post({ cedula: "0705534477" });
    expect(await r.json()).toEqual({ ok: true, items: [{ usuario_user: "pperez", usuario_nombre: "Pedro", usuario_apellido: "Pérez" }] });
    expect(userSeen.at(-1).cedula).toBe("0705534477");
    expect((await post({ cedula: "1; drop" })).status).toBe(400);
    expect(await (await post({ cedula: "1710034065" })).json()).toEqual({ ok: true, items: [] });
  });
});

describe("centros de costo al ERP", () => {
  const filas = [
    { codigo: "1.12.001.", padre: "1.12.", nombre: "CAM 12. PISCINA 01", nivel: 3, movimiento: 0, inicio: null, usuario: "1712514080" },
    { codigo: "1.12.", padre: "1.", nombre: "CAMARONERA 12", nivel: 2, movimiento: 0, inicio: null, usuario: "1712514080" },
  ];
  const post = (body) => fetch(`${url}/v1/centros-costo`, {
    method: "POST", headers: { authorization: `Bearer ${CLAVE}`, "content-type": "application/json" },
    body: JSON.stringify({ host: "10.100.46.32", port: 54320, database: "minesadco", user: "sisconti", password: "buena", empresa: "1", sucursal: "1", ...body }),
  });

  it("valida el pedido antes de tocar el ERP", async () => {
    const n = ccSeen.length;
    expect((await post({ modo: "activo", filas: [{ ...filas[0], codigo: "1.12.001'; --" }] })).status).toBe(400);
    expect((await post({ modo: "borrar", filas })).status).toBe(400);
    expect(ccSeen.length).toBe(n);
  });

  it("la app envía por el agente solo datos (sin SQL), ordenados de padre a hijo", async () => {
    const secret = "x".repeat(40);
    process.env.CONEXIONES_CLAVE = secret;
    const conn = {
      erp_company: "1", erp_branch: "1", confirm_limit_usd: null, mode: "agente", host: "10.100.46.32", port: 54320, database_name: "minesadco",
      username: "sisconti", password_enc: encryptSecret("buena", secret), ssl_mode: "disable", agent_url: url, agent_key_enc: encryptSecret(CLAVE, secret),
      cf_access_client_id: null, cf_access_secret_enc: null,
    };
    const r = await sendCentros(conn, { empresa: 1, sucursal: 1, modo: "vista_previa", filas });
    expect(r).toEqual({ ok: true, resultados: [
      { codigo: "1.12.", estado: "se_crearia", mensaje: "ok", orden: 45 },
      { codigo: "1.12.001.", estado: "se_crearia", mensaje: "ok", orden: 46 },
    ] });
    expect(ccSeen.at(-1).p).toMatchObject({ empresa: 1, sucursal: 1, modo: "vista_previa" });
    expect(ccSeen.at(-1).t).toMatchObject({ host: "10.100.46.32", password: "buena" });
  });

  it("un agente anterior a 1.5 pide actualizar", async () => {
    // Simula la respuesta de un agente sin la ruta.
    const fakeFetch = async () => new Response(JSON.stringify({ ok: false, error: "ruta", message: "Ruta desconocida" }), { status: 404 });
    const secret = "x".repeat(40);
    process.env.CONEXIONES_CLAVE = secret;
    const conn = {
      erp_company: "1", erp_branch: "1", confirm_limit_usd: null, mode: "agente", host: "10.100.46.32", port: 54320, database_name: "m",
      username: "u", password_enc: encryptSecret("p", secret), ssl_mode: "disable", agent_url: "https://agente.example", agent_key_enc: encryptSecret(CLAVE, secret),
      cf_access_client_id: null, cf_access_secret_enc: null,
    };
    expect(await sendCentros(conn, { empresa: 1, sucursal: 1, modo: "activo", filas }, fakeFetch)).toEqual({ ok: false, message: expect.stringMatching(/1\.5/) });
  });
});

describe("descargos al ERP (egreso)", () => {
  const payload = {
    sync_id: "s1", source: "descargo", issue_id: "i1", documento: "DA-000012", referencia: "ACUIMACHALA DA-000012", fecha: "2026-12-09", bodega: "3", bodega_nombre: "Bodega 1",
    cedula: "0924973191", observacion: "Alimento",
    lineas: [{ producto: "BAL35", nombre: "Balanceado", cantidad: "10", costo_app: "1.2", centro: "1.12.001.2612.30", cuenta: "1.1.03.01.001" }],
  };
  const conn = (agent_url) => {
    const secret = "x".repeat(40);
    process.env.CONEXIONES_CLAVE = secret;
    return {
      erp_company: "1", erp_branch: "1", confirm_limit_usd: null, mode: "agente", host: "10.100.46.32", port: 54320, database_name: "minesadco",
      username: "sisconti", password_enc: encryptSecret("buena", secret), ssl_mode: "disable", agent_url, agent_key_enc: encryptSecret(CLAVE, secret),
      cf_access_client_id: null, cf_access_secret_enc: null,
    };
  };

  it("arma el pedido con la transacción configurada y avisa lo que falta", () => {
    const s = { mode: "activo", tran: "C002" };
    expect(toPedido({ erp_company: "1", erp_branch: "1" }, s, payload, false)).toMatchObject({ transaccion: "C002", modo: "activo", bodega: 3, lineas: [{ cantidad: 10 }] });
    expect(toPedido({ erp_company: "1", erp_branch: "1" }, s, { ...payload, lineas: [{ ...payload.lineas[0], cuenta: null }] }, false)).toMatch(/cuenta contable.*BAL35/);
    expect(toPedido({ erp_company: "1", erp_branch: "1" }, s, { ...payload, bodega: "B1" }, false)).toMatch(/código numérico/);
    expect(toPedido({ erp_company: "1", erp_branch: "1" }, s, { ...payload, cedula: null }, false, "1712514080")).toMatchObject({ cedula: "1712514080" });
  });

  it("la app envía por el agente solo datos y recibe el resultado", async () => {
    const pedido = toPedido({ erp_company: "1", erp_branch: "1" }, { mode: "activo", tran: "C001" }, payload, true);
    const r = await sendEgreso(conn(url), pedido);
    expect(r).toMatchObject({ ok: true, r: { estado: "se_enviaria", num_sec: "000123" } });
    expect(miSeen.at(-1).p).toMatchObject({ empresa: 1, transaccion: "C001", modo: "vista_previa", referencia: "ACUIMACHALA DA-000012" });
    expect(miSeen.at(-1).t).toMatchObject({ host: "10.100.46.32", password: "buena" });
  });

  it("el diario contable entra por /v1/asiento (1.11) y uno que no cuadra no llega al ERP", async () => {
    const body = { host: "10.100.46.32", port: 54320, database: "m", user: "u", password: "p", empresa: 1, sucursal: 1, modo: "vista_previa", tidu: "010", estado: "MY",
      referencia: "ACUIMACHALA DIARIO DESCARGO 2026-12", fecha: "2026-12-31", cedula: "0924973191", detalle: "Diario",
      lineas: [{ cuenta: "1.2.03.01.001", centro: "1.12.001.2612.30", debe: 80, haber: 0 }, { cuenta: "1.1.03.01.001", centro: null, debe: 0, haber: 80 }] };
    const post = (b) => fetch(`${url}/v1/asiento`, { method: "POST", headers: { authorization: `Bearer ${CLAVE}`, "content-type": "application/json" }, body: JSON.stringify(b) });
    const ok = await post(body);
    expect(await ok.json()).toMatchObject({ ok: true, estado: "se_enviaria", codigo: "0101200000001" });
    expect(asSeen.at(-1).p).toMatchObject({ tidu: "010", modo: "vista_previa" });
    const n = asSeen.length;
    const bad = await post({ ...body, lineas: [body.lineas[0], { ...body.lineas[1], haber: 70 }] });
    expect(bad.status).toBe(400);
    expect(asSeen.length).toBe(n);
  });

  it("el agente rechaza un pedido mal formado sin tocar el ERP", async () => {
    const n = miSeen.length;
    const res = await fetch(`${url}/v1/movimiento-inventario`, {
      method: "POST", headers: { authorization: `Bearer ${CLAVE}`, "content-type": "application/json" },
      body: JSON.stringify({ host: "10.100.46.32", port: 54320, database: "m", user: "u", password: "p", empresa: 1, sucursal: 1, bodega: 3, modo: "activo", transaccion: "C001; --", referencia: "x", fecha: "2026-12-09", cedula: "0924973191", lineas: [] }),
    });
    expect(res.status).toBe(400);
    expect(miSeen.length).toBe(n);
  });

  it("un agente anterior a 1.6 pide actualizar", async () => {
    const fakeFetch = async () => new Response(JSON.stringify({ ok: false, error: "ruta", message: "Ruta desconocida" }), { status: 404 });
    const pedido = toPedido({ erp_company: "1", erp_branch: "1" }, { mode: "activo", tran: "C001" }, payload, false);
    expect(await sendEgreso(conn("https://agente.example"), pedido, fakeFetch)).toEqual({ ok: false, message: expect.stringMatching(/1\.6/) });
  });

  it("la cosecha va como ingreso por su propia ruta (1.10); un agente anterior pide actualizar y no graba", async () => {
    const S = { mode: "activo", tran: "C001", ingMode: "activo", ingTran: "005", ingBodega: "4" };
    const ing = { ...payload, source: "cosecha", tipo: "ingreso", transaccion: "005", bodega: "4", lineas: [{ ...payload.lineas[0], producto: "001-VTA-CAM-CAM-0001", cantidad: 100, total: 135 }] };
    const pedido = toPedido({ erp_company: "1", erp_branch: "1" }, S, ing, true);
    const r = await sendEgreso(conn(url), pedido);
    expect(r.ok).toBe(true);
    expect(miSeen.at(-1).p).toMatchObject({ tipo: "ingreso", transaccion: "005", bodega: 4, lineas: [{ total: 135 }] });
    // Por la ruta del egreso, el agente lo trata siempre como egreso.
    const res = await fetch(`${url}/v1/movimiento-inventario`, {
      method: "POST", headers: { authorization: `Bearer ${CLAVE}`, "content-type": "application/json" },
      body: JSON.stringify({ host: "10.100.46.32", port: 54320, database: "m", user: "u", password: "p", ...pedido }),
    });
    expect(res.status).toBe(200);
    expect(miSeen.at(-1).p.tipo).toBe("egreso");
    const paths = [];
    const old = async (u) => { paths.push(String(u)); return new Response(JSON.stringify({ ok: false, error: "ruta", message: "Ruta desconocida" }), { status: 404 }); };
    expect(await sendEgreso(conn("https://agente.example"), pedido, old)).toEqual({ ok: false, message: expect.stringMatching(/1\.10/) });
    expect(paths).toEqual(["https://agente.example/v1/ingreso-inventario"]);
  });
});

describe("costo recalculado por el ERP (agente 1.7)", () => {
  const conn = (agent_url) => {
    const secret = "x".repeat(40);
    process.env.CONEXIONES_CLAVE = secret;
    return {
      erp_company: "1", erp_branch: "1", confirm_limit_usd: null, mode: "agente", host: "10.100.46.32", port: 54320, database_name: "minesadco",
      username: "sisconti", password_enc: encryptSecret("buena", secret), ssl_mode: "disable", agent_url, agent_key_enc: encryptSecret(CLAVE, secret),
      cf_access_client_id: null, cf_access_secret_enc: null,
    };
  };
  /** Base simulada: ajustes, egresos por revisar, conexión y lo que se aplica. */
  const fakeDb = (agentUrl, { checkedAt = null, targets = [{ sync_id: "s1", transaccion: "C001", num_comp: 98800, referencia: "ACUIMACHALA DA-000001" }] } = {}) => {
    const calls = [];
    return {
      calls,
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { erp_inv_mode: "activo", erp_cost_checked_at: checkedAt }, error: null }) }) }) }),
      rpc: async (fn, args) => {
        calls.push({ fn, args });
        if (fn === "erp_inv_cost_targets") return { data: targets, error: null };
        if (fn === "inventory_connection") return { data: [conn(agentUrl)], error: null };
        if (fn === "erp_inv_cost_apply") return { data: { revisados: args.p_egresos.length, cambiados: 1, lineas: 1, alertas: 0, avisos: [] }, error: null };
        return { data: null, error: { message: "?" } };
      },
    };
  };

  it("cada 30 minutos", () => {
    const now = Date.parse("2026-12-09T22:00:00Z");
    expect(costCheckDue(null, 30, now)).toBe(true);
    expect(costCheckDue("2026-12-09T21:45:00Z", 30, now)).toBe(false);
    expect(costCheckDue("2026-12-09T21:30:00Z", 30, now)).toBe(true);
    expect(costCheckMessage({ revisados: 3, cambiados: 1, lineas: 2, alertas: 1 })).toBe("3 egresos revisados, 1 con costo actualizado (2 líneas), 1 con alerta");
  });

  it("lee el costo por el agente y lo aplica en la base", async () => {
    const db = fakeDb(url);
    const r = await checkErpCosts(db, "c1");
    expect(r).toMatchObject({ ok: true, ran: true, revisados: 1, cambiados: 1 });
    expect(costSeen.at(-1).p).toEqual({ empresa: 1, transaccion: "C001", egresos: [{ num_comp: 98800, referencia: "ACUIMACHALA DA-000001" }] });
    const applied = db.calls.find((c) => c.fn === "erp_inv_cost_apply");
    expect(applied.args.p_egresos[0]).toMatchObject({ num_comp: 98800, encontrado: true, lineas: [{ producto: "BAL-35", costo: 31.5 }] });
  });

  it("no relee si se revisó hace poco (salvo el botón)", async () => {
    const db = fakeDb(url, { checkedAt: new Date().toISOString() });
    expect(await checkErpCosts(db, "c1")).toMatchObject({ ran: false });
    expect(db.calls.length).toBe(0);
    expect(await checkErpCosts(db, "c1", { force: true })).toMatchObject({ ran: true });
  });

  it("un agente anterior a 1.7 pide actualizar y no aplica nada", async () => {
    const fakeFetch = async () => new Response(JSON.stringify({ ok: false, error: "ruta", message: "Ruta desconocida" }), { status: 404 });
    const db = fakeDb("https://agente.example");
    const r = await checkErpCosts(db, "c1", { force: true }, fakeFetch);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/1\.7/) });
    expect(db.calls.some((c) => c.fn === "erp_inv_cost_apply")).toBe(false);
  });
});

// Node, no vitest, es quien corre el agente: un import repetido (1.13.0) pasaba las pruebas y el agente no arrancaba.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath as aRuta, pathToFileURL } from "node:url";
describe("el agente arranca con Node", () => {
  const dir = dirname(aRuta(import.meta.url));
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs"))) {
    it(`${f} sin errores de sintaxis`, () => {
      expect(() => execFileSync(process.execPath, ["--check", join(dir, f)], { stdio: "pipe" })).not.toThrow();
    });
  }
  it("se puede importar con Node (imports y nombres)", () => {
    const entryUrl = pathToFileURL(join(dir, "agente.mjs")).href;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", `import(${JSON.stringify(entryUrl)}).then((m) => console.log(m.VERSION))`], { stdio: "pipe", env: { ...process.env, CLAVE_AGENTE: "" } }).toString().trim();
    expect(out).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
