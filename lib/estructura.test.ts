import { describe, expect, it } from "vitest";
import { camaroneraLabel, corridaLabel, etapaActual } from "./estructura";

describe("estructura", () => {
  it("nombre de la corrida con su fecha de inicio", () => {
    expect(corridaLabel("2026-12-07")).toBe("Corrida 07-12-2026");
    expect(corridaLabel(null)).toBe("Corrida");
  });
  it("etapa en curso", () => {
    expect(etapaActual({ sown: false }).label).toBe("Preparación");
    expect(etapaActual({ sown: true }).code).toBe("30");
    expect(etapaActual({ sown: true, harvested: true }).label).toBe("Cosecha");
    expect(etapaActual({ sown: true, closed: true }).label).toBe("Cierre de corrida");
  });
  it("camaronera", () => {
    expect(camaroneraLabel({ code: "63", name: "" })).toBe("Camaronera 63");
    expect(camaroneraLabel({ code: "63", name: "La Florida" })).toBe("La Florida");
    expect(camaroneraLabel(null)).toBeNull();
  });
});
