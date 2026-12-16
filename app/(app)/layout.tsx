import { APP_NAME } from "@/lib/brand";
import { requireCompany } from "@/lib/data";
import { AppNav } from "@/components/AppNav";
import { ColaDescargos } from "@/components/ColaDescargos";
import { ErpConnectionBar } from "@/components/ErpConnectionBar";
import { loadPendingCounts } from "@/lib/acciones-data";
import { erpConnectionTone, type ErpConnectionSummary } from "@/lib/conexiones";
import { signOut } from "../login/actions";
import { switchCompany } from "./actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { supabase, membership, memberships, user } = await requireCompany();
  const [{ data: isOwner }, pendingByAction, erpRes] = await Promise.all([
    supabase.rpc("is_platform_admin"),
    loadPendingCounts(supabase, membership.company_id).catch(() => null),
    supabase.rpc("erp_connections_summary", { p_company: membership.company_id }),
  ]);
  const erpConnections = (!erpRes.error && Array.isArray(erpRes.data) ? erpRes.data : []) as ErpConnectionSummary[];
  const activeErp = erpConnections.find((c) => c.is_active) ?? null;
  const erpTone = erpConnectionTone(erpConnections, activeErp?.id ?? null);
  // Usuario del ERP, nombre y banderas de empresa (explain_mode, water_lab) ya vienen en requireCompany().
  const person = {
    erpUser: membership.usuario_erp?.trim() || null,
    name: [membership.nombres, membership.apellidos].filter(Boolean).join(" ") || (user.email ?? ""),
  };
  const explain = membership.companies.explain_mode !== false;
  const waterLab = membership.companies.water_lab === true;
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
    <div className={`app-shell${explain ? "" : " explica-off"}${waterLab ? "" : " lab-off"}`} data-erp-tone={erpTone}>
      <a href="#contenido" className="skip-link">Saltar al contenido</a>
      <AppNav
        appName={APP_NAME}
        company={company}
        isAdmin={isAdmin}
        isOwner={!!isOwner}
        signOut={<form action={signOut}><button className="secondary small">Salir</button></form>}
        pendingByAction={pendingByAction}
        person={person}
        erpTone={erpTone}
      />
      <div className="app-stage">
        <ErpConnectionBar connections={erpConnections} isAdmin={isAdmin} />
        <main id="contenido" tabIndex={-1}>
          <ColaDescargos companyId={membership.company_id} userId={user.id} />
          {children}
        </main>
      </div>
    </div>
  );
}
