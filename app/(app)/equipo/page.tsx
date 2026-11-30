import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { cancelInvitation, changeRole, invite, removeMember } from "./actions";

const ROLES: Record<string, string> = { admin: "Administrador", campo: "Campo" };

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const { supabase, membership, user } = await requireCompany();
  if (membership.role !== "admin") redirect("/");

  const [{ data: members }, { data: invitations }] = await Promise.all([
    supabase.rpc("company_members", { cid: membership.company_id }),
    supabase.from("invitations").select("id, email, role, created_at").is("accepted_at", null).order("created_at"),
  ]);

  return (
    <>
      <h1>Equipo</h1>
      {error && <p className="error">{error}</p>}
      {ok && <p>{ok}</p>}

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Correo</th><th>Rol</th><th></th></tr></thead>
          <tbody>
            {(members ?? []).map((m: { user_id: string; email: string; role: string }) => (
              <tr key={m.user_id}>
                <td>{m.email}{m.user_id === user.id && <span className="muted"> (tú)</span>}</td>
                <td>
                  <form action={changeRole.bind(null, m.user_id)} style={{ display: "flex", gap: 8 }}>
                    <select name="role" defaultValue={m.role}>
                      <option value="admin">Administrador</option>
                      <option value="campo">Campo</option>
                    </select>
                    <button className="secondary">Guardar</button>
                  </form>
                </td>
                <td>
                  {m.user_id !== user.id && (
                    <form action={removeMember.bind(null, m.user_id)}><button className="secondary">Quitar</button></form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Invitar a alguien</h2>
      <div className="card">
        <form action={invite} className="inline">
          <label>Correo<input name="email" type="email" required /></label>
          <label>Rol<select name="role" defaultValue="campo"><option value="campo">Campo (registra alimento, agua y muestreos)</option><option value="admin">Administrador (todo)</option></select></label>
          <button>Invitar</button>
        </form>
        <p className="muted">La persona entra a la app, crea su cuenta con ese mismo correo y queda dentro de tu camaronera.</p>
      </div>

      {(invitations ?? []).length > 0 && (
        <>
          <h2>Invitaciones pendientes</h2>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Correo</th><th>Rol</th><th>Enviada</th><th></th></tr></thead>
              <tbody>
                {(invitations ?? []).map((i) => (
                  <tr key={i.id}>
                    <td>{i.email}</td>
                    <td>{ROLES[i.role] ?? i.role}</td>
                    <td>{new Date(i.created_at).toLocaleDateString("es-EC")}</td>
                    <td><form action={cancelInvitation.bind(null, i.id)}><button className="secondary">Cancelar</button></form></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
