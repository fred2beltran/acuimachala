"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { CONNECTION_COOKIE } from "@/lib/data";
import { supabaseServer } from "@/lib/supabase/server";
import { cedulaError, findErpUser, NO_ENCONTRADO, signupToken, type SignupConn } from "@/lib/registro-erp";

export async function signIn(formData: FormData) {
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signInWithPassword({
    email: String(formData.get("email")),
    password: String(formData.get("password")),
  });
  if (error) redirect("/login?error=" + encodeURIComponent("Correo o contraseña incorrectos"));
  // Al ingresar, el usuario siempre entra en su conexión ERP por defecto (sin arrastrar cookies de sesiones previas).
  (await cookies()).delete(CONNECTION_COOKIE);
  redirect("/");
}

/**
 * Crear cuenta: cédula ecuatoriana + correo + contraseña. La cédula se busca en la tabla usuario del ERP
 * (conexión de la empresa que recibe los registros). Si existe, sus datos quedan en una invitación con
 * perfil Campo, que se acepta al confirmar el correo e ingresar (Equipo › Personas con acceso).
 */
export async function signUp(formData: FormData) {
  const fail = (msg: string): never => redirect("/login?modo=registro&error=" + encodeURIComponent(msg));
  const cedula = String(formData.get("cedula") ?? "").replace(/[\s-]/g, "");
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const bad = cedulaError(cedula);
  if (bad) fail(bad);
  if (!email.includes("@")) fail("Revisa el correo: no parece válido.");
  if (password.length < 8) fail("La contraseña es muy corta. Usa al menos 8 caracteres.");

  let token = "";
  try { token = signupToken(); } catch { fail("El registro no está disponible: falta configurar el servidor. Avisa al administrador."); }
  const supabase = await supabaseServer();
  const { data: rows, error: connError } = await supabase.rpc("registro_erp_conexion", { p_token: token });
  if (connError) fail(connError.code === "PGRST202" || connError.code === "42883" ? "Falta ejecutar la migración 0040_registro_cedula_erp.sql en Supabase." : connError.message);
  const conn = (rows as SignupConn[] | null)?.[0];
  if (!conn) fail("El registro de cuentas aún no está activo. Pide al administrador que lo active en Equipo.");

  const found = await findErpUser(conn!, cedula);
  if (!found.ok) fail(found.message);
  const erp = found.ok ? found.user : null;
  if (!erp) fail(NO_ENCONTRADO);

  const { error: saveError } = await supabase.rpc("registro_erp_guardar", {
    p_token: token, p_email: email, p_cedula: cedula, p_usuario: erp!.usuario, p_nombres: erp!.nombres, p_apellidos: erp!.apellidos,
  });
  if (saveError) fail(saveError.message);

  const origin = (await headers()).get("origin") ?? "";
  const { data, error } = await supabase.auth.signUp({
    email, password,
    options: { emailRedirectTo: `${origin}/auth/callback`, data: { cedula, nombres: erp!.nombres, apellidos: erp!.apellidos } },
  });
  if (error) fail(friendlyAuthError(error.message));
  // Sin confirmación de correo activada, Supabase ya devuelve la sesión: entra directo.
  if (data.session) redirect("/");
  const name = [erp!.nombres, erp!.apellidos].filter(Boolean).join(" ");
  redirect("/login?ok=" + encodeURIComponent(`${name ? name + ": t" : "T"}e enviamos un correo a ${email}. Confírmalo y luego ingresa con tu contraseña.`));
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
  (await cookies()).delete(CONNECTION_COOKIE);
  redirect("/login");
}
