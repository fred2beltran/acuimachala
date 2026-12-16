import { describe, expect, it, vi } from "vitest";
vi.mock("react", () => ({ cache: (f: any) => f }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("./supabase/server", () => ({ supabaseServer: async () => null }));
import { loadCycleData, loadCyclesData, resolveActiveConnection } from "./data";

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>, rpc: (name: string, args: any) => any, log: string[] = []) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let range: [number, number] | null = null;
    let lim: number | null = null;
    let single = false;
    const orders: [string, boolean][] = [];
    const b: any = {
      select: () => b,
      in: (c: string, v: any[]) => { rows = rows.filter((r) => v.includes(r[c])); return b; },
      eq: (c: string, v: any) => { rows = rows.filter((r) => r[c] === v); return b; },
      gte: (c: string, v: any) => { rows = rows.filter((r) => r[c] >= v); return b; },
      order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending !== false]); return b; },
      range: (a: number, z: number) => { range = [a, z]; return b; },
      limit: (n: number) => { lim = n; return b; },
      single: () => { single = true; return b; },
      then: (res: any, rej: any) => {
        log.push(table);
        let out = [...rows].sort((x, y) => { for (const [c, asc] of orders) { if (x[c] < y[c]) return asc ? -1 : 1; if (x[c] > y[c]) return asc ? 1 : -1; } return 0; });
        out = out.slice(0, 1000); // límite de PostgREST
        if (range) out = [...rows].sort((x, y) => { for (const [c, asc] of orders) { if (x[c] < y[c]) return asc ? -1 : 1; if (x[c] > y[c]) return asc ? 1 : -1; } return 0; }).slice(range[0], Math.min(range[1] + 1, range[0] + 1000));
        if (lim != null) out = out.slice(0, lim);
        return Promise.resolve(single ? { data: out[0] ?? null, error: out[0] ? null : { message: "no" } } : { data: out, error: null }).then(res, rej);
      },
    };
    return b;
  };
  return { from, rpc: async (n: string, a: any) => { log.push("rpc:" + n); return rpc(n, a); } } as any;
}

const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
function dataset(nCycles: number) {
  const cycles: Row[] = [], feedings: Row[] = [], samplings: Row[] = [], water: Row[] = [], harvests: Row[] = [], expenses: Row[] = [];
  const now = Date.now();
  for (let c = 0; c < nCycles; c++) {
    const id = `c${String(c).padStart(3, "0")}`;
    cycles.push({ id, stocking_date: c % 2 ? "2025-01-01" : new Date(now - 10 * 86_400_000).toISOString().slice(0, 10), larvae_stocked: "100000", ponds: { name: `P${c}`, hectares: "5" } });
    for (let d = 0; d < 120; d++) feedings.push({ id: `${id}f${d}`, cycle_id: id, date: day(d), kg: String(d), voided_at: d === 5 ? "x" : null });
    for (let d = 0; d < 10; d++) samplings.push({ id: `${id}s${d}`, cycle_id: id, date: day(d * 7), avg_weight_g: String(d) });
    // Agua: las impares tienen lecturas viejas (fuera de la ventana) y pocas recientes.
    for (let d = 0; d < 60; d++) {
      const t = new Date(now - d * (c % 2 ? 2 : 0.5) * 86_400_000).toISOString();
      water.push({ id: `${id}w${d}`, cycle_id: id, taken_at: t, oxygen_mg_l: "5", voided_at: null });
    }
    harvests.push({ id: `${id}h`, cycle_id: id, date: day(100), pounds: "10" });
    expenses.push({ id: `${id}e`, cycle_id: id, date: day(3), amount: "7" });
  }
  return { cycles, feedings, samplings, water_readings: water, harvests, expenses };
}
const indirect = (name: string, args: any) =>
  name === "cycles_indirect_cost" ? { data: args.p_cycles.map((id: string) => ({ cycle_id: id, total: "12.5" })), error: null }
  : { data: 12.5, error: null };

describe("loadCyclesData", () => {
  it("da lo mismo que loadCycleData por ciclo (salvo el agua, recortada a lo que usa el Inicio)", async () => {
    const t = dataset(60);
    const log: string[] = [];
    const db = fakeDb(t, indirect, log);
    const batch = await loadCyclesData(db, t.cycles.map((c) => c.id), { water: "recent" });
    expect(batch.size).toBe(60);
    // Pocas consultas en vez de 7 por ciclo (420).
    expect(log.length).toBeLessThan(120);
    for (const c of t.cycles) {
      const one = await loadCycleData(fakeDb(t, indirect), c.id);
      const b = batch.get(c.id)!;
      expect(b.data).toEqual(one!.data);
      expect(b.raw.feedings).toEqual(one!.raw.feedings);
      expect(b.raw.all.feedings).toEqual(one!.raw.all.feedings);
      expect(b.raw.samplings).toEqual(one!.raw.samplings);
      // El Inicio usa la última lectura y las 30 más recientes.
      expect(b.raw.water.slice(0, 30)).toEqual(one!.raw.water.slice(0, 30));
    }
  });

  it("pagina más allá de 1000 filas por lote", async () => {
    const t = dataset(25); // 25 × 120 = 3000 filas de alimento en un solo lote
    const batch = await loadCyclesData(fakeDb(t, indirect), t.cycles.map((c) => c.id), { water: "none" });
    expect(batch.get("c024")!.raw.all.feedings).toHaveLength(120);
    expect(batch.get("c000")!.raw.water).toEqual([]);
  });

  it("sin la migración 0025 usa el costo indirecto por ciclo", async () => {
    const t = dataset(3);
    const rpc = (name: string) => (name === "cycles_indirect_cost" ? { data: null, error: { message: "no existe" } } : { data: "4", error: null });
    const batch = await loadCyclesData(fakeDb(t, rpc), ["c000", "c001", "c002"]);
    expect([...batch.values()].map((b) => b.data.indirectCost)).toEqual([4, 4, 4]);
  });

  it("con la migración 0052 el costo total es el del libro, igual en lote y por ciclo", async () => {
    const t = dataset(3);
    const rpc = (name: string, args: any) =>
      name === "cycles_ledger_cost" ? { data: args.p_cycles.map((id: string) => ({ cycle_id: id, total: "999.5" })), error: null } : indirect(name, args);
    const batch = await loadCyclesData(fakeDb(t, rpc), ["c000", "c001", "c002"]);
    expect([...batch.values()].map((b) => b.data.ledgerCost)).toEqual([999.5, 999.5, 999.5]);
    expect((await loadCycleData(fakeDb(t, rpc), "c001"))!.data.ledgerCost).toBe(999.5);
  });

  it("sin ciclos no consulta nada", async () => {
    const log: string[] = [];
    expect((await loadCyclesData(fakeDb({}, indirect, log), [])).size).toBe(0);
    expect(log).toEqual([]);
  });
});

describe("resolveActiveConnection (sesión por usuario sin pisarse)", () => {
  const AZ = { id: "conn-az", name: "AZ", code: "AZ", database_name: "acuimachala_08_12_2026", host: "10.100.46.32", port: 54320, last_test_ok: true, is_default: true, is_active: true };
  const PL = { id: "conn-pl", name: "PL", code: "PL", database_name: "plomo2025", host: "10.100.46.35", port: 54320, last_test_ok: true, is_default: false, is_active: false };
  const all = [AZ, PL];

  it("al ingresar sin cookie entra en su conexión por defecto (AZ o PL)", () => {
    const u1 = resolveActiveConnection(all, ["conn-az", "conn-pl"], "conn-az", null, "admin");
    const u2 = resolveActiveConnection(all, ["conn-az", "conn-pl"], "conn-pl", null, "campo");
    expect(u1.activeConnection?.id).toBe("conn-az");
    expect(u2.activeConnection?.id).toBe("conn-pl");
  });

  it("permite cambiar en caliente vía cookie sin afectar a otro usuario", () => {
    const u1 = resolveActiveConnection(all, ["conn-az", "conn-pl"], "conn-az", "conn-pl", "admin");
    const u2 = resolveActiveConnection(all, ["conn-az", "conn-pl"], "conn-az", null, "admin");
    expect(u1.activeConnection?.id).toBe("conn-pl");
    expect(u2.activeConnection?.id).toBe("conn-az");
    expect(u1.connections.map((c) => [c.id, c.is_active])).toEqual([["conn-az", false], ["conn-pl", true]]);
  });

  it("ignora una cookie que apunta a una conexión no autorizada para ese usuario", () => {
    const restricted = resolveActiveConnection(all, ["conn-pl"], "conn-pl", "conn-az", "campo");
    expect(restricted.connections.map((c) => c.id)).toEqual(["conn-pl"]);
    expect(restricted.activeConnection?.id).toBe("conn-pl");
  });
});
