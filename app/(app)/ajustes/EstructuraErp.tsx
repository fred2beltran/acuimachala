import type { SupabaseClient } from "@supabase/supabase-js";
import { SubmitButton } from "@/components/SubmitButton";
import { fillErpCodes, importErpStructure, saveLevels } from "../costos/actions";

/**
 * Configuración del árbol de centros de costo, traída desde Costos (Freddy, 2026-12-10):
 * importar la estructura del ERP, completar códigos y nombrar los niveles.
 */
export async function EstructuraErp({ db, cid }: { db: SupabaseClient; cid: string }) {
  const [centersRes, levelsRes] = await Promise.all([
    db.from("cost_centers").select("depth, erp_code").eq("company_id", cid),
    db.from("cost_center_levels").select("depth, name").eq("company_id", cid).order("depth"),
  ]);
  if (centersRes.error) return null;
  const centers = (centersRes.data ?? []) as { depth: number; erp_code: string | null }[];
  const withErp = centers.filter((c) => c.erp_code).length;
  const levelName = new Map(((levelsRes.data ?? []) as { depth: number; name: string }[]).map((l) => [l.depth, l.name]));
  const maxDepth = Math.max(0, ...centers.map((c) => c.depth));
  return (
    <>
      <section className="panel" aria-labelledby="erp-estructura" id="estructura-erp">
        <header className="panel-head">
          <h2 id="erp-estructura">Estructura del ERP</h2>
          <span className="panel-meta">{withErp} de {centers.length} centros con código del ERP</span>
        </header>
        <p className="panel-note">
          Sube el Excel de centros de costos del ERP (columnas Código y Centro de costos). Se crean las camaroneras que falten, sus centros de administración y servicios (901 a 905) y las etapas de la corrida. Cada piscina toma «camaronera.número», cada corrida «piscina.AAMM» y cada etapa «corrida.EE»: el código de la app es el mismo del ERP.
        </p>
        <form action={importErpStructure} className="panel-body form-grid">
          <label>Archivo<input name="archivo" type="file" accept=".xlsx,.csv,.txt" required /></label>
          <label>Solo esta camaronera (opcional)<input name="camaronera" placeholder="12" pattern="[0-9.]+" autoComplete="off" /></label>
          <label>Piscinas del archivo
            <select name="crear_piscinas" defaultValue="on">
              <option value="on">Crear las que falten (P01, P02…)</option>
              <option value="">No crearlas</option>
            </select>
          </label>
          <label>Hectáreas por defecto de cada piscina<input name="hectareas" type="number" inputMode="decimal" step="0.01" min="0.01" placeholder="Si el Excel no trae una tercera columna" /></label>
          <div className="form-end"><SubmitButton pending="Importando…">Importar estructura</SubmitButton></div>
        </form>
        <form action={fillErpCodes} className="panel-actions">
          <SubmitButton className="secondary" pending="Completando…">Completar códigos que falten</SubmitButton>
        </form>
      </section>

      <form action={saveLevels} className="panel" aria-labelledby="niveles" id="niveles-arbol">
        <header className="panel-head"><h2 id="niveles">Niveles del árbol</h2></header>
        <p className="panel-note">Nombre de cada nivel, de la raíz hacia abajo (Empresa, Camaronera, Piscina, Corrida, Etapa de la corrida). Es solo una etiqueta.</p>
        <div className="panel-body form-grid">
          {Array.from({ length: maxDepth + 2 }, (_, d) => (
            <label key={d}>Nivel {d}<input name={`nivel_${d}`} defaultValue={levelName.get(d) ?? ""} placeholder={d === maxDepth + 1 ? "Opcional" : undefined} /></label>
          ))}
        </div>
        <div className="panel-actions"><SubmitButton>Guardar niveles</SubmitButton></div>
      </form>
    </>
  );
}
