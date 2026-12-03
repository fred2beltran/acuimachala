import { requireCompany } from "@/lib/data";
import { rangesOf } from "@/lib/series";
import CampoClient, { type OpenCycle } from "./CampoClient";

export const dynamic = "force-dynamic";

export default async function CampoPage() {
  const { supabase, membership } = await requireCompany();
  const { data } = await supabase
    .from("cycles")
    .select("id, stocking_date, larvae_stocked, ponds(name, hectares)")
    .eq("company_id", membership.company_id)
    .is("closed_at", null)
    .order("stocking_date");
  // Último muestreo de cada ciclo, para avisar pesos fuera de la curva de crecimiento.
  const ids = (data ?? []).map((c: any) => c.id);
  const { data: samplings } = ids.length
    ? await supabase.from("samplings").select("cycle_id, date, avg_weight_g").in("cycle_id", ids).order("date", { ascending: false }).limit(2000)
    : { data: [] as { cycle_id: string; date: string; avg_weight_g: number | string }[] };
  const lastOf = new Map<string, { date: string; avg_weight_g: number | string }>();
  for (const s of samplings ?? []) if (!lastOf.has(s.cycle_id)) lastOf.set(s.cycle_id, s);
  const cycles: OpenCycle[] = (data ?? []).map((c: any) => ({
    id: c.id,
    pond: c.ponds?.name ?? "Piscina",
    stocking_date: c.stocking_date,
    larvae_stocked: Number(c.larvae_stocked),
    hectares: Number(c.ponds?.hectares) || undefined,
    last_weight_g: lastOf.has(c.id) ? Number(lastOf.get(c.id)!.avg_weight_g) : null,
    last_sampling_date: lastOf.get(c.id)?.date ?? null,
  }));
  return <CampoClient companyId={membership.company_id} cycles={cycles} ranges={rangesOf(membership.companies)} />;
}
