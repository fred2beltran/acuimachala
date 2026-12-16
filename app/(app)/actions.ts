"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { COMPANY_COOKIE, requireCompany } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import { pushCostCentersAfterChange } from "@/lib/centros-erp";
import { checkHarvestInErp, sendHarvestToErp, voidHarvestInErp } from "@/lib/descargos-erp";
import { pushEntriesAfterSave } from "@/lib/diarios-erp";
import { buildRecord, docLabel, isMissingColumn, needsSamplingMigration, RECORD_LABEL, SAMPLING_MIGRATION_MSG, withoutDetail, type RecordKind } from "@/lib/registro";

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return v == null || String(v).trim() === "" ? null : String(v).trim();
};
const n = (f: FormData, k: string) => {
  const v = str(f, k);
  return v == null ? null : Number(v.replace(",", "."));
};
function fail(path: string, message: string, extra = ""): never {
  redirect(`${path}?error=${encodeURIComponent(message)}${extra}`);
}
/** Mensajes de la base de datos en palabras simples. */
function friendly(error: { code?: string; message: string }): string {
  if (needsSamplingMigration(error)) return SAMPLING_MIGRATION_MSG;
  if (error.message.includes("cycles_stocking_after_start")) return "La siembra no puede ser antes del inicio de la corrida.";
  if (error.message.includes("cycles_close_after_start")) return "El cierre no puede ser antes del inicio de la corrida.";
  if (error.message.includes("ponds_farm_number")) return "Esa camaronera ya tiene una piscina con ese número.";
  if (error.message.includes("ponds_number_range")) return "El número de la piscina va de 1 a 999.";
  if (error.code === "23514" && /pre-criadero|piscinas van/.test(error.message)) return error.message;
  if (error.message.includes("kind") && (error.code === "42703" || error.code === "PGRST204")) return "Falta ejecutar la migración 0034_precriaderos_transferencias.sql en Supabase.";
  switch (error.code) {
    case "42501": return "Tu usuario no tiene permiso para hacer esto. Pide ayuda al administrador.";
    case "23505": return "Ese registro ya existe.";
    case "23514": return "Algún valor está fuera de lo permitido. Revisa los números.";
    case "23502": return "Falta llenar un dato obligatorio.";
    case "22P02": case "22007": case "22008": return "Algún dato no tiene el formato correcto. Revisa números y fechas.";
    default: return error.message;
  }
}

export async function createPond(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const { error } = await supabase.from("ponds").insert({
    company_id: membership.company_id,
    name: str(f, "name"),
    hectares: n(f, "hectares"),
    // Número de la piscina en el centro de costo (1.80.002); sin escribirlo sale del nombre (migración 0033).
    ...(n(f, "number") != null ? { number: n(f, "number") } : {}),
    // Piscina de engorde (001-499) o pre-criadero (501-599), migración 0034.
    ...(str(f, "kind") === "precriadero" ? { kind: "precriadero" } : {}),
    // Una piscina nueva no tiene ciclo: queda Activa recién al sembrarla.
    status: str(f, "status") === "seca" ? "seca" : "preparacion",
    // Camaronera (migración 0009); sin elegir, la base pone la única que haya.
    ...(str(f, "farm_id") ? { farm_id: str(f, "farm_id") } : {}),
  });
  if (error) fail("/piscinas", error.code === "23505" && !error.message.includes("number") ? "Ya existe una piscina con ese nombre en esa camaronera" : friendly(error), "&form=piscina");
  // Piscina o pre-criadero al ERP si el envío está activo (migración 0041).
  await pushCostCentersAfterChange(supabase, membership.company_id);
  revalidatePath("/piscinas");
  redirect(`/piscinas?ok=${encodeURIComponent(`Piscina ${str(f, "name")} creada`)}`);
}

export async function updatePond(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const id = str(f, "id") ?? "";
  const back = "/piscinas";
  const extra = `&form=editar&editar=${id}`;
  if (membership.role !== "admin") fail(back, "Solo la administración puede editar piscinas.", extra);
  // "Activa" sigue al ciclo sembrado: con corrida abierta y sembrada queda Activa; si no, En preparación o Seca.
  const { data: open } = await supabase.from("cycles").select("id").eq("pond_id", id).is("closed_at", null).not("stocking_date", "is", null).limit(1);
  const status = open?.length ? "activa" : str(f, "status") === "seca" ? "seca" : "preparacion";
  const { error } = await supabase.from("ponds").update({
    name: str(f, "name"),
    hectares: n(f, "hectares"),
    status,
    ...(str(f, "farm_id") ? { farm_id: str(f, "farm_id") } : {}),
    ...(n(f, "number") != null ? { number: n(f, "number") } : {}),
    ...(str(f, "kind") ? { kind: str(f, "kind") === "precriadero" ? "precriadero" : "piscina" } : {}),
  }).eq("id", id).eq("company_id", membership.company_id);
  if (error) fail(back, error.code === "23505" && !error.message.includes("number") ? "Ya existe una piscina con ese nombre en esa camaronera" : friendly(error), extra);
  await pushCostCentersAfterChange(supabase, membership.company_id);
  revalidatePath("/piscinas");
  revalidatePath("/costos", "layout");
  redirect(`/piscinas?ok=${encodeURIComponent(`Piscina ${str(f, "name")} actualizada`)}`);
}

/**
 * Inicia corridas con su fecha de inicio (empieza la preparación): una o varias piscinas a la vez, desde Corridas.
 * La base crea el centro de costo 1.NN.PPP.AAMM y las etapas .10 a .90 de cada una (migración 0033); si una
 * piscina no puede, no se crea ninguna. La fecha de inicio no se cambia después.
 */
export async function startCycle(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const pondIds = [...new Set(f.getAll("pond_id").map(String).filter(Boolean))];
  const back = "/corridas";
  const extra = `&nueva=1${pondIds.length === 1 ? `&piscina=${pondIds[0]}` : ""}`;
  if (membership.role !== "admin") fail(back, "Solo la administración inicia corridas.", extra);
  if (!pondIds.length) fail(back, "Marca al menos una piscina.", extra);
  const start = str(f, "start_date");
  if (!start) fail(back, "Escribe la fecha de inicio.", extra);
  if (start > dayIn()) fail(back, "La fecha de inicio no puede ser futura.", extra);
  const { data, error } = await supabase.from("cycles")
    .insert(pondIds.map((pond_id) => ({ company_id: membership.company_id, pond_id, start_date: start })))
    .select("id");
  if (error) {
    if (isMissingColumn(error) || error.code === "PGRST204") fail(back, "Falta ejecutar la migración 0033_codificacion_centros_costo.sql en Supabase.", extra);
    fail(back, error.code === "23505" ? "Alguna de esas piscinas ya tiene una corrida abierta." : friendly(error), extra);
  }
  // Corrida y etapas .10 a .90 al ERP si el envío está activo (migración 0041).
  await pushCostCentersAfterChange(supabase, membership.company_id);
  await supabase.from("ponds").update({ status: "preparacion" }).in("id", pondIds).eq("company_id", membership.company_id).neq("status", "preparacion");
  revalidatePath("/piscinas");
  revalidatePath("/corridas");
  revalidatePath("/costos", "layout");
  if (data?.length === 1) redirect(`/ciclos/${data[0].id}?ok=${encodeURIComponent("Corrida iniciada")}`);
  redirect(`/corridas?ok=${encodeURIComponent(`${data?.length ?? pondIds.length} corridas iniciadas`)}`);
}

/** Anula una corrida sin costos ni registros: se borra con sus códigos de centro de costo (migración 0033). */
export async function voidCycle(cycleId: string) {
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") fail(`/ciclos/${cycleId}`, "Solo la administración anula corridas.");
  const { error } = await supabase.rpc("cycle_void", { cyid: cycleId });
  if (error) fail(`/ciclos/${cycleId}`, friendly(error));
  revalidatePath("/piscinas");
  revalidatePath("/corridas");
  revalidatePath("/");
  revalidatePath("/costos", "layout");
  redirect(`/corridas?ok=${encodeURIComponent("Corrida anulada y sus códigos borrados")}`);
}

type Kind = RecordKind;
const KINDS: Kind[] = ["feedings", "water_readings", "samplings", "harvests", "expenses"];
const isKind = (k: string): k is Kind => (KINDS as string[]).includes(k);

/** Ciclo dueño del registro y lo que hace falta para validar. */
async function cycleFor(supabase: Awaited<ReturnType<typeof requireCompany>>["supabase"], cycleId: string) {
  const { data } = await supabase
    .from("cycles")
    .select("company_id, stocking_date, larvae_stocked, ponds(hectares)")
    .eq("id", cycleId)
    .maybeSingle();
  if (!data) return null;
  const pond = data.ponds as unknown as { hectares: number | string } | null;
  return {
    company_id: data.company_id as string,
    ctx: { stockingDate: data.stocking_date as string, larvaeStocked: Number(data.larvae_stocked), hectares: pond ? Number(pond.hectares) : undefined },
  };
}
const values = (f: FormData) => Object.fromEntries([...f.entries()].filter(([k]) => !k.startsWith("$")).map(([k, v]) => [k, String(v)]));

type Db = Awaited<ReturnType<typeof requireCompany>>["supabase"];

/** Cédula de quien envía al ERP (la del ERP en Equipo), o null. */
async function myCedula(supabase: Db, companyId: string, userId: string): Promise<string | null> {
  const { data } = await supabase.from("memberships").select("cedula").eq("company_id", companyId).eq("user_id", userId).maybeSingle();
  return (data as { cedula?: string | null } | null)?.cedula ?? null;
}

/**
 * Cosecha recién guardada o corregida: se envía al ERP en ese momento (antes iba en segundo plano y, si fallaba, nadie
 * se enteraba) y el resultado va en el aviso. `ok` = mensaje de éxito, `error` = la cosecha se guardó pero no llegó.
 */
async function harvestToErpNotice(supabase: Db, companyId: string, userId: string, harvestId: string, saved: string): Promise<{ ok?: string; error?: string }> {
  const r = await sendHarvestToErp(supabase, companyId, harvestId, await myCedula(supabase, companyId, userId));
  revalidatePath("/bodega");
  if (!r.ok) return { error: `${saved}, pero no entró al ERP: ${r.message}` };
  // Después del ingreso 005, el diario de la cosecha (uno por cosecha, Freddy 2026-12-15), si el envío de diarios está activo.
  const d = await pushEntriesAfterSave(supabase, companyId, userId, { source: "cosecha", sourceId: harvestId });
  revalidatePath("/diarios");
  if (d && !d.ok) return { error: `${saved}. ERP: ${r.message}, pero su diario no entró: ${d.message}` };
  return { ok: `${saved}. ERP: ${r.message}${d && d.enviados ? `. Diario: ${d.message}` : ""}` };
}
const notice = (n: { ok?: string; error?: string }) => (n.error ? `error=${encodeURIComponent(n.error)}` : `ok=${encodeURIComponent(n.ok ?? "")}`);

export async function addRecord(kind: Kind, cycleId: string, f: FormData) {
  const { supabase, user } = await requireCompany();
  const path = `/ciclos/${cycleId}`;
  const where = `&tab=registrar&form=${kind}`;
  if (!isKind(kind)) fail(path, "Tipo de registro desconocido", where);
  // El registro va a la empresa dueña del ciclo, no a la empresa activa del menú:
  // quien pertenece a dos empresas (p. ej. la suya y la demo) puede abrir ciclos de ambas.
  const cycle = await cycleFor(supabase, cycleId);
  if (!cycle) fail(path, "No se encontró el ciclo", where);
  // Misma validación que en el formulario (lib/registro.ts): aquí solo frenan los errores;
  // los avisos ya se confirmaron en el navegador.
  const built = buildRecord(kind, values(f), cycle.ctx);
  if (!built.row) fail(path, built.error ?? "Revisa los datos", where);
  const base = { company_id: cycle.company_id, cycle_id: cycleId };
  const insert = (row: Record<string, unknown>) => supabase.from(kind).insert({ ...base, ...row }).select("*").single();
  let { data, error } = await insert(built.row);
  // Si las migraciones 0010/0011 aún no se ejecutaron, se guarda sin las columnas nuevas.
  if (error && isMissingColumn(error)) ({ data, error } = await insert(withoutDetail(built.row, kind)));
  if (error) fail(path, friendly(error), where);
  revalidatePath(path);
  revalidatePath("/");
  const num = docLabel(kind, (data as { doc_number?: number } | null)?.doc_number);
  const saved = num ? `Registro ${num} de ${RECORD_LABEL[kind].toLowerCase()} guardado` : `Registro de ${RECORD_LABEL[kind].toLowerCase()} guardado`;
  // Cosecha (0049): entra al ERP como ingreso de producción en ese momento y el aviso dice si llegó.
  const newId = (data as { id?: string } | null)?.id;
  const msg = kind === "harvests" && newId ? await harvestToErpNotice(supabase, cycle.company_id, user.id, newId, saved) : { ok: saved };
  redirect(`${path}?tab=registrar&form=${kind}&${notice(msg)}`);
}

/** Corrige un registro. Quedan en el historial el antes y el después (migración 0011). */
export async function updateRecord(kind: Kind, cycleId: string, f: FormData) {
  const { supabase, user } = await requireCompany();
  const id = str(f, "id") ?? "";
  const path = `/ciclos/${cycleId}`;
  const where = `&tab=historial&editar=${kind}.${id}`;
  if (!isKind(kind)) fail(path, "Tipo de registro desconocido", where);
  const cycle = await cycleFor(supabase, cycleId);
  if (!cycle) fail(path, "No se encontró el ciclo", where);
  const built = buildRecord(kind, values(f), cycle.ctx, { update: true });
  if (!built.row) fail(path, built.error ?? "Revisa los datos", where);
  const update = (row: Record<string, unknown>) =>
    supabase.from(kind).update(row).eq("id", id).eq("cycle_id", cycleId).select("doc_number").maybeSingle();
  let { data, error } = await update(built.row);
  if (error && isMissingColumn(error)) ({ data, error } = await update(withoutDetail(built.row, kind)));
  if (error) fail(path, friendly(error), where);
  // Sin fila actualizada: RLS no lo permitió (pasaron los 2 días o no es suyo).
  if (!data) fail(path, "No puedes editar este registro: solo quien lo registró, durante 2 días, o la administración.", where);
  revalidatePath(path);
  revalidatePath("/");
  const num = docLabel(kind, (data as { doc_number?: number }).doc_number);
  const saved = num ? `Registro ${num} corregido` : `Registro de ${RECORD_LABEL[kind].toLowerCase()} corregido`;
  // Cosecha corregida antes de enviarse (o que dio error): se intenta otra vez y el aviso dice si llegó.
  const msg = kind === "harvests" ? await harvestToErpNotice(supabase, cycle.company_id, user.id, id, saved) : { ok: saved };
  redirect(`${path}?tab=historial&${notice(msg)}`);
}

/** Anula un registro (no se borra: conserva su número y queda en el historial). */
export async function voidRecord(kind: Kind, cycleId: string, f: FormData) {
  const { supabase, membership, user } = await requireCompany();
  const id = str(f, "id") ?? "";
  const reason = str(f, "void_reason");
  const path = `/ciclos/${cycleId}`;
  const where = `&tab=historial&editar=${kind}.${id}`;
  if (!isKind(kind)) fail(path, "Tipo de registro desconocido", where);
  if (!reason) fail(path, "Escribe el motivo de la anulación", where);
  if (kind === "harvests") {
    // Cosecha ya en el ERP (ingreso 005): se anula primero allá; si se contabilizó o el camarón ya salió, no se anula.
    const cycle = await cycleFor(supabase, cycleId);
    const { data: me } = await supabase.from("memberships").select("cedula").eq("company_id", membership.company_id).eq("user_id", user.id).maybeSingle();
    const erp = await voidHarvestInErp(supabase, cycle?.company_id ?? membership.company_id, id, reason, fetch, (me as { cedula?: string | null } | null)?.cedula ?? null);
    if (erp) fail(path, erp, where);
  }
  const { data, error } = await supabase
    .from(kind)
    .update({ voided_at: new Date().toISOString(), void_reason: reason })
    .eq("id", id)
    .eq("cycle_id", cycleId)
    .select("doc_number")
    .maybeSingle();
  if (error) fail(path, isMissingColumn(error) ? "Para anular registros falta ejecutar la migración 0011 en Supabase." : friendly(error), where);
  if (!data) fail(path, "No puedes anular este registro: solo quien lo registró, durante 2 días, o la administración.", where);
  revalidatePath(path);
  revalidatePath("/");
  if (kind === "harvests") { revalidatePath("/diarios"); revalidatePath("/bodega"); }
  redirect(`${path}?tab=historial&ok=${encodeURIComponent(`Registro ${docLabel(kind, data.doc_number)} anulado`)}`);
}

/** Corrida › Costo de las cosechas: envía (o reintenta) una cosecha al ERP. Solo administración. */
export async function sendHarvestErpAction(cycleId: string, f: FormData) {
  const { supabase, membership, user } = await requireCompany();
  const id = str(f, "id") ?? "";
  const path = `/ciclos/${cycleId}`;
  if (membership.role !== "admin") fail(path, "Solo la administración puede enviar una cosecha al ERP");
  const cycle = await cycleFor(supabase, cycleId);
  if (!cycle) fail(path, "No se encontró el ciclo");
  const { data: h } = await supabase.from("harvests").select("doc_number").eq("id", id).eq("cycle_id", cycleId).maybeSingle();
  if (!h) fail(path, "No se encontró la cosecha");
  const msg = await harvestToErpNotice(supabase, cycle.company_id, user.id, id, docLabel("harvests", h.doc_number) || "Cosecha");
  revalidatePath(path);
  redirect(`${path}?${notice(msg)}#costo-cosechas`);
}

/** Corrida › Costo de las cosechas: lee en el ERP (solo lectura) el estado del comprobante de la cosecha. */
export async function checkHarvestErpAction(cycleId: string, f: FormData) {
  const { supabase, membership } = await requireCompany();
  const id = str(f, "id") ?? "";
  const path = `/ciclos/${cycleId}`;
  if (membership.role !== "admin") fail(path, "Solo la administración puede consultar el ERP");
  const cycle = await cycleFor(supabase, cycleId);
  if (!cycle) fail(path, "No se encontró el ciclo");
  const { data: h } = await supabase.from("harvests").select("doc_number").eq("id", id).eq("cycle_id", cycleId).maybeSingle();
  if (!h) fail(path, "No se encontró la cosecha");
  const r = await checkHarvestInErp(supabase, cycle.company_id, id);
  const doc = docLabel("harvests", h.doc_number) || "Cosecha";
  redirect(`${path}?${notice(r.ok ? { ok: `${doc}: ${r.message}` } : { error: `${doc}: ${r.message}` })}#costo-cosechas`);
}

/**
 * Registrar › Cosechas (se graba desde el teléfono, sin pasar por el servidor): después de subir las cosechas, las
 * envía al ERP y devuelve el resultado de cada una para mostrarlo. Solo administración (quien registra cosechas).
 */
export async function sendHarvestsToErpAction(ids: string[]): Promise<{ ok: boolean; message: string }[]> {
  const { supabase, membership, user } = await requireCompany();
  if (membership.role !== "admin" || !Array.isArray(ids) || ids.length === 0) return [];
  const { data } = await supabase.from("harvests").select("id, company_id, doc_number").in("id", ids.slice(0, 50));
  const out: { ok: boolean; message: string }[] = [];
  for (const h of (data ?? []) as { id: string; company_id: string; doc_number: number | null }[]) {
    const r = await sendHarvestToErp(supabase, h.company_id, h.id, await myCedula(supabase, h.company_id, user.id));
    const doc = docLabel("harvests", h.doc_number) || "Cosecha";
    if (!r.ok) { out.push({ ok: false, message: `${doc} se guardó, pero no entró al ERP: ${r.message}` }); continue; }
    const d = await pushEntriesAfterSave(supabase, h.company_id, user.id, { source: "cosecha", sourceId: h.id });
    out.push(d && !d.ok
      ? { ok: false, message: `${doc} en el ERP: ${r.message}, pero su diario no entró: ${d.message}` }
      : { ok: true, message: `${doc} en el ERP: ${r.message}${d && d.enviados ? `. Diario: ${d.message}` : ""}` });
  }
  revalidatePath("/bodega");
  revalidatePath("/diarios");
  return out;
}

/** Vuelve a activar un registro anulado (solo administración). */
export async function restoreRecord(kind: Kind, cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const id = str(f, "id") ?? "";
  const path = `/ciclos/${cycleId}`;
  const where = `&tab=historial&editar=${kind}.${id}`;
  if (!isKind(kind)) fail(path, "Tipo de registro desconocido", where);
  const { data, error } = await supabase.from(kind).update({ voided_at: null }).eq("id", id).eq("cycle_id", cycleId).select("doc_number").maybeSingle();
  if (error) fail(path, friendly(error), where);
  if (!data) fail(path, "Solo la administración puede reactivar un registro anulado.", where);
  revalidatePath(path);
  revalidatePath("/");
  redirect(`${path}?tab=historial&ok=${encodeURIComponent(`Registro ${docLabel(kind, data.doc_number)} reactivado`)}`);
}

/** Corrige los datos de la siembra (fecha, larvas, peso, laboratorio). El costo de larva sale del ERP y no se cambia aquí. */
export async function updateStocking(cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const { error } = await supabase
    .from("cycles")
    .update({
      stocking_date: str(f, "stocking_date"),
      larvae_stocked: n(f, "larvae_stocked"),
      stocking_weight_g: n(f, "stocking_weight_g") ?? 0,
      hatchery: str(f, "hatchery"),
    })
    .eq("id", cycleId);
  if (error) fail(`/ciclos/${cycleId}`, friendly(error), "&tab=registrar&form=siembra");
  revalidatePath(`/ciclos/${cycleId}`);
  revalidatePath("/piscinas");
  revalidatePath("/");
  redirect(`/ciclos/${cycleId}?tab=registrar&form=siembra&ok=${encodeURIComponent("Siembra corregida")}`);
}

export async function closeCycle(cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const { data, error } = await supabase
    .from("cycles")
    .update({ closed_at: str(f, "closed_at") })
    .eq("id", cycleId)
    .select("pond_id")
    .single();
  if (error) fail(`/ciclos/${cycleId}`, friendly(error), "&tab=registrar&form=cierre");
  await supabase.from("ponds").update({ status: "seca" }).eq("id", data.pond_id);
  revalidatePath(`/ciclos/${cycleId}`);
  revalidatePath("/");
  redirect(`/ciclos/${cycleId}?ok=${encodeURIComponent("Ciclo cerrado")}`);
}

/** Mortalidad anormal de la corrida (solo administración, migración 0048): saca su parte del costo a gasto. */
export async function registerMortality(cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const path = `/ciclos/${cycleId}`;
  const where = "&tab=registrar&form=mortalidad";
  const animals = Number(String(f.get("animals") ?? "").replace(/\s|\./g, ""));
  if (!Number.isInteger(animals) || animals <= 0) fail(path, "Escribe los animales perdidos (número entero)", where);
  const { error } = await supabase.rpc("corrida_mortalidad", {
    cyid: cycleId, p: { date: str(f, "date"), animals, reason: str(f, "reason") },
  });
  if (error) fail(path, /corrida_mortalidad/.test(error.message) ? "Falta ejecutar la migración 0048 en Supabase." : friendly(error), where);
  revalidatePath(path);
  revalidatePath("/diarios");
  redirect(`${path}?tab=registrar&form=mortalidad&ok=${encodeURIComponent("Mortalidad anormal registrada y su diario generado")}`);
}

/** Anula una mortalidad anormal (su diario queda anulado y las cosechas sin exportar se vuelven a valorar). */
export async function voidAdjustment(cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const path = `/ciclos/${cycleId}`;
  const where = "&tab=registrar&form=mortalidad";
  const { error } = await supabase.rpc("corrida_ajuste_anular", { aid: str(f, "id"), reason: str(f, "void_reason") });
  if (error) fail(path, friendly(error), where);
  revalidatePath(path);
  revalidatePath("/diarios");
  redirect(`${path}?tab=registrar&form=mortalidad&ok=${encodeURIComponent("Mortalidad anulada")}`);
}

/** Cambia la empresa activa (para quien pertenece a varias). */
export async function switchCompany(f: FormData) {
  const { memberships } = await requireCompany();
  const id = str(f, "company_id");
  if (id && memberships.some((m) => m.company_id === id)) {
    (await cookies()).set(COMPANY_COOKIE, id, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", httpOnly: true });
  }
  redirect("/");
}

/**
 * Cambia la conexión ERP activa de la empresa (inventory_settings.connection_id).
 * Solo administración: aplica de inmediato a toda la empresa (bodega, centros, cosechas y diarios)
 * para evitar cruzar documentos entre dos bases ERP distintas.
 */
export async function switchErpConnection(
  connectionId: string,
): Promise<{ ok: true; name: string; database_name: string } | { ok: false; error: string }> {
  const { supabase, membership } = await requireCompany();
  if (membership.role !== "admin") {
    return { ok: false, error: "Solo la administración puede cambiar la conexión del ERP." };
  }
  const cid = membership.company_id;
  const targetId = String(connectionId ?? "").trim();
  if (!targetId) return { ok: false, error: "Elige una conexión válida." };

  const { data: conn, error: connErr } = await supabase
    .from("db_connections")
    .select("id, name, database_name")
    .eq("id", targetId)
    .eq("company_id", cid)
    .maybeSingle();
  if (connErr || !conn) return { ok: false, error: "No se encontró esa conexión en la empresa." };

  const now = new Date().toISOString();
  const { data: updated, error: updErr } = await supabase
    .from("inventory_settings")
    .update({ connection_id: conn.id, updated_at: now })
    .eq("company_id", cid)
    .select("company_id");
  if (updErr) return { ok: false, error: friendly(updErr) };

  if (!updated?.length) {
    const { error: insErr } = await supabase.from("inventory_settings").insert({
      company_id: cid,
      connection_id: conn.id,
      erp_company: "1",
      erp_branch: "1",
      updated_at: now,
    });
    if (insErr) return { ok: false, error: friendly(insErr) };
  }

  revalidatePath("/", "layout");
  return { ok: true, name: String(conn.name), database_name: String(conn.database_name) };
}
