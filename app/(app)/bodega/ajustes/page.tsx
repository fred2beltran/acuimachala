import { redirect } from "next/navigation";

/** Los ajustes del descargo pasaron a Ajustes generales. */
export default function BodegaAjustesPage() {
  redirect("/ajustes#descargo-bodega");
}
