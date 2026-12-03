// Pruebas del agente y de la llamada que hace la app (lib/conexiones-agente.ts), de punta a punta
// por HTTP en este equipo. La conexión a PostgreSQL se simula.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgent, INVENTARIO_SQL, inventoryParams, keyMatches, parseAllowList } from "./agente.mjs";
import { testViaAgent, describeAgentResponse } from "../lib/conexiones-agente";
import { INVENTARIO_SQL as APP_SQL, readInventory } from "../lib/inventario-erp";
import { encryptSecret } from "../lib/conexiones-cifrado";

const CLAVE = "clave-del-agente-de-prueba-0123456789abcdef";
const seen = [];
const fakeTest = async (t) => {
  seen.push(t);
  if (t.password === "mala") return { ok: false, code: "28P01", message: "password authentication failed" };
  return { ok: true, version: "16.4" };
};
const invSeen = [];
const fakeInventory = async (t, values) => {
  invSeen.push({ t, values });
  return { ok: true, items: [{ codigo: "BAL35", producto: "Balanceado 35%", codigo_barras: "786", unidad: "SACO", linea: "ALIMENTO", grupo: null, categoria: null, marca: null, bodega: values[2], stock_actual: 80 }] };
};
let server, url;

beforeAll(async () => {
  server = createAgent({ clave: CLAVE, permitir: parseAllowList("10.100.46.32:54320"), test: fakeTest, inventory: fakeInventory });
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
    expect(INVENTARIO_SQL).toMatch(/\$1 AND p\.prod_cod_sucu = \$2 AND pb\.prbo_cod_bode = \$3/);
  });

  it("valida los parámetros y escapa los comodines del texto", () => {
    expect(inventoryParams({ empresa: "1", sucursal: "1", bodega: "1" })).toEqual({ values: ["1", "1", "1", null, null] });
    expect(inventoryParams({ empresa: "1; drop table x", sucursal: "1", bodega: "1" })).toMatch(/códigos cortos/);
    expect(inventoryParams({ empresa: "1", sucursal: "1", bodega: "1", codigos: "BAL" })).toMatch(/códigos/);
    expect(inventoryParams({ empresa: "1", sucursal: "1", bodega: "1", buscar: "35%_x" }).values[4]).toBe(String.raw`35\%\_x`);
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
    expect(r).toEqual({ ok: true, items: [expect.objectContaining({ codigo: "BAL35", stock_actual: 80, bodega: "3", unidad: "SACO", codigo_barras: "786" })] });
    expect(invSeen.at(-1).values).toEqual(["1", "1", "3", ["BAL35"], null]);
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
