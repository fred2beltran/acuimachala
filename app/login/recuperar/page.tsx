import type { Metadata } from "next";
import Link from "next/link";
import { APP_NAME } from "@/lib/brand";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { IconLogo } from "@/components/icons";
import { requestPasswordReset } from "../actions";

export const metadata: Metadata = { title: "Recuperar contraseña" };

export default async function RecoverPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  return (
    <main className="auth-single">
      <div className="auth-logo"><IconLogo size={36} /><span>{APP_NAME}</span></div>
      <div className="card">
        <h1>Recuperar contraseña</h1>
        <p className="muted">Escribe tu correo y te enviaremos un enlace para crear una contraseña nueva.</p>
        <Flash ok={ok} error={error} />
        <form action={requestPasswordReset} className="stack">
          <label>Correo<input name="email" type="email" required autoComplete="email" inputMode="email" /></label>
          <SubmitButton pending="Enviando…">Enviar enlace</SubmitButton>
        </form>
        <p className="small"><Link href="/login">Volver a ingresar</Link></p>
      </div>
    </main>
  );
}
