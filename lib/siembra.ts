// Siembra con larvas de la bodega del ERP: reglas puras (sin red), para el formulario y las pruebas.
// Las larvas son productos del ERP de la línea 01-ACTIVOS BIOLOGICOS; stock, unidad y costo van tal cual.
import { num, type StockItem } from "./bodega";

/** Línea de productos del ERP (saelinp.linp_des_linp) de donde salen las larvas. */
export const LARVA_LINE = "01-ACTIVOS BIOLOGICOS";

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

/** ¿El producto es de la línea 01-ACTIVOS BIOLOGICOS? Acepta la descripción con o sin el código 01 delante. */
export function isLarvaLine(line: string | null | undefined): boolean {
  const l = fold(line ?? "");
  return l === fold(LARVA_LINE) || l === "ACTIVOS BIOLOGICOS";
}

export const larvaItems = (items: StockItem[]) => items.filter((i) => isLarvaLine(i.line));

/** Unidad del ERP que cuenta larvas una por una: entonces las larvas sembradas son la cantidad. */
export const countsLarvae = (unitName: string | null | undefined) => /^(U|UN|UND|UNID|UNIDAD|UNIDADES|LARVA|LARVAS|PL|PLS)\.?$/.test((unitName ?? "").trim().toUpperCase());

export type SowingForm = {
  date: string;
  warehouse_id: string;
  farm_id: string;
  pond_id: string;
  item_code: string;
  qty: string;
  /** Larvas sembradas (animales). Si la unidad del ERP es por larva, es la cantidad. */
  larvae: string;
  weight_g: string;
  hatchery: string;
};

export type SowingCheck = { field: Partial<Record<keyof SowingForm, string>>; errors: string[]; warnings: string[]; usd: number; unitCost: number | null; larvae: number | null };

const round2 = (n: number) => Math.round(n * 100) / 100;
const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const fmtQ = (n: number) => n.toLocaleString("es-EC", { maximumFractionDigits: 3 });

export function sowingLarvae(f: Pick<SowingForm, "qty" | "larvae">, it: Pick<StockItem, "unitName"> | undefined): number | null {
  return it && countsLarvae(it.unitName) ? num(f.qty) : num(f.larvae);
}

/**
 * Validación de la siembra. Lo mismo se vuelve a revisar al grabar, con el stock y el costo del ERP leídos en ese momento.
 * freePonds: piscinas sin ciclo abierto o con la corrida iniciada y sin sembrar (id → camaronera).
 * starts: fecha de inicio de la corrida ya iniciada de cada piscina; la siembra no puede ser antes.
 */
export function checkSowing(f: SowingForm, items: Map<string, StockItem>, o: { today: string; closedPeriods?: string[]; freePonds: Map<string, string | null>; starts?: Map<string, string> }): SowingCheck {
  const field: SowingCheck["field"] = {};
  const warnings: string[] = [];
  if (!f.date) field.date = "Escribe la fecha";
  else if (f.date > addDay(o.today, 1)) field.date = "La fecha no puede ser futura";
  else if (o.closedPeriods?.includes(f.date.slice(0, 7))) field.date = "Ese mes está cerrado en Costos";
  if (!f.warehouse_id) field.warehouse_id = "Elige la bodega";
  if (!f.pond_id) field.pond_id = "Elige la piscina";
  else if (!o.freePonds.has(f.pond_id)) field.pond_id = "Esa piscina ya tiene una corrida abierta";
  else if (f.farm_id && o.freePonds.get(f.pond_id) !== f.farm_id) field.pond_id = "La piscina no es de la camaronera elegida";
  const start = f.pond_id ? o.starts?.get(f.pond_id) : undefined;
  if (!field.date && f.date && start && f.date < start) field.date = `La corrida empezó el ${start.split("-").reverse().join("/")}: la siembra no puede ser antes`;

  const it = f.item_code ? items.get(f.item_code) : undefined;
  const q = num(f.qty);
  if (!f.item_code) field.item_code = "Elige la larva";
  else if (!it) field.item_code = "Esa larva no está en la bodega elegida";
  else if (!isLarvaLine(it.line)) field.item_code = `El producto no es de la línea ${LARVA_LINE}`;
  if (q == null) field.qty = "Escribe la cantidad";
  else if (q <= 0) field.qty = "La cantidad debe ser mayor que 0";
  else if (it && it.erpStock == null) field.qty = "El ERP no dio el stock de esta larva";
  else if (it && q > (it.erpStock ?? 0) + 0.0005) field.qty = `Stock insuficiente: disponible ${fmtQ(Math.max(it.erpStock ?? 0, 0))} ${it.unitName} en el ERP`;
  else if (it && (it.erpStock ?? 0) - q <= 0.0005) warnings.push("Deja esta larva sin stock en la bodega");

  const larvae = sowingLarvae(f, it);
  if (!(it && countsLarvae(it.unitName))) {
    if (larvae == null) field.larvae = "Escribe las larvas sembradas";
    else if (larvae < 1 || !Number.isInteger(larvae)) field.larvae = "Las larvas deben ser un número entero mayor que 0";
  }
  const w = num(f.weight_g);
  if (w != null && w < 0) field.weight_g = "El peso no puede ser negativo";

  const unitCost = it?.unitCost ?? null;
  if (it && unitCost == null) field.item_code = "El ERP no dio el costo de esta larva";
  const usd = round2((q ?? 0) * (unitCost ?? 0));
  return { field, errors: Object.values(field).filter(Boolean) as string[], warnings, usd, unitCost, larvae };
}
