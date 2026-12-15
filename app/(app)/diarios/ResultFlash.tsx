"use client";
import { useEffect, useRef } from "react";
import { Flash } from "@/components/Flash";

/**
 * Resultado de una acción (vista previa, envío, anulación) donde se pulsó, y la página va hasta él (Freddy, 2026-12-15:
 * pulsaba «Vista previa en el ERP» abajo, el aviso salía arriba y no lo veía).
 */
export function ResultFlash({ ok, error }: { ok?: string; error?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [ok, error]);
  if (!ok && !error) return null;
  return <div ref={ref} className="result-flash" tabIndex={-1}><Flash ok={ok} error={error} /></div>;
}
