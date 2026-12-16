import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildRow, load, QUEUE_EVENT, QUEUE_KEY, save, syncQueue, type Insert, type Pending } from "./offline-queue";

const item = (id: string, kind: Pending["kind"] = "feedings"): Pending => ({
  id, kind, company_id: "c1", cycle_id: "y1", pond: "P1", row: { date: "2026-12-01", kg: 10 }, saved_at: "2026-12-01T10:00:00Z",
});

describe("buildRow", () => {
  it("acepta coma decimal y exige kg en alimentación", () => {
    expect(buildRow("feedings", { date: "2026-12-01", kg: "12,5", brand: "", cost: "" }).row).toEqual({ date: "2026-12-01", kg: 12.5, brand: null, cost: 0 });
    expect(buildRow("feedings", { date: "2026-12-01", kg: "" }).error).toMatch(/kg/);
    expect(buildRow("feedings", { date: "2026-12-01", kg: "abc" }).error).toMatch(/no válido/);
  });
  it("calidad de agua pide al menos una medida y guarda la hora", () => {
    expect(buildRow("water_readings", { taken_at: "2026-12-01T06:30" }).error).toMatch(/medida/);
    const { row } = buildRow("water_readings", { taken_at: "2026-12-01T06:30", oxygen_mg_l: "3.2" });
    expect(row!.oxygen_mg_l).toBe(3.2);
    expect(typeof row!.taken_at).toBe("string");
  });
  it("muestreo exige peso mayor a cero", () => {
    expect(buildRow("samplings", { date: "2026-12-01", avg_weight_g: "0" }).error).toMatch(/peso/i);
    expect(buildRow("samplings", { date: "2026-12-01", avg_weight_g: "8.4" }).row).toMatchObject({ avg_weight_g: 8.4, mortality_count: 0 });
  });
});

describe("syncQueue", () => {
  it("envía todo y manda id, empresa y ciclo", async () => {
    const seen: Record<string, unknown>[] = [];
    const insert: Insert = async (_k, row) => { seen.push(row); return { error: null }; };
    const r = await syncQueue([item("a"), item("b")], insert);
    expect(r).toEqual({ sent: 2, remaining: [], offline: false });
    expect(seen[0]).toMatchObject({ id: "a", company_id: "c1", cycle_id: "y1", kg: 10 });
  });
  it("si se corta la señal, conserva el resto sin marcar error", async () => {
    let n = 0;
    const insert: Insert = async () => (n++ === 0 ? { error: null } : { error: { code: "", message: "TypeError: Failed to fetch" } });
    const r = await syncQueue([item("a"), item("b"), item("c")], insert);
    expect(r.sent).toBe(1);
    expect(r.offline).toBe(true);
    expect(r.remaining.map((p) => p.id)).toEqual(["b", "c"]);
    expect(r.remaining.every((p) => !p.error)).toBe(true);
  });
  it("una excepción de red también se trata como sin señal", async () => {
    const r = await syncQueue([item("a")], async () => { throw new TypeError("Load failed"); });
    expect(r.offline).toBe(true);
    expect(r.remaining).toHaveLength(1);
  });
  it("un registro ya enviado (id repetido) cuenta como enviado", async () => {
    const r = await syncQueue([item("a")], async () => ({ error: { code: "23505", message: "duplicate key" } }));
    expect(r).toEqual({ sent: 1, remaining: [], offline: false });
  });
  it("un rechazo de la base queda con el motivo y no frena los demás", async () => {
    const insert: Insert = async (_k, row) => (row.id === "a" ? { error: { code: "42501", message: "rls" } } : { error: null });
    const r = await syncQueue([item("a"), item("b")], insert);
    expect(r.sent).toBe(1);
    expect(r.remaining).toHaveLength(1);
    expect(r.remaining[0].error).toMatch(/permiso/);
  });
  it("cola vacía no ejecuta inserts y PGRST301 se trata como sin señal", async () => {
    const insert = vi.fn(async () => ({ error: { code: "PGRST301", message: "JWT/network" } }));
    expect(await syncQueue([], insert)).toEqual({ sent: 0, remaining: [], offline: false });
    expect(insert).not.toHaveBeenCalled();

    const r = await syncQueue([item("h1", "harvests"), item("w1", "water_readings")], insert);
    expect(r.offline).toBe(true);
    expect(r.sent).toBe(0);
    expect(r.remaining.map((p) => p.id)).toEqual(["h1", "w1"]);
  });
  it("load/save manejan almacenamiento corrupto, cuota llena y evento de cola", () => {
    const store = new Map<string, string>();
    const dispatchEvent = vi.fn();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (k === "lleno") throw new Error("QuotaExceededError");
        store.set(k, v);
      },
    });
    vi.stubGlobal("window", { dispatchEvent });
    try {
      expect(save(QUEUE_KEY, [item("a")])).toBe(true);
      expect(dispatchEvent).toHaveBeenCalledTimes(1);
      expect(dispatchEvent.mock.calls[0][0].type).toBe(QUEUE_EVENT);
      expect(load<Pending[]>(QUEUE_KEY, [])).toHaveLength(1);

      store.set("roto", "{json invalido");
      expect(load("roto", ["ok"])).toEqual(["ok"]);
      expect(save("lleno", { x: 1 })).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("RegistrarClient carga supabaseBrowser de forma diferida para mantener liviano el bundle móvil", () => {
    const src = readFileSync(join(process.cwd(), "app/(app)/registrar/RegistrarClient.tsx"), "utf8");
    expect(src).not.toMatch(/^import\s+.*from\s+["']@\/lib\/supabase\/browser["']/m);
    expect(src).toContain('import("@/lib/supabase/browser")');
  });

  it("segregación por conexión: envía connection_id en cosechas/alimento, omite otra conexión y deja agua/muestreos globales", async () => {
    const seen: { k: string; row: Record<string, unknown> }[] = [];
    const insert: Insert = async (k, row) => { seen.push({ k, row }); return { error: null }; };
    const items: Pending[] = [
      { ...item("h-az", "harvests"), connection_id: "conn-az" },
      { ...item("h-pl", "harvests"), connection_id: "conn-pl" },
      { ...item("w-global", "water_readings"), connection_id: "conn-az" },
      { ...item("s-global", "samplings"), connection_id: "conn-pl" },
    ];
    const r = await syncQueue(items, insert, "conn-pl");
    expect(r.sent).toBe(3);
    expect(r.remaining.map((p) => p.id)).toEqual(["h-az"]);
    const harvestSent = seen.find((x) => x.row.id === "h-pl")!;
    expect(harvestSent.row.connection_id).toBe("conn-pl");
    const waterSent = seen.find((x) => x.row.id === "w-global")!;
    expect(waterSent.row).not.toHaveProperty("connection_id");
    const samplingSent = seen.find((x) => x.row.id === "s-global")!;
    expect(samplingSent.row).not.toHaveProperty("connection_id");
  });
});
