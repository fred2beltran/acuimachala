// Cuadre de la producción de camarón con los costos (Administración › Costos y contabilidad › Cuadre de producción).
// Funciones puras: reciben lo ya leído (cuadre_corridas de la migración 0051, cosechas, diarios y bitácora del ERP)
// y devuelven las cifras y las diferencias de cada corrida.
//
// Lo que debe cuadrar (propuesta a Freddy, 2026-12-14):
// 1. Corrida: costo cargado = costo llevado a las cosechas + mortalidad anormal + ajuste de cierre + saldo en la piscina.
//    Una corrida cerrada queda con saldo cero.
// 2. El saldo del libro de costos = el saldo de los diarios en 1.2.03.01.001 con los centros de la corrida.
// 3. Cada cosecha: su costo = sus líneas por etapa = el debe de su diario = el valor de su ingreso 005 en el ERP,
//    y sus libras = las libras del ingreso.
// 4. El costo que muestra Producción (registros de la corrida) = el costo cargado en el libro.

import { harvestErpState, type HarvestErpRow, type InvSettings } from "./descargos-erp";
import { formatHarvestRef } from "./doc-ref";

/** Diferencias menores a medio dólar son redondeo de las líneas. */
export const TOL = 0.5;

export type CuadreRpc = {
  cycle_id: string;
  cargado: number | string;
  por_elemento: Record<string, number | string> | null;
  a_cosechas: number | string;
  mortalidad: number | string;
  cierre: number | string;
  saldo: number | string;
  diario_saldo: number | string;
  diarios_incompletos: number | string;
  lineas_cosecha: Record<string, number | string> | null;
};

export type CosechaIn = {
  id: string;
  doc_number?: number | null;
  doc_prefix?: string | null;
  connection_id?: string | null;
  date: string;
  pounds: number | string;
  harvest_type?: string | null;
  presentation?: string | null;
  cost?: number | string | null;
  legacy?: boolean | null;
  voided_at?: string | null;
};

export type DiarioIn = { source_id: string; total_debit: number | string; status: string; exported_at?: string | null };
export type ErpIn = HarvestErpRow & { erp_total?: number | string | null; erp_lines?: { cantidad?: number | string | null }[] | null };

export type Nivel = "error" | "aviso";
export type Diferencia = { nivel: Nivel; texto: string; monto?: number };

export type CosechaCuadre = {
  id: string;
  doc: string;
  date: string;
  tipo: string;
  presentacion: string;
  lb: number;
  costo: number | null;
  costoLb: number | null;
  legacy: boolean;
  diario: number | null;
  erpValor: number | null;
  erpLb: number | null;
  erpTexto: string;
  erpCls: "verde" | "amarillo" | "rojo" | "neutral";
  diferencias: Diferencia[];
};

export type Elementos = { larva: number; alimento: number; insumos: number; indirectos: number; otros: number };

export type CorridaCuadre = {
  cycleId: string;
  cerrada: boolean;
  lb: number;
  lbValoradas: number;
  cargado: number;
  elementos: Elementos;
  aCosechas: number;
  mortalidad: number;
  cierre: number;
  saldo: number;
  /** cargado − (cosechas + mortalidad + cierre + saldo): debe ser cero. */
  descuadre: number;
  diarioSaldo: number;
  operacional: number | null;
  costoLb: number | null;
  cosechas: CosechaCuadre[];
  diferencias: Diferencia[];
};

const n = (x: unknown) => {
  const v = Number(x);
  return Number.isFinite(v) ? v : 0;
};
const r2 = (x: number) => Math.round(x * 100) / 100;
const off = (a: number, b: number, tol = TOL) => Math.abs(a - b) >= tol;

/** Agrupa los elementos de costo del libro en lo que lee un administrador. */
export function agruparElementos(por: Record<string, number | string> | null | undefined): Elementos {
  const e: Elementos = { larva: 0, alimento: 0, insumos: 0, indirectos: 0, otros: 0 };
  for (const [code, v] of Object.entries(por ?? {})) {
    const amt = n(v);
    if (code === "LARVA" || code === "JUVEN") e.larva += amt;
    else if (code === "ALIM") e.alimento += amt;
    else if (code === "INSUM") e.insumos += amt;
    else if (["ENERG", "COMB", "MO", "PREP", "MANT", "DEPR", "IND", "COSECHA", "ADMIN"].includes(code)) e.indirectos += amt;
    else e.otros += amt;
  }
  return { larva: r2(e.larva), alimento: r2(e.alimento), insumos: r2(e.insumos), indirectos: r2(e.indirectos), otros: r2(e.otros) };
}

const docLabel = (d?: number | null, prefix?: string | null) => (d == null ? "COS" : formatHarvestRef(d, prefix));
const usd = (x: number) => x.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lbs = (x: number) => x.toLocaleString("es-EC", { maximumFractionDigits: 2 });

/** Cuadre de una cosecha: costo, líneas, diario y ERP. */
export function cuadreCosecha(h: CosechaIn, lineas: number | null, diario: DiarioIn | undefined, erp: ErpIn | undefined, s: InvSettings | null): CosechaCuadre {
  const lb = n(h.pounds);
  const legacy = !!h.legacy;
  const costo = h.cost == null ? null : n(h.cost);
  const d: Diferencia[] = [];
  const state = harvestErpState(erp, { legacy, cost: h.cost ?? null, voided_at: h.voided_at ?? null }, s);
  const enErp = !!erp && (erp.status === "enviado" || erp.status === "existia") && !erp.erp_voided_at;
  const erpValor = enErp && erp!.status === "enviado" && erp!.erp_total != null ? n(erp!.erp_total) : null;
  const erpLines = enErp && Array.isArray(erp!.erp_lines) && erp!.erp_lines.length ? erp!.erp_lines : null;
  const erpLb = erpLines ? erpLines.reduce((a, l) => a + n(l?.cantidad), 0) : null;

  if (legacy) {
    d.push({ nivel: "aviso", texto: "Cosecha histórica: no tiene costo ni va al ERP" });
  } else {
    if (costo == null) d.push({ nivel: "error", texto: "Cosecha sin valorar: no tiene costo" });
    else {
      if (lineas == null ? costo !== 0 : off(lineas, costo)) d.push({ nivel: "error", texto: "Las líneas por etapa no suman el costo de la cosecha", monto: r2(costo - (lineas ?? 0)) });
      if (!diario) d.push({ nivel: "error", texto: "No tiene diario de cosecha", monto: costo });
      else if (off(n(diario.total_debit), costo)) d.push({ nivel: "error", texto: "El diario no tiene el mismo valor que la cosecha", monto: r2(costo - n(diario.total_debit)) });
      else if (diario.status === "incompleto") d.push({ nivel: "aviso", texto: "Diario de cosecha incompleto (revisa Diarios)" });
      if (erpValor != null && off(erpValor, costo)) d.push({ nivel: "error", texto: "El ingreso en el ERP tiene otro valor", monto: r2(costo - erpValor) });
      if (enErp && erp!.status === "existia") d.push({ nivel: "aviso", texto: "Ya existía en el ERP: confirma allá su valor y libras" });
    }
    if (erpLb != null && off(erpLb, lb, 0.01)) d.push({ nivel: "error", texto: `El ingreso en el ERP tiene ${lbs(erpLb)} lb y la cosecha ${lbs(lb)} lb` });
    if (!enErp && state.cls !== "neutral") d.push({ nivel: state.cls === "rojo" ? "error" : "aviso", texto: state.detail ? `${state.text}: ${state.detail}` : state.text });
  }
  return {
    id: h.id,
    doc: docLabel(h.doc_number, h.doc_prefix),
    date: h.date,
    tipo: h.harvest_type === "final" ? "Final" : "Raleo",
    presentacion: h.presentation === "cola" ? "Cola" : "Entero",
    lb,
    costo,
    costoLb: costo != null && lb > 0 ? costo / lb : null,
    legacy,
    diario: diario ? n(diario.total_debit) : null,
    erpValor,
    erpLb,
    erpTexto: state.text,
    erpCls: state.cls,
    diferencias: d,
  };
}

/** Cuadre de una corrida con sus cosechas vigentes. `operacional` = costo que muestra Producción. */
export function cuadreCorrida(args: {
  rpc: CuadreRpc;
  cerrada: boolean;
  cosechas: CosechaIn[];
  diarios: Map<string, DiarioIn>;
  erp: Map<string, ErpIn>;
  settings: InvSettings | null;
  operacional: number | null;
}): CorridaCuadre {
  const { rpc, cerrada, settings } = args;
  const vigentes = args.cosechas.filter((h) => !h.voided_at).sort((a, b) => a.date.localeCompare(b.date));
  const lineas = rpc.lineas_cosecha ?? {};
  const cosechas = vigentes.map((h) => cuadreCosecha(h, h.id in lineas ? n(lineas[h.id]) : null, args.diarios.get(h.id), args.erp.get(h.id), settings));
  const cargado = r2(n(rpc.cargado));
  const aCosechas = r2(n(rpc.a_cosechas));
  const mortalidad = r2(n(rpc.mortalidad));
  const cierre = r2(n(rpc.cierre));
  const saldo = r2(n(rpc.saldo));
  const diarioSaldo = r2(n(rpc.diario_saldo));
  const descuadre = r2(cargado - aCosechas - mortalidad - cierre - saldo);
  const lb = cosechas.reduce((a, c) => a + c.lb, 0);
  const valoradas = cosechas.filter((c) => !c.legacy && c.costo != null);
  const lbValoradas = valoradas.reduce((a, c) => a + c.lb, 0);
  const hayHistoricas = cosechas.some((c) => c.legacy);

  const d: Diferencia[] = [];
  if (off(descuadre, 0)) d.push({ nivel: "error", texto: "Lo cargado no es igual a cosechas + ajustes + saldo", monto: descuadre });
  if (cerrada && off(saldo, 0)) {
    d.push(hayHistoricas
      ? { nivel: "aviso", texto: "Corrida cerrada con cosechas históricas: el saldo se quedó en la piscina (no tiene ajuste de cierre)", monto: saldo }
      : { nivel: "error", texto: "Corrida cerrada con saldo en la piscina: falta el ajuste de cierre", monto: saldo });
  }
  if (!cerrada && cosechas.some((c) => c.tipo === "Final" && !c.legacy) && off(saldo, 0)) {
    d.push({ nivel: "aviso", texto: "Costos llegados después de la cosecha final: se liquidan al cerrar la corrida", monto: saldo });
  }
  if (off(diarioSaldo, saldo)) {
    d.push({
      nivel: hayHistoricas ? "aviso" : "error",
      texto: hayHistoricas
        ? "Los diarios no dan el mismo saldo que el libro (hay cosechas históricas, sin diario por etapa)"
        : "Los diarios no dan el mismo saldo que el libro de costos: falta o sobra un diario",
      monto: r2(saldo - diarioSaldo),
    });
  }
  const inc = n(rpc.diarios_incompletos);
  if (inc > 0) d.push({ nivel: "aviso", texto: inc === 1 ? "1 diario de la corrida está incompleto" : `${inc} diarios de la corrida están incompletos` });
  if (args.operacional != null && off(args.operacional, cargado)) {
    d.push({ nivel: "aviso", texto: "Producción muestra otro costo que el libro (registros sin pasar al libro o anteriores a él)", monto: r2(args.operacional - cargado) });
  }
  for (const c of cosechas) for (const x of c.diferencias) d.push({ ...x, texto: `${c.doc}: ${x.texto}` });

  return {
    cycleId: rpc.cycle_id,
    cerrada,
    lb,
    lbValoradas,
    cargado,
    elementos: agruparElementos(rpc.por_elemento),
    aCosechas,
    mortalidad,
    cierre,
    saldo,
    descuadre,
    diarioSaldo,
    operacional: args.operacional,
    costoLb: lbValoradas > 0 ? aCosechas / lbValoradas : null,
    cosechas,
    diferencias: d,
  };
}

/** Estado del cuadre de una corrida para la tabla. */
export function estadoCuadre(c: Pick<CorridaCuadre, "diferencias">): { cls: "verde" | "amarillo" | "rojo"; text: string } {
  const errores = c.diferencias.filter((x) => x.nivel === "error").length;
  const avisos = c.diferencias.length - errores;
  if (errores) return { cls: "rojo", text: errores === 1 ? "1 diferencia" : `${errores} diferencias` };
  if (avisos) return { cls: "amarillo", text: avisos === 1 ? "Cuadra · 1 aviso" : `Cuadra · ${avisos} avisos` };
  return { cls: "verde", text: "Cuadra" };
}

export type TotalesCuadre = Pick<CorridaCuadre, "lb" | "lbValoradas" | "cargado" | "aCosechas" | "mortalidad" | "cierre" | "saldo" | "descuadre" | "diarioSaldo" | "costoLb"> & {
  corridas: number;
  conDiferencias: number;
};

export function sumarCuadre(rows: CorridaCuadre[]): TotalesCuadre {
  const s = (f: (r: CorridaCuadre) => number) => r2(rows.reduce((a, r) => a + f(r), 0));
  const lbValoradas = rows.reduce((a, r) => a + r.lbValoradas, 0);
  const aCosechas = s((r) => r.aCosechas);
  return {
    corridas: rows.length,
    conDiferencias: rows.filter((r) => r.diferencias.some((d) => d.nivel === "error")).length,
    lb: rows.reduce((a, r) => a + r.lb, 0),
    lbValoradas,
    cargado: s((r) => r.cargado),
    aCosechas,
    mortalidad: s((r) => r.mortalidad),
    cierre: s((r) => r.cierre),
    saldo: s((r) => r.saldo),
    descuadre: s((r) => r.descuadre),
    diarioSaldo: s((r) => r.diarioSaldo),
    costoLb: lbValoradas > 0 ? aCosechas / lbValoradas : null,
  };
}

export const fmtUsd = usd;

/** Libro de costos de una camaronera por tipo de centro (cuadre_libro, 0054). */
export type LibroFila = { farmId: string | null; label: string; corridas: number; indirectos: number; precriaderos: number; otros: number; total: number };
export type LibroRpc = { farm_id: string | null; kind: string; saldo: number | string };

/**
 * Agrupa el libro por camaronera: corridas (costo directo) + indirectos 901–905 (prorrateos a CIF) + pre-criaderos +
 * otros = total. La suma de todas es el libro de costos completo (lo que muestra Costos).
 */
export function libroPorCamaronera(rows: LibroRpc[], farmLabel: (id: string) => string): { filas: LibroFila[]; total: LibroFila } {
  const by = new Map<string, LibroFila>();
  const r2 = (n: number) => Math.round(n * 100) / 100;
  for (const r of rows) {
    const key = r.farm_id ?? "";
    const f = by.get(key) ?? { farmId: r.farm_id, label: r.farm_id ? farmLabel(r.farm_id) : "Empresa (sin camaronera)", corridas: 0, indirectos: 0, precriaderos: 0, otros: 0, total: 0 };
    const v = Number(r.saldo) || 0;
    const k = r.kind === "corridas" || r.kind === "indirectos" || r.kind === "precriaderos" ? r.kind : "otros";
    f[k] = r2(f[k] + v);
    f.total = r2(f.total + v);
    by.set(key, f);
  }
  const filas = [...by.values()].sort((a, b) => (a.farmId === null ? 1 : b.farmId === null ? -1 : a.label.localeCompare(b.label)));
  const total = filas.reduce<LibroFila>((t, f) => ({
    ...t, corridas: r2(t.corridas + f.corridas), indirectos: r2(t.indirectos + f.indirectos),
    precriaderos: r2(t.precriaderos + f.precriaderos), otros: r2(t.otros + f.otros), total: r2(t.total + f.total),
  }), { farmId: null, label: "Total", corridas: 0, indirectos: 0, precriaderos: 0, otros: 0, total: 0 });
  return { filas, total };
}

/**
 * Cadena del activo biológico (regla de Freddy, NIC 41 al costo): lo cargado a las corridas (directos + indirectos
 * prorrateados a corridas) = inventario de camarón por las cosechas + mortalidad anormal + ajuste de cierre + saldo en
 * piscinas; y lo llevado a inventario = debe de los diarios de cosecha = ingreso 005 en el ERP.
 */
export type Cadena = {
  activo: number;
  inventario: number; diarios: number; erp: number; erpPendientes: number;
  mortalidad: number; cierre: number; piscinas: number; diferencia: number;
  diarioVsInventario: number; erpVsInventario: number;
  cifFuera: number;
};

export function cadenaActivo(rows: CorridaCuadre[], cifFuera = 0): Cadena {
  const s = (f: (r: CorridaCuadre) => number) => r2(rows.reduce((a, r) => a + f(r), 0));
  const hs = rows.flatMap((r) => r.cosechas.filter((h) => !h.legacy && h.costo != null));
  const activo = s((r) => r.cargado);
  const inventario = s((r) => r.aCosechas);
  const diarios = r2(hs.reduce((a, h) => a + (h.diario ?? 0), 0));
  const enErp = hs.filter((h) => h.erpValor != null);
  const erp = r2(enErp.reduce((a, h) => a + (h.erpValor ?? 0), 0));
  const erpPendiente = r2(hs.filter((h) => h.erpValor == null).reduce((a, h) => a + (h.costo ?? 0), 0));
  const mortalidad = s((r) => r.mortalidad);
  const cierre = s((r) => r.cierre);
  const piscinas = s((r) => r.saldo);
  return {
    activo,
    inventario, diarios, erp, erpPendientes: hs.length - enErp.length,
    mortalidad, cierre, piscinas,
    diferencia: r2(activo - inventario - mortalidad - cierre - piscinas),
    diarioVsInventario: r2(diarios - inventario),
    erpVsInventario: r2(erp + erpPendiente - inventario),
    cifFuera: r2(cifFuera),
  };
}
