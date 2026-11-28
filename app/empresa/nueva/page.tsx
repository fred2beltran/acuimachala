import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";

async function createCompany(formData: FormData) {
  "use server";
  const supabase = await supabaseServer();
  // Si ya tiene una empresa, no crear otra.
  const { data: existing } = await supabase.from("memberships").select("company_id").limit(1);
  if (existing && existing.length > 0) redirect("/piscinas");
  const { error } = await supabase.rpc("create_company", { company_name: String(formData.get("name")) });
  if (error) redirect("/empresa/nueva?error=" + encodeURIComponent(error.message));
  redirect("/piscinas");
}

export default async function NewCompanyPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main style={{ maxWidth: 480 }}>
      <h1>Registra tu camaronera</h1>
      <div className="card">
        <form action={createCompany} style={{ display: "grid", gap: 12 }}>
          <label>Nombre de la camaronera<input name="name" required /></label>
          {error && <p className="error">{error}</p>}
          <button>Crear</button>
          <p className="muted">Empiezas en el plan gratis, con hasta 3 piscinas.</p>
        </form>
      </div>
    </main>
  );
}
