import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import Link from "next/link";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { createPond, startCycle } from "../actions";

const STATUS: Record<string, string> = { activa: "Activa", preparacion: "En preparación", seca: "Seca" };

export default async function PondsPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string; form?: string }> }) {
  const { error, ok, form } = await searchParams;
  const { supabase, membership } = await requireCompany();
  const isAdmin = membership.role === "admin";
  const { data: ponds } = await supabase.from("ponds").select("id, name, hectares, status, cycles(id, stocking_date, closed_at)").order("name");

  return (
    <>
      <h1>Piscinas</h1>
      {!form && <Flash ok={ok} error={error} />}
      {(ponds ?? []).length === 0 ? (
        <div className="card"><p style={{ margin: 0 }}>Todavía no hay piscinas. {isAdmin ? "Agrega la primera aquí abajo con su nombre y área." : "Pide al administrador que las cree."}</p></div>
      ) : (
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Piscina</th><th className="num">Hectáreas</th><th>Estado</th><th>Ciclo</th></tr></thead>
          <tbody>
            {(ponds ?? []).map((p) => {
              const open = p.cycles?.find((c) => c.closed_at == null);
              return (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td className="num">{fmt(Number(p.hectares), 2)} ha</td>
                  <td>{STATUS[p.status] ?? p.status}</td>
                  <td>{open ? <Link href={`/ciclos/${open.id}`}>En cultivo desde {fmtDate(open.stocking_date)}</Link> : <span className="muted">Sin ciclo abierto</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      )}
      <p className="muted small">Plan {membership.companies.plan}: usas {ponds?.length ?? 0} de {membership.companies.pond_limit} piscinas.</p>

      {isAdmin && (
        <>
          <h2>Nueva piscina</h2>
          <div className="card">
            {form === "piscina" && <Flash ok={ok} error={error} />}
            <form action={createPond} className="inline">
              <label>Nombre<input name="name" required placeholder="P1" /></label>
              <label>Hectáreas<input name="hectares" type="number" step="0.01" min="0.01" required /></label>
              <label>Estado<select name="status" defaultValue="preparacion"><option value="preparacion">En preparación</option><option value="activa">Activa</option><option value="seca">Seca</option></select></label>
              <SubmitButton>Agregar</SubmitButton>
            </form>
          </div>

          <h2>Nueva siembra</h2>
          <div className="card">
            {form === "siembra" && <Flash ok={ok} error={error} />}
            <form action={startCycle} className="inline">
              <label>Piscina<select name="pond_id" required>{(ponds ?? []).filter((p) => !p.cycles?.some((c) => c.closed_at == null)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
              <label>Fecha de siembra<input name="stocking_date" type="date" defaultValue={today()} required /></label>
              <label>Larvas sembradas<input name="larvae_stocked" type="number" min="1" required /></label>
              <label>Peso de siembra (g)<input name="stocking_weight_g" type="number" step="0.001" min="0" defaultValue="0" /></label>
              <label>Costo de larva (USD)<input name="larvae_cost" type="number" step="0.01" min="0" /></label>
              <label>Laboratorio<input name="hatchery" /></label>
              <SubmitButton>Sembrar</SubmitButton>
            </form>
          </div>
        </>
      )}
    </>
  );
}
