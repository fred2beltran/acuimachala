import { describe, expect, it } from "vitest";
import { cedulaError, findErpUser, signupToken, tokenHash, toErpUser, USUARIO_SQL, type SignupConn } from "./registro-erp";
import { encryptSecret } from "./conexiones-cifrado";

describe("cédula ecuatoriana", () => {
  it("acepta cédulas con dígito verificador correcto", () => {
    expect(cedulaError("0705534477")).toBeNull();
    expect(cedulaError("1710034065")).toBeNull();
    expect(cedulaError(" 0705534477 ")).toBeNull();
  });
  it("rechaza largo, provincia, tercer dígito y verificador", () => {
    expect(cedulaError("070553447")).toMatch(/10 dígitos/);
    expect(cedulaError("07055344a7")).toMatch(/10 dígitos/);
    expect(cedulaError("2505534477")).toMatch(/provincia/);
    expect(cedulaError("0765534477")).toMatch(/tercer dígito/);
    expect(cedulaError("0705534478")).toMatch(/revisa los números/);
  });
});

describe("llave de registro", () => {
  it("sale de CONEXIONES_CLAVE, es estable y la base guarda solo su huella", () => {
    const a = signupToken("x".repeat(40));
    expect(a).toBe(signupToken("x".repeat(40)));
    expect(a).not.toBe(signupToken("y".repeat(40)));
    expect(tokenHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(() => signupToken("corta")).toThrow(/CONEXIONES_CLAVE/);
  });
});

describe("usuario del ERP", () => {
  it("la consulta es la de Freddy, con la cédula como parámetro", () => {
    expect(USUARIO_SQL).toMatch(/SELECT usuario_user, usuario_nombre, usuario_apellido\s+FROM comercial\.usuario\s+WHERE empl_cod_empl = \$1$/);
  });
  it("toma la primera fila y recorta textos; vacía = no encontrado", () => {
    expect(toErpUser([])).toBeNull();
    expect(toErpUser([{ usuario_user: " pperez ", usuario_nombre: "PEDRO ", usuario_apellido: null }])).toEqual({ usuario: "pperez", nombres: "PEDRO", apellidos: "" });
  });
  it("por el agente manda solo la cédula y avisa si el agente es antiguo", async () => {
    const secret = "z".repeat(40);
    process.env.CONEXIONES_CLAVE = secret;
    const conn: SignupConn = {
      company_id: "c", mode: "agente", host: "10.0.0.5", port: 5432, database_name: "erp", username: "lector", password_enc: encryptSecret("p", secret),
      ssl_mode: "disable", agent_url: "https://agente.test/", agent_key_enc: encryptSecret("k".repeat(40), secret), cf_access_client_id: null, cf_access_secret_enc: null,
    };
    let sent: any;
    const ok = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ ok: true, items: [{ usuario_user: "pp", usuario_nombre: "Pedro", usuario_apellido: "Pérez" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await findErpUser(conn, "0705534477", ok)).toEqual({ ok: true, user: { usuario: "pp", nombres: "Pedro", apellidos: "Pérez" } });
    expect(sent.url).toBe("https://agente.test/v1/usuario");
    expect(sent.body).toMatchObject({ cedula: "0705534477", host: "10.0.0.5" });
    expect(JSON.stringify(sent.body)).not.toMatch(/SELECT/i);
    const old = (async () => new Response(JSON.stringify({ ok: false, error: "ruta" }), { status: 404 })) as unknown as typeof fetch;
    expect(await findErpUser(conn, "0705534477", old)).toMatchObject({ ok: false, message: expect.stringMatching(/1\.4\.1/) });
    expect(await findErpUser(conn, "123", ok)).toMatchObject({ ok: false });
  });
});
