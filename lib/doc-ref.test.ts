import { describe, expect, it } from "vitest";
import { formatDocRef, formatHarvestRef, formatIssueRef, resolveReportScope } from "./doc-ref";

describe("formatDocRef (secuenciales por conexión AZ / PL)", () => {
  it("mantiene intactos los históricos sin prefijo", () => {
    expect(formatIssueRef(1, "")).toBe("DA-000001");
    expect(formatIssueRef(46, null)).toBe("DA-000046");
    expect(formatDocRef(undefined, "MUE", 4)).toBe("MUE-000004");
    expect(formatDocRef("", "AGU", 6)).toBe("AGU-000006");
  });

  it("aplica prefijo normalizado a mayúsculas en documentos nuevos", () => {
    expect(formatIssueRef(1, "pl")).toBe("PL-DA-000001");
    expect(formatIssueRef(47, "AZ")).toBe("AZ-DA-000047");
    expect(formatHarvestRef(3, " pl ")).toBe("PL-COS-000003");
    expect(formatDocRef("AZ", "PRO", 9)).toBe("AZ-PRO-000009");
  });
});

describe("resolveReportScope (Conexión activa vs Consolidado AZ + PL)", () => {
  it("por defecto usa la conexión activa", () => {
    const r = resolveReportScope(undefined, "c-az", "AZ", 2, ["AZ", "PL"]);
    expect(r).toEqual({
      scope: "active",
      filterConnId: "c-az",
      isConsolidated: false,
      label: "Conexión AZ",
      fileTag: "az",
    });
  });

  it("activa modo consolidado solo cuando hay más de una conexión", () => {
    const all = resolveReportScope("todos", "c-az", "AZ", 2, ["AZ", "PL"]);
    expect(all.isConsolidated).toBe(true);
    expect(all.filterConnId).toBeNull();
    expect(all.label).toBe("Consolidado (AZ + PL)");
    expect(all.fileTag).toBe("consolidado");

    const single = resolveReportScope("todos", "c-az", "AZ", 1, ["AZ"]);
    expect(single.isConsolidated).toBe(false);
    expect(single.filterConnId).toBe("c-az");
  });
});
