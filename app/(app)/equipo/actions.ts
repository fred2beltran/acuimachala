"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { signupToken, tokenHash } from "@/lib/registro-erp";

const PATH = "/equipo";
const back = (msg: string, key: "error" | "ok" = "error"): never => redirect(`${PATH}?${key}=${encodeURIComponent(msg)}`);

export async function invite(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const email = String(f.get("email") ?? "").trim().toLowerCase();
  const role = f.get("role") === "admin" ? "admin" : "campo";
  if (!email.includes("@")) back("Escribe un correo válido");
  const { error } = await supabase.from("invitations").insert({ company_id: membership.company_id, email, role });
  if (error) back(error.code === "23505" ? "Ese correo ya tiene una invitación" : error.message);
  revalidatePath(PATH);
  back(`Invitación creada. Pide a ${email} que entre a la app y cree su cuenta con ese correo.`, "ok");
}

export async function cancelInvitation(id: string) {
  const { supabase } = await requireCompany();
  const { error } = await supabase.from("invitations").delete().eq("id", id);
  if (error) back(error.message);
  revalidatePath(PATH);
}

export async function changeRole(userId: string, f: FormData) {
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") back("Solo un administrador puede cambiar roles");
  const role = f.get("role") === "admin" ? "admin" : "campo";
  const { error } = await supabase.from("memberships").update({ role }).eq("company_id", membership.company_id).eq("user_id", userId);
  if (error) back(error.message);
  revalidatePath(PATH);
}

/** Define la conexión ERP por defecto al ingresar y las conexiones autorizadas para un miembro. */
export async function updateMemberConnections(userId: string, f: FormData) {
  const { supabase, membership, allConnections } = await requireCompany();
  if (membership.role !== "admin") back("Solo un administrador puede cambiar las conexiones del equipo");
  const cid = membership.company_id;
  const validIds = new Set(allConnections.map((c) => c.id));
  if (validIds.size === 0) back("No hay conexiones ERP configuradas en la empresa");

  const defaultId = String(f.get("default_connection_id") ?? "").trim();
  if (!validIds.has(defaultId)) back("Elige una conexión por defecto válida");

  const checked = f
    .getAll("connections")
    .map((v) => String(v).trim())
    .filter((id) => validIds.has(id));
  // La conexión por defecto siempre debe estar dentro de las conexiones autorizadas del usuario.
  const allowed = [...new Set([defaultId, ...checked])];

  const { error: updErr } = await supabase
    .from("memberships")
    .update({ default_connection_id: defaultId })
    .eq("company_id", cid)
    .eq("user_id", userId);
  if (updErr) back(updErr.message);

  const { error: upsErr } = await supabase.from("member_connections").upsert(
    allowed.map((connection_id) => ({ company_id: cid, user_id: userId, connection_id })),
    { onConflict: "company_id,user_id,connection_id" },
  );
  if (upsErr) back(upsErr.message);

  const toRemove = [...validIds].filter((id) => !allowed.includes(id));
  if (toRemove.length > 0) {
    const { error: delErr } = await supabase
      .from("member_connections")
      .delete()
      .eq("company_id", cid)
      .eq("user_id", userId)
      .in("connection_id", toRemove);
    if (delErr) back(delErr.message);
  }

  revalidatePath(PATH);
  revalidatePath("/", "layout");
  const defConn = allConnections.find((c) => c.id === defaultId);
  const allowedCodes = allowed
    .map((id) => allConnections.find((c) => c.id === id))
    .filter(Boolean)
    .map((c) => c!.code || c!.name)
    .join(", ");
  back(`Conexiones actualizadas: entra en ${defConn?.code || defConn?.name || "ERP"} · acceso a ${allowedCodes}.`, "ok");
}

export async function removeMember(userId: string) {
  const { supabase, membership, user } = await requireCompany();
  if (userId === user.id) back("No puedes quitarte a ti mismo");
  const { error } = await supabase.from("memberships").delete().eq("company_id", membership.company_id).eq("user_id", userId);
  if (error) back(error.message);
  revalidatePath(PATH);
}

/** Activa o quita «Crear cuenta con cédula» para esta empresa (usa la conexión ERP de Bodega › Ajustes). */
export async function setSignupErp(activo: boolean) {
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") back("Solo un administrador puede cambiar esto");
  let hash = "0".repeat(64);
  if (activo) {
    try { hash = tokenHash(signupToken()); } catch (e) { back((e as Error).message); }
  }
  const { error } = await supabase.rpc("registro_erp_activar", { cid: membership.company_id, p_hash: hash, p_activo: activo });
  if (error) back(error.code === "PGRST202" || error.code === "42883" ? "Falta ejecutar la migración 0040_registro_cedula_erp.sql en Supabase" : error.message);
  revalidatePath(PATH);
  back(activo ? "Listo: las cuentas nuevas se validan con la cédula en el ERP y entran con perfil Campo." : "Crear cuenta con cédula quedó desactivado.", "ok");
}
