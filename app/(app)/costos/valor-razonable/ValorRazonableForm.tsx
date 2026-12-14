"use client";

import { useMemo, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import {
  buildVrPreviewEntry,
  computeVrLine,
  summarizeVr,
  type VrAccounts,
  type VrPrevLine,
} from "@/lib/valor-razonable";
import { crearValorRazonable } from "./actions";

export type CandidateRow = {
  cycle_id: string;
  pond_label: string;
  farm_name: string;
  center_code: string | null;
  stocking_date: string;
  population: number | null;
  avg_weight_g: number | null;
  biomass_lb: number;
  book_cost: number;
  prev_adjustment: number;
};

type LineState = {
  included: boolean;
  biomass: string;
  marketPrice: string;
  harvestCost: string;
  note: string;
};

const fmt2 = (n: number) => n.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = (n: number) => n.toLocaleString("es-EC", { maximumFractionDigits: 0 });
const parseNum = (s: string) => {
  const t = s.trim().replace(",", ".");
  const n = Number(t);
  return Number.isFinite(n) ? n : 0;
};

export function ValorRazonableForm({
  date,
  candidates,
  accounts,
  prev,
  openPeriod,
}: {
  date: string;
  candidates: CandidateRow[];
  accounts: VrAccounts;
  prev: { docLabel: string; date: string; lines: VrPrevLine[] } | null;
  openPeriod: boolean;
}) {
  const [defaultPrice, setDefaultPrice] = useState("2.00");
  const [defaultHarvestCost, setDefaultHarvestCost] = useState("0.20");
  const [note, setNote] = useState("");
  const [stateByCycle, setStateByCycle] = useState<Record<string, LineState>>(() => {
    const init: Record<string, LineState> = {};
    for (const c of candidates) {
      const eligible = c.biomass_lb > 0 && (c.avg_weight_g ?? 0) >= accounts.minWeightG;
      init[c.cycle_id] = {
        included: eligible,
        biomass: c.biomass_lb > 0 ? String(c.biomass_lb) : "0",
        marketPrice: "2.00",
        harvestCost: "0.20",
        note: "",
      };
    }
    return init;
  });

  const applyDefaults = () => {
    setStateByCycle((cur) => {
      const next: Record<string, LineState> = {};
      for (const [k, v] of Object.entries(cur)) {
        next[k] = { ...v, marketPrice: defaultPrice, harvestCost: defaultHarvestCost };
      }
      return next;
    });
  };

  const setLine = (cycleId: string, patch: Partial<LineState>) => {
    setStateByCycle((cur) => ({ ...cur, [cycleId]: { ...cur[cycleId], ...patch } }));
  };

  const computed = useMemo(() => {
    return candidates.map((c) => {
      const st = stateByCycle[c.cycle_id];
      return computeVrLine({
        cycleId: c.cycle_id,
        pondLabel: c.pond_label,
        centerCode: c.center_code,
        biomassLb: parseNum(st?.biomass ?? "0"),
        marketPriceLb: parseNum(st?.marketPrice ?? "0"),
        harvestCostLb: parseNum(st?.harvestCost ?? "0"),
        bookCost: c.book_cost,
        included: Boolean(st?.included),
        note: st?.note ?? "",
      });
    });
  }, [candidates, stateByCycle]);

  const summary = useMemo(() => summarizeVr(computed, accounts.taxRate), [computed, accounts.taxRate]);
  const preview = useMemo(() => buildVrPreviewEntry(computed, accounts, prev), [computed, accounts, prev]);

  const payloadLines = useMemo(() => {
    return computed
      .filter((l) => l.included)
      .map((l) => {
        const c = candidates.find((x) => x.cycle_id === l.cycleId);
        return {
          cycle_id: l.cycleId,
          population: c?.population ?? null,
          avg_weight_g: c?.avg_weight_g ?? null,
          biomass_lb: l.biomassLb,
          market_price_lb: l.marketPriceLb,
          harvest_cost_lb: l.harvestCostLb,
          note: l.note ?? "",
        };
      });
  }, [computed, candidates]);

  const canSubmit = openPeriod && preview.lines.length > 0 && preview.balanced;

  return (
    <>
      <section className="bento bento-4" aria-label="Resumen Valor Razonable NIC 41">
        <div className="tile">
          <p className="tile-label">Valor razonable neto</p>
          <p className="tile-value"><span className="unit unit-pre">$</span>{fmt2(summary.totalVrn)}</p>
          <p className="tile-foot">{summary.count} {summary.count === 1 ? "piscina valuada" : "piscinas valuadas"} · costo libros ${fmt2(summary.totalBook)}</p>
        </div>
        <div className="tile">
          <p className="tile-label">Ganancia NIC 41</p>
          <p className="tile-value"><span className="unit unit-pre">$</span>{fmt2(summary.totalGain)}</p>
          <p className="tile-foot">Ingreso no realizado (conciliación SRI)</p>
        </div>
        <div className="tile">
          <p className="tile-label">Pérdida NIC 41</p>
          <p className="tile-value"><span className="unit unit-pre">$</span>{fmt2(summary.totalLoss)}</p>
          <p className="tile-foot">Gasto no deducible (conciliación SRI)</p>
        </div>
        <div className="tile">
          <p className="tile-label">Impuesto diferido ({accounts.taxRate}%)</p>
          <p className="tile-value"><span className="unit unit-pre">$</span>{fmt2(Math.abs(summary.deferredTax))}</p>
          <p className="tile-foot">
            {summary.deferredTax > 0 ? "Pasivo diferido (NIC 12)" : summary.deferredTax < 0 ? "Activo diferido (NIC 12)" : "Sin diferencia temporaria"}
          </p>
        </div>
      </section>

      {prev && (
        <section className="notice amarillo stack" role="status">
          <p>
            <b>Reverso automático incluido:</b> existe una valuación vigente anterior (<b>{prev.docLabel}</b> del {prev.date}).
            Al registrar esta nueva valuación, el diario reversará automáticamente <b>{prev.docLabel}</b> y aplicará los nuevos saldos sin duplicar.
          </p>
        </section>
      )}

      <section className="panel" aria-labelledby="vr-form-h">
        <header className="panel-head">
          <h2 id="vr-form-h">Evaluación de biomasa por piscina</h2>
          <span className="count">{candidates.length}</span>
        </header>

        <div className="filter-bar panel-filters">
          <label>
            Precio mercado (USD/lb)
            <input type="number" step="0.01" min="0" value={defaultPrice} onChange={(e) => setDefaultPrice(e.target.value)} />
          </label>
          <label>
            Costo cosecha/transp. (USD/lb)
            <input type="number" step="0.01" min="0" value={defaultHarvestCost} onChange={(e) => setDefaultHarvestCost(e.target.value)} />
          </label>
          <div className="filter-clear">
            <button type="button" className="secondary" onClick={applyDefaults}>Aplicar a todas</button>
          </div>
          <label className="filter-wide">
            Glosa general del asiento
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ej. Ajuste mensual de biomasas a valor de mercado s/ NIC 41" />
          </label>
        </div>

        {candidates.length === 0 ? (
          <p className="panel-body muted">No hay corridas abiertas sembradas hasta el {date}.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Valuar</th>
                  <th scope="col">Piscina / Centro</th>
                  <th scope="col" className="num">Peso (g)</th>
                  <th scope="col" className="num">Biomasa (lb)</th>
                  <th scope="col" className="num">Costo libros</th>
                  <th scope="col" className="num">Precio/lb</th>
                  <th scope="col" className="num">Cosecha/lb</th>
                  <th scope="col" className="num">VRN ($)</th>
                  <th scope="col" className="num">Ajuste ($)</th>
                  <th scope="col">Nota</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c, i) => {
                  const st = stateByCycle[c.cycle_id];
                  const calc = computed[i];
                  const belowMin = (c.avg_weight_g ?? 0) < accounts.minWeightG;
                  return (
                    <tr key={c.cycle_id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={Boolean(st?.included)}
                          onChange={(e) => setLine(c.cycle_id, { included: e.target.checked })}
                          aria-label={`Incluir ${c.pond_label}`}
                        />
                      </td>
                      <td>
                        {c.pond_label}
                        <span className="cell-sub">{c.center_code ?? "Sin centro"} · {c.farm_name}</span>
                        {belowMin && <span className="cell-sub">Menor a {accounts.minWeightG} g (NIC 41 párr. 30: al costo)</span>}
                      </td>
                      <td className="num">{c.avg_weight_g != null ? fmt2(c.avg_weight_g) : "—"}</td>
                      <td className="num">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={st?.biomass ?? "0"}
                          disabled={!st?.included}
                          onChange={(e) => setLine(c.cycle_id, { biomass: e.target.value })}
                          style={{ width: "92px", textAlign: "right" }}
                          aria-label={`Biomasa lb ${c.pond_label}`}
                        />
                      </td>
                      <td className="num">{fmt2(c.book_cost)}</td>
                      <td className="num">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={st?.marketPrice ?? "0"}
                          disabled={!st?.included}
                          onChange={(e) => setLine(c.cycle_id, { marketPrice: e.target.value })}
                          style={{ width: "78px", textAlign: "right" }}
                          aria-label={`Precio mercado ${c.pond_label}`}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={st?.harvestCost ?? "0"}
                          disabled={!st?.included}
                          onChange={(e) => setLine(c.cycle_id, { harvestCost: e.target.value })}
                          style={{ width: "78px", textAlign: "right" }}
                          aria-label={`Costo cosecha ${c.pond_label}`}
                        />
                      </td>
                      <td className="num">{st?.included ? fmt2(calc.vrn) : "—"}</td>
                      <td className="num">
                        {st?.included ? (
                          <span className={`status ${calc.adjustment > 0 ? "verde" : calc.adjustment < 0 ? "rojo" : "neutral"}`}>
                            {calc.adjustment > 0 ? "+" : ""}{fmt2(calc.adjustment)}
                          </span>
                        ) : (
                          <span className="muted">Al costo</span>
                        )}
                      </td>
                      <td>
                        <input
                          value={st?.note ?? ""}
                          disabled={!st?.included}
                          onChange={(e) => setLine(c.cycle_id, { note: e.target.value })}
                          placeholder="Ej. baja oxigenación"
                          style={{ width: "140px" }}
                          aria-label={`Nota ${c.pond_label}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="vr-preview-h">
        <header className="panel-head">
          <h2 id="vr-preview-h">Vista previa del asiento contable (NIC 41)</h2>
          <span className="panel-meta">Debe ${fmt2(preview.totalDebit)} · Haber ${fmt2(preview.totalCredit)}</span>
        </header>
        {preview.lines.length === 0 ? (
          <p className="panel-body muted">Marca al menos una piscina con variación distinta de cero (o con biomasa y precio) para ver el asiento.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Cuenta</th>
                  <th scope="col">Centro de costo</th>
                  <th scope="col">Glosa</th>
                  <th scope="col" className="num">Debe</th>
                  <th scope="col" className="num">Haber</th>
                </tr>
              </thead>
              <tbody>
                {preview.lines.map((l, idx) => (
                  <tr key={idx}>
                    <td>
                      {l.accountCode}
                      <span className="cell-sub">{l.accountName}</span>
                    </td>
                    <td>{l.costCenterCode ?? "—"}</td>
                    <td className="cell-wrap">{l.description}</td>
                    <td className="num">{l.debit ? fmt2(l.debit) : ""}</td>
                    <td className="num">{l.credit ? fmt2(l.credit) : ""}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={3}>Total asiento</th>
                  <td className="num"><b>{fmt2(preview.totalDebit)}</b></td>
                  <td className="num"><b>{fmt2(preview.totalCredit)}</b></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <form action={crearValorRazonable} className="panel-actions">
          <input type="hidden" name="date" value={date} />
          <input type="hidden" name="note" value={note} />
          <input type="hidden" name="lines_json" value={JSON.stringify(payloadLines)} />
          <p className="muted">
            {openPeriod
              ? `No afecta el costo histórico (1.2.03.01.001) ni las cosechas. Biomasa valuada: ${fmt0(payloadLines.reduce((a, x) => a + x.biomass_lb, 0))} lb.`
              : "El mes está cerrado: abre el mes en Cierre y ERP para registrar la valuación."}
          </p>
          <SubmitButton
            pending="Registrando…"
            disabled={!canSubmit}
            confirm={`¿Registrar la valuación a Valor Razonable (NIC 41) al ${date} y generar su diario en Diarios?`}
          >
            Registrar valuación NIC 41
          </SubmitButton>
        </form>
      </section>
    </>
  );
}
