"use client";
import { useState } from "react";

export type PickNode = { id: string; parent_id: string | null; label: string; level: string };

/**
 * Elige un centro bajando por el árbol: camaronera › piscina › corrida › etapa.
 * Cada lista muestra los hijos del centro elegido; el costo va al último, que no tiene hijos.
 */
export function CenterPicker({ nodes, name }: { nodes: PickNode[]; name: string }) {
  const children = new Map<string | null, PickNode[]>();
  for (const n of nodes) children.set(n.parent_id, [...(children.get(n.parent_id) ?? []), n]);
  const root = nodes.find((n) => n.parent_id == null);
  const [chain, setChain] = useState<string[]>([]);

  const levels: { parent: string; options: PickNode[]; value: string }[] = [];
  let parent = root?.id ?? null;
  for (let i = 0; parent; i++) {
    const options = children.get(parent) ?? [];
    if (options.length === 0) break;
    const value = chain[i] ?? "";
    levels.push({ parent, options, value });
    if (!value) break;
    parent = value;
  }
  const last = chain[levels.length - 1];
  const done = Boolean(last) && !(children.get(last)?.length);

  return (
    <>
      {levels.map((l, i) => (
        <label key={l.parent}>
          {l.options[0]?.level ?? "Centro"}
          <select
            required
            value={l.value}
            onChange={(e) => setChain([...chain.slice(0, i), e.target.value])}
          >
            <option value="" disabled>Elige…</option>
            {l.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
      ))}
      <input type="hidden" name={name} value={done ? last : ""} />
    </>
  );
}
