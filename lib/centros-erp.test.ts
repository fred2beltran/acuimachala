import { describe, expect, it } from "vitest";
import { syncCostCenters, toFilas, type SyncRow } from "./centros-erp";
import { encryptSecret } from "./conexiones-cifrado";

const secret = "y".repeat(40);
process.env.CONEXIONES_CLAVE = secret;
const CONN = {
  erp_company: "1", erp_branch: "1", confirm_limit_usd: null, mode: "agente", host: "10.100.46.32", port: 54320, database_name: "admg2024",
  username: "u", password_enc: encryptSecret("p", secret), ssl_mode: "disable", agent_url: "https://agente.example", agent_key_enc: encryptSecret("k".repeat(40), secret),
  cf_access_client_id: null, cf_access_secret_enc: null,
};
const ROWS = [
  { code: "1.12.", parent_code: "1.", name: "CAMARONERA 12", level: 2, movement: 0, start_date: null, created_cedula: "1712514080" },
  { code: "1.12.001.2612.30", parent_code: "1.12.001.2612.", name: "CAM 12. PISCINA 01. ENGORDE", level: 5, movement: 1, start_date: "2026-12-08", created_cedula: null },
] as SyncRow[];

/** Supabase simulado: modo de envío, pendientes, conexión y lo que se guarda. */
function fakeDb(mode: string | null) {
  const calls: { fn: string; args: unknown }[] = [];
  const db = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (mode === null ? { data: null, error: { code: "42703", message: "no existe" } } : { data: { erp_cc_mode: mode }, error: null }) }) }) }),
    rpc: async (fn: string, args: unknown) => {
      calls.push({ fn, args });
      if (fn === "erp_cc_pending") return { data: ROWS, error: null };
      if (fn === "inventory_connection") return { data: [CONN], error: null };
      return { data: 1, error: null };
    },
  };
  return { db: db as any, calls };
}
const agentOk = (seen: any[]) => (async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body));
  seen.push(body);
  return new Response(JSON.stringify({ ok: true, resultados: body.filas.map((f: any, i: number) => ({ codigo: f.codigo, estado: body.modo === "activo" ? "enviado" : "se_crearia", mensaje: "ok", orden: 45 + i })) }), { status: 200 });
}) as unknown as typeof fetch;

describe("centros de costo al ERP", () => {
  it("toFilas usa la cédula de quien creó el centro, o la de quien envía, o 0", () => {
    expect(toFilas(ROWS, "0705534477").map((f) => f.usuario)).toEqual(["1712514080", "0705534477"]);
    expect(toFilas(ROWS).map((f) => f.usuario)).toEqual(["1712514080", "0"]);
  });

  it("en vista previa, la creación automática no escribe nada", async () => {
    const { db, calls } = fakeDb("vista_previa");
    const r = await syncCostCenters(db, "c1");
    expect(r.message).toMatch(/vista previa/i);
    expect(calls).toEqual([]);
  });

  it("vista previa a pedido: lee el ERP sin cambiar la bitácora", async () => {
    const { db, calls } = fakeDb("vista_previa");
    const seen: any[] = [];
    const r = await syncCostCenters(db, "c1", { preview: true }, agentOk(seen));
    expect(seen[0]).toMatchObject({ modo: "vista_previa", empresa: 1, sucursal: 1 });
    expect(r.resultados.map((x) => x.estado)).toEqual(["se_crearia", "se_crearia"]);
    expect(calls.map((c) => c.fn)).toEqual(["erp_cc_pending", "inventory_connection"]);
  });

  it("activo: envía y guarda la respuesta del ERP", async () => {
    const { db, calls } = fakeDb("activo");
    const seen: any[] = [];
    const r = await syncCostCenters(db, "c1", {}, agentOk(seen));
    expect(r.ok).toBe(true);
    expect(seen[0].modo).toBe("activo");
    expect(calls.at(-1)).toEqual({ fn: "erp_cc_result", args: { p_company: "c1", p_results: [
      { codigo: "1.12.", estado: "enviado", mensaje: "ok", orden: 45 },
      { codigo: "1.12.001.2612.30", estado: "enviado", mensaje: "ok", orden: 46 },
    ] } });
  });

  it("si el agente no responde, todo queda en error para reintentar", async () => {
    const { db, calls } = fakeDb("activo");
    const down = (async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }) as unknown as typeof fetch;
    const r = await syncCostCenters(db, "c1", {}, down);
    expect(r).toMatchObject({ ok: false, message: "El agente no respondió a tiempo" });
    expect(calls.at(-1)).toEqual({ fn: "erp_cc_failed", args: { p_company: "c1", p_message: "El agente no respondió a tiempo" } });
  });

  it("apagado o sin migración: no hace nada", async () => {
    expect((await syncCostCenters(fakeDb("apagado").db, "c1", { preview: true })).message).toMatch(/apagado/);
    expect((await syncCostCenters(fakeDb(null).db, "c1")).message).toMatch(/0041/);
  });

  it("Firewall ERP bloquea el envío si un centro pendiente pertenece a otra conexión y nunca llama al agente", async () => {
    const calls: { fn: string; args: unknown }[] = [];
    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: { erp_cc_mode: "activo" }, error: null }) }),
            maybeSingle: async () => ({ data: { erp_cc_mode: "activo" }, error: null }),
          }),
        }),
      }),
      rpc: async (fn: string, args: unknown) => {
        calls.push({ fn, args });
        if (fn === "erp_cc_pending") return { data: [{ ...ROWS[0], id: "r1", connection_id: "conn-az" }], error: null };
        if (fn === "inventory_connection") return { data: [{ ...CONN, connection_id: "conn-pl" }], error: null };
        return { data: "audit-id", error: null };
      },
    };
    const seen: any[] = [];
    const r = await syncCostCenters(db as any, "c1", { connectionId: "conn-pl" }, agentOk(seen));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/firewall erp/i);
    expect(seen).toHaveLength(0);
    expect(calls.some((c) => c.fn === "log_erp_firewall_violation")).toBe(true);
  });
});
