import type { Metadata } from "next";
import { requireCompany } from "@/lib/data";
import { loadActionData } from "@/lib/acciones-data";
import { rangesOf } from "@/lib/series";
import RegistrarClient from "./RegistrarClient";

export const metadata: Metadata = { title: "Registrar" };
export const dynamic = "force-dynamic";

/**
 * Registro por acción: Alimento, Muestreos, Agua y Cosechas en una sola pantalla (?accion=).
 * Es una sola página para que el service worker la guarde y funcione sin señal en todas las acciones;
 * la acción, la piscina (?ciclo=) y los filtros se leen en el navegador.
 */
export default async function RegistrarPage() {
  const { supabase, membership, connectionId, connectionCode } = await requireCompany();
  const { cycles, farms } = await loadActionData(supabase, membership.company_id, connectionId);
  return (
    <RegistrarClient
      companyId={membership.company_id}
      companyName={membership.companies.name}
      connectionId={connectionId}
      connectionCode={connectionCode}
      cycles={cycles}
      farms={farms}
      ranges={rangesOf(membership.companies)}
      isAdmin={membership.role === "admin"}
    />
  );
}
