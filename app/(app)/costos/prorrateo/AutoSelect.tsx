"use client";

/**
 * Lista que vuelve a calcular la pantalla al elegir (envía su formulario GET): al cambiar «Va a» o la
 * camaronera aparecen enseguida las piscinas o los centros CIF que corresponden, sin pulsar Ver reparto.
 */
export function AutoSelect(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} onChange={(e) => e.currentTarget.form?.requestSubmit()} />;
}
