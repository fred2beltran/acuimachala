"use client";

import { useMemo, useState } from "react";

export type TreeNode = {
  id: string;
  parentId: string | null;
  depth: number;
  name: string;
  path: string;
  role: string;
  erp: string | null;
  period: number;
  total: number;
};

const LEVELS = ["Empresa", "Camaronera", "Piscina", "Corrida", "Etapa"];
const money = (v: number) => v.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (v: number) => `${v.toLocaleString("es-EC", { maximumFractionDigits: 1 })} %`;

/**
 * Árbol de centros de costo de 5 niveles (empresa › camaronera › piscina › corrida › etapa).
 * Cada nivel con hijos lleva un «+» para expandir o contraer. Arriba: ver hasta un nivel,
 * buscar por nombre o código y ocultar los centros sin costo. Empieza mostrando las piscinas.
 */
export function CostTree({ nodes, periodName }: { nodes: TreeNode[]; periodName: string }) {
  const children = useMemo(() => {
    const m = new Map<string, TreeNode[]>();
    for (const n of nodes) if (n.parentId) m.set(n.parentId, [...(m.get(n.parentId) ?? []), n]);
    return m;
  }, [nodes]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const grand = nodes.find((n) => !n.parentId)?.total ?? 0;
  const openTo = (depth: number) => new Set(nodes.filter((n) => n.depth < depth && children.has(n.id)).map((n) => n.id));

  const [open, setOpen] = useState<Set<string>>(() => openTo(2));
  const [level, setLevel] = useState<number | null>(2);
  const [q, setQ] = useState("");
  const [onlyCost, setOnlyCost] = useState(false);

  const query = q.trim().toLowerCase();
  // Con búsqueda: los que coinciden, sus padres (para ver dónde están) y sus hijos.
  const matches = useMemo(() => {
    if (!query) return null;
    const keep = new Set<string>();
    for (const n of nodes) {
      if (!`${n.name} ${n.path} ${n.erp ?? ""}`.toLowerCase().includes(query)) continue;
      keep.add(n.id);
      for (let p = n.parentId ? byId.get(n.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) keep.add(p.id);
      const stack = [...(children.get(n.id) ?? [])];
      while (stack.length) { const c = stack.pop()!; keep.add(c.id); stack.push(...(children.get(c.id) ?? [])); }
    }
    return keep;
  }, [query, nodes, byId, children]);

  const visible: TreeNode[] = [];
  const walk = (n: TreeNode) => {
    if (onlyCost && n.parentId && n.total === 0 && n.period === 0) return;
    if (matches && !matches.has(n.id)) return;
    visible.push(n);
    if (matches || open.has(n.id)) for (const c of children.get(n.id) ?? []) walk(c);
  };
  for (const n of nodes) if (!n.parentId) walk(n);

  const toggle = (id: string) => {
    setLevel(null);
    setOpen((s) => { const t = new Set(s); if (t.has(id)) t.delete(id); else t.add(id); return t; });
  };
  const showLevel = (d: number) => { setLevel(d); setOpen(openTo(d)); };
  const counts = LEVELS.map((_, d) => nodes.filter((n) => n.depth === d).length);

  return (
    <>
      <div className="tree-tools">
        <div className="chips" role="group" aria-label="Ver hasta el nivel">
          <span className="tree-tools-label">Ver hasta</span>
          {LEVELS.slice(1).map((name, i) => (
            <button key={name} type="button" className="chip-btn" aria-pressed={level === i + 1} onClick={() => showLevel(i + 1)}>
              {name} <span className="chip-n">{counts[i + 1]}</span>
            </button>
          ))}
          <button type="button" className="chip-btn" aria-pressed={level === 0} onClick={() => showLevel(0)}>Contraer todo</button>
        </div>
        <div className="tree-filter">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar piscina, corrida o código" aria-label="Buscar centro de costo" />
          <label className="tree-check"><input type="checkbox" checked={onlyCost} onChange={(e) => setOnlyCost(e.target.checked)} /> Solo con costo</label>
        </div>
      </div>
      <div className="table-wrap">
        <table className="data cost-tree">
          <thead>
            <tr>
              <th scope="col">Centro</th>
              <th scope="col" className="hide-sm">Código ERP</th>
              <th scope="col" className="num hide-sm">{periodName}</th>
              <th scope="col" className="num">Acumulado</th>
              <th scope="col" className="num hide-sm">% del total</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((n) => {
              const kids = children.get(n.id);
              const expanded = Boolean(matches) || open.has(n.id);
              const share = grand > 0 ? (n.total / grand) * 100 : 0;
              return (
                <tr key={n.id} className={`lvl-${n.depth}${kids ? " is-group" : ""}`}>
                  <th scope="row" className="tree-name" style={{ "--depth": n.depth } as React.CSSProperties}>
                    <span className="tree-cell">
                      {kids ? (
                        <button type="button" className="tree-toggle" aria-expanded={expanded} disabled={Boolean(matches)}
                          aria-label={`${expanded ? "Contraer" : "Expandir"} ${n.name}`} onClick={() => toggle(n.id)}>
                          {expanded ? "−" : "+"}
                        </button>
                      ) : <span className="tree-leaf" aria-hidden="true" />}
                      <span>
                        {n.name}
                        <span className="cell-sub">{n.path} · {n.role}{kids && !expanded ? ` · ${kids.length} ${kids.length === 1 ? "centro" : "centros"} dentro` : ""}</span>
                      </span>
                    </span>
                  </th>
                  <td className="hide-sm">{n.erp ?? <span className="muted">Sin código</span>}</td>
                  <td className="num hide-sm">{n.period === 0 ? <span className="muted">0,00</span> : money(n.period)}</td>
                  <td className="num">
                    {n.total === 0 ? <span className="muted">0,00</span> : money(n.total)}
                    {n.period !== 0 && n.period !== n.total && <span className="cell-sub tree-month">{periodName}: {money(n.period)}</span>}
                  </td>
                  <td className="num hide-sm">
                    {n.total > 0 && <span className="tree-share"><span className="tree-bar" style={{ width: `${Math.max(2, Math.min(100, share) * 0.4)}px` }} />{pct(share)}</span>}
                  </td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr><td colSpan={5} className="muted">Ningún centro coincide con la búsqueda.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
