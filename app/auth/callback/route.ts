import { NextResponse, type NextRequest } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";

// Destino de los enlaces de correo.
// - Recuperar contraseña (?next=/auth/nueva-clave): abre la sesión y va a crear la clave nueva.
// - Confirmar la cuenta (sin next): acepta la invitación (perfil y empresa), cierra la sesión y
//   lleva al ingreso con el correo ya escrito, para que la persona solo ponga su contraseña.
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  // Solo rutas internas (evita redirigir a otro sitio con ?next=https://...).
  const next = request.nextUrl.searchParams.get("next");
  const dest = next && next.startsWith("/") && !next.startsWith("//") ? next : null;
  const supabase = await supabaseServer();
  const { data, error } = code ? await supabase.auth.exchangeCodeForSession(code) : { data: null, error: null };

  if (dest) return NextResponse.redirect(new URL(dest, request.url));

  const login = new URL("/login", request.url);
  const email = data?.user?.email ?? data?.session?.user.email ?? null;
  if (error || !email) {
    login.searchParams.set("error", "El enlace ya se usó o venció. Si ya confirmaste tu correo, ingresa con tu contraseña.");
    return NextResponse.redirect(login);
  }
  await supabase.rpc("accept_invitations");
  await supabase.auth.signOut();
  login.searchParams.set("email", email);
  login.searchParams.set("ok", "Correo confirmado. Escribe tu contraseña para ingresar.");
  return NextResponse.redirect(login);
}
