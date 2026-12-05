"use client";
// Formulario "Registrar costo": un ciclo o todos los ciclos activos de una camaronera
// (indirecto, se prorratea), con categorías y proveedores que se agregan sin salir del formulario.
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buildRecord, COST_ELEMENT_OPTIONS, COST_STAGES, parseNum, PAYMENT_METHODS, type RecordContext } from "@/lib/registro";
import type { CostOptions } from "@/lib/costos-registro";
import { addCostCategory, addSupplier, removeCostCategory } from "@/app/(app)/costos/registros/actions";

const fmtN = (n: number, d = 2) => n.toLocaleString("es-EC", { minimumFractionDigits: d, maximumFractionDigits: d });
const localDate = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const s = (v: unknown) => (v == null ? "" : String(v));

type Props = {
  action: (f: FormData) => void | Promise<void>;
  companyId: string;
  options: CostOptions;
  /** Costo que se corrige (con su id). */
  initial?: Record<string, unknown>;
  /** Ciclo elegido al abrir (por ejemplo, el ciclo desde donde se registra). */
  cycleId?: string | null;
  defaultAssign?: "ciclo" | "todos";
  /** Contexto del ciclo para validar (fecha de siembra). */
  ctx?: RecordContext;
  /** A dónde volver al guardar y, si hay error, dónde mostrarlo. */
  back: string;
  retry: string;
  cancelHref?: string;
  submitLabel?: string;
};

export function CostForm({ action, companyId, options, initial, cycleId, defaultAssign = "ciclo", ctx = {}, back, retry, cancelHref, submitLabel = "Guardar" }: Props) {
  const editing = initial?.id != null;
  const initialAssign = editing ? (initial?.cycle_id ? "ciclo" : "todos") : options.cycles.length === 0 ? "todos" : defaultAssign;
  const [assign, setAssign] = useState<"ciclo" | "todos">(initialAssign);
  const [cycle, setCycle] = useState(s(initial?.cycle_id) || cycleId || "");
  const cycleFarm = options.cycles.find((c) => c.id === cycle)?.farm_id ?? null;
  const [farm, setFarm] = useState(s(initial?.farm_id) || cycleFarm || options.farms.find((f) => f.activeCycles > 0)?.id || options.farms[0]?.id || "");
  const [categories, setCategories] = useState(options.categories);
  const [category, setCategory] = useState(s(initial?.category_id));
  const [suppliers, setSuppliers] = useState(options.suppliers);
  const [supplier, setSupplier] = useState(s(initial?.supplier_id));
  const [adding, setAdding] = useState<null | "category" | "supplier">(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [amount, setAmount] = useState(s(initial?.amount));
  const [qty, setQty] = useState(s(initial?.quantity));
  const [unit, setUnit] = useState(s(initial?.unit));
  const dateRef = useRef<HTMLInputElement>(null);
  const newName = useRef<HTMLInputElement>(null);

  // Fecha de hoy en la hora del teléfono o computador (el servidor está en otra zona horaria).
  useEffect(() => {
    if (dateRef.current && !dateRef.current.value) dateRef.current.value = localDate();
  }, []);
  useEffect(() => { if (adding) newName.current?.focus(); }, [adding]);

  const selectedCategory = categories.find((c) => c.id === category);
  const selectedFarm = options.farms.find((f) => f.id === farm);
  const nAmount = parseNum(amount);
  const nQty = parseNum(qty);

  function check(form: HTMLFormElement) {
    const v = Object.fromEntries([...new FormData(form).entries()].map(([k, val]) => [k, String(val)]));
    if (!editing && assign === "ciclo" && !v.cycle_id) return { error: "Elige el ciclo del costo.", warnings: [] };
    if (!editing && assign === "todos" && !v.farm_id) return { error: "Elige la camaronera.", warnings: [] };
    const stock = assign === "ciclo" ? options.cycles.find((c) => c.id === (v.cycle_id || cycle))?.stocking_date : undefined;
    return buildRecord("expenses", { ...v, category: selectedCategory?.name ?? "" }, { ...ctx, stockingDate: stock ?? ctx.stockingDate, today: localDate() }, { update: editing });
  }

  function addItem(kind: "category" | "supplier", form: HTMLElement) {
    const get = (n: string) => (form.querySelector(`[name="${n}"]`) as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
    setListError(null);
    start(async () => {
      if (kind === "category") {
        const r = await addCostCategory(companyId, get("new_category"), get("new_element"));
        if (!r.ok) return setListError(r.error);
        setCategories((list) => [...list.filter((c) => c.id !== r.item.id), r.item].sort((a, b) => a.name.localeCompare(b.name, "es")));
        setCategory(r.item.id);
      } else {
        const r = await addSupplier(companyId, get("new_supplier"), get("new_ruc"));
        if (!r.ok) return setListError(r.error);
        setSuppliers((list) => [...list.filter((x) => x.id !== r.item.id), r.item].sort((a, b) => a.name.localeCompare(b.name, "es")));
        setSupplier(r.item.id);
      }
      setAdding(null);
    });
  }

  function removeCategory() {
    if (!selectedCategory || selectedCategory.is_base) return;
    if (!window.confirm(`¿Borrar la categoría «${selectedCategory.name}»? Los costos ya registrados la conservan.`)) return;
    setListError(null);
    start(async () => {
      const r = await removeCostCategory(selectedCategory.id);
      if (!r.ok) return setListError(r.error);
      setCategories((list) => list.filter((c) => c.id !== selectedCategory.id));
      setCategory("");
    });
  }

  if (!options.ready) {
    return <p className="notice amarillo">Para registrar costos con categorías, proveedores y prorrateo falta ejecutar la migración <code>0013_costos_categorias_prorrateo.sql</code> en Supabase.</p>;
  }

  return (
    <form
      action={action}
      className="form-stack cost-form"
      noValidate
      onInput={() => { setError(null); setWarnings([]); }}
      onSubmit={(e) => {
        const r = check(e.currentTarget);
        if (r.error) { setError(r.error); e.preventDefault(); return; }
        if (r.warnings.length > 0 && !window.confirm(`Revisa antes de guardar:\n\n• ${r.warnings.join("\n• ")}\n\n¿Guardar de todas formas?`)) {
          setWarnings(r.warnings);
          e.preventDefault();
        }
      }}
    >
      {editing && <input type="hidden" name="id" value={s(initial!.id)} />}
      <input type="hidden" name="back" value={back} />
      <input type="hidden" name="retry" value={retry} />

      <fieldset className="cost-assign">
        <legend>Asignación del costo</legend>
        {editing ? (
          <p className="cost-assign-fixed">
            {assign === "ciclo"
              ? <>Ciclo: <b>{options.cycles.find((c) => c.id === cycle)?.label ?? "ciclo del costo"}</b></>
              : <>Todos los ciclos activos de <b>{selectedFarm?.name ?? "la camaronera"}</b> (se prorratea)</>}
            <input type="hidden" name="assign" value={assign} />
          </p>
        ) : (
          <>
            <label className={`choice${assign === "ciclo" ? " is-on" : ""}`}>
              <input type="radio" name="assign" value="ciclo" checked={assign === "ciclo"} onChange={() => setAssign("ciclo")} disabled={options.cycles.length === 0} />
              <span>
                <b>Costo para ciclo específico</b>
                <span className="field-hint">{options.cycles.length === 0 ? "No hay ciclos abiertos." : "Se carga solo a ese ciclo, en la etapa que elijas."}</span>
              </span>
            </label>
            <label className={`choice${assign === "todos" ? " is-on" : ""}`}>
              <input type="radio" name="assign" value="todos" checked={assign === "todos"} onChange={() => setAssign("todos")} />
              <span>
                <b>Aplicar a todos los ciclos activos</b>
                <span className="field-hint">Costo indirecto: el costo se dividirá automáticamente entre todos los ciclos activos.</span>
              </span>
            </label>
          </>
        )}
      </fieldset>

      {assign === "ciclo" ? (
        <div className="form-row">
          {!editing && (
            <label className="field">
              <span className="field-label">Ciclo</span>
              <select name="cycle_id" value={cycle} onChange={(e) => setCycle(e.target.value)} required>
                <option value="">Elegir ciclo…</option>
                {options.farms.length > 1
                  // Agrupados por camaronera: P01 se repite entre camaroneras.
                  ? [...options.farms.map((f) => ({ key: f.id, label: f.name, list: options.cycles.filter((c) => c.farm_id === f.id) })),
                     { key: "-", label: "Sin camaronera", list: options.cycles.filter((c) => !options.farms.some((f) => f.id === c.farm_id)) }]
                      .filter((g) => g.list.length > 0)
                      .map((g) => <optgroup key={g.key} label={g.label}>{g.list.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>)
                  : options.cycles.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
          )}
          <label className="field">
            <span className="field-label">Etapa de la corrida</span>
            <select name="phase_code" defaultValue={s(initial?.phase_code)} aria-describedby="cost-stage-hint">
              {COST_STAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <span className="field-hint" id="cost-stage-hint">Automática: Preparación si es antes de la siembra; si no, Engorde.</span>
          </label>
        </div>
      ) : (
        <div className="cost-prorate">
          {options.farms.length > 1 && !editing ? (
            <label className="field">
              <span className="field-label">Camaronera</span>
              <select name="farm_id" value={farm} onChange={(e) => setFarm(e.target.value)} required>
                {options.farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
          ) : <input type="hidden" name="farm_id" value={farm} />}
          <p className="notice stack" role="status">
            <span>
              {selectedFarm && selectedFarm.activeCycles > 0
                ? <>Se dividirá entre los <b>{selectedFarm.activeCycles} {selectedFarm.activeCycles === 1 ? "ciclo activo" : "ciclos activos"}</b> de {selectedFarm.name} del mes, según hectáreas y días de cultivo.</>
                : <>{selectedFarm?.name ?? "La camaronera"} no tiene ciclos activos este mes: el costo queda en su centro de servicio hasta que haya ciclos.</>}
              {" "}Usa la regla de prorrateo del centro de servicio si ya existe.
            </span>
          </p>
        </div>
      )}

      <div className="form-row">
        <label className="field">
          <span className="field-label">Fecha del costo</span>
          <input ref={dateRef} name="date" type="date" required defaultValue={s(initial?.date)} />
        </label>
        <label className="field">
          <span className="field-label">Monto<span className="unit">USD</span></span>
          <input name="amount" type="number" inputMode="decimal" step="0.01" min="0.01" required placeholder="0,00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="cost-category">Categoría</label>
        <div className="select-add">
          <select id="cost-category" name="category_id" value={category} onChange={(e) => setCategory(e.target.value)} required>
            <option value="">Elegir categoría…</option>
            <optgroup label="Base">
              {categories.filter((c) => c.is_base).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </optgroup>
            {categories.some((c) => !c.is_base) && (
              <optgroup label="Propias">
                {categories.filter((c) => !c.is_base).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </optgroup>
            )}
          </select>
          {selectedCategory && !selectedCategory.is_base && (
            <button type="button" className="icon-btn" onClick={removeCategory} disabled={busy} aria-label={`Borrar la categoría ${selectedCategory.name}`} title="Borrar categoría">
              <TrashIcon />
            </button>
          )}
          <button type="button" className="icon-btn icon-btn-add" onClick={() => setAdding(adding === "category" ? null : "category")} aria-expanded={adding === "category"} aria-label="Agregar categoría" title="Agregar categoría">
            <PlusIcon />
          </button>
        </div>
        {adding === "category" && (
          <div className="add-inline" role="group" aria-label="Nueva categoría">
            <label>Nombre<input ref={newName} name="new_category" maxLength={60} placeholder="Ej. Probióticos" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addItem("category", e.currentTarget.closest(".add-inline")!); } }} /></label>
            <label>Tipo de costo
              <select name="new_element" defaultValue="INSUM">
                {COST_ELEMENT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <div className="add-inline-actions">
              <button type="button" className="btn-sm" disabled={busy} onClick={(e) => addItem("category", e.currentTarget.closest(".add-inline")!)}>{busy ? "Agregando…" : "Agregar"}</button>
              <button type="button" className="secondary btn-sm" onClick={() => setAdding(null)}>Cancelar</button>
            </div>
          </div>
        )}
        {selectedCategory && <span className="field-hint">Libro de Costos: {COST_ELEMENT_OPTIONS.find(([v]) => v === selectedCategory.element_code)?.[1] ?? selectedCategory.element_code}</span>}
      </div>

      <label className="field">
        <span className="field-label">Descripción</span>
        <textarea name="note" rows={3} placeholder="Ej: Compra de materiales para el estanque" defaultValue={s(initial?.note)} />
      </label>

      <div className="field">
        <label className="field-label" htmlFor="cost-supplier">Proveedor</label>
        <div className="select-add">
          <select id="cost-supplier" name="supplier_id" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">Sin proveedor</option>
            {suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <button type="button" className="icon-btn icon-btn-add" onClick={() => setAdding(adding === "supplier" ? null : "supplier")} aria-expanded={adding === "supplier"} aria-label="Agregar proveedor" title="Agregar proveedor">
            <PlusIcon />
          </button>
        </div>
        {adding === "supplier" && (
          <div className="add-inline" role="group" aria-label="Nuevo proveedor">
            <label>Nombre<input ref={newName} name="new_supplier" maxLength={120} placeholder="Ej. Agripac" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addItem("supplier", e.currentTarget.closest(".add-inline")!); } }} /></label>
            <label>RUC (opcional)<input name="new_ruc" inputMode="numeric" maxLength={13} placeholder="13 dígitos" /></label>
            <div className="add-inline-actions">
              <button type="button" className="btn-sm" disabled={busy} onClick={(e) => addItem("supplier", e.currentTarget.closest(".add-inline")!)}>{busy ? "Agregando…" : "Agregar"}</button>
              <button type="button" className="secondary btn-sm" onClick={() => setAdding(null)}>Cancelar</button>
            </div>
          </div>
        )}
      </div>
      {listError && <p className="field-check error" role="alert">{listError}</p>}

      <div className="form-row">
        <label className="field">
          <span className="field-label">Forma de pago</span>
          <select name="payment_method" defaultValue={s(initial?.payment_method) || "efectivo"}>
            {PAYMENT_METHODS.filter(([v]) => v).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field-label">N° de factura<span className="unit">opcional</span></span>
          <input name="invoice_number" placeholder="001-001-000012345" defaultValue={s(initial?.invoice_number)} />
        </label>
      </div>

      <details className="cost-more" open={Boolean(initial?.quantity)}>
        <summary>Cantidad y unidad (opcional)</summary>
        <div className="form-row">
          <label className="field">
            <span className="field-label">Cantidad</span>
            <input name="quantity" type="number" inputMode="decimal" step="0.001" min="0" placeholder="Ej. 20" value={qty} onChange={(e) => setQty(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Unidad</span>
            <input name="unit" placeholder="Ej. sacos, galones, kWh" value={unit} onChange={(e) => setUnit(e.target.value)} />
          </label>
        </div>
        {nQty != null && nQty > 0 && nAmount != null && nAmount > 0 && (
          <p className="field-calc" role="status">Precio unitario: <b>USD {fmtN(nAmount / nQty)}{unit ? ` por ${unit}` : ""}</b></p>
        )}
      </details>

      <label className="check-row">
        <input type="checkbox" name="recurring" defaultChecked={initial?.recurring === true} />
        <span><b>¿Recurrente?</b> <span className="field-hint">Se repite cada mes (sueldos, luz, arriendo). En Costos › Registro de costos se copia al mes siguiente con un clic.</span></span>
      </label>

      {error && <p className="field-check error" role="alert">{error}</p>}
      {warnings.length > 0 && <ul className="field-check warn" role="status">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}

      <div className="form-buttons">
        {cancelHref && <Link href={cancelHref} scroll={false} replace className="btn btn-ghost">Cancelar</Link>}
        <SubmitButton>{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}

const PlusIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
);
const TrashIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>
);
