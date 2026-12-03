import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CostForm } from "@/components/CostForm";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt, requireCompany, today } from "@/lib/data";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { parsePeriod, periodEnd, periodLabel } from "@/lib/costos";
import { costsReady, periodStatus } from "@/lib/costos-data";
import { loadCostOptions } from "@/lib/costos-registro";
import { categoryLabel, COST_STAGES, docLabel, FIELDS, PAYMENT_METHODS } from "@/lib/registro";
import { CostosHead, MissingMigration } from "../CostosHead";
import { copyRecurring, restoreCost, saveCost, updateCost, voidCost } from "./actions";

export const metadata: Metadata = { title: "Registro de costos" };

type Search = { periodo?: string; ok?: string; error?: string; nuevo?: string; editar?: string };
type Row = Record<string, any>;
const PAYMENT: Record<string, string> = Object.fromEntries(PAYMENT_METHODS.filter(([v]) => v));
const STAGE: Record<string, string> = Object.fromEntries(COST_STAGES.filter(([v]) => v));

export default async function CostRecordsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") redirect("/");
  const day = today();
  const period = parsePeriod(sp.periodo, day);
  if (!(await costsReady(db))) return <><h1>Registro de costos</h1><MissingMigration /></>;
  const cid = membership.company_id;
  const qp = `periodo=${period.slice(0, 7)}`;
  const here = `/costos/registros?${qp}`;

  const read = (cols: string) =>
    db.from("expenses").select(cols).eq("company_id", cid).gte("date", period).lte("date", periodEnd(period))
      .order("date", { ascending: false }).order("doc_number", { ascending: false });
  let list = await read("*, cycles(ponds(name)), farms(name)");
  if (list.error) list = await read("*, cycles(ponds(name))"); // sin la migración 0013
  const rows = (list.data ?? []) as unknown as Row[];

  let editing = sp.editar ? rows.find((r) => r.id === sp.editar) : undefined;
  if (sp.editar && !editing) editing = ((await db.from("expenses").select("*").eq("id", sp.editar).maybeSingle()).data ?? undefined) as Row | undefined;
  const [status, options, history] = await Promise.all([
    periodStatus(db, cid, period),
    loadCostOptions(db, cid, day.slice(0, 7) === period.slice(0, 7) ? day : periodEnd(period), editing?.cycle_id),
    editing ? db.from("record_history").select("*").eq("record_id", editing.id).order("changed_at", { ascending: false }).limit(50) : null,
  ]);
  const open = status === "abierto";
  const active = rows.filter((r) => !r.voided_at);
  const total = active.reduce((a, r) => a + Number(r.amount), 0);
  const shared = active.filter((r) => !r.cycle_id).reduce((a, r) => a + Number(r.amount), 0);
  const recurring = active.filter((r) => r.recurring).length;
  const prev = new Date(`${period}T00:00:00Z`);
  prev.setUTCMonth(prev.getUTCMonth() - 1);
  const prevLabel = periodLabel(prev.toISOString().slice(0, 10));
  const assignText = (r: Row) => (r.cycle_id ? r.cycles?.ponds?.name ?? "Ciclo" : `Todos los ciclos activos${r.farms?.name && options.farms.length > 1 ? ` · ${r.farms.name}` : ""}`);
  const changes = (history?.data ?? []) as Row[];

  return (
    <>
      <CostosHead active="/costos/registros" title="Registro de costos" sub="Costos de un ciclo o de todos los ciclos activos (se prorratean solos)" period={period} status={status} today={day} />
      {!sp.nuevo && !sp.editar && <Flash ok={sp.ok} error={sp.error} />}

      <section className="bento" aria-label="Resumen del mes">
        <div className="tile tile-wide">
          <p className="tile-label">Costos de {periodLabel(period)}</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(total, 2)}</p>
          <p className="tile-foot">{active.length} {active.length === 1 ? "registro" : "registros"} vigentes</p>
        </div>
        <div className="tile tile-wide">
          <p className="tile-label">De todos los ciclos activos</p>
          <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(shared, 2)}</p>
          <p className="tile-foot">Indirectos: se prorratean por hectáreas y días</p>
        </div>
      </section>

      <section className="panel" aria-labelledby="costos-mes">
        <header className="panel-head">
          <h2 id="costos-mes">Costos registrados</h2>
          <span className="count">{rows.length}</span>
          <div className="page-actions panel-meta">
            {open && (
              <form action={copyRecurring}>
                <input type="hidden" name="period" value={period} />
                <SubmitButton className="secondary btn-sm" pending="Copiando…" confirm={`¿Copiar a ${periodLabel(period)} los costos recurrentes de ${prevLabel}? Los que ya se copiaron no se repiten.`}>Copiar recurrentes de {prevLabel}</SubmitButton>
              </form>
            )}
            {open && <Link href={`${here}&nuevo=1`} scroll={false} className="btn btn-sm">Registrar costo</Link>}
          </div>
        </header>
        {!open && <p className="panel-note">El mes está cerrado: para registrar o corregir costos, reábrelo en Cierre y ERP.</p>}
        {rows.length === 0 ? (
          <p className="panel-note">Sin costos en {periodLabel(period)}. {open && <Link href={`${here}&nuevo=1`} scroll={false}>Registra el primero</Link>}</p>
        ) : (
          <div className="table-wrap">
            <table className="data records">
              <thead><tr>
                <th scope="col">Nº</th>
                <th scope="col">Fecha</th>
                <th scope="col">Asignación</th>
                <th scope="col">Categoría</th>
                <th scope="col" className="hide-sm">Proveedor</th>
                <th scope="col" className="hide-sm">Pago</th>
                <th scope="col" className="num">USD</th>
                <th scope="col"><span className="sr-only">Acciones</span></th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={r.voided_at ? "is-voided" : undefined}>
                    <td className="doc-num">
                      <Link href={`${here}&editar=${r.id}`} scroll={false} replace>{docLabel("expenses", r.doc_number) || "Ver"}</Link>
                      {r.voided_at && <span className="status neutral">Anulado</span>}
                    </td>
                    <td>{fmtDate(r.date)}</td>
                    <td className="cell-wrap">
                      {assignText(r)}
                      <span className="cell-sub">{r.cycle_id ? (STAGE[r.phase_code] ?? "Etapa automática") : "Prorrateado"}{r.recurring ? " · recurrente" : ""}</span>
                    </td>
                    <td className="cell-wrap">
                      {categoryLabel(r.category)}
                      {r.note && <span className="cell-sub">{r.note}</span>}
                    </td>
                    <td className="hide-sm cell-wrap">{r.supplier ?? ""}{r.invoice_number && <span className="cell-sub">Fact. {r.invoice_number}</span>}</td>
                    <td className="hide-sm">{PAYMENT[r.payment_method] ?? ""}</td>
                    <td className="num">{fmt(Number(r.amount), 2)}</td>
                    <td className="row-actions">
                      <Link href={`${here}&editar=${r.id}`} scroll={false} replace className="btn btn-ghost btn-sm">{open && !r.voided_at ? "Editar" : "Ver"}</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {recurring > 0 && <p className="panel-note">{recurring} {recurring === 1 ? "costo marcado" : "costos marcados"} como recurrente{recurring === 1 ? "" : "s"} este mes.</p>}
      </section>

      {sp.nuevo && open && (
        <Drawer title="Registrar costo" closeHref={here}>
          <Flash ok={undefined} error={sp.error} />
          <CostForm
            action={saveCost}
            companyId={cid}
            options={options}
            defaultAssign="ciclo"
            back={here}
            retry={`${here}&nuevo=1`}
            cancelHref={here}
          />
        </Drawer>
      )}

      {editing && (
        <Drawer title={`Costo ${docLabel("expenses", editing.doc_number)}`.trim()} closeHref={here}>
          <Flash ok={sp.ok} error={sp.error} />
          <p className="muted small-note">
            Registrado el {fmtDateTime(editing.created_at)}
            {editing.updated_at && <> · corregido el {fmtDateTime(editing.updated_at)}</>}
          </p>
          {editing.voided_at ? (
            <>
              <section className="notice amarillo stack" aria-label="Costo anulado">
                <p><b>Anulado</b> el {fmtDateTime(editing.voided_at)}. No cuenta en Costos ni en los indicadores.</p>
                <p>Motivo: {editing.void_reason}</p>
              </section>
              <CostDetail rec={editing} assign={assignText(editing)} />
              <form action={restoreCost} className="drawer-danger">
                <input type="hidden" name="id" value={editing.id} />
                <input type="hidden" name="back" value={here} />
                <input type="hidden" name="retry" value={`${here}&editar=${editing.id}`} />
                <SubmitButton pending="Reactivando…" confirm="¿Volver a activar este costo?">Reactivar costo</SubmitButton>
              </form>
            </>
          ) : open ? (
            <>
              <CostForm
                key={editing.id}
                action={updateCost}
                companyId={cid}
                options={options}
                initial={editing}
                back={here}
                retry={`${here}&editar=${editing.id}`}
                cancelHref={here}
                submitLabel="Guardar cambios"
              />
              <form action={voidCost} className="drawer-danger form-stack">
                <input type="hidden" name="id" value={editing.id} />
                <input type="hidden" name="back" value={here} />
                <input type="hidden" name="retry" value={`${here}&editar=${editing.id}`} />
                <label>Motivo de la anulación
                  <input name="void_reason" required placeholder="Ej. factura registrada dos veces" />
                </label>
                <p className="muted small-note">El costo no se borra: conserva su número y deja de contar en Costos.{!editing.cycle_id && " El prorrateo del mes se vuelve a calcular."}</p>
                <SubmitButton className="danger-ghost" pending="Anulando…" confirm="¿Anular este costo?">Anular costo</SubmitButton>
              </form>
            </>
          ) : (
            <>
              <CostDetail rec={editing} assign={assignText(editing)} />
              <p className="muted small-note">El mes está cerrado. Para corregirlo, reábrelo en Cierre y ERP.</p>
            </>
          )}
          {changes.length > 0 && (
            <section className="record-history" aria-labelledby="cambios">
              <h3 id="cambios">Cambios</h3>
              <ul>
                {changes.map((h) => (
                  <li key={h.id}>
                    <b>{h.action === "anular" ? "Anulado" : h.action === "reactivar" ? "Reactivado" : "Corregido"}</b> el {fmtDateTime(h.changed_at)}
                    {h.action === "editar" && (
                      <span className="muted"> · {Object.keys(h.new_data ?? {}).filter((k) => !k.endsWith("_id")).map((k) => `${label(k)}: ${show(h.old_data?.[k])} → ${show(h.new_data?.[k])}`).join("; ")}</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </Drawer>
      )}
    </>
  );
}

const label = (k: string) => FIELDS.expenses.find((f) => f.name === k)?.label ?? k;
const show = (v: unknown) => (v == null || v === "" ? "vacío" : v === true ? "sí" : v === false ? "no" : String(v));

function CostDetail({ rec, assign }: { rec: Row; assign: string }) {
  const items: [string, React.ReactNode][] = [
    ["Asignación", assign],
    ["Fecha del costo", fmtDate(rec.date)],
    ["Categoría", categoryLabel(rec.category)],
    ["Monto", <>{fmt(Number(rec.amount), 2)}<span className="unit"> USD</span></>],
    ["Proveedor", rec.supplier],
    ["Forma de pago", PAYMENT[rec.payment_method]],
    ["N° de factura", rec.invoice_number],
    ["Recurrente", rec.recurring ? "Sí" : null],
    ["Descripción", rec.note],
  ];
  return (
    <dl className="metric-grid record-detail">
      {items.filter(([, v]) => v != null && v !== "").map(([k, v]) => (
        <div className="metric" key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}
