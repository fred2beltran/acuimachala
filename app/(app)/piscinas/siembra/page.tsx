import type { Metadata } from "next";
import Link from "next/link";
import { requireCompany } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import { loadWarehouseStock } from "@/lib/inventario-erp";
import { larvaItems } from "@/lib/siembra";
import { SiembraForm, type PondOption } from "./SiembraForm";

export const metadata: Metadata = { title: "Siembra" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Siembra simplificada: larva de la bodega del ERP (línea 01-ACTIVOS BIOLOGICOS) a una piscina sin corrida. */
export default async function SiembraPage({ searchParams }: { searchParams: Promise<{ piscina?: string }> }) {
  const { piscina } = await searchParams;
  const { supabase: db, membership, connectionId } = await requireCompany();
  const cid = membership.company_id;
  if (membership.role !== "admin") {
    return <div className="panel empty"><h1>Siembra</h1><p>Solo la administración registra siembras.</p></div>;
  }

  const whQ = db.from("warehouses").select("id, name, erp_code, farm_id, active").eq("company_id", cid).eq("active", true);
  const perQ = db.from("cost_periods").select("period").eq("company_id", cid).neq("status", "abierto");
  const [whRes, farmsRes, pondsRes, periodsRes] = await Promise.all([
    (connectionId ? whQ.eq("connection_id", connectionId) : whQ).order("name"),
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    db.from("ponds").select("id, name, hectares, farm_id, cycles(id, closed_at, start_date, stocking_date)").eq("company_id", cid),
    connectionId ? perQ.eq("connection_id", connectionId) : perQ,
  ]);
  if (whRes.error?.code === "42P01") {
    return <div className="panel empty"><h1>Siembra</h1><p>Falta ejecutar la migración <code>0018_descargo_alimento.sql</code> en Supabase.</p></div>;
  }

  const farms = ((farmsRes.data ?? []) as { id: string; code: string; name: string }[]).map((f) => ({ id: f.id, label: f.name }));
  const warehouses = ((whRes.data ?? []) as { id: string; name: string; erp_code: string; farm_id: string | null }[])
    .map((w) => ({ id: w.id, label: `${w.name} (${w.erp_code})`, farm_id: w.farm_id }));
  // Piscinas con la corrida iniciada y sin sembrar (la siembra va a esa corrida) o sin corrida abierta.
  type Row = { id: string; name: string; hectares: number; farm_id: string | null; cycles: { closed_at: string | null; start_date: string; stocking_date: string | null }[] | null };
  const openOf = (p: Row) => (p.cycles ?? []).find((c) => c.closed_at == null);
  const ponds: PondOption[] = ((pondsRes.data ?? []) as Row[])
    .filter((p) => !openOf(p)?.stocking_date)
    .map((p) => ({ id: p.id, name: p.name, hectares: Number(p.hectares), farm_id: p.farm_id, start_date: openOf(p)?.start_date ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));
  const closedPeriods = ((periodsRes.data ?? []) as { period: string }[]).map((p) => p.period.slice(0, 7));

  const pond = ponds.find((p) => p.id === piscina);
  const warehouseId = warehouses.length === 1 ? warehouses[0].id : "";
  let initialStock: { items: any[]; at: string } | { error: string } | null = null;
  if (warehouseId) {
    const r = await loadWarehouseStock(db, cid, warehouseId, undefined, connectionId);
    initialStock = r.ok ? { items: larvaItems(r.items), at: new Date().toISOString() } : { error: r.message };
  }

  if (ponds.length === 0) {
    return (
      <div className="panel empty">
        <h1>Siembra</h1>
        <p>Todas las piscinas ya están sembradas. Cierra una corrida o crea una piscina nueva para sembrar.</p>
        <Link className="btn" href="/piscinas">Ir a Piscinas</Link>
      </div>
    );
  }

  return (
    <SiembraForm
      companyId={cid}
      companyName={membership.companies.name}
      today={dayIn()}
      warehouses={warehouses}
      farms={farms}
      ponds={ponds}
      closedPeriods={closedPeriods}
      initialStock={initialStock}
      initial={{
        date: dayIn(), warehouse_id: warehouseId, farm_id: pond?.farm_id ?? (warehouses.length === 1 ? warehouses[0].farm_id ?? "" : ""),
        pond_id: pond?.id ?? "", item_code: "", qty: "", larvae: "", weight_g: "", hatchery: "",
      }}
    />
  );
}
