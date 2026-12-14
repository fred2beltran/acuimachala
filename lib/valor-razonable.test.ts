import { describe, expect, it } from "vitest";
import { buildVrPreviewEntry, computeVrLine, summarizeVr, vrLabel, type VrAccounts } from "./valor-razonable";

const ACCOUNTS: VrAccounts = {
  asset: "1.2.03.01.002",
  assetName: "ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE",
  gain: "4.1.04.01.001",
  gainName: "GANANCIA POR AJUSTE NIC 41",
  loss: "5.1.03.02.001",
  lossName: "PÉRDIDA POR AJUSTE NIC 41",
  taxRate: 25,
  minWeightG: 5,
};

describe("Valor razonable NIC 41", () => {
  it("calcula el asiento modelo: P1 ganancia $2.500 y P2 pérdida $800 con centro de costo en todas las líneas", () => {
    const p1 = computeVrLine({
      cycleId: "c1", pondLabel: "Piscina 1", centerCode: "CC-01-P1",
      biomassLb: 6750, marketPriceLb: 2.2, harvestCostLb: 0.2, bookCost: 11000, included: true,
    });
    const p2 = computeVrLine({
      cycleId: "c2", pondLabel: "Piscina 2", centerCode: "CC-01-P2",
      biomassLb: 3600, marketPriceLb: 2.2, harvestCostLb: 0.2, bookCost: 8000, included: true, note: "baja oxigenación",
    });

    expect(p1.vrn).toBe(13500);
    expect(p1.adjustment).toBe(2500);
    expect(p2.vrn).toBe(7200);
    expect(p2.adjustment).toBe(-800);

    const sum = summarizeVr([p1, p2], 25);
    expect(sum).toEqual({
      count: 2, totalVrn: 20700, totalBook: 19000, totalGain: 2500, totalLoss: 800, netAdjustment: 1700, deferredTax: 425,
    });

    const entry = buildVrPreviewEntry([p1, p2], ACCOUNTS);
    expect(entry.balanced).toBe(true);
    expect(entry.totalDebit).toBe(3300);
    expect(entry.totalCredit).toBe(3300);
    expect(entry.lines).toHaveLength(4);
    expect(entry.lines.every((l) => l.costCenterCode === "CC-01-P1" || l.costCenterCode === "CC-01-P2")).toBe(true);
    expect(entry.lines[0]).toMatchObject({ accountCode: "1.2.03.01.002", costCenterCode: "CC-01-P1", debit: 2500, credit: 0 });
    expect(entry.lines[1]).toMatchObject({ accountCode: "4.1.04.01.001", costCenterCode: "CC-01-P1", debit: 0, credit: 2500 });
    expect(entry.lines[2]).toMatchObject({ accountCode: "5.1.03.02.001", costCenterCode: "CC-01-P2", debit: 800, credit: 0 });
    expect(entry.lines[3]).toMatchObject({ accountCode: "1.2.03.01.002", costCenterCode: "CC-01-P2", debit: 0, credit: 800 });
  });

  it("reversa automáticamente la valuación anterior y aplica el nuevo ajuste cuadrando DEBE = HABER", () => {
    const p1New = computeVrLine({
      cycleId: "c1", pondLabel: "Piscina 1", centerCode: "CC-01-P1",
      biomassLb: 7000, marketPriceLb: 2.2, harvestCostLb: 0.2, bookCost: 11000, included: true,
    });
    const entry = buildVrPreviewEntry([p1New], ACCOUNTS, {
      docLabel: vrLabel(1),
      lines: [
        { pondLabel: "Piscina 1", centerCode: "CC-01-P1", adjustment: 2500 },
        { pondLabel: "Piscina 2", centerCode: "CC-01-P2", adjustment: -800 },
      ],
    });
    expect(entry.balanced).toBe(true);
    expect(entry.totalDebit).toBe(2500 + 800 + 3000);
    expect(entry.lines.filter((l) => l.group === "reverso")).toHaveLength(4);
    expect(entry.lines.filter((l) => l.group === "ajuste")).toHaveLength(2);
  });
});
