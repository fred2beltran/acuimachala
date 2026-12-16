"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { switchErpConnection } from "@/app/(app)/actions";
import { erpConnectionEndpoint, erpConnectionTone, type ErpConnectionSummary } from "@/lib/conexiones";

type Props = {
  connections: ErpConnectionSummary[];
  isAdmin: boolean;
};

/**
 * Barra superior contextual fija en cada ventana: identifica de un vistazo (color, nombre y base de datos)
 * con qué ERP está trabajando la empresa y ofrece a administradores el botón «Cambiar conexión» al lado derecho.
 */
export function ErpConnectionBar({ connections, isAdmin }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const active = connections.find((c) => c.is_active) ?? null;
  const tone = erpConnectionTone(connections, active?.id ?? null);
  const canSwitch = isAdmin && connections.length > 1;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  if (!active && !isAdmin) return null;

  function choose(c: ErpConnectionSummary) {
    if (c.is_active || pending) { setOpen(false); return; }
    const warnTest = c.last_test_ok === false
      ? "\n\nAviso: la última prueba de esta conexión falló. Verifica PERMITIR en el agente y pulsa Probar en Ajustes › Conexiones."
      : c.last_test_ok == null
        ? "\n\nAviso: esta conexión aún no ha sido probada en Ajustes › Conexiones."
        : "";
    const ok = window.confirm(
      `¿Cambiar la conexión ERP activa de la empresa a «${c.name}» (${c.database_name} · ${c.host}:${c.port})?\n\n` +
      `El cambio aplica a todos los usuarios y módulos (Bodega, Centros de costo, Cosechas y Diarios).${warnTest}`,
    );
    if (!ok) return;
    setOpen(false);
    setFeedback(null);
    startTransition(async () => {
      const res = await switchErpConnection(c.id);
      if (!res.ok) {
        setFeedback({ text: res.error, error: true });
        return;
      }
      setFeedback({ text: `Conexión activa: ${res.name} (${res.database_name})` });
      router.refresh();
    });
  }

  return (
    <div className={`erp-bar erp-bar--${tone} no-print`} role="region" aria-label="Conexión ERP activa">
      <div className="erp-bar-info">
        <span className="erp-bar-dot" aria-hidden="true" />
        <span className="erp-bar-label">Conexión ERP</span>
        {active ? (
          <>
            <strong className="erp-bar-name">{active.name}</strong>
            <code className="erp-bar-db" title={erpConnectionEndpoint(active)}>{active.database_name}</code>
            <span className="erp-bar-host hide-sm">{active.host}:{active.port}</span>
            {active.last_test_ok === false && (
              <Link href="/ajustes#conexiones" className="erp-bar-warn" title="La última prueba falló: revisa Ajustes › Conexiones">
                Sin validar
              </Link>
            )}
          </>
        ) : (
          <strong className="erp-bar-name">Sin conexión configurada</strong>
        )}
        {feedback && (
          <span className={`erp-bar-msg${feedback.error ? " is-error" : ""}`} role="status">
            {feedback.text}
          </span>
        )}
      </div>

      <div className="erp-bar-actions" ref={boxRef}>
        {canSwitch ? (
          <>
            <button
              type="button"
              className="erp-bar-btn"
              aria-expanded={open}
              aria-haspopup="menu"
              disabled={pending}
              onClick={() => setOpen((v) => !v)}
            >
              {pending ? "Cambiando…" : "Cambiar conexión"}
              <span aria-hidden="true" className="erp-bar-caret">{open ? "▴" : "▾"}</span>
            </button>
            {open && (
              <div className="erp-bar-menu" role="menu" aria-label="Elegir conexión ERP">
                <p className="erp-bar-menu-head">Conexiones ERP de la empresa</p>
                {connections.map((c) => {
                  const cTone = erpConnectionTone(connections, c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={c.is_active}
                      className={`erp-bar-opt${c.is_active ? " is-active" : ""}`}
                      onClick={() => choose(c)}
                    >
                      <span className={`erp-bar-dot erp-dot--${cTone}`} aria-hidden="true" />
                      <span className="erp-bar-opt-main">
                        <span className="erp-bar-opt-title">
                          <strong>{c.name}</strong>
                          {c.is_active && <span className="erp-bar-tag">Activa</span>}
                        </span>
                        <span className="erp-bar-opt-sub">{erpConnectionEndpoint(c)}</span>
                      </span>
                      <span className={`erp-bar-state ${c.last_test_ok === true ? "ok" : c.last_test_ok === false ? "fail" : "pend"}`}>
                        {c.last_test_ok === true ? "Correcta" : c.last_test_ok === false ? "Falló" : "Sin probar"}
                      </span>
                    </button>
                  );
                })}
                <div className="erp-bar-menu-foot">
                  <Link href="/ajustes#conexiones" onClick={() => setOpen(false)}>Administrar conexiones…</Link>
                </div>
              </div>
            )}
          </>
        ) : isAdmin ? (
          <Link href="/ajustes#conexiones" className="erp-bar-btn">Conexiones</Link>
        ) : null}
      </div>
    </div>
  );
}
