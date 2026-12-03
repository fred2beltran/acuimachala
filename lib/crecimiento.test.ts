import { describe, expect, it } from "vitest";
import { bestReference, growthPoints, parseReferenceTable, referenceTableText, todayProgress, vsReference, weightAt } from "./crecimiento";

const s = (date: string, avg_weight_g: number) => ({ date, avg_weight_g });

describe("growthPoints", () => {
  it("pasa fechas a días de cultivo y descarta pesos vacíos o antes de sembrar", () => {
    expect(growthPoints("2026-10-01", [s("2026-10-31", 5), s("2026-10-15", 1.5), s("2026-09-30", 1), s("2026-11-07", 0)]))
      .toEqual([{ d: 14, w: 1.5 }, { d: 30, w: 5 }]);
  });
});

describe("bestReference", () => {
  const run = (cycleId: string, pondId: string, last: number) => ({
    cycleId, pondId, pond: pondId.toUpperCase(), stocking: "2026-01-01",
    samplings: [s("2026-01-21", 2), s("2026-02-10", 6), s("2026-03-02", last)],
  });
  it("prefiere la mejor corrida de la misma piscina", () => {
    const r = bestReference([run("a", "p1", 12), run("b", "p1", 14), run("c", "p2", 20)], "p1");
    expect(r?.cycleId).toBe("b");
    expect(r?.samePond).toBe(true);
  });
  it("si la piscina no tiene, usa la mejor de la finca", () => {
    const r = bestReference([run("a", "p1", 12), run("c", "p2", 20)], "p9");
    expect(r?.cycleId).toBe("c");
    expect(r?.samePond).toBe(false);
  });
  it("pide al menos tres muestreos", () => {
    expect(bestReference([{ ...run("a", "p1", 12), samplings: [s("2026-01-21", 2)] }], "p1")).toBeNull();
  });
});

describe("weightAt y vsReference", () => {
  const ref = [{ d: 20, w: 2 }, { d: 40, w: 6 }, { d: 60, w: 12 }];
  it("interpola entre muestreos", () => {
    expect(weightAt(ref, 30)).toBe(4);
    expect(weightAt(ref, 60)).toBe(12);
    expect(weightAt(ref, 70)).toBeNull();
  });
  it("compara el último muestreo con la referencia", () => {
    const v = vsReference([{ d: 10, w: 1 }, { d: 50, w: 8.1 }], ref);
    expect(v?.diffG).toBeCloseTo(-0.9);
    expect(v?.diffPct).toBeCloseTo(-10);
  });
});

describe("todayProgress", () => {
  it("solo cuenta piscinas ya sembradas", () => {
    const rows = [
      { stocking: "2026-10-01", fedToday: true, waterToday: false, sampledWeek: true },
      { stocking: "2026-11-01", fedToday: false, waterToday: true, sampledWeek: true },
      { stocking: "2026-12-10", fedToday: false, waterToday: false, sampledWeek: false },
    ];
    expect(todayProgress(rows, "2026-12-03")).toEqual({ total: 2, alimento: 1, agua: 1, muestreos: 2 });
  });
});

describe("parseReferenceTable", () => {
  it("acepta tabulador, punto y coma o espacio, coma decimal y títulos", () => {
    const r = parseReferenceTable("Día\tPeso\n30\t2,5\n15;1,1\n45 5.2\n60,8,4");
    expect(r.errors).toEqual([]);
    expect(r.points).toEqual([{ d: 15, w: 1.1 }, { d: 30, w: 2.5 }, { d: 45, w: 5.2 }, { d: 60, w: 8.4 }]);
  });
  it("explica los errores por línea", () => {
    expect(parseReferenceTable("30\t2,5\n30\t3").errors[0]).toMatch(/repetido/);
    expect(parseReferenceTable("10\t2\nx\t3").errors[0]).toMatch(/Línea 2/);
    expect(parseReferenceTable("10\t2\n20\t1").errors[0]).toMatch(/baja/);
    expect(parseReferenceTable("10\t2").errors[0]).toMatch(/dos días/);
  });
  it("vuelve a texto para editar", () => {
    expect(referenceTableText([{ d: 30, w: 2.5 }])).toBe("30\t2,5");
  });
});
