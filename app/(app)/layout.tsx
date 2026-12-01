import Link from "next/link";
import { APP_NAME } from "@/lib/brand";
import { planStatus, requireCompany } from "@/lib/data";
import { signOut } from "../login/actions";
import { switchCompany } from "./actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { supabase, membership, memberships } = await requireCompany();
  const { data: isOwner } = await supabase.rpc("is_platform_admin");
  const status = planStatus(membership.companies);
  const isAdmin = membership.role === "admin";
  return (
    <>
      <header className="top">
        {memberships.length > 1 ? (
          <form action={switchCompany} className="switch">
            <strong>{APP_NAME} ·</strong>
            <select name="company_id" defaultValue={membership.company_id} aria-label="Empresa">
              {memberships.map((m) => <option key={m.company_id} value={m.company_id}>{m.companies.name}</option>)}
            </select>
            <button className="secondary">Cambiar</button>
          </form>
        ) : (
          <strong>{APP_NAME} · {membership.companies.name}</strong>
        )}
        <Link href="/">Dashboard</Link>
        <Link href="/piscinas">Piscinas</Link>
        <Link href="/campo" prefetch={false}>Campo</Link>
        {isAdmin && <Link href="/equipo">Equipo</Link>}
        {isAdmin && <Link href="/ajustes">Ajustes</Link>}
        {isAdmin && <Link href="/plan">Mi plan</Link>}
        {isOwner && <Link href="/admin">Administración</Link>}
        <form action={signOut}><button className="secondary">Salir</button></form>
      </header>
      <main>
        {isAdmin && status.expired && (
          <p className="alert">Tu plan venció el {membership.companies.plan_expires_at}. Mientras tanto rigen los límites del plan gratis. <Link href="/plan">Renovar</Link></p>
        )}
        {isAdmin && !status.expired && status.daysLeft != null && status.daysLeft <= 7 && (
          <p className="alert">Tu plan vence en {status.daysLeft} días. <Link href="/plan">Renovar</Link></p>
        )}
        {children}
      </main>
    </>
  );
}
