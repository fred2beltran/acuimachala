import { requireCompany } from "@/lib/data";
import CampoClient, { type OpenCycle } from "./CampoClient";

export const dynamic = "force-dynamic";

export default async function CampoPage() {
  const { supabase, membership } = await requireCompany();
  const { data } = await supabase
    .from("cycles")
    .select("id, stocking_date, ponds(name)")
    .eq("company_id", membership.company_id)
    .is("closed_at", null)
    .order("stocking_date");
  const cycles: OpenCycle[] = (data ?? []).map((c: any) => ({ id: c.id, pond: c.ponds?.name ?? "Piscina", stocking_date: c.stocking_date }));
  return <CampoClient companyId={membership.company_id} cycles={cycles} />;
}
