"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { COMPANY_COOKIE, requireCompany } from "@/lib/data";
import { buildRecord, isMissingColumn, withoutDetail, type RecordKind } from "@/lib/registro";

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
    status: str(f, "status") ?? "preparacion",
    // Camaronera (migración 0009); sin elegir, la base pone la única que haya.
    ...(str(f, "farm_id") ? { farm_id: str(f, "farm_id") } : {}),
  });
  if (error) fail("/piscinas", error.code === "23505" ? "Ya existe una piscina con ese nombre en esa camaronera" : friendly(error), "&form=piscina");
  revalidatePath("/piscinas");
  redirect(`/piscinas?ok=${encodeURIComponent(`Piscina ${str(f, "name")} creada`)}`);
}

export async function updatePond(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const id = str(f, "id") ?? "";
  const back = "/piscinas";
  const extra = `&form=editar&editar=${id}`;
  if (membership.role !== "admin") fail(back, "Solo la administración puede editar piscinas.", extra);
  const { error } = await supabase.from("ponds").update({
    name: str(f, "name"),
    hectares: n(f, "hectares"),
    status: str(f, "status") ?? "preparacion",
    ...(str(f, "farm_id") ? { farm_id: str(f, "farm_id") } : {}),
  }).eq("id", id).eq("company_id", membership.company_id);
  if (error) fail(back, error.code === "23505" ? "Ya existe una piscina con ese nombre en esa camaronera" : friendly(error), extra);
  revalidatePath("/piscinas");
  revalidatePath("/costos", "layout");
  redirect(`/piscinas?ok=${encodeURIComponent(`Piscina ${str(f, "name")} actualizada`)}`);
}

export async function startCycle(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const pondId = str(f, "pond_id");
  const { data: pond } = await supabase.from("ponds").select("company_id").eq("id", pondId ?? "").maybeSingle();
  const { data, error } = await supabase
    .from("cycles")
    .insert({
      company_id: pond?.company_id ?? membership.company_id,
      pond_id: pondId,
      stocking_date: str(f, "stocking_date"),
      larvae_stocked: n(f, "larvae_stocked"),
      stocking_weight_g: n(f, "stocking_weight_g") ?? 0,
      larvae_cost: n(f, "larvae_cost") ?? 0,
      hatchery: str(f, "hatchery"),
    })
    .select("id")
    .single();
  if (error) fail("/piscinas", error.code === "23505" ? "Esa piscina ya tiene un ciclo abierto" : friendly(error), "&form=siembra");
  await supabase.from("ponds").update({ status: "activa" }).eq("id", pondId!);
  redirect(`/ciclos/${data.id}?ok=${encodeURIComponent("Siembra registrada")}`);
}

type Kind = "feedings" | "water_readings" | "samplings" | "harvests" | "expenses";
const SAVED: Record<Kind, string> = { feedings: "Registro de alimentación", water_readings: "Registro de calidad de agua", samplings: "Muestreo", harvests: "Registro de cosecha", expenses: "Gasto" };

export async function addRecord(kind: Kind, cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const path = `/ciclos/${cycleId}`;
  // El registro va a la empresa dueña del ciclo, no a la empresa activa del menú:
  // quien pertenece a dos empresas (p. ej. la suya y la demo) puede abrir ciclos de ambas.
  const { data: cycle } = await supabase
    .from("cycles")
    .select("company_id, stocking_date, larvae_stocked, ponds(hectares)")
    .eq("id", cycleId)
    .maybeSingle();
  const where = `&tab=registrar&form=${kind}`;
  if (!cycle) fail(path, "No se encontró el ciclo", where);
  const base = { company_id: cycle.company_id, cycle_id: cycleId };
  let row: Record<string, unknown>;
  if (kind === "expenses") {
    row = { date: str(f, "date"), category: str(f, "category"), amount: n(f, "amount"), note: str(f, "note") };
  } else {
    // Misma validación que en el formulario (lib/registro.ts): aquí solo frenan los errores;
    // los avisos ya se confirmaron en el navegador.
    const values = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v)]));
    const pond = cycle.ponds as unknown as { hectares: number | string } | null;
    const built = buildRecord(kind as RecordKind, values, {
      stockingDate: cycle.stocking_date,
      larvaeStocked: Number(cycle.larvae_stocked),
      hectares: pond ? Number(pond.hectares) : undefined,
    });
    if (!built.row) fail(path, built.error ?? "Revisa los datos", where);
    row = built.row;
  }
  let { error } = await supabase.from(kind).insert({ ...base, ...row });
  // Si la migración 0010 (detalle del muestreo) aún no se ejecutó, se guarda sin esas columnas.
  if (error && kind === "samplings" && isMissingColumn(error)) ({ error } = await supabase.from(kind).insert({ ...base, ...withoutDetail(row) }));
  if (error) fail(path, friendly(error), where);
  revalidatePath(path);
  revalidatePath("/");
  redirect(`${path}?tab=registrar&form=${kind}&ok=${encodeURIComponent(`${SAVED[kind]} guardado`)}`);
}

/** Corrige los datos de la siembra. El costo de larva del libro (etapa 20) se actualiza solo. */
export async function updateStocking(cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const { error } = await supabase
    .from("cycles")
    .update({
      stocking_date: str(f, "stocking_date"),
      larvae_stocked: n(f, "larvae_stocked"),
      stocking_weight_g: n(f, "stocking_weight_g") ?? 0,
      larvae_cost: n(f, "larvae_cost") ?? 0,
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

/** Cambia la empresa activa (para quien pertenece a varias). */
export async function switchCompany(f: FormData) {
  const { memberships } = await requireCompany();
  const id = str(f, "company_id");
  if (id && memberships.some((m) => m.company_id === id)) {
    (await cookies()).set(COMPANY_COOKIE, id, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", httpOnly: true });
  }
  redirect("/");
}
