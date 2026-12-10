"use client";

import { useMemo, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { deleteMovement } from "./actions";

export type LedgerLine = {
  id: string;
  date: string;
  dateLabel: string;
  qty: number | null;
  unit: string | null;
  amount: number;
  manual: boolean;
  source: string;
  doc: string | null;
  center: string;
  path: string;
  element: string;
  farm: string;
};

type GroupBy = "element" | "farm" | "source";
const GROUPS: { key: GroupBy; label: string }[] = [
  { key: "element", label: "Elemento" },
  { key: "farm", label: "Camaronera" },
  { key: "source", label: "Origen" },
];

const money = (v: number) => v.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (v: number) => `${v.toLocaleString("es-EC", { maximumFractionDigits: 1 })} %`;
/** Cantidades sumadas por unidad: «149,00 kg» o «74,00 kg · 300,00 millar». */
function qtyByUnit(lines: LedgerLine[]): string {
  const m = new Map<string, number>();
  for (const l of lines) if (l.qty != null) m.set(l.unit ?? "", (m.get(l.unit ?? "") ?? 0) + l.qty);
  return [...m].map(([u, q]) => `${money(q)} ${u}`.trim()).join(" · ");
}

/**
 * Libro de costos del período agrupado (por elemento, camaronera u origen) con totales de
 * cantidad y USD. Cada grupo se abre con «+» para ver sus registros. Empieza contraído.
 */
export function CostLedger({ lines, open: periodOpen, volver }: { lines: LedgerLine[]; open: boolean; volver: string }) {
  const [by, setBy] = useState<GroupBy>("element");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");

  const query = q.trim().toLowerCase();
  const shown = useMemo(
    () => (query ? lines.filter((l) => `${l.center} ${l.path} ${l.element} ${l.farm} ${l.source} ${l.doc ?? ""}`.toLowerCase().includes(query)) : lines),
    [lines, query],
  );
  const groups = useMemo(() => {
    const m = new Map<string, LedgerLine[]>();
    for (const l of shown) { const k = l[by]; m.set(k, [...(m.get(k) ?? []), l]); }
    return [...m].map(([name, ls]) => ({ name, lines: ls, total: ls.reduce((s, l) => s + l.amount, 0) })).sort((a, b) => b.total - a.total);
  }, [shown, by]);
  const grand = groups.reduce((s, g) => s + g.total, 0);

  const toggle = (k: string) => setExpanded((s) => { const t = new Set(s); if (t.has(k)) t.delete(k); else t.add(k); return t; });
  const change = (k: GroupBy) => { setBy(k); setExpanded(new Set()); };
  const allOpen = groups.length > 0 && groups.every((g) => expanded.has(g.name));

  return (
    <>
      <div className="tree-tools">
        <div className="chips" role="group" aria-label="Agrupar por">
          <span className="tree-tools-label">Totales por</span>
          {GROUPS.map((g) => (
            <button key={g.key} type="button" className="chip-btn" aria-pressed={by === g.key} onClick={() => change(g.key)}>{g.label}</button>
          ))}
          <button type="button" className="chip-btn" onClick={() => setExpanded(allOpen ? new Set() : new Set(groups.map((g) => g.name)))}>
            {allOpen ? "Contraer todo" : "Expandir todo"}
          </button>
        </div>
        <div className="tree-filter">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar piscina, elemento o documento" aria-label="Buscar en el libro" />
        </div>
      </div>
      <div className="table-wrap">
        <table className="data cost-tree cost-ledger">
          <thead>
            <tr>
              <th scope="col">{GROUPS.find((g) => g.key === by)!.label} / registro</th>
              <th scope="col" className="hide-sm">Origen</th>
              <th scope="col" className="num hide-sm">Cantidad</th>
              <th scope="col" className="num">USD</th>
              <th scope="col" className="num hide-sm">% del total</th>
              <th scope="col"><span className="sr-only">Acciones</span></th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const isOpen = Boolean(query) || expanded.has(g.name);
              const share = grand > 0 ? (g.total / grand) * 100 : 0;
              return [
                <tr key={`g-${g.name}`} className="lvl-1 is-group">
                  <th scope="row" className="tree-name" style={{ "--depth": 0 } as React.CSSProperties}>
                    <span className="tree-cell">
                      <button type="button" className="tree-toggle" aria-expanded={isOpen} disabled={Boolean(query)}
                        aria-label={`${isOpen ? "Contraer" : "Expandir"} ${g.name}`} onClick={() => toggle(g.name)}>
                        {isOpen ? "−" : "+"}
                      </button>
                      <span>
                        {g.name}
                        <span className="cell-sub">{g.lines.length} {g.lines.length === 1 ? "registro" : "registros"}<span className="tree-month"> · {qtyByUnit(g.lines)}</span></span>
                      </span>
                    </span>
                  </th>
                  <td className="hide-sm" />
                  <td className="num hide-sm">{qtyByUnit(g.lines) || "—"}</td>
                  <td className="num">{money(g.total)}</td>
                  <td className="num hide-sm"><span className="tree-share"><span className="tree-bar" style={{ width: `${Math.max(2, share * 0.4)}px` }} />{pct(share)}</span></td>
                  <td />
                </tr>,
                ...(isOpen ? g.lines.map((l) => (
                  <tr key={l.id} className="lvl-4">
                    <td className="tree-name" style={{ "--depth": 1 } as React.CSSProperties}>
                      <span className="tree-cell">
                        <span className="tree-leaf" aria-hidden="true" />
                        <span>
                          {l.dateLabel} · {l.center}
                          <span className="cell-sub">{l.path}{by !== "element" ? ` · ${l.element}` : ""}<span className="tree-month"> · {l.source}</span></span>
                        </span>
                      </span>
                    </td>
                    <td className="hide-sm">{l.source}{l.doc ? <span className="cell-sub">{l.doc}</span> : null}</td>
                    <td className="num hide-sm">{l.qty == null ? "—" : `${money(l.qty)} ${l.unit ?? ""}`}</td>
                    <td className="num">{money(l.amount)}</td>
                    <td className="hide-sm" />
                    <td className="row-actions">
                      {l.manual && periodOpen && (
                        <form action={deleteMovement}>
                          <input type="hidden" name="id" value={l.id} />
                          <input type="hidden" name="volver" value={volver} />
                          <SubmitButton className="danger-ghost small" pending="Quitando…" confirm="¿Quitar este costo del libro?">Quitar</SubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                )) : []),
              ];
            })}
            {groups.length === 0 && <tr><td colSpan={6} className="muted">Ningún registro coincide con la búsqueda.</td></tr>}
          </tbody>
          {groups.length > 0 && (
            <tfoot>
              <tr className="lvl-0">
                <th scope="row">Total{query ? " de la búsqueda" : " del mes"}<span className="cell-sub">{shown.length} registros</span></th>
                <td className="hide-sm" />
                <td className="hide-sm" />
                <td className="num">{money(grand)}</td>
                <td className="num hide-sm">{grand > 0 ? "100 %" : ""}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}
