"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";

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
