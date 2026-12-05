"use client";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";

/**
 * Barra de filtros que se aplica sola: cada cambio de un campo actualiza la dirección
 * (?camaronera=…&piscina=…) y la página se vuelve a calcular en el servidor, sin botón «Filtrar».
 * Al cambiar la camaronera se borra la piscina, porque P01 se repite entre camaroneras.
 * Quien la usa debe darle key con los filtros actuales para que los campos se reinicien al navegar.
 */
export function FilterForm({ children, label, className = "filter-bar" }: { children: React.ReactNode; label?: string; className?: string }) {
  const router = useRouter();
  const path = usePathname();
  const [pending, start] = useTransition();

  const apply = (form: HTMLFormElement, changed?: string) => {
    const q = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (typeof v === "string" && v) q.set(k, v);
    if (changed === "camaronera") q.delete("piscina");
    const s = q.toString();
    start(() => router.replace(s ? `${path}?${s}` : path, { scroll: false }));
  };

  return (
    <form
      className={className}
      method="get"
      aria-label={label}
      aria-busy={pending || undefined}
      data-pending={pending || undefined}
      onChange={(e) => {
        const el = e.target as HTMLInputElement | HTMLSelectElement;
        // Las fechas se aplican al salir del campo: mientras se escribe el año, la fecha aún no es la final.
        if (el instanceof HTMLInputElement && el.type === "date") return;
        apply(e.currentTarget, el.name);
      }}
      onBlur={(e) => {
        const el: EventTarget = e.target;
        if (el instanceof HTMLInputElement && el.type === "date" && el.value && el.value !== el.defaultValue && el.checkValidity()) apply(e.currentTarget);
      }}
      onSubmit={(e) => { e.preventDefault(); apply(e.currentTarget); }}
    >
      {children}
      {pending && <span className="filter-status" role="status">Actualizando…</span>}
    </form>
  );
}

export type FarmOpt = { id: string; label: string };
export type PondOpt = { id: string; name: string; farmId: string | null };

/**
 * Selectores de camaronera y piscina enlazados: la lista de piscinas se filtra al instante
 * por la camaronera elegida y, con «Todas», se agrupa por camaronera (P01 se repite).
 */
export function FarmPondSelects({ farms, ponds, farmId = "", pondId = "" }: { farms: FarmOpt[]; ponds: PondOpt[]; farmId?: string; pondId?: string }) {
  const [farm, setFarm] = useState(farmId);
  const [pond, setPond] = useState(pondId);
  const byName = (a: PondOpt, b: PondOpt) => a.name.localeCompare(b.name, "es", { numeric: true });
  const list = (farm ? ponds.filter((p) => p.farmId === farm) : ponds).slice().sort(byName);
  const grouped = farms.length > 1 && !farm;
  const known = new Set(farms.map((f) => f.id));
  const groups = grouped
    ? [...farms.map((f) => ({ key: f.id, label: f.label, list: list.filter((p) => p.farmId === f.id) })),
       { key: "-", label: "Sin camaronera", list: list.filter((p) => !p.farmId || !known.has(p.farmId)) }].filter((g) => g.list.length > 0)
    : [];

  return (
    <>
      {farms.length > 1 && (
        <label>Camaronera
          <select name="camaronera" value={farm} onChange={(e) => { setFarm(e.target.value); setPond(""); }}>
            <option value="">Todas</option>
            {farms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>
      )}
      <label>Piscina
        <select name="piscina" value={list.some((p) => p.id === pond) ? pond : ""} onChange={(e) => setPond(e.target.value)}>
          <option value="">Todas</option>
          {grouped
            ? groups.map((g) => <optgroup key={g.key} label={g.label}>{g.list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>)
            : list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
    </>
  );
}
