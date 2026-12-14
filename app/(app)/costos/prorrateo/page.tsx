import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Flash } from "@/components/Flash";
import { requireCompany, today } from "@/lib/data";
import { parsePeriod } from "@/lib/costos";
import { costsReady, periodStatus } from "@/lib/costos-data";
import { CostosHead, MissingMigration } from "../CostosHead";
import { DescargosPorProrratear, type ProSearch } from "./Descargos";
import { LiquidacionCif, type LiqSearch } from "./LiquidacionCif";

export const metadata: Metadata = { title: "Prorrateo de costos" };

type Search = ProSearch & LiqSearch & { periodo?: string; ok?: string; error?: string };

/** Prorrateo: solo el de los descargos sin centro de costo (el prorrateo por reglas se quitó en 0039). */
export default async function ProrrateoPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Prorrateo</h1><MissingMigration /></>;
  const cid = membership.company_id;
  const [status, farmsRes] = await Promise.all([
    periodStatus(db, cid, period),
    db.from("farms").select("id, name").eq("company_id", cid).order("code"),
  ]);
  const here = `/costos/prorrateo?periodo=${period.slice(0, 7)}`;

  return (
    <>
      <CostosHead active="/costos/prorrateo" title="Prorrateo" sub="Reparte los descargos sin centro de costo y liquida los costos indirectos (CIF) a las corridas" period={period} status={status} today={day} />
      <Flash ok={sp.ok} error={sp.error} />
      <DescargosPorProrratear db={db} cid={cid} sp={sp} today={day} farms={(farmsRes.data ?? []) as { id: string; name: string }[]} here={here} />
      <LiquidacionCif db={db} cid={cid} sp={sp} today={day} farms={(farmsRes.data ?? []) as { id: string; name: string }[]} here={here} />
    </>
  );
}
