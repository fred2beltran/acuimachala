import { dayIn } from "./acciones";
import { loadCyclesData, requireCompany } from "./data";
import { camaroneraLabel, corridaLabel } from "./estructura";
import { computeCycleKpis } from "./kpis";
import { corridaProd, resumenCosechas, sumarCorridas, type CorridaProd, type CosechaProd, type ProdTotales } from "./produccion";

export type ProdSearch = { camaronera?: string; piscina?: string; estado?: string; desde?: string; hasta?: string; ambito?: string };
export type Estado = "" | "curso" | "cerradas";

type Db = Awaited<ReturnType<typeof requireCompany>>["supabase"];
type FarmRow = { id: string; code: string; name: string };
type PondRow = { id: string; name: string; farm_id: string | null; hectares: number; kind?: string | null };
type CycleRow = { id: string; pond_id: string; start_date: string | null; stocking_date: string | null; closed_at: string | null };

export type Corrida = CorridaProd & {
  id: string;
  pond: string;
  farmId: string;
  label: string;
  stockingDate: string;
  closedAt: string | null;
  /** Cerrada dentro del período: entra en los índices por camaronera. */
  inPeriod: boolean;
};
export type Cosecha = CosechaProd & { id: string; cycleId: string; doc: number | null; docPrefix?: string | null; connectionId?: string | null; pond: string; farmId: string };
export type GrupoCamaronera = { id: string; label: string; corridas: Corrida[]; cerradas: ProdTotales; ha: number };

const isDay = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const byName = (a: string, b: string) => a.localeCompare(b, "es", { numeric: true });

/**
 * Lo que muestra Producción (y su Excel): corridas sembradas de las piscinas de engorde que estuvieron
 * en cultivo en el período (abiertas, o cerradas desde la fecha «desde»), sus índices, los índices de
 * las cerradas por camaronera y las cosechas con fecha en el período.
 * `connectionId = null` devuelve el consolidado (AZ + PL).
 */
export async function loadProduccion(db: Db, cid: string, sp: ProdSearch, connectionId: string | null = null) {
  const today = dayIn();
  const desde = isDay(sp.desde) ? sp.desde! : `${today.slice(0, 4)}-01-01`;
  const hasta = isDay(sp.hasta) && sp.hasta! >= desde ? sp.hasta! : today;
  const estado: Estado = sp.estado === "curso" || sp.estado === "cerradas" ? sp.estado : "";

  const [farmsRes, pondsRes, cyclesRes] = await Promise.all([
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    db.from("ponds").select("id, name, farm_id, hectares, kind").eq("company_id", cid),
    db.from("cycles").select("id, pond_id, start_date, stocking_date, closed_at").eq("company_id", cid).not("stocking_date", "is", null),
  ]);
  const farms = (farmsRes.error ? [] : farmsRes.data ?? []) as FarmRow[];
  let ponds = (pondsRes.data ?? []) as PondRow[];
  // Sin la migración 0034 no hay columna kind (todas son de engorde).
  if (pondsRes.error) ponds = ((await db.from("ponds").select("id, name, farm_id, hectares").eq("company_id", cid)).data ?? []) as PondRow[];
  // Los pre-criaderos no cosechan: su producción pasa a las piscinas por transferencia.
  const engorde = ponds.filter((p) => p.kind !== "precriadero").sort((a, b) => byName(a.name, b.name));
  const farmIds = new Set(farms.map((f) => f.id));
  const farmOf = (p: PondRow) => (p.farm_id && farmIds.has(p.farm_id) ? p.farm_id : "-");

  const farmId = farms.some((f) => f.id === sp.camaronera) ? sp.camaronera! : "";
  const pondId = engorde.some((p) => p.id === sp.piscina && (!farmId || p.farm_id === farmId)) ? sp.piscina! : "";
  const pondById = new Map(engorde.map((p) => [p.id, p]));
  const pondOk = (id: string) => pondById.has(id) && (!pondId || id === pondId) && (!farmId || pondById.get(id)!.farm_id === farmId);

  // En cultivo en el período: sembrada hasta «hasta» y abierta, o cerrada desde «desde».
  const cycles = ((cyclesRes.data ?? []) as CycleRow[]).filter((c) =>
    pondOk(c.pond_id) && c.stocking_date! <= hasta && (c.closed_at == null || c.closed_at >= desde));
  const loaded = await loadCyclesData(db, cycles.map((c) => c.id), { water: "none", connectionId });

  const corridas: Corrida[] = [];
  const cosechas: Cosecha[] = [];
  for (const c of cycles) {
    const l = loaded.get(c.id);
    if (!l) continue;
    const p = pondById.get(c.pond_id)!;
    const hs = (l.raw.harvests ?? []) as (CosechaProd & { id: string; doc_number?: number | null; doc_prefix?: string | null; connection_id?: string | null })[];
    const k = computeCycleKpis(l.data, today);
    const inPeriod = c.closed_at != null && c.closed_at <= hasta;
    const row: Corrida = {
      ...corridaProd(l.data, k, hs),
      id: c.id, pond: p.name, farmId: farmOf(p), label: corridaLabel(c.start_date ?? c.stocking_date),
      stockingDate: c.stocking_date!, closedAt: c.closed_at, inPeriod,
    };
    if (estado === "" || (estado === "curso" ? c.closed_at == null : inPeriod)) corridas.push(row);
    for (const h of hs) {
      if (h.date < desde || h.date > hasta) continue;
      cosechas.push({
        ...h,
        id: h.id,
        cycleId: c.id,
        doc: h.doc_number ?? null,
        docPrefix: h.doc_prefix ?? null,
        connectionId: h.connection_id ?? null,
        pond: p.name,
        farmId: farmOf(p),
      });
    }
  }
  corridas.sort((a, b) => byName(a.pond, b.pond) || b.stockingDate.localeCompare(a.stockingDate));
  cosechas.sort((a, b) => b.date.localeCompare(a.date) || byName(a.pond, b.pond));

  const farmLabel = new Map<string, string>([...farms.map((f) => [f.id, camaroneraLabel(f) ?? f.code] as [string, string]), ["-", "Sin camaronera"]]);
  const order = [...farms.map((f) => f.id), "-"];
  const grupos: GrupoCamaronera[] = order
    .map((id) => {
      const rows = corridas.filter((r) => r.farmId === id);
      return { id, label: farmLabel.get(id)!, corridas: rows, cerradas: sumarCorridas(rows.filter((r) => r.inPeriod)), ha: engorde.filter((p) => farmOf(p) === id).reduce((a, p) => a + Number(p.hectares || 0), 0) };
    })
    .filter((g) => g.corridas.length > 0);

  return {
    today, desde, hasta, estado, farmId, pondId,
    farms: farms.map((f) => ({ id: f.id, label: farmLabel.get(f.id)! })),
    ponds: engorde.map((p) => ({ id: p.id, name: p.name, farmId: p.farm_id ?? null })),
    farmLabel: (id: string) => farmLabel.get(id) ?? "Sin camaronera",
    manyFarms: farms.length > 1,
    corridas, grupos, cosechas,
    resumen: resumenCosechas(cosechas),
    cerradas: sumarCorridas(corridas.filter((r) => r.inPeriod)),
    enCurso: sumarCorridas(corridas.filter((r) => !r.closedAt)),
    filtered: !!(farmId || pondId || estado || sp.desde || sp.hasta),
  };
}

export type Produccion = Awaited<ReturnType<typeof loadProduccion>>;

/** Dirección con los filtros actuales (para el Excel). */
export function prodQuery(p: Pick<Produccion, "farmId" | "pondId" | "estado" | "desde" | "hasta">, ambito?: string) {
  const q = new URLSearchParams();
  if (p.farmId) q.set("camaronera", p.farmId);
  if (p.pondId) q.set("piscina", p.pondId);
  if (p.estado) q.set("estado", p.estado);
  q.set("desde", p.desde);
  q.set("hasta", p.hasta);
  if (ambito === "todos") q.set("ambito", "todos");
  return q.toString();
}

