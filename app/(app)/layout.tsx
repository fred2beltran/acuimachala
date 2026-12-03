import { APP_NAME } from "@/lib/brand";
import { requireCompany } from "@/lib/data";
import { AppNav } from "@/components/AppNav";
import { loadPendingCounts } from "@/lib/acciones-data";
import { signOut } from "../login/actions";
import { switchCompany } from "./actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { supabase, membership, memberships } = await requireCompany();
  const [{ data: isOwner }, pendingByAction] = await Promise.all([
    supabase.rpc("is_platform_admin"),
    loadPendingCounts(supabase, membership.company_id).catch(() => null),
  ]);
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
    <div className="app-shell">
      <a href="#contenido" className="skip-link">Saltar al contenido</a>
      <AppNav
        appName={APP_NAME}
        company={company}
        isAdmin={isAdmin}
        isOwner={!!isOwner}
        signOut={<form action={signOut}><button className="secondary small">Salir</button></form>}
        pendingByAction={pendingByAction}
      />
      <main id="contenido" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
