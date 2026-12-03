import { redirect } from "next/navigation";

/** Campo pasó a Registrar (registro por acción). Se conserva la dirección para enlaces y accesos guardados. */
export default async function CampoPage({ searchParams }: { searchParams: Promise<{ ciclo?: string }> }) {
  const { ciclo } = await searchParams;
  redirect(`/registrar?accion=alimento${ciclo ? `&ciclo=${encodeURIComponent(ciclo)}` : ""}`);
}
