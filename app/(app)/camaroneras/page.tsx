import type { Metadata } from "next";
import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { Ruta } from "@/components/Ruta";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany } from "@/lib/data";
import { camaroneraLabel } from "@/lib/estructura";
import { createFarm, updateFarm } from "../costos/actions";
import { CamaroneraFields } from "./CamaroneraFields";

export const metadata: Metadata = { title: "Camaroneras" };

type Search = { ok?: string; error?: string; nueva?: string; editar?: string };
type Farm = { id: string; code: string; name: string };
type Pond = { id: string; farm_id: string | null; hectares: number | string; cycles: { closed_at: string | null; stocking_date: string | null }[] | null };

/**
 * Camaroneras: el primer nivel bajo la empresa (1.NN). Lista con sus piscinas y, desde cada una, «Agregar piscina».
 * Crear es corto: número de 2 dígitos y nombre, con la vista previa del código.
 */
export default async function CamaronerasPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { ok, error, nueva, editar } = await searchParams;
  const { supabase, membership } = await requireCompany();
  const cid = membership.company_id;
  if (membership.role !== "admin") {
    return <div className="panel empty"><h1>Camaroneras</h1><p>Solo la administración crea y edita camaroneras.</p></div>;
  }

  const [farmsRes, pondsRes] = await Promise.all([
    supabase.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    supabase.from("ponds").select("id, farm_id, hectares, cycles(closed_at, stocking_date)").eq("company_id", cid),
  ]);
  const ponds = (pondsRes.data ?? []) as Pond[];
  const all = (farmsRes.data ?? []) as Farm[];
  // «00 Camaronera por asignar» solo se ve si todavía tiene piscinas.
  const farms = all.filter((f) => f.code !== "00" || ponds.some((p) => p.farm_id === f.id));
  const rows = farms.map((f) => {
    const mine = ponds.filter((p) => p.farm_id === f.id);
    return {
      ...f,
      ponds: mine.length,
      ha: mine.reduce((a, p) => a + Number(p.hectares), 0),
      cultivo: mine.filter((p) => (p.cycles ?? []).some((c) => !c.closed_at && c.stocking_date)).length,
    };
  });
  const taken = all.map((f) => f.code);
  const editing = editar ? farms.find((f) => f.id === editar && f.code !== "00") : undefined;
  const here = "/camaroneras";

  const form = (
    <form action={createFarm} className="form-stack">
      <input type="hidden" name="volver" value={here} />
      <CamaroneraFields taken={taken} />
      <SubmitButton pending="Creando…">Crear camaronera</SubmitButton>
    </form>
  );

  return (
    <>
      <header className="page-head">
        <div>
          <Ruta label="Estructura" niveles={[{ valor: membership.companies.name }]} />
          <h1>Camaroneras
            <button type="button" className="todo-btn" popoverTarget="cam-info" aria-label="Cómo se numeran" title="Cómo se numeran">+</button>
          </h1>
          <span id="cam-info" popover="auto" className="todo-pop" role="dialog" aria-label="Cómo se numeran">
            <span className="ind-pop-head"><b>Cómo se numeran</b>
              <button type="button" className="ind-close" popoverTarget="cam-info" popoverTargetAction="hide" aria-label="Cerrar">×</button>
            </span>
            <span className="ind-sec"><b>Camaronera</b>2 dígitos que escribes tú, sin repetirse en la empresa: 80 → 1.80.</span>
            <span className="ind-sec"><b>Piscinas</b>3 dígitos dentro de la camaronera: P02 → 1.80.002.</span>
            <span className="ind-sec"><b>Después</b>Corridas y etapas se codifican solas. El número no se cambia cuando ya hay costos.</span>
          </span>
          {rows.length > 0 && <p className="page-sub">{rows.length} {rows.length === 1 ? "camaronera" : "camaroneras"} · {rows.reduce((a, r) => a + r.ponds, 0)} piscinas · {fmt(rows.reduce((a, r) => a + r.ha, 0), 1)} ha</p>}
        </div>
        {rows.length > 0 && (
          <div className="page-actions">
            <Link href={`${here}?nueva=1`} scroll={false} className="btn btn-sm">Nueva camaronera</Link>
          </div>
        )}
      </header>
      {(!nueva || rows.length === 0) && !editing && <Flash ok={ok} error={error} />}

      {rows.length === 0 ? (
        <section className="panel" aria-labelledby="primera">
          <header className="panel-head"><h2 id="primera">Crea la primera camaronera</h2></header>
          <div className="panel-body">{form}</div>
        </section>
      ) : (
        <section className="panel" aria-labelledby="lista">
          <header className="panel-head"><h2 id="lista">{membership.companies.name}</h2></header>
          <div className="table-wrap">
            <table className="ponds">
              <thead>
                <tr>
                  <th scope="col">Camaronera</th>
                  <th scope="col" className="num">Piscinas</th>
                  <th scope="col" className="num hide-sm">Hectáreas</th>
                  <th scope="col" className="num hide-sm">En cultivo</th>
                  <th scope="col"><span className="sr-only">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th scope="row">
                      {r.ponds > 0 ? <Link href={`/piscinas?cam=${r.id}`} className="row-link">{camaroneraLabel(r)}</Link> : <span className="row-name">{camaroneraLabel(r)}</span>}
                      <span className="cell-sub">Nº {r.code}</span>
                    </th>
                    <td className="num">{r.ponds}</td>
                    <td className="num hide-sm">{fmt(r.ha, 1)}</td>
                    <td className="num hide-sm">{r.cultivo}</td>
                    <td className="row-actions">
                      <Link href={`/piscinas?cam=${r.id}&nuevo=piscina`} scroll={false} className={r.ponds ? "btn btn-ghost btn-sm" : "btn btn-sm"} aria-label={`Agregar piscina en ${camaroneraLabel(r)}`}>Agregar piscina</Link>
                      {r.code !== "00" && <Link href={`${here}?editar=${r.id}`} scroll={false} className="btn btn-ghost btn-sm" aria-label={`Editar ${camaroneraLabel(r)}`}>Editar</Link>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {nueva && rows.length > 0 && (
        <Drawer title="Nueva camaronera" closeHref={here}>
          <Flash ok={ok} error={error} />
          {form}
        </Drawer>
      )}
      {editing && (
        <Drawer title={`Editar ${camaroneraLabel(editing)}`} closeHref={here}>
          <Flash ok={ok} error={error} />
          <form action={updateFarm} className="form-stack">
            <input type="hidden" name="volver" value={here} />
            <input type="hidden" name="id" value={editing.id} />
            <CamaroneraFields taken={taken} code={editing.code} name={editing.name} />
            <SubmitButton>Guardar</SubmitButton>
          </form>
        </Drawer>
      )}
    </>
  );
}
