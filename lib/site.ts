// Dirección pública del sitio. Hoy es acuimachala.vercel.app; al comprar el dominio basta con
// definir NEXT_PUBLIC_SITE_URL (p. ej. https://acuimachala.com) en Vercel: enlaces, SEO y
// mapa del sitio toman el valor nuevo sin cambiar código.
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "https://acuimachala.vercel.app")
).replace(/\/$/, "");

/** Contacto comercial opcional (se muestra en la página pública si está definido). */
export const CONTACT_WHATSAPP = (process.env.NEXT_PUBLIC_CONTACT_WHATSAPP ?? "").replace(/\D/g, "");
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "";

/** Páginas que se ven sin iniciar sesión. */
// /api/erp: la API del ERP entra con su clave de servicio, no con sesión de usuario.
export const PUBLIC_PATHS = ["/bienvenida", "/login", "/auth", "/robots.txt", "/sitemap.xml", "/api/erp"];
