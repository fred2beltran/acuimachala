import { redirect } from "next/navigation";

/** Todas las configuraciones ERP están centralizadas por conexión en Ajustes › ERP. */
export default function BodegaAjustesPage() {
  redirect("/ajustes/erp?tab=conexion");
}
