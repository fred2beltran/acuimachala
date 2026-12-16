"use server";
// Conexiones PostgreSQL de Ajustes. Todo corre en el servidor y solo para administradores:
// contraseña, clave del agente y secreto de Cloudflare se cifran y nunca vuelven al navegador.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { parseConnectionForm, type ConnMode } from "@/lib/conexiones";
import { testViaAgent, type AgentTarget } from "@/lib/conexiones-agente";
import { decryptSecret, encryptSecret } from "@/lib/conexiones-cifrado";
import { testPgConnection, type PgTarget } from "@/lib/conexiones-pg";

export type ConnFormState = { ok: boolean; message: string; intent?: "probar" | "guardar" } | null;

const DEFAULT_PATH = "/ajustes/erp";
function safeReturn(f: FormData): string {
  const raw = String(f.get("return_to") ?? "").trim();
  return raw.startsWith("/ajustes") ? raw : DEFAULT_PATH;
}
function back(kind: "ok" | "error", msg: string, returnTo = DEFAULT_PATH): never {
  const sep = returnTo.includes("?") ? "&" : "?";
  redirect(`${returnTo}${sep}${kind}=${encodeURIComponent(msg)}#conexiones`);
}

async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id };
}

type Db = Awaited<ReturnType<typeof admin>>["db"];

type Stored = { password_enc: string; agent_key_enc: string | null; cf_access_secret_enc: string | null };

/** Secretos cifrados de una conexión. Sin la migración 0016 solo existe la contraseña. */
async function storedSecrets(db: Db, cid: string, id: string): Promise<Stored> {
  let res = await db.from("db_connections").select("password_enc, agent_key_enc, cf_access_secret_enc").eq("id", id).eq("company_id", cid).maybeSingle();
  if (res.error?.code === "42703") res = await db.from("db_connections").select("password_enc").eq("id", id).eq("company_id", cid).maybeSingle() as any;
  if (res.error || !res.data) throw new Error("No se encontró la conexión guardada");
  const d = res.data as Partial<Stored>;
  return { password_enc: d.password_enc!, agent_key_enc: d.agent_key_enc ?? null, cf_access_secret_enc: d.cf_access_secret_enc ?? null };
}

async function recordTest(db: Db, cid: string, id: string, r: { ok: boolean; message: string }) {
  await db.from("db_connections")
    .update({ last_test_at: new Date().toISOString(), last_test_ok: r.ok, last_test_message: r.message.slice(0, 500) })
    .eq("id", id).eq("company_id", cid);
}

/** Prueba directa o por el agente, con los secretos ya descifrados. */
function runTest(mode: ConnMode, t: PgTarget, agent: AgentTarget | null) {
  return mode === "agente" && agent ? testViaAgent(agent, t) : testPgConnection(t);
}

const dbError = (error: { code?: string; message: string }) =>
  error.code === "23505" ? "Ya hay una conexión con ese nombre"
  : error.code === "42P01" ? "Falta ejecutar la migración 0015_conexiones_bd.sql en Supabase"
  : error.code === "42703" ? "Falta ejecutar la migración 0016_conexiones_agente.sql en Supabase"
  : error.code === "23514" ? "Revisa los datos: en modo agente hacen falta la URL y la clave"
  : error.code === "42501" ? "Solo la administración puede hacer esto" : error.message;

/** Formulario del panel: «Probar conexión» o «Guardar», según el botón pulsado. */
export async function connectionFormAction(_prev: ConnFormState, f: FormData): Promise<ConnFormState> {
  const { db, cid } = await admin();
  const intent = f.get("intent") === "probar" ? "probar" : "guardar";
  const fail = (message: string): ConnFormState => ({ ok: false, message, intent });
  const id = String(f.get("id") ?? "").trim();
  const { value, errors } = parseConnectionForm(f);
  if (errors.length) return fail(errors.join(". "));
  const agente = value.mode === "agente";

  // Lo que no se escribe de nuevo se toma de lo guardado (nunca viaja al navegador).
  let stored: Stored | null = null;
  if (id && (!value.password || (agente && (!value.agent_key || (value.cf_access_client_id && !value.cf_access_secret))))) {
    try { stored = await storedSecrets(db, cid, id); } catch (e) { return fail((e as Error).message); }
  }
  if (!value.password && !stored) return fail("Escribe la contraseña");
  if (agente && !value.agent_key && !stored?.agent_key_enc) return fail("Escribe la clave del agente");
  if (agente && value.cf_access_client_id && !value.cf_access_secret && !stored?.cf_access_secret_enc) return fail("Escribe el Client Secret de Cloudflare Access");

  if (intent === "probar") {
    // Prueba con lo escrito en el formulario, aunque aún no se haya guardado.
    try {
      const password = value.password || decryptSecret(stored!.password_enc);
      const agent: AgentTarget | null = agente ? {
        url: value.agent_url,
        key: value.agent_key || decryptSecret(stored!.agent_key_enc!),
        cfClientId: value.cf_access_client_id || undefined,
        cfSecret: value.cf_access_client_id ? value.cf_access_secret || decryptSecret(stored!.cf_access_secret_enc!) : undefined,
      } : null;
      return { ...(await runTest(value.mode, { ...value, password }, agent)), intent };
    } catch (e) { return fail((e as Error).message); }
  }

  let enc: Record<string, string> = {};
  try {
    if (value.password) enc.password_enc = encryptSecret(value.password);
    if (agente && value.agent_key) enc.agent_key_enc = encryptSecret(value.agent_key);
    if (agente && value.cf_access_secret) enc.cf_access_secret_enc = encryptSecret(value.cf_access_secret);
  } catch (e) { return fail((e as Error).message); }

  const returnTo = safeReturn(f);
  const row: Record<string, unknown> = {
    name: value.name,
    ...(value.code ? { code: value.code } : {}),
    host: value.host, port: value.port, database_name: value.database_name,
    username: value.username, ssl_mode: value.ssl_mode, updated_at: new Date().toISOString(),
    // Datos nuevos: la prueba anterior ya no vale.
    last_test_at: null, last_test_ok: null, last_test_message: null,
    ...enc,
  };
  // Las columnas del agente existen desde la migración 0016; en modo directo se limpian.
  if (agente || f.get("has_agent_cols") === "1") {
    Object.assign(row, agente
      ? { mode: "agente", agent_url: value.agent_url, cf_access_client_id: value.cf_access_client_id || null, ...(value.cf_access_client_id ? {} : { cf_access_secret_enc: null }) }
      : { mode: "directa", agent_url: null, agent_key_enc: null, cf_access_client_id: null, cf_access_secret_enc: null });
  }
  const { error } = id
    ? await db.from("db_connections").update(row).eq("id", id).eq("company_id", cid)
    : await db.from("db_connections").insert({ ...row, company_id: cid });
  if (error) return fail(dbError(error));
  revalidatePath("/", "layout");
  revalidatePath("/ajustes");
  revalidatePath("/ajustes/erp");
  return back("ok", id ? "Conexión actualizada" : "Conexión guardada", returnTo);
}

/** «Probar» desde la lista: usa los datos guardados y deja el resultado en la fila. */
export async function testSavedConnection(f: FormData) {
  const { db, cid } = await admin();
  const id = String(f.get("id") ?? "");
  const returnTo = safeReturn(f);
  let res = await db.from("db_connections")
    .select("host, port, database_name, username, password_enc, ssl_mode, mode, agent_url, agent_key_enc, cf_access_client_id, cf_access_secret_enc")
    .eq("id", id).eq("company_id", cid).maybeSingle();
  if (res.error?.code === "42703")
    res = await db.from("db_connections").select("host, port, database_name, username, password_enc, ssl_mode").eq("id", id).eq("company_id", cid).maybeSingle() as any;
  if (res.error || !res.data) back("error", "No se encontró la conexión", returnTo);
  const d = res.data as any;
  let r: { ok: boolean; message: string };
  try {
    const t: PgTarget = { host: d.host, port: Number(d.port), database_name: d.database_name, username: d.username, ssl_mode: d.ssl_mode, password: decryptSecret(d.password_enc) };
    const agent: AgentTarget | null = d.mode === "agente" ? {
      url: d.agent_url, key: decryptSecret(d.agent_key_enc),
      cfClientId: d.cf_access_client_id ?? undefined,
      cfSecret: d.cf_access_client_id && d.cf_access_secret_enc ? decryptSecret(d.cf_access_secret_enc) : undefined,
    } : null;
    r = await runTest(d.mode === "agente" ? "agente" : "directa", t, agent);
  } catch (e) {
    return back("error", (e as Error).message, returnTo);
  }
  await recordTest(db, cid, id, r);
  revalidatePath("/", "layout");
  revalidatePath("/ajustes");
  revalidatePath("/ajustes/erp");
  back(r.ok ? "ok" : "error", r.message, returnTo);
}

export async function deleteConnection(f: FormData) {
  const { db, cid } = await admin();
  const returnTo = safeReturn(f);
  const { error } = await db.from("db_connections").delete().eq("id", String(f.get("id") ?? "")).eq("company_id", cid);
  if (error) back("error", error.message, returnTo);
  revalidatePath("/", "layout");
  revalidatePath("/ajustes");
  revalidatePath("/ajustes/erp");
  back("ok", "Conexión eliminada", returnTo);
}
