import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { rangesOf } from "@/lib/series";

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
      <h1>Ajustes</h1>
      <Flash ok={ok ? "Cambios guardados" : undefined} error={error} />
      <div className="card">
        <form action={save} style={{ display: "grid", gap: 16 }}>
          <label style={{ maxWidth: 420 }}>Nombre de la camaronera<input name="name" defaultValue={c.name} required /></label>
          <div>
            <h2 style={{ marginTop: 0 }}>Rangos de alerta de calidad de agua</h2>
            <p className="muted">Cuando una lectura sale de estos rangos, aparece una alerta en el dashboard y en la piscina. Ajústalos con tu biólogo.</p>
            <div className="inline" style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
              <label>Oxígeno mínimo (mg/L)<input name="oxygen_min" type="number" step="0.1" min="0" defaultValue={r.oxygenMin} required /></label>
              <label>pH mínimo<input name="ph_min" type="number" step="0.1" min="0" max="14" defaultValue={r.phMin} required /></label>
              <label>pH máximo<input name="ph_max" type="number" step="0.1" min="0" max="14" defaultValue={r.phMax} required /></label>
              <label>Temperatura mínima (°C)<input name="temp_min" type="number" step="0.1" defaultValue={r.tempMin} required /></label>
              <label>Temperatura máxima (°C)<input name="temp_max" type="number" step="0.1" defaultValue={r.tempMax} required /></label>
            </div>
          </div>
          <div><SubmitButton>Guardar</SubmitButton></div>
        </form>
      </div>
    </>
  );
}
