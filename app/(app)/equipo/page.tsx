import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { requireCompany } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { cancelInvitation, changeRole, invite, removeMember, setSignupErp } from "./actions";

export const metadata: Metadata = { title: "Equipo" };

const ROLES: Record<string, string> = { admin: "Administrador", campo: "Campo" };

type Person = { user_id: string; email: string; role: string; cedula?: string | null; nombres?: string | null; apellidos?: string | null; usuario_erp?: string | null };
type Invitation = { id: string; email: string; role: string; created_at: string; cedula?: string | null; nombres?: string | null; apellidos?: string | null };
const fullName = (p: { nombres?: string | null; apellidos?: string | null }) => [p.nombres, p.apellidos].filter(Boolean).join(" ");

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const { supabase, membership, user } = await requireCompany();
  if (membership.role !== "admin") redirect("/");

  const [{ data: membersData }, invitationsRes, { data: signupState }] = await Promise.all([
    supabase.rpc("company_members", { cid: membership.company_id }),
    supabase.from("invitations").select("id, email, role, created_at, cedula, nombres, apellidos").is("accepted_at", null).order("created_at"),
    // Migración 0040 (crear cuenta con cédula); sin ella, null.
    supabase.rpc("registro_erp_estado", { cid: membership.company_id }),
  ]);
  const members = (membersData ?? []) as Person[];
  // Sin 0040 no existen las columnas de la persona: se leen las de siempre.
  const invitations: Invitation[] = invitationsRes.error
    ? ((await supabase.from("invitations").select("id, email, role, created_at").is("accepted_at", null).order("created_at")).data ?? [])
    : (invitationsRes.data ?? []);
  const signup = (signupState as string | null) ?? null;
  const admins = members.filter((m) => m.role === "admin").length;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Equipo</h1>
          <p className="page-sub">
            {membership.companies.name} · {members.length} {members.length === 1 ? "persona" : "personas"} · {admins} {admins === 1 ? "administrador" : "administradores"}
            {invitations.length > 0 && <> · {invitations.length} {invitations.length === 1 ? "invitación pendiente" : "invitaciones pendientes"}</>}
          </p>
        </div>
      </header>
      <Flash ok={ok} error={error} />

      <div className="split split-wide">
        <section className="panel" aria-labelledby="miembros">
          <header className="panel-head"><h2 id="miembros">Personas con acceso</h2><span className="count">{members.length}</span></header>
          <div className="table-wrap">
            <table className="data team">
              <thead><tr><th scope="col">Persona</th><th scope="col">Rol</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.user_id}>
                    <td>
                      <span className="cell-main">{fullName(m) || m.email}{m.user_id === user.id && " (tú)"}</span>
                      <span className="cell-sub">
                        {[fullName(m) ? m.email : null, m.cedula ? `C.I. ${m.cedula}` : null, m.usuario_erp ? `ERP: ${m.usuario_erp}` : null].filter(Boolean).join(" · ")}
                      </span>
                    </td>
                    <td>
                      <form action={changeRole.bind(null, m.user_id)} className="inline-row">
                        <label className="sr-only" htmlFor={`rol-${m.user_id}`}>Rol de {m.email}</label>
                        <select id={`rol-${m.user_id}`} name="role" defaultValue={m.role}>
                          <option value="admin">Administrador</option>
                          <option value="campo">Campo</option>
                        </select>
                        <SubmitButton className="secondary btn-compact">Guardar</SubmitButton>
                      </form>
                    </td>
                    <td className="row-actions">
                      {m.user_id !== user.id && (
                        <form action={removeMember.bind(null, m.user_id)}>
                          <SubmitButton className="danger-ghost btn-compact" pending="Quitando…" confirm={`¿Quitar a ${m.email} de la empresa? Perderá el acceso.`}>Quitar</SubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="panel-foot"><b>Administrador:</b> todo, incluidos cosechas, gastos, equipo y plan. <b>Campo:</b> registra alimento, agua y muestreos, y ve los indicadores.</p>
        </section>

        <div className="stack">
        <section className="panel" aria-labelledby="invitar">
          <header className="panel-head"><h2 id="invitar">Invitar a alguien</h2></header>
          <div className="panel-body">
            <form action={invite} className="form-stack">
              <label>Correo<input name="email" type="email" inputMode="email" autoComplete="off" required /></label>
              <label>Rol
                <select name="role" defaultValue="campo">
                  <option value="campo">Campo</option>
                  <option value="admin">Administrador</option>
                </select>
              </label>
              <SubmitButton pending="Enviando…">Enviar invitación</SubmitButton>
            </form>
            <p className="muted small">La persona entra a la app, crea su cuenta con ese mismo correo y queda dentro de tu camaronera.</p>
          </div>
        </section>

        <section className="panel" aria-labelledby="registro">
          <header className="panel-head"><h2 id="registro">Crear cuenta con cédula</h2></header>
          <div className="panel-body">
            {signup === null ? (
              <p className="muted small">Falta ejecutar la migración 0040_registro_cedula_erp.sql en Supabase.</p>
            ) : signup === "otra" ? (
              <p className="muted small">Otra empresa de la plataforma recibe las cuentas nuevas.</p>
            ) : (
              <>
                <p className="small">
                  {signup === "esta"
                    ? <><b>Activo.</b> Quien crea su cuenta escribe su cédula; si está en el ERP Jireh, su nombre llega solo y, al confirmar el correo, entra a esta empresa con perfil Campo.</>
                    : <>Apagado. Al activarlo, cualquier persona registrada en el ERP Jireh puede crear su cuenta con su cédula y entra con perfil Campo.</>}
                </p>
                <form action={setSignupErp.bind(null, signup !== "esta")}>
                  <SubmitButton className={signup === "esta" ? "secondary" : undefined} pending="Guardando…">{signup === "esta" ? "Desactivar" : "Activar"}</SubmitButton>
                </form>
                <p className="muted small">Usa la conexión del ERP elegida en Bodega › Ajustes.</p>
              </>
            )}
          </div>
        </section>
        </div>
      </div>

      {invitations.length > 0 && (
        <section className="panel" aria-labelledby="pendientes">
          <header className="panel-head"><h2 id="pendientes">Invitaciones pendientes</h2><span className="count">{invitations.length}</span></header>
          <div className="table-wrap">
            <table className="data team">
              <thead><tr><th scope="col">Correo</th><th scope="col">Rol</th><th scope="col">Enviada</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
              <tbody>
                {invitations.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <span className="cell-main">{fullName(i) || i.email}</span>
                      {fullName(i) && <span className="cell-sub">{i.email}{i.cedula ? ` · C.I. ${i.cedula}` : ""} · espera confirmar el correo</span>}
                    </td>
                    <td>{ROLES[i.role] ?? i.role}</td>
                    <td>{fmtDate(i.created_at)}</td>
                    <td className="row-actions">
                      <form action={cancelInvitation.bind(null, i.id)}>
                        <SubmitButton className="danger-ghost btn-compact" pending="Cancelando…" confirm={`¿Cancelar la invitación a ${i.email}?`}>Cancelar</SubmitButton>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
