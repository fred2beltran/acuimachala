import { APP_NAME } from "@/lib/brand";
import { requireCompany } from "@/lib/data";
import { AppNav } from "@/components/AppNav";
import { ColaDescargos } from "@/components/ColaDescargos";
import { loadPendingCounts } from "@/lib/acciones-data";
import { signOut } from "../login/actions";
import { switchCompany } from "./actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { supabase, membership, memberships, user } = await requireCompany();
  const [{ data: isOwner }, pendingByAction, explainRes, labRes, meRes] = await Promise.all([
    supabase.rpc("is_platform_admin"),
    loadPendingCounts(supabase, membership.company_id).catch(() => null),
    // Modo explicativo (Ajustes, migración 0026). Sin la columna, las ayudas quedan visibles.
    supabase.from("companies").select("explain_mode").eq("id", membership.company_id).maybeSingle(),
    // Sección Laboratorio del registro de agua (Ajustes, migración 0031). Sin la columna, oculta.
    supabase.from("companies").select("water_lab").eq("id", membership.company_id).maybeSingle(),
    // Usuario del ERP y nombre de quien tiene la sesión (migración 0040). Sin las columnas, el correo.
    supabase.from("memberships").select("usuario_erp, nombres, apellidos").eq("company_id", membership.company_id).eq("user_id", user.id).maybeSingle(),
  ]);
  const me = meRes.error ? null : (meRes.data as { usuario_erp: string | null; nombres: string | null; apellidos: string | null } | null);
  const person = {
    erpUser: me?.usuario_erp?.trim() || null,
    name: [me?.nombres, me?.apellidos].filter(Boolean).join(" ") || (user.email ?? ""),
  };
  const explain = explainRes.error ? true : (explainRes.data as { explain_mode?: boolean } | null)?.explain_mode !== false;
  const waterLab = !labRes.error && (labRes.data as { water_lab?: boolean } | null)?.water_lab === true;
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
    <div className={`app-shell${explain ? "" : " explica-off"}${waterLab ? "" : " lab-off"}`}>
      <a href="#contenido" className="skip-link">Saltar al contenido</a>
      <AppNav
        appName={APP_NAME}
        company={company}
        isAdmin={isAdmin}
        isOwner={!!isOwner}
        signOut={<form action={signOut}><button className="secondary small">Salir</button></form>}
        pendingByAction={pendingByAction}
        person={person}
      />
      <main id="contenido" tabIndex={-1}>
        <ColaDescargos companyId={membership.company_id} userId={user.id} />
        {children}
      </main>
    </div>
  );
}
