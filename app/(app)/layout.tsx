import { fmtDate } from "@/lib/format";
import Link from "next/link";
import { APP_NAME } from "@/lib/brand";
import { planStatus, requireCompany } from "@/lib/data";
import { AppNav } from "@/components/AppNav";
import { signOut } from "../login/actions";
import { switchCompany } from "./actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { supabase, membership, memberships } = await requireCompany();
  const { data: isOwner } = await supabase.rpc("is_platform_admin");
  const status = planStatus(membership.companies);
  const isAdmin = membership.role === "admin";
  const company =
    memberships.length > 1 ? (
      <form action={switchCompany} className="switch">
        <select name="company_id" defaultValue={membership.company_id} aria-label="Empresa">
          {memberships.map((m) => <option key={m.company_id} value={m.company_id}>{m.companies.name}</option>)}
        </select>
        <button className="secondary small">Cambiar</button>
      </form>
    ) : (
      <span>{membership.companies.name}</span>
    );
  return (
    <>
      <a href="#contenido" className="skip-link">Saltar al contenido</a>
      <AppNav
        appName={APP_NAME}
        company={company}
        isAdmin={isAdmin}
        isOwner={!!isOwner}
        signOut={<form action={signOut}><button className="secondary small">Salir</button></form>}
      />
      <main id="contenido" tabIndex={-1}>
        {isAdmin && status.expired && (
          <p className="alert">Tu plan venció el {fmtDate(membership.companies.plan_expires_at)}. Mientras tanto rigen los límites del plan gratis. <Link href="/plan">Renovar</Link></p>
        )}
        {isAdmin && !status.expired && status.daysLeft != null && status.daysLeft <= 7 && (
          <p className="alert">Tu plan vence en {status.daysLeft} días. <Link href="/plan">Renovar</Link></p>
        )}
        {children}
      </main>
    </>
  );
}
