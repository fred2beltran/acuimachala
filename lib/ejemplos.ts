// Ejemplos del botón «+» con los números reales de la piscina o de la finca: la misma cuenta
// que hace lib/kpis.ts, escrita paso a paso. Si falta un dato, no se devuelve ejemplo y el «+»
// muestra el ejemplo fijo de lib/indicadores.ts. Funciones puras (sin base de datos).

import { GRAMS_PER_LB, type CycleData, type CycleKpis, type WaterRanges } from "./kpis";
import type { IndicadorKey } from "./indicadores";
import { fmtDate } from "./format";
import { feedByDay } from "./dashboard";

export type Ejemplos = Partial<Record<IndicadorKey, string>>;

const n = (x: number, d = 0) => x.toLocaleString("es-EC", { maximumFractionDigits: d, minimumFractionDigits: d });
const usd = (x: number, d = 0) => `USD ${n(x, d)}`;
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const LB = n(GRAMS_PER_LB, 1); // «453,6»
const ok = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/** «a + b + c = total», con a lo más `max` sumandos (si hay más: «N registros suman total»). */
function suma(valores: number[], total: string, unidad: string, max = 4): string {
  if (valores.length === 1) return `${n(valores[0])} ${unidad}`;
  if (valores.length > max) return `${valores.length} registros suman ${total} ${unidad}`;
  return `${valores.map((v) => n(v)).join(" + ")} = ${total} ${unidad}`;
}

/** Lectura de agua frente al rango de Ajustes. */
function agua(valor: number | null | undefined, unidad: string, fuera: boolean, rango: string): string | undefined {
  if (!ok(valor)) return undefined;
  return `Última lectura ${n(valor, 1)}${unidad} con rango ${rango} → ${fuera ? "fuera de rango" : "en rango"}.`;
}

export type ExtraCiclo = {
  /** Kg de alimento de los últimos 7 días y de los 7 anteriores. */
  feed7?: number;
  feedPrev7?: number;
  lastWater?: { oxygen_mg_l: number | null; ph: number | null; temp_c: number | null } | null;
  ranges?: WaterRanges;
};

/** Ejemplos de una piscina (ciclo) con sus propios registros. */
export function ejemplosCiclo(d: CycleData, k: CycleKpis, extra: ExtraCiclo = {}): Ejemplos {
  const e: Ejemplos = {};
  const closed = d.cycle.closed_at != null;
  const weighed = [...d.samplings].filter((s) => s.avg_weight_g != null && Number(s.avg_weight_g) > 0).sort((a, b) => a.date.localeCompare(b.date));
  const last = weighed.at(-1);
  const prev = weighed.at(-2);
  const harvestLbs = [...d.harvests].sort((a, b) => a.date.localeCompare(b.date)).map((h) => Number(h.pounds) || 0);
  const standingLb = closed ? 0 : k.biomassLb;
  const producedLb = closed ? k.harvestedLb : standingLb + k.harvestedLb;

  // Biomasa
  if (closed && k.harvestedLb > 0) e.biomasa = `Ciclo cerrado: cosechado ${suma(harvestLbs, n(k.harvestedLb), "lb")}.`;
  else if (!closed && last && k.population > 0) {
    const g = k.population * Number(last.avg_weight_g);
    e.biomasa = `${n(k.population)} camarones × ${n(Number(last.avg_weight_g), 1)} g = ${n(g)} g ÷ ${LB} = ${n(k.biomassLb)} lb.`;
  }

  // Peso promedio
  if (closed && k.population > 0 && ok(k.avgWeightG) && k.populationSource === "cosecha")
    e.peso = `${n(k.harvestedLb)} lb × ${LB} ÷ ${n(k.population)} camarones cosechados = ${n(k.avgWeightG, 1)} g.`;
  else if (!closed && last) e.peso = `Muestreo del ${fmtDate(last.date)}: ${n(Number(last.avg_weight_g), 1)} g por camarón.`;

  // Crecimiento semanal
  if (last && prev && ok(k.weeklyGrowthG)) {
    const dias = Math.round((Date.parse(last.date) - Date.parse(prev.date)) / 86_400_000);
    const a = Number(prev.avg_weight_g), b = Number(last.avg_weight_g);
    e.crecimiento = `El ${fmtDate(prev.date, { year: false })} pesaba ${n(a, 1)} g y el ${fmtDate(last.date, { year: false })} ${n(b, 1)} g → (${n(b, 1)} − ${n(a, 1)}) ÷ ${dias} días × 7 = ${n(k.weeklyGrowthG, 2)} g por semana.`;
  }

  // Supervivencia y población
  const counts = [...d.samplings].filter((s) => s.estimated_population != null).sort((a, b) => a.date.localeCompare(b.date));
  const conteo = counts.at(-1);
  if (ok(k.survivalPct) && k.stocked > 0) {
    const vivos = (k.survivalPct / 100) * k.stocked;
    if (k.populationSource === "cosecha")
      e.supervivencia = `Sembraste ${n(k.stocked)} y se cosecharon ${n(vivos)} → ${n(vivos)} ÷ ${n(k.stocked)} × 100 = ${n(k.survivalPct, 1)} %.`;
    else if (conteo) {
      const est = Number(conteo.estimated_population);
      const raleos = Math.max(0, vivos - est);
      e.supervivencia = raleos >= 1
        ? `Sembraste ${n(k.stocked)}; conteo ${n(est)} + ${n(raleos)} raleados antes = ${n(vivos)} → ${n(vivos)} ÷ ${n(k.stocked)} × 100 = ${n(k.survivalPct, 1)} %.`
        : `Sembraste ${n(k.stocked)} y el conteo da ${n(est)} → ${n(est)} ÷ ${n(k.stocked)} × 100 = ${n(k.survivalPct, 1)} %.`;
    }
  }
  if (k.populationSource === "conteo" && conteo) {
    const est = Number(conteo.estimated_population);
    const salio = est - k.population;
    e.poblacion = salio >= 1
      ? `Conteo del ${fmtDate(conteo.date, { year: false })}: ${n(est)} − ${n(salio)} raleados después = ${n(k.population)}.`
      : `Conteo del ${fmtDate(conteo.date, { year: false })}: ${n(k.population)} camarones.`;
  } else if (k.populationSource === "siembra" && k.stocked > 0) {
    const salio = k.stocked - k.population;
    e.poblacion = salio >= 1
      ? `Sin conteo: ${n(k.stocked)} sembradas − ${n(salio)} cosechados = ${n(k.population)} (máximo posible).`
      : `Sin conteo: se usan las ${n(k.stocked)} larvas sembradas (máximo posible).`;
  } else if (k.populationSource === "cosecha" && ok(k.avgWeightG) && k.avgWeightG > 0)
    e.poblacion = `${n(k.harvestedLb)} lb × ${LB} ÷ ${n(k.avgWeightG, 1)} g = ${n(k.population)} camarones cosechados.`;

  // Densidad
  if (ok(k.densityPerM2) && d.hectares > 0)
    e.densidad = `${n(k.stocked)} larvas en ${n(d.hectares, 2)} ha (${n(d.hectares * 10_000)} m²) → ${n(k.stocked)} ÷ ${n(d.hectares * 10_000)} = ${n(k.densityPerM2, 1)} por m².`;

  // FCR
  if (ok(k.fcr) && k.feedKg > 0) {
    const finalKg = producedLb * (GRAMS_PER_LB / 1000);
    const inicial = (k.stocked * Number(d.cycle.stocking_weight_g || 0)) / 1000;
    const ganado = finalKg - inicial;
    const base = `${n(producedLb)} lb = ${n(finalKg)} kg`;
    e.fcr = inicial >= 1
      ? `Diste ${n(k.feedKg)} kg. Camarón: ${base} − ${n(inicial)} kg de larva = ${n(ganado)} kg → ${n(k.feedKg)} ÷ ${n(ganado)} = ${n(k.fcr, 2)}.`
      : `Diste ${n(k.feedKg)} kg y la piscina produjo ${base} → ${n(k.feedKg)} ÷ ${n(ganado)} = ${n(k.fcr, 2)}.`;
  }

  // Alimento
  const feeds = d.feedings.map((f) => Number(f.kg) || 0).filter((x) => x > 0);
  if (feeds.length) e.alimento = feeds.length === 1 ? `Un registro de ${n(k.feedKg)} kg.` : `${feeds.length} registros de alimento suman ${n(k.feedKg)} kg.`;
  if (ok(extra.feed7) && extra.feed7 > 0) {
    const p = extra.feedPrev7 ?? 0;
    e.alimento7 = p > 0
      ? `Esta semana ${n(extra.feed7)} kg y la anterior ${n(p)} kg → ${extra.feed7 >= p ? "▲ +" : "▼ −"}${n(Math.abs((extra.feed7 - p) / p) * 100)} %.`
      : `Esta semana ${n(extra.feed7)} kg; la anterior no tiene registros para comparar.`;
  }

  // Cosechado y rendimiento
  if (harvestLbs.length) e.cosechado = `${harvestLbs.length === 1 ? "Una cosecha de " : ""}${suma(harvestLbs, n(k.harvestedLb), "lb")}.`;
  if (ok(k.yieldLbHa) && d.hectares > 0)
    e.rendimiento = closed || k.harvestedLb === 0
      ? `${n(producedLb)} lb ÷ ${n(d.hectares, 2)} ha = ${n(k.yieldLbHa)} lb por hectárea.`
      : `(${n(standingLb)} en la piscina + ${n(k.harvestedLb)} cosechadas) ÷ ${n(d.hectares, 2)} ha = ${n(k.yieldLbHa)} lb por hectárea.`;

  // Agua
  const w = extra.lastWater, r = extra.ranges;
  if (w && r) {
    e.oxigeno = ok(w.oxygen_mg_l) ? `Última lectura ${n(w.oxygen_mg_l, 1)} mg/L con mínimo ${n(r.oxygenMin, 1)} → ${w.oxygen_mg_l < r.oxygenMin ? "«Atender ya»" : "en rango"}.` : undefined;
    e.ph = agua(w.ph, "", ok(w.ph) && (w.ph < r.phMin || w.ph > r.phMax), `${n(r.phMin, 1)} a ${n(r.phMax, 1)}`);
    e.temperatura = agua(w.temp_c, " °C", ok(w.temp_c) && (w.temp_c < r.tempMin || w.temp_c > r.tempMax), `${n(r.tempMin)} a ${n(r.tempMax)} °C`);
  }

  // Dinero
  if (k.totalCost > 0) {
    const partes: [string, number][] = [
      ["larva", Number(d.cycle.larvae_cost) || 0],
      ["alimento", sum(d.feedings, (f) => f.cost)],
      ["otros", sum(d.expenses, (x) => x.amount)],
      ["prorrateo", d.indirectCost ?? 0],
      [(d.transferCost ?? 0) < 0 ? "transferido" : "juveniles", d.transferCost ?? 0],
    ];
    // Con el libro de costos (0052) el total incluye insumos de bodega y preparación.
    const resto = Math.round((k.totalCost - partes.reduce((a, [, v]) => a + v, 0)) * 100) / 100;
    if (resto !== 0) partes.push(["insumos y otros", resto]);
    const usadas = partes.filter(([, v]) => v !== 0);
    e.costoTotal = usadas.length > 1 ? `${usadas.map(([l, v]) => `${l} ${n(v)}`).join(" + ")} = ${usd(k.totalCost)}.` : `${usadas[0]?.[0] ?? "costo"}: ${usd(k.totalCost)}.`;
    if (ok(k.costPerLb) && producedLb > 0) e.costoLb = `${usd(k.totalCost)} ÷ ${n(producedLb)} lb = ${usd(k.costPerLb, 2)} por libra.`;
    if (ok(k.costPerHaDay) && d.hectares > 0) e.costoHaDia = `${usd(k.totalCost)} ÷ ${n(d.hectares, 2)} ha ÷ ${k.daysOfCulture} días = ${usd(k.costPerHaDay, 2)} por ha y día.`;
  }
  if (k.revenue > 0) {
    const hs = d.harvests.filter((h) => Number(h.pounds) > 0 && Number(h.price_per_lb) > 0);
    e.ventas = hs.length === 1
      ? `${n(Number(hs[0].pounds))} lb × ${usd(Number(hs[0].price_per_lb), 2)} = ${usd(k.revenue)}.`
      : hs.length <= 3
        ? `${hs.map((h) => `${n(Number(h.pounds))} lb × ${n(Number(h.price_per_lb), 2)}`).join(" + ")} = ${usd(k.revenue)}.`
        : `${hs.length} cosechas (libras × precio) suman ${usd(k.revenue)}.`;
  }
  if (k.revenue > 0 || k.totalCost > 0) e.margen = `${usd(k.revenue)} − ${usd(k.totalCost)} = ${usd(k.margin)}.`;

  for (const key of Object.keys(e) as IndicadorKey[]) if (!e[key]) delete e[key];
  return e;
}

/** Ejemplos de los totales de la finca (Inicio): suma de las piscinas que se muestran. */
export function ejemplosFinca(
  rows: { pond: string; k: CycleKpis }[],
  totals: { biomassLb: number; feedKg: number; gainKg: number; fcr: number | null; survivors: number; stockedCounted: number; survivalPct: number | null },
  feed7: number,
  feedPrev7: number,
): Ejemplos {
  const e: Ejemplos = {};
  const conBiomasa = rows.filter((r) => r.k.biomassLb > 0);
  if (conBiomasa.length === 1) e.biomasa = `${conBiomasa[0].pond}: ${n(totals.biomassLb)} lb.`;
  else if (conBiomasa.length > 1) {
    const top = conBiomasa.slice(0, 3).map((r) => `${r.pond} ${n(r.k.biomassLb)}`);
    const resto = conBiomasa.length > 3 ? ` + ${conBiomasa.length - 3} piscinas más` : "";
    e.biomasa = `${top.join(" + ")}${resto} = ${n(totals.biomassLb)} lb.`;
  }
  if (ok(totals.fcr) && totals.gainKg > 0)
    e.fcr = `Alimento de las piscinas ${n(totals.feedKg)} kg ÷ camarón ganado ${n(totals.gainKg)} kg = ${n(totals.fcr, 2)}.`;
  if (ok(totals.survivalPct) && totals.stockedCounted > 0)
    e.supervivencia = `Piscinas con conteo: ${n(totals.survivors)} vivos ÷ ${n(totals.stockedCounted)} sembrados × 100 = ${n(totals.survivalPct, 1)} %.`;
  if (feed7 > 0)
    e.alimento7 = feedPrev7 > 0
      ? `Esta semana ${n(feed7)} kg y la anterior ${n(feedPrev7)} kg → ${feed7 >= feedPrev7 ? "▲ +" : "▼ −"}${n(Math.abs((feed7 - feedPrev7) / feedPrev7) * 100)} %.`
      : `Esta semana ${n(feed7)} kg; la anterior no tiene registros para comparar.`;
  return e;
}

/** Kg de alimento de los últimos 7 días y de los 7 anteriores (como en la ficha de la piscina). */
export function feedWeeks(feedings: { date: string; kg: number }[], today: string): { feed7: number; feedPrev7: number } {
  const days = feedByDay(feedings, today, 14);
  return { feed7: sum(days.slice(7), (d) => d.y), feedPrev7: sum(days.slice(0, 7), (d) => d.y) };
}
