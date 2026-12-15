import { describe, expect, it } from "vitest";
import { loadPendingCounts } from "./acciones-data";

type Row = Record<string, any>;

function makeFakeDb(
  tables: Record<string, Row[]>,
  rpcHandler: (name: string, args: Record<string, unknown>) => { data: unknown; error: { message: string } | null },
  calls: string[] = [],
) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const q: any = {
      select: () => q,
      eq: (col: string, val: unknown) => { rows = rows.filter((r) => r[col] === val); return q; },
      in: (col: string, vals: unknown[]) => { rows = rows.filter((r) => vals.includes(r[col])); return q; },
      gte: (col: string, val: string) => { rows = rows.filter((r) => r[col] != null && String(r[col]) >= val); return q; },
      is: (col: string, val: unknown) => { rows = rows.filter((r) => (r[col] ?? null) === val); return q; },
      not: (col: string, op: string, val: unknown) => {
        if (op === "is" && val === null) rows = rows.filter((r) => r[col] != null);
        return q;
      },
      then: (res: any, rej: any) => {
        calls.push(`from:${table}`);
        return Promise.resolve({ data: rows, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return {
    from,
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push(`rpc:${name}`);
      return rpcHandler(name, args);
    },
  } as any;
}

describe("loadPendingCounts", () => {
  it("usa la RPC pending_action_counts en una sola ronda cuando está disponible", async () => {
    const calls: string[] = [];
    const db = makeFakeDb(
      {},
      (name, args) => {
        expect(name).toBe("pending_action_counts");
        expect(args).toEqual({ cid: "emp-1", d: "2026-12-15" });
        return { data: [{ total_cycles: 4, alimento: 2, agua: 1, muestreos: 3 }], error: null };
      },
      calls,
    );
    const out = await loadPendingCounts(db, "emp-1", "2026-12-15");
    expect(out).toEqual({ alimento: 2, agua: 1, muestreos: 3 });
    expect(calls).toEqual(["rpc:pending_action_counts"]);
  });

  it("devuelve null cuando la RPC reporta 0 corridas activas sembradas", async () => {
    const db = makeFakeDb({}, () => ({ data: [{ total_cycles: 0, alimento: 0, agua: 0, muestreos: 0 }], error: null }));
    expect(await loadPendingCounts(db, "emp-1", "2026-12-15")).toBeNull();
  });

  it("en respaldo (sin migración 0069) excluye registros anulados (voided_at) y corridas futuras", async () => {
    const calls: string[] = [];
    const db = makeFakeDb(
      {
        cycles: [
          { id: "c1", company_id: "emp-1", closed_at: null, stocking_date: "2026-12-01" },
          { id: "c2", company_id: "emp-1", closed_at: null, stocking_date: "2026-12-05" },
          // Corrida en preparación (fecha de siembra futura): no cuenta como pendiente
          { id: "c3", company_id: "emp-1", closed_at: null, stocking_date: "2026-12-20" },
          // Corrida cerrada: no cuenta
          { id: "c4", company_id: "emp-1", closed_at: "2026-12-10", stocking_date: "2026-10-01" },
        ],
        feedings: [
          { cycle_id: "c1", date: "2026-12-15", voided_at: null },
          // Anulado hoy → c2 sigue pendiente de alimento
          { cycle_id: "c2", date: "2026-12-15", voided_at: "2026-12-15T12:00:00Z" },
        ],
        water_readings: [
          // Anulado hoy → c1 sigue pendiente de agua
          { cycle_id: "c1", taken_at: "2026-12-15T08:00:00-05:00", voided_at: "2026-12-15T09:00:00Z" },
          { cycle_id: "c2", taken_at: "2026-12-15T07:00:00-05:00", voided_at: null },
        ],
        samplings: [
          // Solo población (avg_weight_g null) → no cumple grameo semanal
          { cycle_id: "c1", date: "2026-12-14", avg_weight_g: null, voided_at: null },
          // Grameo anulado → tampoco cumple
          { cycle_id: "c2", date: "2026-12-13", avg_weight_g: 12.5, voided_at: "2026-12-13T18:00:00Z" },
        ],
      },
      () => ({ data: null, error: { message: "function pending_action_counts does not exist" } }),
      calls,
    );

    const out = await loadPendingCounts(db, "emp-1", "2026-12-15");
    expect(out).toEqual({ alimento: 1, agua: 1, muestreos: 2 });
    expect(calls).toEqual([
      "rpc:pending_action_counts",
      "from:cycles",
      "from:feedings",
      "from:water_readings",
      "from:samplings",
    ]);
  });
});
