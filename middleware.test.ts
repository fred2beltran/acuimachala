import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getClaimsMock = vi.fn();

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: { getClaims: getClaimsMock },
  })),
}));

import { config, middleware } from "./middleware";

const OLD_ENV = { ...process.env };

function req(path: string, cookies: Record<string, string> = {}) {
  const r = new NextRequest(`https://acuimachala.vercel.app${path}`);
  for (const [k, v] of Object.entries(cookies)) r.cookies.set(k, v);
  return r;
}

describe("middleware", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    getClaimsMock.mockReset();
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  it("excluye /api/erp/* y activos estáticos del matcher", () => {
    const pattern = new RegExp(`^${config.matcher[0]}$`);
    expect(pattern.test("/api/erp/batches")).toBe(false);
    expect(pattern.test("/api/erp/accounts")).toBe(false);
    expect(pattern.test("/sw.js")).toBe(false);
    expect(pattern.test("/_next/static/chunk.js")).toBe(false);
    expect(pattern.test("/bodega")).toBe(true);
    expect(pattern.test("/")).toBe(true);
  });

  it("captura refresh_token_not_found sin lanzar error y limpia cookies sb-* expiradas", async () => {
    getClaimsMock.mockRejectedValueOnce(Object.assign(new Error("Invalid Refresh Token: Refresh Token Not Found"), { code: "refresh_token_not_found", status: 400 }));
    const res = await middleware(req("/bodega", { "sb-proj-auth-token": "stale", other: "keep" }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://acuimachala.vercel.app/login");
    expect(res.cookies.get("sb-proj-auth-token")?.value).toBe("");
    expect(res.cookies.get("other")).toBeUndefined();
  });

  it("maneja error devuelto en { error } por getClaims en la raíz haciendo rewrite a /login y limpiando cookie", async () => {
    getClaimsMock.mockResolvedValueOnce({ data: null, error: { code: "refresh_token_not_found", message: "Refresh Token Not Found" } });
    const res = await middleware(req("/", { "sb-proj-auth-token.0": "stale" }));
    expect(res.headers.get("x-middleware-rewrite")).toBe("https://acuimachala.vercel.app/login");
    expect(res.cookies.get("sb-proj-auth-token.0")?.value).toBe("");
  });

  it("permite rutas públicas sin sesión y redirige /login a / cuando hay sesión válida", async () => {
    getClaimsMock.mockResolvedValueOnce({ data: { claims: null }, error: null });
    const pub = await middleware(req("/bienvenida"));
    expect(pub.status).toBe(200);

    getClaimsMock.mockResolvedValueOnce({ data: { claims: { sub: "u-1" } }, error: null });
    const authed = await middleware(req("/login?error=x"));
    expect(authed.status).toBe(307);
    expect(authed.headers.get("location")).toBe("https://acuimachala.vercel.app/");
  });
});
