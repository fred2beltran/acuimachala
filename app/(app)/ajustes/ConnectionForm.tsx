"use client";
// Formulario de una conexión PostgreSQL. La contraseña guardada nunca llega aquí:
// al editar, el campo va vacío y se mantiene la anterior si no se escribe otra.
import { useActionState, useState } from "react";
import { connectionFormAction, type ConnFormState } from "./conexiones-actions";
import { SSL_MODES, type SslMode } from "@/lib/conexiones";

export type ConnectionView = { id: string; name: string; host: string; port: number; database_name: string; username: string; ssl_mode: SslMode };

export function ConnectionForm({ initial }: { initial?: ConnectionView }) {
  const [state, action, pending] = useActionState<ConnFormState, FormData>(connectionFormAction, null);
  const [intent, setIntent] = useState<"probar" | "guardar">("guardar");
  const [v, setV] = useState({
    name: initial?.name ?? "",
    host: initial?.host ?? "",
    port: String(initial?.port ?? 5432),
    database_name: initial?.database_name ?? "",
    username: initial?.username ?? "",
    password: "",
    ssl_mode: initial?.ssl_mode ?? ("disable" as SslMode),
  });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });

  return (
    <form action={action} className="form-stack conn-form" autoComplete="off">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      <label>Nombre<input name="name" value={v.name} onChange={set("name")} placeholder="ERP contable" maxLength={80} required /></label>
      <div className="form-row conn-host">
        <label>Servidor (IP o nombre)<input name="host" value={v.host} onChange={set("host")} placeholder="10.100.46.32" inputMode="url" autoCapitalize="none" spellCheck={false} required /></label>
        <label>Puerto<input name="port" value={v.port} onChange={set("port")} type="number" inputMode="numeric" min={1} max={65535} required /></label>
      </div>
      <label>Base de datos<input name="database_name" value={v.database_name} onChange={set("database_name")} autoCapitalize="none" spellCheck={false} required /></label>
      <div className="form-row">
        <label>Usuario<input name="username" value={v.username} onChange={set("username")} autoCapitalize="none" spellCheck={false} autoComplete="off" required /></label>
        <label>Contraseña
          <input name="password" type="password" value={v.password} onChange={set("password")} autoComplete="new-password" required={!initial} placeholder={initial ? "••••••••" : undefined} />
          {initial && <span className="field-hint">Déjala vacía para mantener la guardada</span>}
        </label>
      </div>
      <label>Cifrado de la conexión
        <select name="ssl_mode" value={v.ssl_mode} onChange={set("ssl_mode")}>
          {SSL_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </label>

      {state && !pending && (
        <p className={`flash ${state.ok ? "flash-ok" : "flash-error"}`} role={state.ok ? "status" : "alert"}>
          {state.ok ? "✓ " : ""}{state.message}
        </p>
      )}

      <div className="form-buttons">
        <button type="submit" name="intent" value="probar" className="secondary" disabled={pending} aria-busy={pending && intent === "probar"} onClick={() => setIntent("probar")}>
          {pending && intent === "probar" ? <><span className="spinner" aria-hidden="true" />Probando…</> : "Probar conexión"}
        </button>
        <button type="submit" name="intent" value="guardar" disabled={pending} aria-busy={pending && intent === "guardar"} onClick={() => setIntent("guardar")}>
          {pending && intent === "guardar" ? <><span className="spinner" aria-hidden="true" />Guardando…</> : initial ? "Guardar cambios" : "Guardar conexión"}
        </button>
      </div>
    </form>
  );
}
