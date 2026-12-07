"use client";
import { useState } from "react";

/**
 * Número (2 dígitos) y nombre de la camaronera, con la vista previa de su código y su nombre en los centros de costo.
 * Avisa antes de grabar si el número ya está usado en la empresa.
 */
export function CamaroneraFields({ taken, code: code0 = "", name: name0 = "" }: { taken: string[]; code?: string; name?: string }) {
  const [code, setCode] = useState(code0);
  const [name, setName] = useState(name0);
  const ok = /^[0-9]{2}$/.test(code) && code !== "00";
  const dup = ok && code !== code0 && taken.includes(code);
  return (
    <>
      <label>Número (2 dígitos)
        <input name="code" required pattern="[0-9]{2}" maxLength={2} inputMode="numeric" placeholder="80" autoComplete="off" autoFocus={!code0}
          value={code} aria-invalid={dup || undefined} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 2))} />
      </label>
      <label>Nombre<input name="name" placeholder={ok ? `Camaronera ${code}` : "Camaronera 80"} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></label>
      {ok && (
        <p className={dup ? "small-note error" : "small-note muted"} role="status">
          {dup ? `Ya existe la camaronera ${code}.` : <>Código <b>1.{code}</b> · sus piscinas serán 1.{code}.001, 1.{code}.002…; pre-criaderos 1.{code}.501…; indirectos 1.{code}.901 a 905 (se crean solos)</>}
        </p>
      )}
    </>
  );
}
