import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { fmtDateTime } from "@/lib/format";
import { costoDistinto, INV_MODE_LABEL, INV_STATUS_LABEL, type InvSettings, type InvStatus, type IssueOutcome } from "@/lib/descargos-erp";
import { sendIssueToErpAction } from "../../actions";

export type SyncInfo = {
  id: string; status: InvStatus; message: string | null; attempts: number; last_try_at: string | null; sent_at: string | null;
  erp_tran: string | null; erp_num_comp: number | null; erp_num_sec: string | null; erp_total: number | null;
};

const n = (v: number, d = 2) => v.toLocaleString("es-EC", { minimumFractionDigits: d, maximumFractionDigits: d });
const q = (v: number) => v.toLocaleString("es-EC", { maximumFractionDigits: 4 });

/** Administración: egreso del descargo en el ERP (saeminv/saedmov), su estado y la vista previa de lo que se grabaría. */
export function ErpEgreso({ issueId, settings, sync, preview }: { issueId: string; settings: InvSettings; sync: SyncInfo | null; preview: IssueOutcome | { error: string } | null }) {
  const pending = sync && (sync.status === "pendiente" || sync.status === "error");
  const st = sync ? INV_STATUS_LABEL[sync.status] : null;
  return (
    <>
      <h3>Egreso en el ERP</h3>
      <p className="small muted">Transacción {settings.tran} · {INV_MODE_LABEL[settings.mode]}</p>
      {!sync ? (
        <p className="small">Este descargo se grabó antes de activar el envío al ERP: no se envía.</p>
      ) : (
        <dl className="issue-facts">
          <dt>Estado</dt><dd>{st && <span className={`status ${st.cls}`}>{st.text}</span>}{sync.message ? <> · {sync.message}</> : null}</dd>
          {sync.erp_num_comp != null && <><dt>En el ERP</dt><dd>{sync.erp_tran} secuencial <b>{sync.erp_num_sec}</b> · comprobante {sync.erp_num_comp}{sync.erp_total != null ? ` · USD ${n(Number(sync.erp_total))}` : ""}</dd></>}
          {sync.last_try_at && <><dt>Último intento</dt><dd>{fmtDateTime(sync.last_try_at)} · {sync.attempts} intento(s)</dd></>}
        </dl>
      )}

      {pending && (
        <div className="inline">
          <Link className="btn btn-ghost btn-sm" href={`/bodega/descargo/${issueId}?erp=vista`} scroll={false}>Ver qué se grabaría</Link>
          {settings.mode === "activo" && (
            <form action={sendIssueToErpAction}>
              <input type="hidden" name="id" value={issueId} />
              <SubmitButton className="small" pending="Enviando…" confirm={`¿Grabar este descargo en el ERP como ${settings.tran}?`}>
                {sync?.status === "error" ? "Reintentar" : "Enviar al ERP"}
              </SubmitButton>
            </form>
          )}
        </div>
      )}

      {preview && ("error" in preview ? (
        <p className="flash flash-error">{preview.error}</p>
      ) : (
        <>
          <p className={`small ${preview.estado === "error" ? "flash flash-error" : ""}`}>Vista previa, sin escribir en el ERP: {preview.mensaje}</p>
          {preview.lineas.length > 0 && (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Producto</th><th>Centro de costo</th><th>Cuenta</th><th className="num">Cantidad</th><th className="num">Costo ERP</th><th className="num">Total</th><th className="num">Saldo antes</th><th className="num">Saldo después</th></tr></thead>
                <tbody>
                  {preview.lineas.map((l, i) => (
                    <tr key={i}>
                      <td>{l.nombre} <span className="muted small">{l.producto}</span></td>
                      <td>{l.centro ?? <span className="muted">sin centro</span>}</td>
                      <td>{l.cuenta}</td>
                      <td className="num">{q(l.cantidad)}</td>
                      <td className="num">
                        {n(l.costo, 6)}
                        {costoDistinto(l.costo_app, l.costo) && <div className="small muted">app: {n(l.costo_app!, 6)}</div>}
                      </td>
                      <td className="num">{n(l.total)}</td>
                      <td className="num">{q(l.saldo_anterior)}</td>
                      <td className="num">{q(l.saldo_nuevo)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr><td colSpan={5}>Total del egreso</td><td className="num">{n(preview.total)}</td><td colSpan={2} /></tr></tfoot>
              </table>
            </div>
          )}
        </>
      ))}
    </>
  );
}
