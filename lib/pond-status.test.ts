import { describe, expect, it } from "vitest";
import { pondStatus } from "./pond-status";

const now = new Date("2026-12-01T12:00:00Z");
const base = { alerts: [], lastWaterAt: "2026-12-01T06:00:00Z", lastSamplingDate: "2026-11-27", stockingDate: "2026-10-01", now };

describe("pondStatus", () => {
  it("verde cuando el agua está en rango y todo al día", () => {
    expect(pondStatus(base).light).toBe("verde");
  });
  it("rojo cuando hay una alerta de agua, con su mensaje", () => {
    const s = pondStatus({ ...base, alerts: [{ field: "oxygen", value: 2.1, message: "Oxígeno bajo: 2.1 mg/L (mín. 3)" }] });
    expect(s.light).toBe("rojo");
    expect(s.reasons[0]).toContain("Oxígeno bajo");
  });
  it("amarillo sin lectura de agua reciente", () => {
    const s = pondStatus({ ...base, lastWaterAt: "2026-11-29T06:00:00Z" });
    expect(s.light).toBe("amarillo");
    expect(s.reasons[0]).toContain("Sin lectura de agua hace 2");
  });
  it("amarillo sin lecturas de agua", () => {
    expect(pondStatus({ ...base, lastWaterAt: null }).reasons).toContain("Sin lecturas de agua");
  });
  it("amarillo con muestreo viejo", () => {
    const s = pondStatus({ ...base, lastSamplingDate: "2026-11-15" });
    expect(s.light).toBe("amarillo");
    expect(s.reasons).toContain("Último muestreo hace 16 días");
  });
  it("ciclo recién sembrado sin muestreo todavía sigue en verde", () => {
    expect(pondStatus({ ...base, lastSamplingDate: null, stockingDate: "2026-11-25" }).light).toBe("verde");
  });
});
