import { cuadreCorrida, libroPorCamaronera, sumarCuadre, type LibroRpc, type CorridaCuadre, type CosechaIn, type CuadreRpc, type DiarioIn, type ErpIn } from "./cuadre";
import { invSettings } from "./descargos-erp";
import type { requireCompany } from "./data";
import { loadProduccion, type Corrida, type ProdSearch } from "./produccion-data";

type Db = Awaited<ReturnType<typeof requireCompany>>["supabase"];

export type CuadreFila = CorridaCuadre & Pick<Corrida, "id" | "pond" | "farmId" | "label" | "closedAt" | "stockingDate">;
export type GrupoCuadre = { id: string; label: string; filas: CuadreFila[]; total: ReturnType<typeof sumarCuadre> };

const CHUNK = 100;
const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

/**
 * Cuadre de producción con costos: las mismas corridas y filtros de Producción, con lo cargado en el libro de costos,
 * lo llevado a las cosechas, los ajustes, el saldo en la piscina, los diarios y el ingreso 005 de cada cosecha en el ERP.
 * `connectionId = null` devuelve el consolidado (AZ + PL).
 */
export async function loadCuadre(db: Db, cid: string, sp: ProdSearch, connectionId: string | null = null) {
  const p = await loadProduccion(db, cid, sp, connectionId);
  const ids = p.corridas.map((c) => c.id);

  const rpcRows: CuadreRpc[] = [];
  let missing = false;
  for (const part of chunks(ids)) {
    const r = await db.rpc("cuadre_corridas", { p_cycles: part, p_connection: connectionId });
    if (r.error) { missing = true; break; }
    rpcRows.push(...((r.data ?? []) as CuadreRpc[]));
  }

  const harvests: (CosechaIn & { cycle_id: string })[] = [];
  const diarios = new Map<string, DiarioIn>();
  const erp = new Map<string, ErpIn>();
  if (!missing) {
    for (const part of chunks(ids)) {
      const hq = db.from("harvests").select("id, cycle_id, doc_number, doc_prefix, connection_id, date, pounds, harvest_type, presentation, cost, legacy, voided_at").in("cycle_id", part).is("voided_at", null);
      const r = await (connectionId ? hq.eq("connection_id", connectionId) : hq);
      if (r.error) { missing = true; break; }
      harvests.push(...((r.data ?? []) as (CosechaIn & { cycle_id: string })[]));
    }
    const hids = harvests.map((h) => h.id);
    for (const part of chunks(hids)) {
      const dq = db.from("accounting_entries").select("source_id, total_debit, status, exported_at").eq("company_id", cid).eq("source", "cosecha").in("source_id", part);
      const eq = db.from("erp_inventory_sync").select("harvest_id, status, message, erp_tran, erp_num_sec, erp_num_comp, erp_voided_at, erp_total, erp_lines").in("harvest_id", part);
      const [d, e] = await Promise.all([
        connectionId ? dq.eq("connection_id", connectionId) : dq,
        connectionId ? eq.eq("connection_id", connectionId) : eq,
      ]);
      for (const x of (d.data ?? []) as DiarioIn[]) if (x.status !== "anulado") diarios.set(x.source_id, x);
      for (const x of (e.error ? [] : e.data ?? []) as ErpIn[]) erp.set(x.harvest_id, x);
    }
  }
  const settings = missing ? null : await invSettings(db, cid, connectionId);
  // Lo que el libro tiene fuera de las corridas de piscina (`p_connection = null` suma consolidado AZ + PL).
  type Fuera = { code: string; name: string; kind: string; saldo: number | string };
  const fueraRes = missing ? null : await db.rpc("cuadre_fuera_corridas", { cid, p_connection: connectionId });
  const fuera = (fueraRes && !fueraRes.error ? (fueraRes.data ?? []) as Fuera[] : []).map((f) => ({ ...f, saldo: Number(f.saldo) || 0 }));
  const has0052 = !!fueraRes && !fueraRes.error;
  // Libro de costos por camaronera hasta la fecha «hasta» (`p_connection = null` suma consolidado AZ + PL).
  const libroRes = missing ? null : await db.rpc("cuadre_libro", { cid, hasta: p.hasta, p_connection: connectionId });
  const libro = libroRes && !libroRes.error ? libroPorCamaronera((libroRes.data ?? []) as LibroRpc[], p.farmLabel) : null;

  const rpcBy = new Map(rpcRows.map((r) => [r.cycle_id, r]));
  const hBy = new Map<string, CosechaIn[]>();
  for (const h of harvests) hBy.set(h.cycle_id, [...(hBy.get(h.cycle_id) ?? []), h]);

  const filas: CuadreFila[] = [];
  for (const c of p.corridas) {
    const rpc = rpcBy.get(c.id);
    if (!rpc) continue;
    const cq = cuadreCorrida({ rpc, cerrada: !!c.closedAt, cosechas: hBy.get(c.id) ?? [], diarios, erp, settings, operacional: c.totalCost });
    filas.push({ ...cq, id: c.id, pond: c.pond, farmId: c.farmId, label: c.label, closedAt: c.closedAt, stockingDate: c.stockingDate });
  }
  const grupos: GrupoCuadre[] = p.grupos
    .map((g) => {
      const fs = filas.filter((f) => f.farmId === g.id);
      return { id: g.id, label: g.label, filas: fs, total: sumarCuadre(fs) };
    })
    .filter((g) => g.filas.length > 0);

  return { ...p, missing, filas, grupos, total: sumarCuadre(filas), fuera, fueraTotal: fuera.reduce((a, f) => a + f.saldo, 0), has0052, libro };
}

export type Cuadre = Awaited<ReturnType<typeof loadCuadre>>;
