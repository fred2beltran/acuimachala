import { APP_NAME } from "@/lib/brand";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { BrandLogo } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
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
    <main className="auth-single">
      <ThemeToggle floating />
      <div className="auth-logo"><BrandLogo size="sm" tone="light" slogan={false} /></div>
      <div className="card">
        <h1>Registra tu camaronera</h1>
        <Flash error={error} />
        <form action={createCompany} className="stack">
          <label>Nombre de la camaronera<input name="name" required autoComplete="organization" /></label>
          <SubmitButton pending="Creando…">Crear</SubmitButton>
          <p className="muted">Empiezas en el plan gratis, con hasta 3 piscinas.</p>
        </form>
      </div>
    </main>
  );
}
