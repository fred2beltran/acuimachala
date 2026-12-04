import type { Metadata } from "next";
import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { IconField } from "@/components/icons";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { daysBetween } from "@/lib/kpis";
import { createPond, startCycle, updatePond } from "../actions";

export const metadata: Metadata = { title: "Piscinas" };

const STATUS: Record<string, string> = { activa: "Activa", preparacion: "En preparación", seca: "Seca" };
/** "Activa" solo con un ciclo abierto: el estado guardado puede haber quedado viejo o puesto a mano. */
const pondState = (status: string, hasOpenCycle: boolean) => (hasOpenCycle ? "activa" : status === "activa" ? "preparacion" : status);
const FILTERS = [
  { id: "todas", label: "Todas" },
  { id: "cultivo", label: "En cultivo" },
  { id: "libres", label: "Sin ciclo" },
] as const;
type Filter = (typeof FILTERS)[number]["id"];

type Search = { error?: string; ok?: string; form?: string; ver?: string; nuevo?: string; piscina?: string; editar?: string };

export default async function PondsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { error, ok, form, ver, nuevo, piscina, editar } = await searchParams;
  const { supabase, membership } = await requireCompany();
  const isAdmin = membership.role === "admin";
  const { data } = await supabase.from("ponds").select("id, name, hectares, status, cycles(id, stocking_date, closed_at)").order("name");
  // Camaronera de cada piscina (migración 0009). Sin la migración, las consultas fallan y no se muestra.
  const [farmsRes, pondFarmRes] = await Promise.all([
    supabase.from("farms").select("id, code, name").eq("company_id", membership.company_id).order("code"),
    supabase.from("ponds").select("id, farm_id"),
  ]);
  const farms = farmsRes.error ? [] : (farmsRes.data ?? []) as { id: string; code: string; name: string }[];
  const farmById = new Map(farms.map((x) => [x.id, x]));
  const pondFarm = new Map(pondFarmRes.error ? [] : (pondFarmRes.data ?? []).map((x) => [x.id as string, farmById.get(x.farm_id as string)]));
  const manyFarms = farms.filter((x) => x.code !== "00").length > 1 || farms.some((x) => x.code === "00");

  const day = today();
  const rows = (data ?? [])
    .map((p) => {
      const cycles = [...(p.cycles ?? [])].sort((a, b) => b.stocking_date.localeCompare(a.stocking_date));
      const open = cycles.find((c) => c.closed_at == null) ?? null;
      const closed = cycles.filter((c) => c.closed_at != null);
      const days = open ? Math.max(0, daysBetween(open.stocking_date, day)) : null;
      const farm = pondFarm.get(p.id);
      return { id: p.id, name: p.name, hectares: Number(p.hectares), status: pondState(p.status, open != null), open, last: closed[0] ?? null, closedCount: closed.length, days, farm };
    })
    // Por camaronera y, dentro, en orden natural: P2 antes de P10.
    .sort((a, b) => (a.farm?.code ?? "").localeCompare(b.farm?.code ?? "", "es", { numeric: true }) || a.name.localeCompare(b.name, "es", { numeric: true }));

  const inCulture = rows.filter((r) => r.open);
  const free = rows.filter((r) => !r.open);
  const totalHa = rows.reduce((a, r) => a + r.hectares, 0);
  const cultureHa = inCulture.reduce((a, r) => a + r.hectares, 0);
  const filter: Filter = FILTERS.some((f) => f.id === ver) ? (ver as Filter) : "todas";
  const visible = filter === "cultivo" ? inCulture : filter === "libres" ? free : rows;
  const countOf = (f: Filter) => (f === "cultivo" ? inCulture.length : f === "libres" ? free.length : rows.length);

  const editing = editar ? rows.find((r) => r.id === editar) : undefined;
  const limit = membership.companies.pond_limit;
  const atLimit = rows.length >= limit;
  // El panel se abre por la dirección, y vuelve a abrirse si el formulario devolvió un error.
  const panel = isAdmin ? (form === "piscina" || nuevo === "piscina" ? "piscina" : form === "siembra" || nuevo === "siembra" ? "siembra" : null) : null;
  const qs = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    Object.entries(p).forEach(([k, v]) => v && u.set(k, v));
    const s = u.toString();
    return s ? `/piscinas?${s}` : "/piscinas";
  };
  const verParam = filter === "todas" ? undefined : filter;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Piscinas</h1>
          <p className="page-sub">
            {rows.length} {rows.length === 1 ? "piscina" : "piscinas"} · {fmt(totalHa, 1)} ha · {inCulture.length} en cultivo ({fmt(cultureHa, 1)} ha)
          </p>
        </div>
        {isAdmin && (
          <div className="page-actions">
            {free.length > 0 && <Link href={qs({ ver: verParam, nuevo: "siembra" })} scroll={false} className="btn btn-ghost btn-sm">Nueva siembra</Link>}
            <Link href={qs({ ver: verParam, nuevo: "piscina" })} scroll={false} className="btn btn-sm">Nueva piscina</Link>
          </div>
        )}
      </header>
      {!form && <Flash ok={ok} error={error} />}

      {rows.length === 0 ? (
        <section className="panel empty">
          <h2>Todavía no hay piscinas</h2>
          <p className="muted">
            {isAdmin
              ? <>Crea la primera con su nombre y área en hectáreas. Después registra su siembra para empezar a llevar el ciclo.</>
              : "Pide al administrador que cree las piscinas de la finca."}
          </p>
          {isAdmin && <Link href={qs({ nuevo: "piscina" })} scroll={false} className="btn">Crear la primera piscina</Link>}
        </section>
      ) : (
        <section className="panel" aria-labelledby="lista">
          <header className="panel-head">
            <h2 id="lista">Todas las piscinas</h2>
            <nav className="chips" aria-label="Filtrar piscinas">
              {FILTERS.map((f) => (
                <Link key={f.id} href={qs({ ver: f.id === "todas" ? undefined : f.id })} aria-current={filter === f.id ? "true" : undefined} scroll={false} replace>
                  {f.label}<span className="chip-n">{countOf(f.id)}</span>
                </Link>
              ))}
            </nav>
          </header>
          <div className="table-wrap">
            <table className="ponds">
              <thead>
                <tr>
                  <th scope="col">Piscina</th>
                  <th scope="col">Ciclo</th>
                  <th scope="col" className="num">Días</th>
                  <th scope="col" className="hide-sm">Sembrada</th>
                  <th scope="col" className="hide-sm">Estanque</th>
                  <th scope="col" className="num hide-sm">Ciclos cerrados</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const target = r.open ?? r.last;
                  return (
                    <tr key={r.id}>
                      <th scope="row">
                        {target
                          ? <Link href={`/ciclos/${target.id}`} className="row-link">{r.name}</Link>
                          : <span className="row-name">{r.name}</span>}
                        <span className="cell-sub">{manyFarms && r.farm ? `Cam. ${r.farm.code} · ` : ""}{fmt(r.hectares, 2)} ha</span>
                      </th>
                      <td>
                        {r.open
                          ? <span className="status verde">En cultivo</span>
                          : <span className="status neutral">Sin ciclo</span>}
                      </td>
                      <td className="num">{r.days ?? "—"}</td>
                      <td className="hide-sm">{r.open ? fmtDate(r.open.stocking_date) : r.last ? <span className="muted">Último cierre {fmtDate(r.last.closed_at)}</span> : <span className="muted">—</span>}</td>
                      <td className="hide-sm">{STATUS[r.status] ?? r.status}</td>
                      <td className="num hide-sm">{r.closedCount}</td>
                      <td className="row-actions">
                        {r.open ? (
                          <Link href={`/registrar?accion=alimento&ciclo=${r.open.id}`} prefetch={false} className="btn btn-ghost btn-sm" aria-label={`Registrar en ${r.name}`}>
                            <IconField size={16} /><span className="hide-sm">Registrar</span>
                          </Link>
                        ) : isAdmin ? (
                          <Link href={qs({ ver: verParam, nuevo: "siembra", piscina: r.id })} scroll={false} className="btn btn-ghost btn-sm" aria-label={`Sembrar ${r.name}`}>Sembrar</Link>
                        ) : null}
                        {isAdmin && <Link href={qs({ ver: verParam, editar: r.id })} scroll={false} className="btn btn-ghost btn-sm" aria-label={`Editar ${r.name}`}>Editar</Link>}
                      </td>
                    </tr>
                  );
                })}
                {visible.length === 0 && <tr><td colSpan={7} className="muted">Ninguna piscina en este grupo.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="panel-foot">
            Toca una piscina para abrir su ciclo.
          </p>
        </section>
      )}

      {panel === "piscina" && (
        <Drawer title="Nueva piscina" closeHref={qs({ ver: verParam })}>
          {form === "piscina" && <Flash ok={ok} error={error} />}
          {atLimit && <p className="alert">Esta camaronera llegó al máximo de {limit} piscinas configurado. Pide al administrador del sistema que lo amplíe.</p>}
          <form action={createPond} className="form-stack">
            {farms.length > 1 && (
              <label>Camaronera
                <select name="farm_id" defaultValue={farms.find((x) => x.code !== "00")?.id}>
                  {farms.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}
                </select>
              </label>
            )}
            <label>Nombre<input name="name" required placeholder="P01" autoComplete="off" /></label>
            <p className="muted small-note">El número al final del nombre es el de la piscina en el ERP: P01 en la camaronera 12 queda como 1.12.001. Para crear de una vez todas las piscinas del ERP, sube su Excel en Costos › Estructura del ERP.</p>
            <label>Hectáreas<input name="hectares" type="number" inputMode="decimal" step="0.01" min="0.01" required /></label>
            <label>Estado del estanque
              <select name="status" defaultValue="preparacion">
                <option value="preparacion">En preparación</option>
                <option value="seca">Seca</option>
              </select>
            </label>
            <p className="muted small-note">Queda Activa al registrar su siembra.</p>
            <SubmitButton>Agregar piscina</SubmitButton>
          </form>
        </Drawer>
      )}

      {isAdmin && editing && (
        <Drawer title={`Editar ${editing.name}`} closeHref={qs({ ver: verParam })}>
          {form === "editar" && <Flash ok={ok} error={error} />}
          <form action={updatePond} className="form-stack">
            <input type="hidden" name="id" value={editing.id} />
            {farms.length > 1 && (
              <label>Camaronera
                <select name="farm_id" defaultValue={editing.farm?.id}>
                  {farms.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}
                </select>
              </label>
            )}
            <label>Nombre<input name="name" required defaultValue={editing.name} autoComplete="off" /></label>
            <label>Hectáreas<input name="hectares" type="number" inputMode="decimal" step="0.01" min="0.01" required defaultValue={String(editing.hectares)} /></label>
            {editing.open ? (
              <p className="muted small-note">Estado del estanque: Activa (tiene un ciclo abierto). Cambia al cerrar el ciclo.</p>
            ) : (
              <label>Estado del estanque
                <select name="status" defaultValue={editing.status}>
                  <option value="preparacion">En preparación</option>
                  <option value="seca">Seca</option>
                </select>
              </label>
            )}
            <p className="muted small-note">El número al final del nombre es el código de la piscina en el ERP (P07 → 007). Al cambiar de camaronera se mueven sus corridas y costos.</p>
            <SubmitButton>Guardar</SubmitButton>
          </form>
        </Drawer>
      )}

      {panel === "siembra" && (
        <Drawer title="Nueva siembra" closeHref={qs({ ver: verParam })}>
          {form === "siembra" && <Flash ok={ok} error={error} />}
          {free.length === 0 ? (
            <p className="muted">Todas las piscinas tienen un ciclo abierto. Cierra un ciclo o crea una piscina nueva para sembrar.</p>
          ) : (
            <form action={startCycle} className="form-stack">
              <label>Piscina
                <select name="pond_id" required defaultValue={free.some((r) => r.id === piscina) ? piscina : free[0].id}>
                  {free.map((r) => <option key={r.id} value={r.id}>{manyFarms && r.farm ? `Cam. ${r.farm.code} · ` : ""}{r.name} · {fmt(r.hectares, 2)} ha</option>)}
                </select>
              </label>
              <label>Fecha de siembra<input name="stocking_date" type="date" defaultValue={day} required /></label>
              <div className="form-row">
                <label>Larvas sembradas<input name="larvae_stocked" type="number" inputMode="numeric" min="1" required /></label>
                <label>Peso de siembra (g)<input name="stocking_weight_g" type="number" inputMode="decimal" step="0.001" min="0" defaultValue="0" /></label>
              </div>
              <div className="form-row">
                <label>Costo de larva (USD)<input name="larvae_cost" type="number" inputMode="decimal" step="0.01" min="0" /></label>
                <label>Laboratorio<input name="hatchery" /></label>
              </div>
              <SubmitButton pending="Sembrando…">Registrar siembra</SubmitButton>
            </form>
          )}
        </Drawer>
      )}
    </>
  );
}
