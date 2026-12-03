// Pruebas del agente y de la llamada que hace la app (lib/conexiones-agente.ts), de punta a punta
// por HTTP en este equipo. La conexión a PostgreSQL se simula.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgent, keyMatches, parseAllowList } from "./agente.mjs";
import { testViaAgent, describeAgentResponse } from "../lib/conexiones-agente";

const CLAVE = "clave-del-agente-de-prueba-0123456789abcdef";
const seen = [];
const fakeTest = async (t) => {
  seen.push(t);
  if (t.password === "mala") return { ok: false, code: "28P01", message: "password authentication failed" };
  return { ok: true, version: "16.4" };
};
let server, url;

beforeAll(async () => {
  server = createAgent({ clave: CLAVE, permitir: parseAllowList("10.100.46.32:54320"), test: fakeTest });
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
