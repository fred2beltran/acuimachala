"use client";
// Formulario de una conexión PostgreSQL. La contraseña guardada nunca llega aquí:
// al editar, el campo va vacío y se mantiene la anterior si no se escribe otra.
import { useActionState, useState } from "react";
import { connectionFormAction, type ConnFormState } from "./conexiones-actions";
import { CONN_MODES, SSL_MODES, type ConnMode, type SslMode } from "@/lib/conexiones";
import { IconAlert, IconCheck } from "@/components/icons";

export type ConnectionView = {
  id: string; name: string; code?: string | null; host: string; port: number; database_name: string; username: string; ssl_mode: SslMode;
  mode?: ConnMode; agent_url?: string | null; cf_access_client_id?: string | null;
  /** Solo dice si hay un secreto guardado; el valor nunca llega aquí. */
  has_agent_key?: boolean; has_cf_secret?: boolean;
};

/** `agentCols`: la migración 0016 está aplicada y se puede elegir el modo agente. */
export function ConnectionForm({ initial, agentCols, returnTo = "/ajustes/erp" }: { initial?: ConnectionView; agentCols: boolean; returnTo?: string }) {
  const [state, action, pending] = useActionState<ConnFormState, FormData>(connectionFormAction, null);
  const [intent, setIntent] = useState<"probar" | "guardar">("guardar");
  const [v, setV] = useState({
    name: initial?.name ?? "",
    code: initial?.code ?? "",
    host: initial?.host ?? "",
    port: String(initial?.port ?? 5432),
    database_name: initial?.database_name ?? "",
    username: initial?.username ?? "",
    password: "",
    ssl_mode: initial?.ssl_mode ?? ("disable" as SslMode),
    mode: initial?.mode ?? ("directa" as ConnMode),
    agent_url: initial?.agent_url ?? "",
    agent_key: "",
    cf_access_client_id: initial?.cf_access_client_id ?? "",
    cf_access_secret: "",
  });
  const agente = v.mode === "agente";
  // Si se cambia a modo agente, la clave guardada solo sirve si ya era una conexión por agente.
  const keepKey = initial?.mode === "agente" && initial.has_agent_key;
  const keepCf = initial?.mode === "agente" && initial.has_cf_secret && v.cf_access_client_id === (initial.cf_access_client_id ?? "");
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((p) => ({ ...p, [k]: e.target.value }));

  return (
    <form action={action} className="form-stack conn-form" autoComplete="off">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      <input type="hidden" name="return_to" value={returnTo} />
      {agentCols && <input type="hidden" name="has_agent_cols" value="1" />}
      <div className="form-row">
        <label>Nombre<input name="name" value={v.name} onChange={set("name")} placeholder="Ej. AZ o PL" maxLength={80} required /></label>
        <label>Prefijo (código)
          <input name="code" value={v.code} onChange={set("code")} placeholder="AZ / PL" maxLength={6} pattern="[A-Za-z0-9]{2,6}" style={{ textTransform: "uppercase" }} />
          <span className="field-hint">Prefijo de secuenciales (ej. PL-DA-000001).</span>
        </label>
      </div>
      {agentCols && (
        <fieldset className="conn-mode">
          <legend>Tipo de conexión</legend>
          {CONN_MODES.map((m) => (
            <label key={m.value} className="choice">
              <input type="radio" name="mode" value={m.value} checked={v.mode === m.value} onChange={set("mode")} />
              <span>{m.label}</span>
            </label>
          ))}
          <span className="field-hint">
            {agente
              ? "La app llama por HTTPS al agente instalado en tu red (vía túnel de Cloudflare) y él se conecta al PostgreSQL."
              : "La app se conecta directo al PostgreSQL. Desde la app publicada solo sirve si el servidor tiene IP pública."}
          </span>
        </fieldset>
      )}
      {agente && (
        <div className="conn-agent form-stack">
          <label>URL del agente<input name="agent_url" value={v.agent_url} onChange={set("agent_url")} type="url" placeholder="https://agente.tudominio.com" autoCapitalize="none" spellCheck={false} required /></label>
          <label>Clave del agente
            <input name="agent_key" type="password" value={v.agent_key} onChange={set("agent_key")} autoComplete="new-password" required={!keepKey} placeholder={keepKey ? "••••••••" : "CLAVE_AGENTE del archivo .env"} />
            {keepKey && <span className="field-hint">Déjala vacía para mantener la guardada</span>}
          </label>
          <div className="form-row">
            <label>Cloudflare Access: Client ID <span className="unit">opcional</span>
              <input name="cf_access_client_id" value={v.cf_access_client_id} onChange={set("cf_access_client_id")} autoCapitalize="none" spellCheck={false} />
            </label>
            <label>Client Secret
              <input name="cf_access_secret" type="password" value={v.cf_access_secret} onChange={set("cf_access_secret")} autoComplete="new-password" placeholder={keepCf ? "••••••••" : undefined} disabled={!v.cf_access_client_id} />
              {keepCf && <span className="field-hint">Vacío mantiene el guardado</span>}
            </label>
          </div>
        </div>
      )}
      <div className="form-row conn-host">
        <label>{agente ? "Servidor PostgreSQL (visto desde el agente)" : "Servidor (IP o nombre)"}<input name="host" value={v.host} onChange={set("host")} placeholder="10.100.46.32" inputMode="url" autoCapitalize="none" spellCheck={false} required /></label>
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
          {state.ok ? <IconCheck /> : <IconAlert />} <span>{state.message}</span>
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
