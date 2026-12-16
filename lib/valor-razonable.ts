// Valor razonable de activos biológicos (NIC 41 / NIIF 13) y conciliación tributaria Ecuador (SRI / NIC 12).
// Reglas puras (sin red) para vista previa del asiento contable, reverso automático del mes anterior y pruebas.

const r2 = (n: number) => Math.round(n * 100) / 100;

export type VrAccounts = {
  asset: string;
  assetName: string;
  gain: string;
  gainName: string;
  loss: string;
  lossName: string;
  taxRate: number;
  minWeightG: number;
};

export type VrLineInput = {
  cycleId: string;
  pondLabel: string;
  centerCode: string | null;
  biomassLb: number;
  marketPriceLb: number;
  harvestCostLb: number;
  bookCost: number;
  included: boolean;
  note?: string;
};

export type VrPrevLine = {
  pondLabel: string;
  centerCode: string | null;
  adjustment: number;
};

export type VrComputedLine = VrLineInput & {
  vrn: number;
  adjustment: number;
};

export type VrJournalPreviewLine = {
  group: "reverso" | "ajuste";
  accountCode: string;
  accountName: string;
  costCenterCode: string | null;
  debit: number;
  credit: number;
  description: string;
};

/** Calcula VRN y ajuste NIC 41 por piscina. */
export function computeVrLine(l: VrLineInput): VrComputedLine {
  if (!l.included) return { ...l, vrn: 0, adjustment: 0 };
  const vrn = r2(Math.max(l.biomassLb * (l.marketPriceLb - l.harvestCostLb), 0));
  const adjustment = r2(vrn - l.bookCost);
  return { ...l, vrn, adjustment };
}

/** Resumen financiero y tributario (NIC 12 Ecuador) de la valuación. */
export function summarizeVr(lines: VrComputedLine[], taxRate: number) {
  let totalVrn = 0;
  let totalBook = 0;
  let totalGain = 0;
  let totalLoss = 0;
  let netAdjustment = 0;
  let count = 0;

  for (const l of lines) {
    if (!l.included) continue;
    count++;
    totalVrn += l.vrn;
    totalBook += l.bookCost;
    if (l.adjustment > 0) totalGain += l.adjustment;
    else if (l.adjustment < 0) totalLoss += Math.abs(l.adjustment);
    netAdjustment += l.adjustment;
  }

  const net = r2(netAdjustment);
  const deferredTax = r2(net * (taxRate / 100));

  return {
    count,
    totalVrn: r2(totalVrn),
    totalBook: r2(totalBook),
    totalGain: r2(totalGain),
    totalLoss: r2(totalLoss),
    netAdjustment: net,
    deferredTax,
  };
}

/**
 * Arma la vista previa del asiento contable NIC 41:
 * 1) Reverso automático de la valuación vigente anterior (si existe).
 * 2) Nuevo ajuste por piscina con el centro de costo de cada piscina en TODAS las líneas.
 */
export function buildVrPreviewEntry(
  lines: VrComputedLine[],
  accounts: VrAccounts,
  prev?: { docLabel: string; lines: VrPrevLine[] } | null,
) {
  const out: VrJournalPreviewLine[] = [];

  if (prev) {
    for (const l of prev.lines) {
      if (!l.adjustment) continue;
      const amt = r2(Math.abs(l.adjustment));
      const desc = `Reverso ${prev.docLabel} · ${l.pondLabel}`;
      if (l.adjustment > 0) {
        out.push({ group: "reverso", accountCode: accounts.gain, accountName: accounts.gainName, costCenterCode: l.centerCode, debit: amt, credit: 0, description: desc });
        out.push({ group: "reverso", accountCode: accounts.asset, accountName: accounts.assetName, costCenterCode: l.centerCode, debit: 0, credit: amt, description: desc });
      } else {
        out.push({ group: "reverso", accountCode: accounts.asset, accountName: accounts.assetName, costCenterCode: l.centerCode, debit: amt, credit: 0, description: desc });
        out.push({ group: "reverso", accountCode: accounts.loss, accountName: accounts.lossName, costCenterCode: l.centerCode, debit: 0, credit: amt, description: desc });
      }
    }
  }

  for (const l of lines) {
    if (!l.included || l.adjustment === 0) continue;
    const amt = r2(Math.abs(l.adjustment));
    const kind = l.adjustment > 0 ? "Ganancia" : "Pérdida";
    const desc = `${l.pondLabel} - Ajuste NIC 41 (${kind})${l.note?.trim() ? ` · ${l.note.trim()}` : ""}`;
    if (l.adjustment > 0) {
      out.push({ group: "ajuste", accountCode: accounts.asset, accountName: accounts.assetName, costCenterCode: l.centerCode, debit: amt, credit: 0, description: desc });
      out.push({ group: "ajuste", accountCode: accounts.gain, accountName: accounts.gainName, costCenterCode: l.centerCode, debit: 0, credit: amt, description: desc });
    } else {
      out.push({ group: "ajuste", accountCode: accounts.loss, accountName: accounts.lossName, costCenterCode: l.centerCode, debit: amt, credit: 0, description: desc });
      out.push({ group: "ajuste", accountCode: accounts.asset, accountName: accounts.assetName, costCenterCode: l.centerCode, debit: 0, credit: amt, description: desc });
    }
  }

  const totalDebit = r2(out.reduce((a, x) => a + x.debit, 0));
  const totalCredit = r2(out.reduce((a, x) => a + x.credit, 0));
  return { lines: out, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

export const vrLabel = (n: number, prefix?: string | null) => {
  const pre = (prefix ?? "").trim().toUpperCase();
  const base = `VRN-${String(n).padStart(6, "0")}`;
  return pre ? `${pre}-${base}` : base;
};
