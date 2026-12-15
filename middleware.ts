import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { PUBLIC_PATHS } from "./lib/site";

function clearSupabaseAuthCookies(request: NextRequest, response: NextResponse) {
  for (const c of request.cookies.getAll()) {
    if (c.name.startsWith("sb-") && c.name.includes("-auth-token")) {
      response.cookies.delete(c.name);
    }
  }
}

export async function middleware(request: NextRequest) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return new NextResponse(
      "Falta configurar NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY en las variables de entorno.",
      { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } },
    );
  }
  let response = NextResponse.next({ request });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // getClaims valida el token con las claves públicas del proyecto (en caché) y renueva la sesión
  // si venció, sin una llamada a Auth en cada petición como getUser. Si el refresh token expiró o
  // fue revocado (refresh_token_not_found), se trata como sin sesión y se limpian las cookies
  // inválidas en vez de propagar un AuthApiError 400 en logs de Vercel.
  let sub: string | null = null;
  let staleAuth = false;
  try {
    const { data, error } = await supabase.auth.getClaims();
    if (error) {
      staleAuth = true;
    } else {
      sub = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
    }
  } catch {
    staleAuth = true;
  }

  const path = request.nextUrl.pathname;
  if (!sub) {
    // Visitante sin sesión en la raíz: ve directamente la pantalla de ingreso (misma dirección).
    // La presentación pública sigue en /bienvenida.
    if (path === "/") {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      const out = NextResponse.rewrite(url);
      if (staleAuth) clearSupabaseAuthCookies(request, out);
      return out;
    }
    if (!PUBLIC_PATHS.some((p) => path === p || path.startsWith(p + "/"))) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      const out = NextResponse.redirect(url);
      if (staleAuth) clearSupabaseAuthCookies(request, out);
      return out;
    }
    if (staleAuth) clearSupabaseAuthCookies(request, response);
    return response;
  }

  // Con sesión, el ingreso no tiene sentido: va a Inicio (recuperar clave sigue disponible).
  // Sin sesión, /login se queda donde está con sus parámetros (?modo=registro, ?error=, ?ok=).
  if (path === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    const redirect = NextResponse.redirect(url);
    response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
    return redirect;
  }
  return response;
}

// Excluye activos estáticos y /api/erp/* (las rutas del ERP autentican por clave de servicio Bearer, no por cookie de sesión).
export const config = {
  matcher: ["/((?!_next/static|_next/image|api/erp/|favicon.ico|manifest.webmanifest|sw.js|icon-192.png|icon-512.png|icon.svg|apple-icon.png).*)"],
};
