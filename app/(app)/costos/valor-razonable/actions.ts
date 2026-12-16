"use server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { pushEntriesAfterSave } from "@/lib/diarios-erp";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";

const PATH = "/costos/valor-razonable";

const withMsg = (key: "ok" | "error", msg: string) => `${PATH}?${key}=${encodeURIComponent(msg)}`;

function friendly(e: { code?: string; message: string }) {
  if (e.code === "PGRST202" || e.code === "42883" || e.code === "42P01") {
    return "Falta ejecutar la migración 0060_valor_razonable_nic41.sql en Supabase.";
  }
  if (e.code === "42501") return "Solo la administración puede hacer esto.";
  return e.message;
}

async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id, uid: ctx.user.id, connectionId: ctx.connectionId };
}

export async function crearValorRazonable(f: FormData) {
  const { db, cid, uid, connectionId } = await admin();
  const date = String(f.get("date") ?? "").trim();
  const note = String(f.get("note") ?? "").trim();
  const rawLines = String(f.get("lines_json") ?? "[]");
  let lines: unknown[];
  try {
    lines = JSON.parse(rawLines);
    if (!Array.isArray(lines)) lines = [];
  } catch {
    redirect(withMsg("error", "No se pudieron leer las líneas de valuación."));
  }

  const { error } = await db.rpc("crear_valor_razonable", {
    cid,
    p: { connection_id: connectionId, date, note, lines },
  });
  if (error) redirect(withMsg("error", friendly(error)));
  // Integración en línea: su asiento va al ERP de la conexión activa después de responder.
  after(() => pushEntriesAfterSave(db, cid, uid, { source: "valor_razonable", connectionId }));
  revalidatePath(PATH);
  revalidatePath("/diarios");
  redirect(withMsg("ok", "Valuación a Valor Razonable (NIC 41) registrada y diario generado en Diarios"));
}

export async function anularValorRazonable(f: FormData) {
  const { db } = await admin();
  const id = String(f.get("id") ?? "").trim();
  const motivo = String(f.get("motivo") ?? "").trim();
  const { error } = await db.rpc("anular_valor_razonable", { vid: id, reason: motivo });
  if (error) redirect(withMsg("error", friendly(error)));
  revalidatePath(PATH);
  revalidatePath("/diarios");
  redirect(withMsg("ok", "Valuación anulada y su diario marcado como anulado"));
}
