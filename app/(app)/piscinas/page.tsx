import type { Metadata } from "next";
import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { Ruta } from "@/components/Ruta";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { IconField } from "@/components/icons";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { daysBetween } from "@/lib/kpis";
import { createPond, updatePond } from "../actions";

export const metadata: Metadata = { title: "Piscinas" };

const STATUS: Record<string, string> = { activa: "Activa", preparacion: "En preparación", seca: "Seca" };
/** "Activa" solo con un ciclo abierto: el estado guardado puede haber quedado viejo o puesto a mano. */
const pondState = (status: string, sown: boolean, started: boolean) => (sown ? "activa" : started ? "preparacion" : status === "activa" ? "preparacion" : status);
const FILTERS = [
  { id: "todas", label: "Todas" },
  { id: "cultivo", label: "En cultivo" },
  { id: "libres", label: "Para sembrar" },
] as const;
type Filter = (typeof FILTERS)[number]["id"];

type Search = { error?: string; ok?: string; form?: string; ver?: string; cam?: string; nuevo?: string; piscina?: string; editar?: string };
type Cy = { id: string; start_date: string; stocking_date: string | null; closed_at: string | null; origin_stocking_date?: string | null };
type Farm = { id: string; code: string; name: string };
/** Nombre de la camaronera para mostrar: su nombre; el código solo si no tiene nombre. */
const farmName = (f: Farm | undefined) => (f ? f.name?.trim() || `Camaronera ${f.code}` : "Sin camaronera");

export default async function PondsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { error, ok, form, ver, cam, nuevo, piscina, editar } = await searchParams;
  const { supabase, membership } = await requireCompany();
  const isAdmin = membership.role === "admin";
  // Las tres lecturas van juntas (antes la de piscinas iba sola primero: un viaje más a Supabase).
  // Camaronera de cada piscina (migración 0009). Sin la migración, esas consultas fallan y no se muestra.
  const [{ data }, farmsRes, pondFarmRes] = await Promise.all([
    supabase.from("ponds").select("id, name, number, kind, hectares, status, cycles(*)").order("name"),
    supabase.from("farms").select("id, code, name").eq("company_id", membership.company_id).order("code"),
    supabase.from("ponds").select("id, farm_id"),
  ]);
  const farms = farmsRes.error ? [] : (farmsRes.data ?? []) as Farm[];
  const farmById = new Map(farms.map((x) => [x.id, x]));
  const hasFarm = farms.some((x) => x.code !== "00");
  const pondFarm = new Map(pondFarmRes.error ? [] : (pondFarmRes.data ?? []).map((x) => [x.id as string, farmById.get(x.farm_id as string)]));

  const day = today();
  const rows = (data ?? [])
    .map((p) => {
      const cycles = [...((p.cycles ?? []) as Cy[])].sort((a, b) => b.start_date.localeCompare(a.start_date));
      const started = cycles.find((c) => c.closed_at == null) ?? null;
      // En cultivo = corrida abierta y sembrada; una corrida iniciada sin sembrar está en preparación.
      const open = started?.stocking_date ? started : null;
      const prep = started && !started.stocking_date ? started : null;
      const closed = cycles.filter((c) => c.closed_at != null);
      // Juveniles de pre-cría: los días cuentan desde la siembra en el pre-criadero (migración 0034).
      const days = open?.stocking_date ? Math.max(0, daysBetween(open.origin_stocking_date ?? open.stocking_date, day)) : null;
      const farm = pondFarm.get(p.id);
      return { id: p.id, name: p.name, number: (p as { number?: number | null }).number ?? null, pre: (p as { kind?: string }).kind === "precriadero", cycleCount: cycles.length, hectares: Number(p.hectares), status: pondState(p.status, open != null, prep != null), open, prep, last: closed[0] ?? null, closedCount: closed.length, days, farm };
    })
    // Por camaronera y, dentro, en orden natural: P2 antes de P10.
    .sort((a, b) => (a.farm?.code ?? "").localeCompare(b.farm?.code ?? "", "es", { numeric: true }) || a.name.localeCompare(b.name, "es", { numeric: true }));

  const inCulture = rows.filter((r) => r.open);
  const free = rows.filter((r) => !r.open);
  const totalHa = rows.reduce((a, r) => a + r.hectares, 0);
  const cultureHa = inCulture.reduce((a, r) => a + r.hectares, 0);

  // P01 existe en varias camaroneras: la lista se agrupa por camaronera y se puede ver una sola.
  const farmKey = (r: { farm?: Farm }) => r.farm?.id ?? "-";
  const farmTabs = [...new Map(rows.map((r) => [farmKey(r), r.farm])).entries()].map(([id, f]) => ({ id, label: farmName(f), n: rows.filter((r) => farmKey(r) === id).length }));
  const manyFarms = farmTabs.length > 1;
  const camId = manyFarms && farmTabs.some((t) => t.id === cam) ? cam : undefined;
  const inFarm = camId ? rows.filter((r) => farmKey(r) === camId) : rows;

  const filter: Filter = FILTERS.some((f) => f.id === ver) ? (ver as Filter) : "todas";
  const pick = (f: Filter) => (f === "cultivo" ? inFarm.filter((r) => r.open) : f === "libres" ? inFarm.filter((r) => !r.open) : inFarm);
  const visible = pick(filter);
  const countOf = (f: Filter) => pick(f).length;
  const groups = farmTabs
    .map((t) => {
      const all = inFarm.filter((r) => farmKey(r) === t.id);
      const open = all.filter((r) => r.open);
      return {
        ...t,
        rows: visible.filter((r) => farmKey(r) === t.id),
        summary: `${all.length} ${all.length === 1 ? "piscina" : "piscinas"} · ${fmt(all.reduce((a, r) => a + r.hectares, 0), 1)} ha · ${open.length} en cultivo`,
      };
    })
    .filter((g) => g.rows.length > 0);

  const editing = editar ? rows.find((r) => r.id === editar) : undefined;
  const limit = membership.companies.pond_limit;
  const atLimit = rows.length >= limit;
  // El panel se abre por la dirección, y vuelve a abrirse si el formulario devolvió un error.
  const panel = isAdmin ? (form === "piscina" || nuevo === "piscina" ? "piscina" : null) : null;
  const qs = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    Object.entries(p).forEach(([k, v]) => v && u.set(k, v));
    const s = u.toString();
    return s ? `/piscinas?${s}` : "/piscinas";
  };
  const verParam = filter === "todas" ? undefined : filter;
  const keep = { ver: verParam, cam: camId };

  return (
    <>
      <header className="page-head">
        <div>
          <Ruta label="Estructura" niveles={[{ valor: membership.companies.name, href: camId ? "/piscinas" : undefined }, { valor: camId ? farmTabs.find((t) => t.id === camId)?.label : undefined }]} />
          <h1>Piscinas</h1>
          <p className="page-sub">
            {rows.length} {rows.length === 1 ? "piscina" : "piscinas"} · {fmt(totalHa, 1)} ha · {inCulture.length} en cultivo ({fmt(cultureHa, 1)} ha)
          </p>
        </div>
        {isAdmin && (
          <div className="page-actions">
            {free.length > 0 && <Link href="/piscinas/siembra" className="btn btn-ghost btn-sm">Nueva siembra</Link>}
            <Link href={qs({ ...keep, nuevo: "piscina" })} scroll={false} className="btn btn-sm">Nueva piscina</Link>
          </div>
        )}
      </header>
      {!form && <Flash ok={ok} error={error} />}

      {rows.length === 0 ? (
        <section className="panel empty">
          <h2>Todavía no hay piscinas</h2>
          <p className="muted">
            {!isAdmin
              ? "Pide al administrador que cree las piscinas de la finca."
              : hasFarm
                ? <>Crea la primera con su nombre y área en hectáreas. Después inicia su corrida en Corridas.</>
                : <>Primero crea la camaronera: sus piscinas toman su número (1.80.001, 1.80.002…).</>}
          </p>
          {isAdmin && (hasFarm
            ? <Link href={qs({ nuevo: "piscina" })} scroll={false} className="btn">Crear la primera piscina</Link>
            : <Link href="/camaroneras" className="btn">Crear la camaronera</Link>)}
        </section>
      ) : (
        <section className="panel" aria-labelledby="lista">
          <header className="panel-head">
            <h2 id="lista">{camId ? farmTabs.find((t) => t.id === camId)?.label : "Todas las piscinas"}</h2>
            <nav className="chips" aria-label="Filtrar piscinas">
              {FILTERS.map((f) => (
                <Link key={f.id} href={qs({ ver: f.id === "todas" ? undefined : f.id, cam: camId })} aria-current={filter === f.id ? "true" : undefined} scroll={false} replace>
                  {f.label}<span className="chip-n">{countOf(f.id)}</span>
                </Link>
              ))}
            </nav>
          </header>
          {manyFarms && (
            <nav className="chips chips-farms" aria-label="Camaronera">
              <Link href={qs({ ver: verParam })} aria-current={!camId ? "true" : undefined} scroll={false} replace>
                Todas las camaroneras<span className="chip-n">{rows.length}</span>
              </Link>
              {farmTabs.map((t) => (
                <Link key={t.id} href={qs({ ver: verParam, cam: t.id })} aria-current={camId === t.id ? "true" : undefined} scroll={false} replace>
                  {t.label}<span className="chip-n">{t.n}</span>
                </Link>
              ))}
            </nav>
          )}
          <div className="table-wrap">
            <table className="ponds">
              <thead>
                <tr>
                  <th scope="col">Piscina</th>
                  <th scope="col">Paso</th>
                  <th scope="col" className="num">Días</th>
                  <th scope="col" className="hide-sm">Sembrada</th>
                  <th scope="col" className="hide-sm">Estanque</th>
                  <th scope="col" className="num hide-sm">Ciclos cerrados</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              {groups.map((g) => (
              <tbody key={g.id}>
                {manyFarms && !camId && (
                  <tr className="group-row">
                    <th scope="rowgroup" colSpan={7}>{g.label}<span className="group-sum">{g.summary}</span></th>
                  </tr>
                )}
                {g.rows.map((r) => {
                  const target = r.open ?? r.prep ?? r.last;
                  return (
                    <tr key={r.id}>
                      <th scope="row">
                        {target
                          ? <Link href={`/ciclos/${target.id}`} className="row-link">{r.name}</Link>
                          : <span className="row-name">{r.name}</span>}
                        <span className="cell-sub">{r.pre ? "Pre-criadero · " : ""}{fmt(r.hectares, 2)} ha</span>
                      </th>
                      <td>
                        {r.open
                          ? <span className="status verde">En cultivo</span>
                          : r.prep
                            ? <span className="status neutral">Preparación</span>
                            : <span className="status neutral">Sin corrida</span>}
                      </td>
                      <td className="num">{r.days ?? "—"}</td>
                      <td className="hide-sm">{r.open?.stocking_date ? fmtDate(r.open.stocking_date) : r.prep ? <span className="muted">Inicio {fmtDate(r.prep.start_date)}</span> : r.last ? <span className="muted">Último cierre {fmtDate(r.last.closed_at)}</span> : <span className="muted">—</span>}</td>
                      <td className="hide-sm">{STATUS[r.status] ?? r.status}</td>
                      <td className="num hide-sm">{r.closedCount}</td>
                      <td className="row-actions">
                        {isAdmin && r.pre && r.open && (
                          <Link href={`/transferencias?origen=${r.open.id}`} className="btn btn-ghost btn-sm" aria-label={`Transferir ${r.name}`}>Transferir</Link>
                        )}
                        {r.open ? (
                          <Link href={`/registrar?accion=agua&ciclo=${r.open.id}`} prefetch={false} className="btn btn-ghost btn-sm" aria-label={`Registrar en ${r.name}`}>
                            <IconField size={16} /><span className="hide-sm">Registrar</span>
                          </Link>
                        ) : isAdmin && r.prep ? (
                          <Link href={`/piscinas/siembra?piscina=${r.id}`} className="btn btn-ghost btn-sm" aria-label={`Sembrar ${r.name}`}>Sembrar</Link>
                        ) : isAdmin ? (
                          <Link href={`/corridas?nueva=1&piscina=${r.id}`} className="btn btn-ghost btn-sm" aria-label={`Iniciar corrida en ${r.name}`}>Iniciar corrida</Link>
                        ) : null}
                        {isAdmin && <Link href={qs({ ...keep, editar: r.id })} scroll={false} className="btn btn-ghost btn-sm" aria-label={`Editar ${r.name}`}>Editar</Link>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              ))}
              {visible.length === 0 && <tbody><tr><td colSpan={7} className="muted">Ninguna piscina en este grupo.</td></tr></tbody>}
            </table>
          </div>
          <p className="panel-foot">
            Toca una piscina para abrir su ficha.<span className="explica"> Cada piscina sigue los mismos pasos: iniciar la corrida (preparar), sembrar, engorde (registro diario) y cosechar y cerrar.</span>
          </p>
        </section>
      )}

      {panel === "piscina" && (
        <Drawer title="Nueva piscina" closeHref={qs(keep)}>
          {form === "piscina" && <Flash ok={ok} error={error} />}
          {atLimit && <p className="alert">Esta camaronera llegó al máximo de {limit} piscinas configurado. Pide al administrador del sistema que lo amplíe.</p>}
          <form action={createPond} className="form-stack">
            {farms.length > 1 && (
              <label>Camaronera
                <select name="farm_id" defaultValue={farms.some((x) => x.id === cam) ? cam : farms.find((x) => x.code !== "00")?.id}>
                  {farms.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}
                </select>
              </label>
            )}
            <label>Tipo
              <select name="kind" defaultValue="piscina">
                <option value="piscina">Piscina de engorde</option>
                <option value="precriadero">Pre-criadero</option>
              </select>
            </label>
            <label>Nombre<input name="name" required placeholder="P01" autoComplete="off" /></label>
            <label>Número<input name="number" type="number" inputMode="numeric" min="1" max="599" step="1" placeholder="Sale del nombre" /></label>
            <p className="muted small-note">Piscinas del 1 al 499 (la 2 de la camaronera 80 es 1.80.002). Pre-criaderos del 1 al 99: el 01 es 1.80.501. Si lo dejas vacío, se toma del nombre.</p>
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
        <Drawer title={`Editar ${editing.name}`} closeHref={qs(keep)}>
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
            {editing.cycleCount === 0 ? (
              <label>Tipo
                <select name="kind" defaultValue={editing.pre ? "precriadero" : "piscina"}>
                  <option value="piscina">Piscina de engorde</option>
                  <option value="precriadero">Pre-criadero</option>
                </select>
              </label>
            ) : <p className="muted small-note">Tipo: {editing.pre ? "Pre-criadero" : "Piscina de engorde"} (ya tiene corridas, no se cambia).</p>}
            <label>Número<input name="number" type="number" inputMode="numeric" min="1" max="599" step="1" defaultValue={editing.number ?? ""} /></label>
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
            <p className="muted small-note">El número va con 3 dígitos en el centro de costo (7 → 007). Si la piscina ya tiene costos, su número y su camaronera no se pueden cambiar.</p>
            <SubmitButton>Guardar</SubmitButton>
          </form>
        </Drawer>
      )}

    </>
  );
}
