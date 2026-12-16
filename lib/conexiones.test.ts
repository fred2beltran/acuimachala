import { describe, expect, it } from "vitest";
import { describePgError, erpConnectionEndpoint, erpConnectionTone, isPrivateHost, parseConnectionForm } from "./conexiones";
import { decryptSecret, encryptSecret } from "./conexiones-cifrado";

const KEY = "clave-de-prueba-con-mas-de-32-caracteres-ok";
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  Object.entries(o).forEach(([k, v]) => f.set(k, v));
  return f;
};

describe("cifrado de contraseñas", () => {
  it("cifra y descifra; el texto guardado no contiene la contraseña", () => {
    const enc = encryptSecret("S3cr3t-ñ", KEY);
    expect(enc).not.toContain("S3cr3t");
    expect(enc.startsWith("v1:")).toBe(true);
    expect(decryptSecret(enc, KEY)).toBe("S3cr3t-ñ");
    expect(encryptSecret("S3cr3t-ñ", KEY)).not.toBe(enc); // IV distinto cada vez
  });
  it("falla con otra clave, con texto alterado o sin clave", () => {
    const enc = encryptSecret("x", KEY);
    expect(() => decryptSecret(enc, KEY + "z")).toThrow(/CONEXIONES_CLAVE/);
    expect(() => decryptSecret(enc.slice(0, -2) + "AA", KEY)).toThrow();
    expect(() => encryptSecret("x", "corta")).toThrow(/CONEXIONES_CLAVE/);
    expect(() => encryptSecret("x", undefined)).toThrow(/CONEXIONES_CLAVE/);
  });
});

describe("formulario de conexión", () => {
  const ok = { name: "ERP", host: "10.100.46.32", port: "5432", database_name: "erp", username: "lector", password: "p", ssl_mode: "disable" };
  it("acepta datos válidos", () => {
    const { value, errors } = parseConnectionForm(fd(ok));
    expect(errors).toEqual([]);
    expect(value).toMatchObject({ host: "10.100.46.32", port: 5432, ssl_mode: "disable" });
  });
  it("rechaza puerto fuera de rango, host con http:// o con puerto y campos vacíos", () => {
    expect(parseConnectionForm(fd({ ...ok, port: "70000" })).errors.join()).toMatch(/puerto/);
    expect(parseConnectionForm(fd({ ...ok, host: "http://10.0.0.1" })).errors.join()).toMatch(/servidor/);
    expect(parseConnectionForm(fd({ ...ok, host: "db.local:5432" })).errors.join()).toMatch(/servidor/);
    expect(parseConnectionForm(fd({ ...ok, name: "", username: " " })).errors).toHaveLength(2);
  });
  it("acepta nombres e IPv6 y usa 5432 si no hay puerto", () => {
    expect(parseConnectionForm(fd({ ...ok, host: "erp.empresa.ec", port: "" })).value.port).toBe(5432);
    expect(parseConnectionForm(fd({ ...ok, host: "[fd00::1]" })).errors).toEqual([]);
  });
  it("un modo SSL desconocido vuelve a «Sin SSL»", () => {
    expect(parseConnectionForm(fd({ ...ok, ssl_mode: "raro" })).value.ssl_mode).toBe("disable");
  });
  it("normaliza y valida el prefijo/código de conexión (AZ / PL)", () => {
    const az = parseConnectionForm(fd({ ...ok, code: " az " }));
    expect(az.errors).toEqual([]);
    expect(az.value.code).toBe("AZ");
    const empty = parseConnectionForm(fd({ ...ok, code: "" }));
    expect(empty.errors).toEqual([]);
    expect(empty.value.code).toBe("");
    expect(parseConnectionForm(fd({ ...ok, code: "A" })).errors.join()).toMatch(/prefijo/i);
    expect(parseConnectionForm(fd({ ...ok, code: "AZ-1" })).errors.join()).toMatch(/prefijo/i);
    expect(parseConnectionForm(fd({ ...ok, code: "ABCDEFG" })).errors.join()).toMatch(/prefijo/i);
  });
});

describe("red privada y errores", () => {
  it("reconoce IP privadas", () => {
    for (const h of ["10.100.46.32", "192.168.1.5", "172.20.0.1", "127.0.0.1", "localhost", "fd00::1"]) expect(isPrivateHost(h)).toBe(true);
    for (const h of ["8.8.8.8", "172.32.0.1", "erp.empresa.ec"]) expect(isPrivateHost(h)).toBe(false);
  });
  it("explica el tiempo agotado con IP interna y la contraseña incorrecta", () => {
    expect(describePgError({ code: "ETIMEDOUT" }, "10.100.46.32")).toMatch(/red interna/);
    expect(describePgError(new Error("Connection terminated due to connection timeout"), "8.8.8.8")).toMatch(/cortafuegos/);
    expect(describePgError({ code: "28P01", message: "password authentication failed" }, "x")).toBe("Usuario o contraseña incorrectos");
    expect(describePgError({ code: "3D000" }, "x")).toMatch(/no existe/);
  });
});

describe("modo agente", () => {
  const base = { name: "ERP", host: "10.100.46.32", port: "54320", database_name: "minesadco", username: "sisconti", password: "p", ssl_mode: "disable", mode: "agente" };
  it("pide URL https y clave larga", () => {
    expect(parseConnectionForm(fd({ ...base, agent_url: "", agent_key: "x".repeat(40) })).errors.join()).toMatch(/URL del agente/);
    expect(parseConnectionForm(fd({ ...base, agent_url: "http://agente.empresa.ec", agent_key: "x".repeat(40) })).errors.join()).toMatch(/https/);
    expect(parseConnectionForm(fd({ ...base, agent_url: "https://agente.empresa.ec", agent_key: "corta" })).errors.join()).toMatch(/32/);
  });
  it("acepta https, quita la barra final y permite http solo en localhost", () => {
    const r = parseConnectionForm(fd({ ...base, agent_url: "https://agente.empresa.ec/", agent_key: "x".repeat(40) }));
    expect(r.errors).toEqual([]);
    expect(r.value.agent_url).toBe("https://agente.empresa.ec");
    expect(parseConnectionForm(fd({ ...base, agent_url: "http://localhost:8787", agent_key: "x".repeat(40) })).errors).toEqual([]);
  });
  it("en modo directo ignora los datos del agente", () => {
    const r = parseConnectionForm(fd({ ...base, mode: "directa", agent_url: "nada", agent_key: "x" }));
    expect(r.errors).toEqual([]);
    expect(r.value.agent_url).toBe("");
  });
  it("por el agente no sugiere la VPN: la IP interna es lo esperado", () => {
    expect(describePgError({ code: "ETIMEDOUT" }, "10.100.46.32", { viaAgent: true })).toMatch(/equipo del agente/);
  });
});

describe("identificador visual de conexión ERP", () => {
  const conns = [
    { id: "c1", name: "erp 1", database_name: "acuimachala_08_12_2026", host: "10.100.46.32", port: 54320 },
    { id: "c2", name: "erp2", database_name: "plomo2025", host: "10.100.46.35", port: 54320 },
    { id: "c3", name: "erp3", database_name: "otra", host: "10.100.46.36", port: 54320 },
  ];
  it("asigna tonos distintos por posición y none cuando no hay activa", () => {
    expect(erpConnectionTone(conns, "c1")).toBe("primary");
    expect(erpConnectionTone(conns, "c2")).toBe("alt");
    expect(erpConnectionTone(conns, "c3")).toBe("extra");
    expect(erpConnectionTone(conns, null)).toBe("none");
    expect(erpConnectionTone(conns, "inexistente")).toBe("none");
  });
  it("formatea destino con base de datos, host y puerto", () => {
    expect(erpConnectionEndpoint(conns[1])).toBe("plomo2025 · 10.100.46.35:54320");
  });
  it("prioriza códigos AZ y PL incluso si el usuario solo tiene autorizada la conexión PL", () => {
    const onlyPl = [{ id: "c2", code: "PL", is_default: false }];
    const onlyAz = [{ id: "c1", code: "AZ", is_default: true }];
    expect(erpConnectionTone(onlyPl, "c2")).toBe("alt");
    expect(erpConnectionTone(onlyAz, "c1")).toBe("primary");
  });
});
