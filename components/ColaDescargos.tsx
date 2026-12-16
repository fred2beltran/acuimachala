"use client";
// Descargos de bodega hechos sin señal: quedan en el teléfono y se envían solos cuando vuelve la conexión.
// El servidor lee el stock del ERP en ese momento y solo graba si el saldo alcanza; si no, el descargo
// queda como borrador en la app con el motivo, para revisarlo.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ISSUE_QUEUE_EVENT, issueLabel, issueQueueKey, syncIssueQueue, type QueuedIssue } from "@/lib/bodega";
import { confirmIssueAction } from "@/app/(app)/bodega/actions";

type Notice = { key: string; text: string; href?: string; error?: boolean };

function read(key: string): QueuedIssue[] {
  try { return JSON.parse(localStorage.getItem(key) ?? "[]") as QueuedIssue[]; } catch { return []; }
}
function write(key: string, v: QueuedIssue[]) {
  try { if (v.length) localStorage.setItem(key, JSON.stringify(v)); else localStorage.removeItem(key); } catch { /* sin espacio */ }
}

export function ColaDescargos({
  companyId,
  connectionId,
  connectionCode,
  userId,
}: {
  companyId: string;
  connectionId?: string | null;
  connectionCode?: string | null;
  userId: string;
}) {
  const key = issueQueueKey(companyId, userId, connectionId);
  const [queue, setQueue] = useState<QueuedIssue[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const sync = useCallback(async () => {
    if (running.current || !navigator.onLine) return;
    const all = read(key);
    const todo = all.filter((q) => !q.error && (!q.connectionId || !connectionId || q.connectionId === connectionId));
    if (!todo.length) return;
    running.current = true;
    setBusy(true);
    const { done, remaining } = await syncIssueQueue(todo, (q) =>
      confirmIssueAction(q.id, q.header, q.lines, q.clientId, q.connectionId ?? connectionId ?? null),
    );
    const kept = new Map<string, QueuedIssue>(all.filter((q) => !todo.some((t) => t.clientId === q.clientId)).map((q) => [q.clientId, q]));
    for (const q of remaining) kept.set(q.clientId, q);
    const news: Notice[] = [];
    for (const { q, r } of done) {
      if (r.ok) news.push({ key: q.clientId, text: `${issueLabel(r.doc_number)} grabado: el saldo del ERP alcanzó.` });
      else if (r.id) news.push({ key: q.clientId, error: true, href: `/bodega/descargo/${r.id}`, text: `${issueLabel(r.doc_number)} quedó en borrador, sin grabar: ${r.message}` });
      else kept.set(q.clientId, { ...q, error: r.message });
    }
    // Lo que se escribió mientras se enviaba se conserva.
    for (const q of read(key)) if (!todo.some((t) => t.clientId === q.clientId)) kept.set(q.clientId, q);
    const next = [...kept.values()];
    write(key, next);
    setQueue(next);
    if (news.length) setNotices((n) => [...news, ...n].slice(0, 6));
    running.current = false;
    setBusy(false);
  }, [key, connectionId]);

  useEffect(() => {
    const refresh = () => { setQueue(read(key)); sync(); };
    refresh();
    window.addEventListener("online", refresh);
    window.addEventListener(ISSUE_QUEUE_EVENT, refresh);
    const t = window.setInterval(sync, 60_000);
    return () => { window.removeEventListener("online", refresh); window.removeEventListener(ISSUE_QUEUE_EVENT, refresh); window.clearInterval(t); };
  }, [key, sync]);

  const waiting = queue.filter((q) => !q.error);
  const failed = queue.filter((q) => q.error);
  if (!waiting.length && !failed.length && !notices.length) return null;

  const retry = (clientId: string) => {
    const next = read(key).map((q) => (q.clientId === clientId ? { ...q, error: undefined } : q));
    write(key, next); setQueue(next); sync();
  };
  /** Lleva el descargo al formulario para corregirlo (sale de la cola; queda como copia en el equipo). */
  const openInForm = (q: QueuedIssue) => {
    const connSeg = connectionId ? `.${connectionId}` : "";
    try { localStorage.setItem(`acui.descargo.copia.${companyId}${connSeg}.${userId}.${q.id ?? "nuevo"}`, JSON.stringify({ header: q.header, lines: q.lines, at: q.at })); } catch { /* sin espacio */ }
    const next = read(key).filter((x) => x.clientId !== q.clientId);
    write(key, next); setQueue(next);
    window.location.href = q.id ? `/bodega/descargo/${q.id}` : `/bodega/descargo/nuevo?n=${Date.now()}`;
  };
  const discard = (clientId: string) => {
    if (!window.confirm("¿Descartar este descargo del teléfono? No se grabó, así que no afecta el stock.")) return;
    const next = read(key).filter((q) => q.clientId !== clientId);
    write(key, next); setQueue(next);
  };

  return (
    <div className="cola-descargos" role="status" aria-live="polite">
      {waiting.length > 0 && (
        <p className="flash">
          {waiting.length} descargo{waiting.length === 1 ? "" : "s"} de bodega{connectionCode ? ` (${connectionCode})` : ""} en este teléfono, esperando señal para revisar el saldo del ERP y grabarse.{" "}
          <button type="button" className="link-btn" disabled={busy} onClick={sync}>{busy ? "Enviando…" : "Enviar ahora"}</button>
        </p>
      )}
      {failed.map((q) => (
        <p key={q.clientId} className="flash flash-error">
          Un descargo del {q.header.date} no se pudo enviar: {q.error}{" "}
          <button type="button" className="link-btn" onClick={() => retry(q.clientId)}>Reintentar</button>{" "}
          <button type="button" className="link-btn" onClick={() => openInForm(q)}>Abrir para corregir</button>{" "}
          <button type="button" className="link-btn" onClick={() => discard(q.clientId)}>Descartar</button>
        </p>
      ))}
      {notices.map((n) => (
        <p key={n.key} className={`flash ${n.error ? "flash-error" : "flash-ok"}`}>
          {n.text} {n.href && <Link href={n.href}>Revisar</Link>}{" "}
          <button type="button" className="link-btn" onClick={() => setNotices((x) => x.filter((y) => y.key !== n.key))}>Cerrar</button>
        </p>
      ))}
    </div>
  );
}
