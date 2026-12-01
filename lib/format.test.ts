import { describe, expect, it } from "vitest";
import { fmtDate, fmtDateTime } from "./format";

describe("fmtDate", () => {
  it("muestra día, mes corto y año", () => expect(fmtDate("2026-12-01")).toBe("1 dic 2026"));
  it("sin año", () => expect(fmtDate("2026-01-09", { year: false })).toBe("9 ene"));
  it("vacío", () => expect(fmtDate(null)).toBe("—"));
  it("no cambia de día por la zona horaria", () => expect(fmtDate("2026-03-01")).toBe("1 mar 2026"));
});
describe("fmtDateTime", () => {
  it("usa la hora de Ecuador", () => expect(fmtDateTime("2026-12-01T11:30:00Z")).toBe("1 dic 2026, 06:30"));
  it("cruza de día si corresponde", () => expect(fmtDateTime("2026-12-02T03:00:00Z")).toBe("1 dic 2026, 22:00"));
});
