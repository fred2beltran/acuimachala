"use server";
// Conexiones PostgreSQL de Ajustes. Todo corre en el servidor y solo para administradores:
// la contraseña se cifra antes de guardarla y nunca vuelve al navegador.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { parseConnectionForm } from "@/lib/conexiones";
import { decryptSecret, encryptSecret } from "@/lib/conexiones-cifrado";
import { testPgConnection } from "@/lib/conexiones-pg";

export type ConnFormState = { ok: boolean; message: string; intent?: "probar" | "guardar" } | null;

const PATH = "/ajustes";
const back = (kind: "ok" | "error", msg: string): never => redirect(`${PATH}?${kind}=${encodeURIComponent(msg)}#conexiones`);

async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id };
}

type Db = Awaited<ReturnType<typeof admin>>["db"];

async function storedPassword(db: Db, cid: string, id: string): Promise<string> {
  const { data, error } = await db.from("db_connections").select("password_enc").eq("id", id).eq("company_id", cid).maybeSingle();
  if (error || !data) throw new Error("No se encontró la conexión guardada");
  return decryptSecret(data.password_enc as string);
}

async function recordTest(db: Db, cid: string, id: string, r: { ok: boolean; message: string }) {
  await db.from("db_connections")
    .update({ last_test_at: new Date().toISOString(), last_test_ok: r.ok, last_test_message: r.message.slice(0, 500) })
    .eq("id", id).eq("company_id", cid);
}

/** Formulario del panel: «Probar conexión» o «Guardar», según el botón pulsado. */
export async function connectionFormAction(_prev: ConnFormState, f: FormData): Promise<ConnFormState> {
  const { db, cid } = await admin();
  const intent = f.get("intent") === "probar" ? "probar" : "guardar";
  const id = String(f.get("id") ?? "").trim();
  const { value, errors } = parseConnectionForm(f);
  if (errors.length) return { ok: false, message: errors.join(". "), intent };
  if (!id && !value.password) return { ok: false, message: "Escribe la contraseña", intent };

  let password = value.password;
  if (!password) {
    try { password = await storedPassword(db, cid, id); }
    catch (e) { return { ok: false, message: (e as Error).message, intent }; }
  }

  if (intent === "probar") {
    // Prueba con lo escrito en el formulario, aunque aún no se haya guardado.
    return { ...(await testPgConnection({ ...value, password })), intent };
  }

  let password_enc: string | undefined;
  if (value.password) {
    try { password_enc = encryptSecret(value.password); }
    catch (e) { return { ok: false, message: (e as Error).message, intent }; }
  }
  const row = {
    name: value.name, host: value.host, port: value.port, database_name: value.database_name,
    username: value.username, ssl_mode: value.ssl_mode, updated_at: new Date().toISOString(),
    // Datos nuevos: la prueba anterior ya no vale.
    last_test_at: null, last_test_ok: null, last_test_message: null,
    ...(password_enc ? { password_enc } : {}),
  };
  const { error } = id
    ? await db.from("db_connections").update(row).eq("id", id).eq("company_id", cid)
    : await db.from("db_connections").insert({ ...row, company_id: cid });
  if (error) {
    const message = error.code === "23505" ? "Ya hay una conexión con ese nombre"
      : error.code === "42P01" ? "Falta ejecutar la migración 0015_conexiones_bd.sql en Supabase"
      : error.code === "42501" ? "Solo la administración puede hacer esto" : error.message;
    return { ok: false, message, intent };
  }
  revalidatePath(PATH);
  return back("ok", id ? "Conexión actualizada" : "Conexión guardada");
}

/** «Probar» desde la lista: usa los datos guardados y deja el resultado en la fila. */
export async function testSavedConnection(f: FormData) {
  const { db, cid } = await admin();
  const id = String(f.get("id") ?? "");
  const { data, error } = await db.from("db_connections")
    .select("host, port, database_name, username, password_enc, ssl_mode").eq("id", id).eq("company_id", cid).maybeSingle();
  if (error || !data) back("error", "No se encontró la conexión");
  let password: string;
  try { password = decryptSecret(data!.password_enc as string); }
  catch (e) { return back("error", (e as Error).message); }
  const r = await testPgConnection({ ...(data as any), port: Number(data!.port), password });
  await recordTest(db, cid, id, r);
  revalidatePath(PATH);
  back(r.ok ? "ok" : "error", r.message);
}

export async function deleteConnection(f: FormData) {
  const { db, cid } = await admin();
  const { error } = await db.from("db_connections").delete().eq("id", String(f.get("id") ?? "")).eq("company_id", cid);
  if (error) back("error", error.message);
  revalidatePath(PATH);
  back("ok", "Conexión eliminada");
}
