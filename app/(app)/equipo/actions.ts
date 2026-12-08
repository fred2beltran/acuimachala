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
  const role = f.get("role") === "admin" ? "admin" : "campo";
  const { error } = await supabase.from("memberships").update({ role }).eq("company_id", membership.company_id).eq("user_id", userId);
  if (error) back(error.message);
  revalidatePath(PATH);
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
