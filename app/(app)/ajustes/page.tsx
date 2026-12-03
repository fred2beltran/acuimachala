import type { Metadata } from "next";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { rangesOf } from "@/lib/series";
import { GrowthChart } from "@/components/GrowthChart";
import { parseReferenceTable, referenceTableText, type GrowthPoint } from "@/lib/crecimiento";

const PLACEHOLDER = ["15 1,0", "30 3,2", "45 6,5", "60 10,1", "75 13,8", "90 17,5"].join(String.fromCharCode(10));

export const metadata: Metadata = { title: "Ajustes" };

async function save(f: FormData) {
  "use server";
  const { supabase, membership } = await requireCompany();
  const n = (k: string) => Number(String(f.get(k) ?? "").replace(",", "."));
  const { error } = await supabase
    .from("companies")
    .update({
      name: String(f.get("name") ?? "").trim(),
      oxygen_min: n("oxygen_min"),
      ph_min: n("ph_min"),
      ph_max: n("ph_max"),
      temp_min: n("temp_min"),
      temp_max: n("temp_max"),
    })
    .eq("id", membership.company_id);
  if (error) {
    const msg = error.code === "23514" ? "Revisa los rangos: el mínimo debe ser menor que el máximo" : error.message;
    redirect("/ajustes?error=" + encodeURIComponent(msg));
  }
  revalidatePath("/", "layout");
  redirect("/ajustes?ok=1");
}

/** Guarda la curva de referencia propia (reemplaza la anterior). Vacía, vuelve a la mejor corrida. */
async function saveReference(f: FormData) {
  "use server";
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const cid = membership.company_id;
  const { points, errors } = parseReferenceTable(String(f.get("curva") ?? ""));
  if (errors.length) redirect("/ajustes?error=" + encodeURIComponent(`Curva de referencia: ${errors.slice(0, 3).join(". ")}`) + "#curva");
  const del = await supabase.from("growth_reference").delete().eq("company_id", cid);
  if (del.error) redirect("/ajustes?error=" + encodeURIComponent("No se pudo guardar la curva. ¿Se ejecutó la migración 0014?") + "#curva");
  if (points.length) {
    const ins = await supabase.from("growth_reference").insert(points.map((p) => ({ company_id: cid, day: p.d, weight_g: p.w })));
    if (ins.error) redirect("/ajustes?error=" + encodeURIComponent(ins.error.message) + "#curva");
  }
  revalidatePath("/");
  redirect(`/ajustes?ok=${points.length ? "curva" : "curva-borrada"}#curva`);
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const c = membership.companies;
  // Sin la migración 0014 no hay tabla: se avisa en el panel.
  const refRes = await supabase.from("growth_reference").select("day, weight_g").eq("company_id", membership.company_id).order("day");
  const refPoints: GrowthPoint[] = (refRes.data ?? []).map((x: any) => ({ d: Number(x.day), w: Number(x.weight_g) }));
  const okMsg = ok === "curva" ? "Curva de referencia guardada" : ok === "curva-borrada" ? "Curva borrada: el tablero vuelve a usar la mejor corrida anterior" : ok ? "Cambios guardados" : undefined;
  const r = rangesOf(c);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Ajustes</h1>
          <p className="page-sub">Datos de la camaronera y rangos que disparan las alertas</p>
        </div>
      </header>
      <Flash ok={okMsg} error={error} />
      <form action={save} className="settings">
        <section className="panel" aria-labelledby="empresa">
          <header className="panel-head"><h2 id="empresa">Camaronera</h2></header>
          <div className="panel-body">
            <label className="field-narrow">Nombre<input name="name" defaultValue={c.name} required /></label>
          </div>
        </section>

        <section className="panel" aria-labelledby="rangos">
          <header className="panel-head"><h2 id="rangos">Rangos de alerta del agua</h2></header>
          <p className="panel-note">Una lectura fuera de estos rangos marca la piscina como <b>Atender ya</b> en el Inicio y en su ciclo. Ajústalos con tu biólogo.</p>
          <div className="panel-body range-list">
            <div className="range-row"><fieldset className="range">
              <legend>Oxígeno disuelto <span className="unit">mg/L</span></legend>
              <label>Mínimo<input name="oxygen_min" type="number" inputMode="decimal" step="0.1" min="0" defaultValue={r.oxygenMin} required /></label>
            </fieldset></div>
            <div className="range-row"><fieldset className="range">
              <legend>pH</legend>
              <label>Mínimo<input name="ph_min" type="number" inputMode="decimal" step="0.1" min="0" max="14" defaultValue={r.phMin} required /></label>
              <label>Máximo<input name="ph_max" type="number" inputMode="decimal" step="0.1" min="0" max="14" defaultValue={r.phMax} required /></label>
            </fieldset></div>
            <div className="range-row"><fieldset className="range">
              <legend>Temperatura <span className="unit">°C</span></legend>
              <label>Mínima<input name="temp_min" type="number" inputMode="decimal" step="0.1" defaultValue={r.tempMin} required /></label>
              <label>Máxima<input name="temp_max" type="number" inputMode="decimal" step="0.1" defaultValue={r.tempMax} required /></label>
            </fieldset></div>
          </div>
          <div className="panel-actions"><SubmitButton>Guardar cambios</SubmitButton></div>
        </section>
      </form>

      <form action={saveReference} className="settings">
        <section className="panel" aria-labelledby="curva-t" id="curva">
          <header className="panel-head">
            <h2 id="curva-t">Curva de crecimiento de referencia</h2>
            <span className="panel-meta">{refPoints.length ? `${refPoints.length} días cargados` : "Sin cargar"}</span>
          </header>
          <p className="panel-note">
            El tablero compara el peso de cada piscina con esta curva. Si la dejas vacía, usa la mejor corrida anterior de la piscina o de la finca.
          </p>
          {refRes.error ? (
            <p className="panel-body muted">Para cargar tu curva hay que ejecutar la migración <b>0014_curva_referencia.sql</b> en Supabase.</p>
          ) : (
            <div className="panel-body ref-table">
              <label>Día de cultivo y peso (g), uno por línea
                <textarea name="curva" rows={10} defaultValue={referenceTableText(refPoints)} placeholder={PLACEHOLDER} spellCheck={false} />
                <span className="field-hint">Pega dos columnas desde Excel (día y peso) o escribe "30 3,2". Para borrarla, vacía el cuadro y guarda.</span>
              </label>
              {refPoints.length > 1 && <GrowthChart title="Curva cargada" points={[]} reference={{ label: "Curva de referencia de la empresa", points: refPoints }} />}
            </div>
          )}
          {!refRes.error && <div className="panel-actions"><SubmitButton>Guardar curva</SubmitButton></div>}
        </section>
      </form>
    </>
  );
}
