"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  filterAndSortIssues,
  issueLabel,
  STATUS_LABEL,
  STATUS_TONE,
  summarizeIssues,
  type IssueListRow,
  type IssueSortKey,
  type IssueStatus,
  type SortDir,
} from "@/lib/bodega";
import { fmtDate } from "@/lib/format";

const STATUSES: IssueStatus[] = ["borrador", "confirmado", "contabilizado", "anulado"];

const fmtUsd = (n: number) => n.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (n: number) => n.toLocaleString("es-EC", { maximumFractionDigits: 3 });

type Props = {
  rows: IssueListRow[];
  warehouses: { id: string; name: string }[];
  initialStatus?: IssueStatus | "todos";
};

export function DescargosReport({ rows, warehouses, initialStatus = "todos" }: Props) {
  const [status, setStatus] = useState<IssueStatus | "todos">(initialStatus);
  const [warehouseId, setWarehouseId] = useState("");
  const [requester, setRequester] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState("");
  /** Celular: solo Buscar a la vista; los demás filtros detrás de «Más filtros». */
  const [moreFilters, setMoreFilters] = useState(false);
  const [sortKey, setSortKey] = useState<IssueSortKey>("date");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const requesters = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) if (r.requester && r.requester !== "—") set.add(r.requester);
    return Array.from(set).sort((a, b) => a.localeCompare(b, "es"));
  }, [rows]);

  // Filas filtradas por todo excepto estado, para mostrar conteos dinámicos en cada chip de estado.
  const baseFiltered = useMemo(
    () => filterAndSortIssues(rows, { status: "todos", warehouseId, requester, from, to, query }, sortKey, sortDir),
    [rows, warehouseId, requester, from, to, query, sortKey, sortDir],
  );

  const statusCounts = useMemo(() => {
    const counts: Record<IssueStatus, number> = { borrador: 0, confirmado: 0, contabilizado: 0, anulado: 0 };
    for (const r of baseFiltered) counts[r.status]++;
    return counts;
  }, [baseFiltered]);

  const filtered = useMemo(
    () => (status === "todos" ? baseFiltered : baseFiltered.filter((r) => r.status === status)),
    [baseFiltered, status],
  );

  const summary = useMemo(() => summarizeIssues(filtered, status), [filtered, status]);

  const hasFilters = status !== "todos" || Boolean(warehouseId || requester || from || to || query.trim());

  const clearFilters = () => {
    setStatus("todos");
    setWarehouseId("");
    setRequester("");
    setFrom("");
    setTo("");
    setQuery("");
  };

  const toggleSort = (key: IssueSortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "erp_num_sec" || key === "doc_number" || key === "date" || key === "qty" || key === "total" ? "desc" : "asc");
    }
  };

  const sortMark = (key: IssueSortKey) => {
    if (sortKey !== key) return null;
    return <span className="sort-ind" aria-hidden="true">{sortDir === "asc" ? "▲" : "▼"}</span>;
  };

  const ariaSort = (key: IssueSortKey): "ascending" | "descending" | "none" =>
    sortKey === key ? (sortDir === "asc" ? "ascending" : "descending") : "none";

  const usdFoot = status === "anulado"
    ? `${summary.voidedCount} ${summary.voidedCount === 1 ? "descargo anulado" : "descargos anulados"}`
    : `${summary.activeCount} ${summary.activeCount === 1 ? "vigente" : "vigentes"}${summary.voidedCount > 0 ? ` · excluye ${summary.voidedCount} ${summary.voidedCount === 1 ? "anulado" : "anulados"}` : ""}`;

  return (
    <>
      <section className="bento bento-3 descargos-kpis" aria-label="Resumen de descargos">
        <div className="tile">
          <p className="tile-label">Total descargos</p>
          <p className="tile-value"><span className="unit unit-pre">$</span>{fmtUsd(summary.usd)}</p>
          <p className="tile-foot">{usdFoot}</p>
        </div>
        <div className="tile">
          <p className="tile-label">Movimientos</p>
          <p className="tile-value">{filtered.length}</p>
          <p className="tile-foot">{hasFilters ? `de ${rows.length} registrados` : "en el listado"}</p>
        </div>
        <div className="tile">
          <p className="tile-label">Total Cantidad</p>
          <p className="tile-value">{fmtQty(summary.qty)}</p>
          <p className="tile-foot">{status === "anulado" ? "Suma de descargos anulados" : "Suma de descargos vigentes"}</p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Descargos</h2>
          <span className="count">{filtered.length}</span>
          <nav className="chips" aria-label="Filtrar por estado">
            <button type="button" aria-pressed={status === "todos"} onClick={() => setStatus("todos")}>
              Todos <span className="chip-n">{baseFiltered.length}</span>
            </button>
            {STATUSES.map((s) => (
              <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}>
                {STATUS_LABEL[s]}{statusCounts[s] > 0 ? <span className="chip-n">{statusCounts[s]}</span> : null}
              </button>
            ))}
          </nav>
        </div>

        <div className={`filter-bar panel-filters descargos-filtros${moreFilters ? " is-open" : ""}`} role="search" aria-label="Filtros de descargos">
          <label className="filter-wide">
            Buscar
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Comp. ERP, N° descargo, usuario o referencia"
            />
          </label>
          <button type="button" className="secondary small only-sm filtros-mas" aria-expanded={moreFilters} onClick={() => setMoreFilters((v) => !v)}>
            {moreFilters ? "Menos filtros" : `Más filtros${warehouseId || requester || from || to ? " (activos)" : ""}`}
          </button>
          {warehouses.length > 1 && (
            <label className="filtro-extra">
              Bodega
              <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                <option value="">Todas</option>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </label>
          )}
          {requesters.length > 0 && (
            <label className="filtro-extra">
              Usuario
              <select value={requester} onChange={(e) => setRequester(e.target.value)}>
                <option value="">Todos</option>
                {requesters.map((req) => <option key={req} value={req}>{req}</option>)}
              </select>
            </label>
          )}
          <label className="filtro-extra">
            Desde
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="filtro-extra">
            Hasta
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          {hasFilters && (
            <div className="filter-clear">
              <button type="button" className="secondary" onClick={clearFilters}>Limpiar filtros</button>
            </div>
          )}
        </div>

        {filtered.length === 0 ? (
          <p className="panel-body muted">
            {rows.length === 0 ? "Aún no hay descargos." : "No hay descargos que coincidan con los filtros."}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col" className="col-idx hide-sm" aria-label="Número de movimiento">#</th>
                  <th scope="col" className="hide-sm" aria-sort={ariaSort("erp_num_sec")}>
                    <button type="button" className="sort-btn" onClick={() => toggleSort("erp_num_sec")}>Comp. ERP.{sortMark("erp_num_sec")}</button>
                  </th>
                  <th scope="col" aria-sort={ariaSort("doc_number")}>
                    <button type="button" className="sort-btn" onClick={() => toggleSort("doc_number")}>N°{sortMark("doc_number")}</button>
                  </th>
                  <th scope="col" aria-sort={ariaSort("date")}>
                    <button type="button" className="sort-btn" onClick={() => toggleSort("date")}>Fecha{sortMark("date")}</button>
                  </th>
                  <th scope="col" className="hide-sm" aria-sort={ariaSort("requester")}>
                    <button type="button" className="sort-btn" onClick={() => toggleSort("requester")}>Usuario{sortMark("requester")}</button>
                  </th>
                  <th scope="col" className="num hide-sm" aria-sort={ariaSort("qty")}>
                    <button type="button" className="sort-btn num" onClick={() => toggleSort("qty")}>Cant.{sortMark("qty")}</button>
                  </th>
                  <th scope="col" className="num" aria-sort={ariaSort("total")}>
                    <button type="button" className="sort-btn num" onClick={() => toggleSort("total")}>USD{sortMark("total")}</button>
                  </th>
                  <th scope="col" aria-sort={ariaSort("status")}>
                    <button type="button" className="sort-btn" onClick={() => toggleSort("status")}>Estado{sortMark("status")}</button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r, idx) => (
                  <tr key={r.id} className={r.status === "anulado" ? "is-voided" : undefined}>
                    <td className="col-idx hide-sm">{idx + 1}</td>
                    <td className="hide-sm">{r.erp_num_sec ?? <span className="muted">—</span>}</td>
                    <td>
                      {r.kind === "siembra" ? (
                        <>
                          <Link className="row-link" href={r.href ?? "/piscinas"} prefetch={false} title="Descargo emitido desde Siembra: no se anula desde Bodega">
                            {r.doc_label ?? "Siembra"}
                          </Link>
                          <span className="cell-sub">Desde Siembra (no anulable aquí)</span>
                        </>
                      ) : (
                        <Link className="row-link" href={r.href ?? `/bodega/descargo/${r.id}`} prefetch={false}>
                          {r.doc_label ?? issueLabel(r.doc_number)}
                        </Link>
                      )}
                    </td>
                    <td><span className="hide-sm">{fmtDate(r.date)}</span><span className="only-sm">{fmtDate(r.date, { year: false })}</span></td>
                    <td className="hide-sm">{r.requester}</td>
                    <td className="num hide-sm">{fmtQty(r.qty)}</td>
                    <td className="num">{fmtUsd(r.total)}</td>
                    <td><span className={`status ${STATUS_TONE[r.status]}`}>{STATUS_LABEL[r.status]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
