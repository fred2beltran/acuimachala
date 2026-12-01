import type { Metadata } from "next";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { rangesOf } from "@/lib/series";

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

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const { membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const c = membership.companies;
  const r = rangesOf(c);
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Ajustes</h1>
          <p className="page-sub">Datos de la camaronera y rangos que disparan las alertas</p>
        </div>
      </header>
      <Flash ok={ok ? "Cambios guardados" : undefined} error={error} />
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
    </>
  );
}
