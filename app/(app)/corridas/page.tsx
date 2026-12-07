import type { Metadata } from "next";
import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { Ruta } from "@/components/Ruta";
import { IconField } from "@/components/icons";
import { requireCompany, today } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import { fmtDate } from "@/lib/format";
import { daysBetween } from "@/lib/kpis";
import { camaroneraLabel, corridaLabel, etapaActual } from "@/lib/estructura";
import { CorridaForm, type FarmOpt, type PondOpt } from "./CorridaForm";

export const metadata: Metadata = { title: "Corridas" };

type Search = { ok?: string; error?: string; ver?: string; cam?: string; nueva?: string; piscina?: string };
type Farm = { id: string; code: string; name: string };
type Cy = { id: string; pond_id: string; start_date: string; stocking_date: string | null; closed_at: string | null };
type Pond = { id: string; name: string; number: number | null; hectares: number | string; farm_id: string | null };

const VER = [{ id: "abiertas", label: "Abiertas" }, { id: "cerradas", label: "Cerradas" }] as const;
/** Color de la etapa: preparación neutra, engorde verde, cosecha amarilla. */
const TONO: Record<string, string> = { "10": "neutral", "30": "verde", "40": "amarillo", "50": "neutral" };

/**
 * Corridas: el paso que va entre la piscina y la siembra. Lista las corridas por camaronera, con su etapa,
 * y abre «Nueva corrida» (camaronera → piscinas libres → fecha de inicio) para una o varias piscinas.
 */
export default async function CorridasPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { ok, error, ver, cam, nueva, piscina } = await searchParams;
  const { supabase, membership } = await requireCompany();
  const cid = membership.company_id;
  const isAdmin = membership.role === "admin";

  const [farmsRes, pondsRes, cyclesRes] = await Promise.all([
    supabase.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    supabase.from("ponds").select("id, name, number, hectares, farm_id").eq("company_id", cid),
    supabase.from("cycles").select("id, pond_id, start_date, stocking_date, closed_at").eq("company_id", cid).order("start_date", { ascending: false }),
  ]);
  const farms = (farmsRes.data ?? []) as Farm[];
  const farmById = new Map(farms.map((f) => [f.id, f]));
  const ponds = ((pondsRes.data ?? []) as Pond[]).sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));
  const pondById = new Map(ponds.map((p) => [p.id, p]));
  const cycles = (cyclesRes.data ?? []) as Cy[];

  // Cosechas de las corridas abiertas, para saber si ya están en Cosecha.
  const openIds = cycles.filter((c) => !c.closed_at).map((c) => c.id);
  const harvested = new Set<string>();
  if (openIds.length) {
    const { data } = await supabase.from("harvests").select("cycle_id").in("cycle_id", openIds);
    (data ?? []).forEach((h) => harvested.add(h.cycle_id as string));
  }

  const day = today();
  const rows = cycles
    .map((c) => {
      const pond = pondById.get(c.pond_id);
      const farm = pond?.farm_id ? farmById.get(pond.farm_id) : undefined;
      const etapa = etapaActual({ sown: !!c.stocking_date, harvested: harvested.has(c.id), closed: !!c.closed_at });
      return { ...c, pond, farm, etapa, days: Math.max(0, daysBetween(c.start_date, c.closed_at?.slice(0, 10) ?? day)) };
    })
    .filter((r) => r.pond);

  const filter = ver === "cerradas" ? "cerradas" : "abiertas";
  const byState = (f: string) => rows.filter((r) => (f === "cerradas" ? r.closed_at : !r.closed_at));
  // Cerradas: las del último año, para que la lista no crezca sin fin (el resto está en Historial).
  const yearAgo = `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
  const shown = byState(filter).filter((r) => filter === "abiertas" || (r.closed_at ?? "") >= yearAgo);

  const farmTabs = farms.filter((f) => rows.some((r) => r.farm?.id === f.id));
  const manyFarms = farmTabs.length > 1;
  const camId = manyFarms && farmTabs.some((f) => f.id === cam) ? cam : undefined;
  const visible = camId ? shown.filter((r) => r.farm?.id === camId) : shown;
  const groups = farms
    .map((f) => ({ f, rows: visible.filter((r) => r.farm?.id === f.id).sort((a, b) => a.pond!.name.localeCompare(b.pond!.name, "es", { numeric: true })) }))
    .filter((g) => g.rows.length);

  const open = byState("abiertas");
  const prep = open.filter((r) => !r.stocking_date).length;

  const qs = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    Object.entries(p).forEach(([k, v]) => v && u.set(k, v));
    const s = u.toString();
    return s ? `/corridas?${s}` : "/corridas";
  };
  const keep = { ver: filter === "cerradas" ? "cerradas" : undefined, cam: camId };

  // Formulario: piscinas con número (lo pide el centro de costo), con lo que ya tienen para avisar antes de grabar.
  const farmOpts: FarmOpt[] = farms.filter((f) => ponds.some((p) => p.farm_id === f.id)).map((f) => ({ id: f.id, code: f.code, label: camaroneraLabel(f) ?? f.code }));
  const pondOpts: PondOpt[] = ponds.filter((p) => p.farm_id).map((p) => {
    const mine = cycles.filter((c) => c.pond_id === p.id);
    return { id: p.id, name: p.name, number: p.number, hectares: Number(p.hectares), farm_id: p.farm_id!, open: mine.some((c) => !c.closed_at), months: mine.map((c) => c.start_date.slice(0, 7)) };
  });
  const showForm = isAdmin && !!nueva;
  const freeCount = pondOpts.filter((p) => !p.open).length;

  return (
    <>
      <header className="page-head">
        <div>
          <Ruta label="Estructura" niveles={[{ valor: membership.companies.name, href: camId ? "/corridas" : undefined }, { valor: camId ? camaroneraLabel(farmById.get(camId)) : undefined }]} />
          <h1>Corridas
            <button type="button" className="todo-btn" popoverTarget="corridas-info" aria-label="Qué es una corrida" title="Qué es una corrida">+</button>
          </h1>
          <span id="corridas-info" popover="auto" className="todo-pop" role="dialog" aria-label="Qué es una corrida">
            <span className="ind-pop-head"><b>Qué es una corrida</b>
              <button type="button" className="ind-close" popoverTarget="corridas-info" popoverTargetAction="hide" aria-label="Cerrar">×</button>
            </span>
            <span className="ind-sec"><b>Empieza con la preparación</b>Se inicia antes de sembrar, con la fecha en que empieza a prepararse la piscina. Esa fecha no se cambia después.</span>
            <span className="ind-sec"><b>Pasos</b>Preparación → Siembra → Engorde → Cosecha → Cierre. Cada paso guarda sus costos por separado, solo.</span>
            <span className="ind-sec"><b>Si te equivocas</b>Una corrida sin registros ni costos se anula desde su ficha.</span>
          </span>
          <p className="page-sub">{open.length} {open.length === 1 ? "abierta" : "abiertas"} · {prep} en preparación · {open.length - prep} sembradas</p>
        </div>
        {isAdmin && freeCount > 0 && (
          <div className="page-actions">
            <Link href={qs({ ...keep, nueva: "1" })} scroll={false} className="btn btn-sm">Nueva corrida</Link>
          </div>
        )}
      </header>
      {!showForm && <Flash ok={ok} error={error} />}

      {rows.length === 0 ? (
        <section className="panel empty">
          <h2>Todavía no hay corridas</h2>
          <p className="muted">{isAdmin ? "Inicia la primera cuando empieces a preparar una piscina." : "La administración inicia las corridas."}</p>
          {isAdmin && freeCount > 0 && <Link href={qs({ nueva: "1" })} scroll={false} className="btn">Nueva corrida</Link>}
        </section>
      ) : (
        <section className="panel" aria-labelledby="lista">
          <header className="panel-head">
            <h2 id="lista">{camId ? camaroneraLabel(farmById.get(camId)) : "Todas las camaroneras"}</h2>
            <nav className="chips" aria-label="Ver corridas">
              {VER.map((v) => (
                <Link key={v.id} href={qs({ ver: v.id === "abiertas" ? undefined : v.id, cam: camId })} aria-current={filter === v.id ? "true" : undefined} scroll={false} replace>{v.label}</Link>
              ))}
            </nav>
          </header>
          {manyFarms && (
            <nav className="chips chips-farms" aria-label="Camaronera">
              <Link href={qs({ ver: keep.ver })} aria-current={!camId ? "true" : undefined} scroll={false} replace>Todas</Link>
              {farmTabs.map((f) => (
                <Link key={f.id} href={qs({ ver: keep.ver, cam: f.id })} aria-current={camId === f.id ? "true" : undefined} scroll={false} replace>{camaroneraLabel(f)}</Link>
              ))}
            </nav>
          )}
          <div className="table-wrap">
            <table className="ponds">
              <thead>
                <tr>
                  <th scope="col">Piscina</th>
                  <th scope="col">Corrida</th>
                  <th scope="col">Etapa</th>
                  <th scope="col" className="num">Días</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.f.id}>
                  {manyFarms && !camId && <tr className="group-row"><th scope="rowgroup" colSpan={5}>{camaroneraLabel(g.f)}</th></tr>}
                  {g.rows.map((r) => (
                    <tr key={r.id}>
                      <th scope="row"><span className="row-name">{r.pond!.name}</span></th>
                      <td>
                        <Link href={`/ciclos/${r.id}`} className="row-link">{corridaLabel(r.start_date)}</Link>
                        {r.closed_at && <span className="cell-sub">Cierre {fmtDate(r.closed_at)}</span>}
                      </td>
                      <td><span className={`status ${TONO[r.etapa.code] ?? "neutral"}`}>{r.etapa.label}</span></td>
                      <td className="num">{r.days}</td>
                      <td className="row-actions">
                        {!r.closed_at && !r.stocking_date && isAdmin && (
                          <Link href={`/piscinas/siembra?piscina=${r.pond_id}`} className="btn btn-ghost btn-sm" aria-label={`Sembrar ${r.pond!.name}`}>Sembrar</Link>
                        )}
                        {!r.closed_at && r.stocking_date && (
                          <Link href={`/registrar?accion=agua&ciclo=${r.id}`} prefetch={false} className="btn btn-ghost btn-sm" aria-label={`Registrar en ${r.pond!.name}`}>
                            <IconField size={16} /><span className="hide-sm">Registrar</span>
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
              {visible.length === 0 && <tbody><tr><td colSpan={5} className="muted">{filter === "abiertas" ? "No hay corridas abiertas." : "No hay corridas cerradas en el último año."}</td></tr></tbody>}
            </table>
          </div>
        </section>
      )}

      {showForm && (
        <Drawer title="Nueva corrida" closeHref={qs(keep)}>
          <Flash ok={ok} error={error} />
          {farmOpts.length === 0
            ? <p className="muted">Primero crea las piscinas en Piscinas.</p>
            : <CorridaForm key={piscina ?? "-"} farms={farmOpts} ponds={pondOpts} today={dayIn()} preselect={pondOpts.some((p) => p.id === piscina && !p.open) ? piscina : undefined} />}
        </Drawer>
      )}
    </>
  );
}
