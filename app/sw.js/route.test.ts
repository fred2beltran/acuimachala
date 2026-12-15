import { afterEach, describe, expect, it } from "vitest";
import { GET } from "./route";

describe("GET /sw.js", () => {
  const prevSha = process.env.VERCEL_GIT_COMMIT_SHA;
  afterEach(() => {
    if (prevSha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = prevSha;
  });

  it("sirve JavaScript sin caché con versión derivada del commit de Vercel", async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = "abc1234567890deadbeef";
    const res = GET();
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(res.headers.get("cache-control")).toBe("no-cache, no-store, must-revalidate");
    const body = await res.text();
    expect(body).toContain('const CACHE = "zora-campo-abc12345";');
    expect(body).toContain('const CAMPO = "/registrar";');
    expect(body).toContain('const DESCARGO = "/bodega/descargo/nuevo";');
  });
});
