import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { APP_NAME } from "@/lib/brand";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { BrandLogo } from "@/components/BrandLogo";
import { supabaseServer } from "@/lib/supabase/server";
import { ThemeToggle } from "@/components/ThemeToggle";
import { updatePassword } from "../../login/actions";

export const metadata: Metadata = { title: "Nueva contraseña" };

// Se llega aquí desde el enlace del correo de recuperación (ya con la sesión abierta).
export default async function NewPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login?error=" + encodeURIComponent("El enlace venció o ya se usó. Pide uno nuevo."));
  return (
    <main className="auth-single">
      <ThemeToggle floating />
      <div className="auth-logo"><BrandLogo size="sm" tone="light" slogan={false} /></div>
      <div className="card">
        <h1>Crea tu contraseña nueva</h1>
        <p className="muted">Para {data.user.email}</p>
        <Flash error={error} />
        <form action={updatePassword} className="stack">
          <label>
            Contraseña nueva
            <input name="password" type="password" required minLength={8} autoComplete="new-password" aria-describedby="pw-help" />
            <span id="pw-help" className="help">Mínimo 8 caracteres.</span>
          </label>
          <SubmitButton>Guardar y entrar</SubmitButton>
        </form>
      </div>
    </main>
  );
}
