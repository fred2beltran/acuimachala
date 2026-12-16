// Historial del ciclo: registros numerados, con edición y anulación en el panel lateral.
import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { RecordForm } from "@/components/RecordFields";
import type { CostOptions } from "@/lib/costos-registro";
import { SubmitButton } from "@/components/SubmitButton";
import { fmt } from "@/lib/data";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { categoryLabel, COST_STAGES, docLabel, FIELDS, PAYMENT_METHODS, RECORD_LABEL, type RecordContext, type RecordKind } from "@/lib/registro";
import type { WaterRanges } from "@/lib/kpis";
import { restoreRecord, updateRecord, voidRecord } from "../../actions";

type Row = Record<string, any>;
export type AllRecords = Record<"feedings" | "water" | "samplings" | "harvests" | "expenses", Row[]>;
const SOURCE: Record<RecordKind, keyof AllRecords> = { feedings: "feedings", water_readings: "water", samplings: "samplings", harvests: "harvests", expenses: "expenses" };
const PAYMENT: Record<string, string> = Object.fromEntries(PAYMENT_METHODS.filter(([v]) => v));
const STAGE: Record<string, string> = Object.fromEntries(COST_STAGES.filter(([v]) => v));
const TYPE: Record<string, string> = { raleo: "Raleo", final: "Final" };
const EDIT_DAYS = 2;

type Col = { h: string; num?: boolean; wrap?: boolean; v: (r: Row) => React.ReactNode; bad?: (r: Row) => boolean };

/** Columnas del historial (las del Excel son todas; aquí, las que se miran a diario). */
function columns(kind: RecordKind, ranges: WaterRanges): Col[] {
  switch (kind) {
    case "feedings":
      return [
        { h: "Fecha", v: (r) => fmtDate(r.date) },
        { h: "Kg", num: true, v: (r) => fmt(r.kg, 1) },
        { h: "Sacos", num: true, v: (r) => (r.bags != null ? fmt(r.bags, 1) : "") },
        { h: "Producto", wrap: true, v: (r) => [r.brand, r.feed_type].filter(Boolean).join(" · ") },
        { h: "USD", num: true, v: (r) => fmt(r.cost, 2) },
      ];
    case "water_readings":
      return [
        { h: "Fecha y hora", v: (r) => fmtDateTime(r.taken_at) },
        { h: "OD (mg/L)", num: true, v: (r) => (r.oxygen_mg_l != null ? fmt(r.oxygen_mg_l, 1) : ""), bad: (r) => r.oxygen_mg_l != null && r.oxygen_mg_l < ranges.oxygenMin },
        { h: "pH", num: true, v: (r) => (r.ph != null ? fmt(r.ph, 2) : ""), bad: (r) => r.ph != null && (r.ph < ranges.phMin || r.ph > ranges.phMax) },
        { h: "°C", num: true, v: (r) => (r.temp_c != null ? fmt(r.temp_c, 1) : ""), bad: (r) => r.temp_c != null && (r.temp_c < ranges.tempMin || r.temp_c > ranges.tempMax) },
        { h: "Sal. (ppt)", num: true, v: (r) => (r.salinity_ppt != null ? fmt(r.salinity_ppt, 1) : "") },
        { h: "Secchi (cm)", num: true, v: (r) => (r.secchi_cm != null ? fmt(r.secchi_cm) : "") },
      ];
    case "samplings":
      return [
        { h: "Fecha", v: (r) => fmtDate(r.date) },
        { h: "Peso (g)", num: true, v: (r) => (r.avg_weight_g != null ? fmt(r.avg_weight_g, 2) : "") },
        { h: "Muestra", num: true, v: (r) => (r.sample_count != null ? fmt(r.sample_count) : "") },
        { h: "Población", num: true, v: (r) => (r.estimated_population != null ? fmt(r.estimated_population) : "") },
        { h: "Muda (%)", num: true, v: (r) => (r.molting_pct != null ? fmt(r.molting_pct) : "") },
        { h: "Notas", wrap: true, v: (r) => r.notes ?? "" },
      ];
    case "harvests":
      return [
        { h: "Fecha", v: (r) => fmtDate(r.date) },
        { h: "Tipo", v: (r) => TYPE[r.harvest_type] ?? "" },
        { h: "Libras", num: true, v: (r) => fmt(r.pounds) },
        { h: "Talla (g)", num: true, v: (r) => (r.avg_weight_g != null ? fmt(r.avg_weight_g, 1) : "") },
        { h: "USD/lb", num: true, v: (r) => fmt(r.price_per_lb, 2) },
        { h: "Comprador", wrap: true, v: (r) => r.buyer ?? "" },
      ];
    case "expenses":
      return [
        { h: "Fecha", v: (r) => fmtDate(r.date) },
        { h: "Categoría", wrap: true, v: (r) => categoryLabel(r.category) },
        { h: "Etapa", v: (r) => STAGE[r.phase_code] ?? "Auto" },
        { h: "USD", num: true, v: (r) => fmt(r.amount, 2) },
        { h: "Proveedor", wrap: true, v: (r) => r.supplier ?? "" },
        { h: "Pago", v: (r) => PAYMENT[r.payment_method] ?? "" },
        { h: "Factura", v: (r) => r.invoice_number ?? "" },
      ];
  }
}

export function Historial({
  cycleId, all, kinds, ranges, ctx, isAdmin, userId, cycleOpen, editing, history, ok, error, costOptions, companyId, erpHarvests = {},
}: {
  cycleId: string;
  all: AllRecords;
  kinds: RecordKind[];
  ranges: WaterRanges;
  ctx: RecordContext;
  isAdmin: boolean;
  userId: string;
  cycleOpen: boolean;
  /** "feedings.<id>" del registro abierto en el panel. */
  editing?: string;
  history: Row[];
  ok?: string;
  error?: string;
  /** Listas del formulario de costos (categorías, proveedores); sin ellas, el costo se ve sin editar. */
  costOptions?: CostOptions;
  companyId?: string;
  /** Cosechas en el ERP como ingreso 005 (no se corrigen, se anulan) o anuladas también allá (no se reactivan). */
  erpHarvests?: Record<string, "en_erp" | "anulada_erp">;
}) {
  const base = `/ciclos/${cycleId}?tab=historial`;
  const canEdit = (kind: RecordKind, r: Row) =>
    isAdmin ||
    (cycleOpen && (kind === "feedings" || kind === "water_readings" || kind === "samplings") && r.created_by === userId &&
      Date.now() - Date.parse(r.created_at) < EDIT_DAYS * 86_400_000);

  const [ek, eid] = (editing ?? "").split(".");
  const editKind = (kinds as string[]).includes(ek) ? (ek as RecordKind) : null;
  const rec = editKind ? all[SOURCE[editKind]].find((r) => r.id === eid) : null;

  return (
    <>
      {kinds.map((kind) => {
        const rows = all[SOURCE[kind]];
        const cols = columns(kind, ranges);
        const limit = kind === "feedings" || kind === "water_readings" ? 60 : undefined;
        return (
          <section className="panel" key={kind}>
            <header className="panel-head">
              <h2>{RECORD_LABEL[kind]}</h2><span className="count">{rows.length}</span>
              {limit != null && rows.length > limit && <span className="panel-meta">Últimos {limit}</span>}
            </header>
            {kind === "expenses" && <p className="panel-note">Solo los costos de este ciclo. Son registros manuales antiguos: los costos nuevos llegan desde el ERP.</p>}
            {rows.length === 0 ? <p className="panel-note">Sin registros todavía.</p> : (
              <div className="table-wrap">
                <table className="data records">
                  <thead><tr>
                    <th scope="col">Nº</th>
                    {cols.map((c) => <th key={c.h} scope="col" className={c.num ? "num" : undefined}>{c.h}</th>)}
                    <th scope="col"><span className="sr-only">Acciones</span></th>
                  </tr></thead>
                  <tbody>
                    {rows.slice(0, limit).map((r) => (
                      <tr key={r.id} className={r.voided_at ? "is-voided" : undefined}>
                        <td className="doc-num">
                          <Link href={`${base}&editar=${kind}.${r.id}`} scroll={false} replace>{docLabel(kind, r.doc_number, r.doc_prefix) || "Ver"}</Link>
                          {r.voided_at && <span className="status neutral">Anulado</span>}
                        </td>
                        {cols.map((c) => (
                          <td key={c.h} className={[c.num ? "num" : "", c.wrap ? "cell-wrap" : "", !r.voided_at && c.bad?.(r) ? "cell-bad" : ""].filter(Boolean).join(" ") || undefined}>{c.v(r)}</td>
                        ))}
                        <td className="row-actions">
                          <Link href={`${base}&editar=${kind}.${r.id}`} scroll={false} replace className="btn btn-ghost btn-sm">
                            {canEdit(kind, r) && !r.voided_at ? "Editar" : "Ver"}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}

      {editKind && rec && (
        <Drawer title={`${RECORD_LABEL[editKind]} ${docLabel(editKind, rec.doc_number, rec.doc_prefix)}`.trim()} closeHref={base}>
          <Flash ok={ok} error={error} />
          <p className="muted small-note">
            Registrado el {fmtDateTime(rec.created_at)}
            {rec.updated_at && <> · corregido el {fmtDateTime(rec.updated_at)}</>}
          </p>
          {rec.voided_at ? (
            <>
              <section className="notice amarillo stack" aria-label="Registro anulado">
                <p><b>Anulado</b> el {fmtDateTime(rec.voided_at)}. No cuenta en los indicadores ni en Costos.</p>
                <p>Motivo: {rec.void_reason}</p>
              </section>
              <RecordDetail kind={editKind} rec={rec} />
              {editKind === "harvests" && erpHarvests[rec.id] === "anulada_erp" && (
                <p className="muted small-note">Se anuló también en el ERP: no se reactiva. Si hace falta, registra la cosecha de nuevo.</p>
              )}
              {isAdmin && !(editKind === "harvests" && erpHarvests[rec.id] === "anulada_erp") && (
                <form action={restoreRecord.bind(null, editKind, cycleId)} className="drawer-danger">
                  <input type="hidden" name="id" value={rec.id} />
                  <SubmitButton pending="Reactivando…" confirm="¿Volver a activar este registro? Contará otra vez en los indicadores.">Reactivar registro</SubmitButton>
                </form>
              )}
            </>
          ) : canEdit(editKind, rec) ? (
            <>
              {editKind === "harvests" && erpHarvests[rec.id] === "en_erp" ? (
                <>
                  <RecordDetail kind={editKind} rec={rec} />
                  <p className="muted small-note">Esta cosecha ya está en el ERP como ingreso de producción: no se corrige. Si tiene un error, anúlala y regístrala de nuevo.</p>
                </>
              ) : editKind === "expenses" || editKind === "feedings" ? (
                <p className="muted small-note">{editKind === "feedings" ? "El alimento viene del descargo de bodega: se corrige anulando el descargo. Si es un registro manual antiguo, solo se puede anular." : "Costo registrado a mano (histórico): ya no se edita, solo se puede anular."}</p>
              ) : (
              <RecordForm
                key={rec.id}
                kind={editKind}
                ctx={editKind === "samplings" ? { ...ctx, lastWeightG: null, lastSamplingDate: null } : ctx}
                action={updateRecord.bind(null, editKind, cycleId)}
                initial={rec}
                submitLabel="Guardar cambios"
                className="form-stack record-form record-form-drawer"
              />
              )}
              <form action={voidRecord.bind(null, editKind, cycleId)} className="drawer-danger form-stack">
                <input type="hidden" name="id" value={rec.id} />
                <label>Motivo de la anulación
                  <input name="void_reason" required placeholder="Ej. registrado en la piscina equivocada" />
                </label>
                {editKind === "harvests" ? (
                  <p className="muted small-note">
                    La cosecha no se borra: conserva su número. Se anulan su costo y su diario, y ese costo vuelve a la corrida (las cosechas siguientes se vuelven a valorar).
                    {erpHarvests[rec.id] === "en_erp" && " Como está en el ERP, primero se anula allá: solo si sigue pendiente de contabilizar y el camarón sigue en la bodega."}
                  </p>
                ) : (
                  <p className="muted small-note">El registro no se borra: conserva su número y deja de contar en indicadores y Costos.</p>
                )}
                <SubmitButton className="danger-ghost" pending="Anulando…" confirm={editKind === "harvests" ? (erpHarvests[rec.id] === "en_erp" ? "¿Anular esta cosecha aquí y en el ERP?" : "¿Anular esta cosecha?") : "¿Anular este registro?"}>
                  {editKind === "harvests" ? "Anular cosecha" : "Anular registro"}
                </SubmitButton>
              </form>
            </>
          ) : (
            <>
              <RecordDetail kind={editKind} rec={rec} />
              <p className="muted small-note">Solo quien lo registró puede corregirlo durante {EDIT_DAYS} días; después, la administración.</p>
            </>
          )}
          {history.length > 0 && (
            <section className="record-history" aria-labelledby="cambios">
              <h3 id="cambios">Cambios</h3>
              <ul>
                {history.map((h) => (
                  <li key={h.id}>
                    <b>{h.action === "anular" ? "Anulado" : h.action === "reactivar" ? "Reactivado" : "Corregido"}</b> el {fmtDateTime(h.changed_at)}
                    {h.action === "editar" && (
                      <span className="muted"> · {Object.keys(h.new_data ?? {}).map((k) => `${labelOf(editKind, k)}: ${show(h.old_data?.[k])} → ${show(h.new_data?.[k])}`).join("; ")}</span>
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

const labelOf = (kind: RecordKind, k: string) => FIELDS[kind].find((f) => f.name === k)?.label ?? k;
const show = (v: unknown) => (v == null || v === "" ? "vacío" : String(v));

/** Datos de un registro, solo lectura. */
function RecordDetail({ kind, rec }: { kind: RecordKind; rec: Row }) {
  const shown = FIELDS[kind].filter((f) => rec[f.name] != null && rec[f.name] !== "");
  return (
    <dl className="metric-grid record-detail">
      {shown.map((f) => {
        const raw = rec[f.name];
        const value =
          f.type === "date" ? fmtDate(raw)
          : f.type === "datetime-local" ? fmtDateTime(raw)
          : f.type === "select" ? (f.options?.find(([v]) => v === raw)?.[1] ?? raw)
          : typeof raw === "number" ? fmt(raw, Number.isInteger(raw) ? 0 : 2)
          : String(raw);
        return (
          <div className="metric" key={f.name}>
            <dt>{f.label}</dt>
            <dd>{value}{f.unit && f.type !== "date" ? <span className="unit"> {f.unit}</span> : null}</dd>
          </div>
        );
      })}
    </dl>
  );
}
