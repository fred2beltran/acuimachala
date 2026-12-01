"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";

export async function signIn(formData: FormData) {
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signInWithPassword({
    email: String(formData.get("email")),
    password: String(formData.get("password")),
  });
  if (error) redirect("/login?error=" + encodeURIComponent("Correo o contraseña incorrectos"));
  redirect("/");
}

export async function signUp(formData: FormData) {
  const supabase = await supabaseServer();
  const origin = (await headers()).get("origin") ?? "";
  const { data, error } = await supabase.auth.signUp({
    email: String(formData.get("email")),
    password: String(formData.get("password")),
    options: { emailRedirectTo: `${origin}/auth/callback` },
  });
  if (error) redirect("/login?modo=registro&error=" + encodeURIComponent(friendlyAuthError(error.message)));
  // Sin confirmación de correo activada, Supabase ya devuelve la sesión: entra directo.
  if (data.session) redirect("/");
  redirect("/login?ok=" + encodeURIComponent("Revisa tu correo para confirmar la cuenta"));
}

/** Traduce los mensajes de Supabase Auth más comunes. */
function friendlyAuthError(message: string) {
  if (/already registered|already exists/i.test(message)) return "Ese correo ya tiene cuenta. Ingresa o recupera tu contraseña.";
  if (/password/i.test(message) && /least|short|weak/i.test(message)) return "La contraseña es muy corta o muy simple. Usa al menos 8 caracteres.";
  if (/rate limit|too many/i.test(message)) return "Demasiados intentos seguidos. Espera unos minutos y vuelve a probar.";
  if (/invalid.*email|email.*invalid/i.test(message)) return "Revisa el correo: no parece válido.";
  return message;
}

/** Envía el correo con el enlace para crear una contraseña nueva. */
export async function requestPasswordReset(formData: FormData) {
  const supabase = await supabaseServer();
  const origin = (await headers()).get("origin") ?? "";
  const { error } = await supabase.auth.resetPasswordForEmail(String(formData.get("email")), {
    redirectTo: `${origin}/auth/callback?next=/auth/nueva-clave`,
  });
  if (error) redirect("/login/recuperar?error=" + encodeURIComponent(friendlyAuthError(error.message)));
  // Mismo mensaje exista o no la cuenta, para no revelar qué correos están registrados.
  redirect("/login/recuperar?ok=" + encodeURIComponent("Si el correo tiene cuenta, te llegará un enlace en unos minutos. Revisa también la carpeta de spam."));
}

export async function updatePassword(formData: FormData) {
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.updateUser({ password: String(formData.get("password")) });
  if (error) redirect("/auth/nueva-clave?error=" + encodeURIComponent(friendlyAuthError(error.message)));
  redirect("/?ok=" + encodeURIComponent("Contraseña actualizada"));
}

export async function signOut() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut();
  redirect("/login");
}
