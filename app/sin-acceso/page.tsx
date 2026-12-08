import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BrandLogo } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SubmitButton } from "@/components/SubmitButton";
import { supabaseServer } from "@/lib/supabase/server";
import { signOut } from "@/app/login/actions";

export const metadata: Metadata = { title: "Sin acceso", robots: { index: false } };

// Cuenta sin empresa: ya no se crean camaroneras desde aquí (Freddy, dic 2026).
export default async function NoAccessPage() {
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return (
    <main className="auth-single">
      <ThemeToggle floating />
      <div className="auth-logo"><BrandLogo size="sm" tone="light" slogan={false} /></div>
      <div className="card stack">
        <h1>Tu cuenta aún no tiene acceso</h1>
        <p>
          Ingresaste como <b>{data.user.email}</b>, pero todavía no perteneces a ninguna camaronera.
          Pide al administrador que active «Crear cuenta con cédula» en Equipo o que te invite con este correo.
        </p>
        <form action={signOut}>
          <SubmitButton className="secondary" pending="Saliendo…">Salir</SubmitButton>
        </form>
      </div>
    </main>
  );
}
