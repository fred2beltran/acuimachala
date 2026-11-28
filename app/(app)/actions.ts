"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return v == null || String(v).trim() === "" ? null : String(v).trim();
};
const n = (f: FormData, k: string) => {
  const v = str(f, k);
  return v == null ? null : Number(v.replace(",", "."));
};
function fail(path: string, message: string): never {
  redirect(`${path}?error=${encodeURIComponent(message)}`);
}

export async function createPond(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const { error } = await supabase.from("ponds").insert({
    company_id: membership.company_id,
    name: str(f, "name"),
    hectares: n(f, "hectares"),
    status: str(f, "status") ?? "preparacion",
  });
  if (error) fail("/piscinas", error.message);
  revalidatePath("/piscinas");
}

export async function startCycle(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const pondId = str(f, "pond_id");
  const { data, error } = await supabase
    .from("cycles")
    .insert({
      company_id: membership.company_id,
      pond_id: pondId,
      stocking_date: str(f, "stocking_date"),
      larvae_stocked: n(f, "larvae_stocked"),
      stocking_weight_g: n(f, "stocking_weight_g") ?? 0,
      larvae_cost: n(f, "larvae_cost") ?? 0,
      hatchery: str(f, "hatchery"),
    })
    .select("id")
    .single();
  if (error) fail("/piscinas", error.code === "23505" ? "Esa piscina ya tiene un ciclo abierto" : error.message);
  await supabase.from("ponds").update({ status: "activa" }).eq("id", pondId!);
  redirect(`/ciclos/${data.id}`);
}

type Kind = "feedings" | "water_readings" | "samplings" | "harvests" | "expenses";

export async function addRecord(kind: Kind, cycleId: string, f: FormData) {
  const { supabase, membership } = await requireCompany();
  const base = { company_id: membership.company_id, cycle_id: cycleId };
  const rows: Record<Kind, Record<string, unknown>> = {
    feedings: { date: str(f, "date"), kg: n(f, "kg"), brand: str(f, "brand"), cost: n(f, "cost") ?? 0 },
    water_readings: {
      taken_at: str(f, "taken_at") ? new Date(str(f, "taken_at")!).toISOString() : undefined,
      oxygen_mg_l: n(f, "oxygen_mg_l"),
      ph: n(f, "ph"),
      temp_c: n(f, "temp_c"),
      salinity_ppt: n(f, "salinity_ppt"),
      water_exchange_pct: n(f, "water_exchange_pct"),
    },
    samplings: {
      date: str(f, "date"),
      avg_weight_g: n(f, "avg_weight_g"),
      estimated_population: n(f, "estimated_population"),
      mortality_count: n(f, "mortality_count") ?? 0,
      notes: str(f, "notes"),
    },
    harvests: { date: str(f, "date"), pounds: n(f, "pounds"), avg_weight_g: n(f, "avg_weight_g"), price_per_lb: n(f, "price_per_lb") ?? 0, buyer: str(f, "buyer") },
    expenses: { date: str(f, "date"), category: str(f, "category"), amount: n(f, "amount"), note: str(f, "note") },
  };
  const { error } = await supabase.from(kind).insert({ ...base, ...rows[kind] });
  const path = `/ciclos/${cycleId}`;
  if (error) fail(path, error.code === "42501" ? "Tu usuario no tiene permiso para este registro" : error.message);
  revalidatePath(path);
}

export async function closeCycle(cycleId: string, f: FormData) {
  const { supabase } = await requireCompany();
  const { data, error } = await supabase
    .from("cycles")
    .update({ closed_at: str(f, "closed_at") })
    .eq("id", cycleId)
    .select("pond_id")
    .single();
  if (error) fail(`/ciclos/${cycleId}`, error.message);
  await supabase.from("ponds").update({ status: "seca" }).eq("id", data.pond_id);
  revalidatePath(`/ciclos/${cycleId}`);
}
