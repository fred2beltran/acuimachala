// Calcula los indicadores de la app (lib/kpis.ts) sobre la simulación cargada.
// Uso: bash supabase/tests/seed_test.sh --json | sed -n '/^\[/,$p' > /tmp/ciclos.json
//      node --experimental-strip-types supabase/seed/kpis_simulacion.ts /tmp/ciclos.json
import { readFileSync } from "node:fs";
// @ts-ignore: Node ejecuta el .ts directamente (--experimental-strip-types)
import { computeCycleKpis } from "../../lib/kpis.ts";

const HOY = "2026-11-30";
const n = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]));
const ciclos = JSON.parse(readFileSync(process.argv[2], "utf8"));
const filas = ciclos.map((c: any) => {
  const k = computeCycleKpis(
    { cycle: n(c.cycle) as any, hectares: Number(c.hectares), feedings: c.feedings.map(n), samplings: c.samplings.map(n), harvests: c.harvests.map(n), expenses: c.expenses.map(n) },
    HOY,
  );
  const r = (x: number | null, d = 2) => (x == null ? null : Number(x.toFixed(d)));
  return { piscina: c.name, ha: Number(c.hectares), dias: k.daysOfCulture, pesoG: r(k.avgWeightG), supervivPct: r(k.survivalPct, 1), biomasaLb: r(k.biomassLb, 0), alimentoKg: r(k.feedKg, 0), fca: r(k.fcr), gSemana: r(k.weeklyGrowthG), cosechadoLb: r(k.harvestedLb, 0), ingresos: r(k.revenue, 0), costoTotal: r(k.totalCost, 0), costoLb: r(k.costPerLb), costoHaDia: r(k.costPerHaDay), margen: r(k.margin, 0) };
});
console.log(JSON.stringify(filas, null, 1));
