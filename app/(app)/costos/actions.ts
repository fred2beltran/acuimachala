"use server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import ExcelJS from "exceljs";
import { buildJournalLines, movementsFor, parseErpStructure, periodLabel, pondNameFor, pondNumber, type JournalKind } from "@/lib/costos";
import { loadCenters, loadElements, loadMappings, loadPeriodMovements } from "@/lib/costos-data";
import { ERP_KEY_COOKIE, generateErpKey } from "@/lib/erp-key";

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return v == null || String(v).trim() === "" ? null : String(v).trim();
};
const num = (f: FormData, k: string) => {
  const v = str(f, k);
  return v == null ? null : Number(v.replace(",", "."));
};
/** "2026-09" (del selector) → "2026-09-01". */
const periodFrom = (f: FormData) => {
  const v = str(f, "periodo") ?? "";
  return /^\d{4}-\d{2}(-01)?$/.test(v) ? `${v.slice(0, 7)}-01` : null;
};
const back = (f: FormData, fallback: string) => {
  const v = str(f, "volver");
  return v && (v.startsWith("/costos") || v.startsWith("/camaroneras")) ? v : fallback;
};
const withMsg = (path: string, key: "ok" | "error", msg: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(msg)}`;
function done(path: string, msg: string): never {
  revalidatePath("/costos", "layout");
  if (path.startsWith("/camaroneras")) { revalidatePath("/camaroneras"); revalidatePath("/piscinas"); }
  redirect(withMsg(path, "ok", msg));
}
function fail(path: string, error: { code?: string; message: string } | string): never {
  redirect(withMsg(path, "error", typeof error === "string" ? error : friendly(error)));
}
function friendly(error: { code?: string; message: string }): string {
  switch (error.code) {
    case "42501": return "Solo la administración puede hacer esto.";
    case "23505": return "Ya existe un registro con ese código.";
    case "23503": return "No se puede borrar: tiene costos, centros hijos o reglas que dependen de él.";
    case "23514": return "Algún valor está fuera de lo permitido. Revisa los datos.";
    case "23502": return "Falta llenar un dato obligatorio.";
    case "22P02": case "22007": case "22008": return "Algún dato no tiene el formato correcto. Revisa números y fechas.";
    default: return error.message;
  }
}
async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id };
}

// Árbol --------------------------------------------------------------------------
export async function createCenter(f: FormData) {
  const { db, cid } = await admin();
  const path = back(f, "/costos");
  const { error } = await db.from("cost_centers").insert({
    company_id: cid,
    parent_id: str(f, "parent_id"),
    code: (str(f, "code") ?? "").toUpperCase(),
    name: str(f, "name"),
    kind: str(f, "kind"),
    hectares: num(f, "hectares"),
    erp_code: str(f, "erp_code"),
  });
  if (error) fail(path, error.code === "23514" ? "El código solo admite letras, números, guion y guion bajo (hasta 30)." : error);
  done(path.replace(/[?&]nuevo=centro/, ""), `Centro ${str(f, "name")} creado`);
}

export async function updateCenter(f: FormData) {
  const { db, cid } = await admin();
  const id = str(f, "id");
  const path = back(f, "/costos");
  const { data: c } = await db.from("cost_centers").select("id, parent_id, kind, farm_id, pond_id, cycle_id").eq("id", id ?? "").eq("company_id", cid).single();
  if (!c) fail(path, "El centro no existe.");
  // Camaronera: se edita en su tabla y el centro la sigue (código y nombre).
  if (c.farm_id) {
    const code = str(f, "code");
    const { error } = await db.from("farms").update({ name: str(f, "name"), ...(code ? { code } : {}) }).eq("id", c.farm_id);
    if (error) fail(path, error.code === "23514" ? "El número de la camaronera lleva 2 dígitos (por ejemplo 80)." : error);
    done(path.replace(/[?&]editar=[^&]*/, ""), "Camaronera actualizada");
  }
  const patch: Record<string, unknown> = { name: str(f, "name"), erp_code: str(f, "erp_code"), hectares: num(f, "hectares") };
  // Piscina: cambiar de camaronera mueve la piscina con sus corridas y etapas.
  if (c.pond_id && c.kind === "productivo") {
    const farm = str(f, "farm_id");
    if (farm) {
      const { error } = await db.from("ponds").update({ farm_id: farm }).eq("id", c.pond_id);
      if (error) fail(path, error.code === "23505" ? "Esa camaronera ya tiene una piscina con ese nombre." : error);
    }
    delete patch.name;
  }
  // Los centros de la estructura (empresa, piscina, corrida, etapa) no cambian de lugar ni de código.
  const structural = !c.parent_id || c.pond_id || c.cycle_id || c.kind === "etapa";
  if (!structural) {
    const parent = str(f, "parent_id");
    if (parent) patch.parent_id = parent;
    const code = str(f, "code");
    if (code) patch.code = code.toUpperCase();
    const kind = str(f, "kind");
    if (kind) patch.kind = kind;
  }
  const { error } = await db.from("cost_centers").update(patch).eq("id", c.id);
  if (error) fail(path, error);
  done(path.replace(/[?&]editar=[^&]*/, ""), "Centro actualizado");
}

/** Asigna varias piscinas a su camaronera de una vez (campos piscina_<id> = camaronera). */
export async function assignPonds(f: FormData) {
  const { db, cid } = await admin();
  const path = back(f, "/costos");
  const moves = [...f.entries()]
    .filter(([k, v]) => k.startsWith("piscina_") && String(v) !== "")
    .map(([k, v]) => ({ pond: k.slice(8), farm: String(v) }));
  if (moves.length === 0) fail(path, "Elige la camaronera de al menos una piscina.");
  for (const m of moves) {
    const { error } = await db.from("ponds").update({ farm_id: m.farm }).eq("id", m.pond).eq("company_id", cid);
    if (error) fail(path, error.code === "23505" ? "Esa camaronera ya tiene una piscina con el mismo nombre." : error);
  }
  done(path, moves.length === 1 ? "1 piscina asignada" : `${moves.length} piscinas asignadas`);
}

/** Crea una camaronera: número de 2 dígitos único en la empresa (1.NN, migración 0033). Desde Costos o Camaroneras. */
export async function createFarm(f: FormData) {
  const { db, cid } = await admin();
  const path = back(f, "/costos");
  const retry = path.startsWith("/camaroneras") ? `${path}${path.includes("?") ? "&" : "?"}nueva=1` : path;
  const code = (str(f, "code") ?? "").replace(/^1\./, "");
  if (!/^[0-9]{2}$/.test(code) || code === "00") fail(retry, "El número de la camaronera lleva 2 dígitos (por ejemplo 80).");
  const { error } = await db.from("farms").insert({ company_id: cid, code, name: str(f, "name") ?? `Camaronera ${code}` });
  if (error) fail(retry, error.code === "23505" ? `Ya existe la camaronera ${code}.` : error);
  done(path.replace(/[?&]nuevo=camaronera/, ""), `Camaronera ${code} creada`);
}

/** Cambia nombre y número de una camaronera; la base no deja cambiar el número si ya tiene costos. */
export async function updateFarm(f: FormData) {
  const { db, cid } = await admin();
  const id = str(f, "id") ?? "";
  const path = back(f, "/camaroneras");
  const retry = `${path}${path.includes("?") ? "&" : "?"}editar=${id}`;
  const code = (str(f, "code") ?? "").replace(/^1\./, "");
  if (!/^[0-9]{2}$/.test(code) || code === "00") fail(retry, "El número de la camaronera lleva 2 dígitos (por ejemplo 80).");
  const name = str(f, "name") ?? `Camaronera ${code}`;
  const { error } = await db.from("farms").update({ code, name }).eq("id", id).eq("company_id", cid);
  if (error) fail(retry, error.code === "23505" ? `Ya existe la camaronera ${code}.` : error);
  done(path, `Camaronera ${code} actualizada`);
}

export async function deleteCenter(f: FormData) {
  const { db } = await admin();
  const { error } = await db.from("cost_centers").delete().eq("id", str(f, "id") ?? "");
  if (error) fail("/costos", error);
  done("/costos", "Centro eliminado");
}

export async function saveLevels(f: FormData) {
  const { db, cid } = await admin();
  const rows = [...f.entries()]
    .filter(([k, v]) => /^nivel_\d+$/.test(k) && String(v).trim() !== "")
    .map(([k, v]) => ({ company_id: cid, depth: Number(k.slice(6)), name: String(v).trim() }));
  await db.from("cost_center_levels").delete().eq("company_id", cid);
  const { error } = await db.from("cost_center_levels").insert(rows);
  if (error) fail("/costos", error);
  done("/costos", "Niveles guardados");
}

// Libro ----------------------------------------------------------------------------
export async function addMovement(f: FormData) {
  const { db, cid } = await admin();
  const path = back(f, "/costos");
  const { error } = await db.from("cost_movements").insert({
    company_id: cid,
    cost_center_id: str(f, "cost_center_id"),
    cost_element_id: str(f, "cost_element_id"),
    date: str(f, "date"),
    qty: num(f, "qty"),
    unit: str(f, "unit"),
    amount: num(f, "amount"),
    document_ref: str(f, "document_ref"),
    note: str(f, "note"),
    source_type: "manual",
  });
  if (error) fail(path, error);
  done(path.replace(/[?&]nuevo=costo/, ""), "Costo registrado");
}

export async function deleteMovement(f: FormData) {
  const { db } = await admin();
  const path = back(f, "/costos");
  const { error } = await db.from("cost_movements").delete().eq("id", str(f, "id") ?? "").eq("source_type", "manual");
  if (error) fail(path, error);
  done(path, "Registro eliminado");
}

// Prorrateo ------------------------------------------------------------------------
export async function createRule(f: FormData) {
  const { db, cid } = await admin();
  const path = "/costos/prorrateo";
  const basis = str(f, "basis");
  let fixed: Record<string, number> | null = null;
  if (basis === "fijo") {
    // Una línea por destino: "1.12.001.2601.30 = 60".
    const lines = (str(f, "fixed") ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const { data: centers } = await db.from("cost_centers").select("id, path").eq("company_id", cid);
    const byPath = new Map((centers ?? []).map((c) => [c.path.toUpperCase(), c.id]));
    fixed = {};
    for (const l of lines) {
      const m = /^(\S+)\s*[=:;]\s*([\d.,]+)\s*%?$/.exec(l);
      const id = m && byPath.get(m[1].toUpperCase());
      if (!m || !id) fail(path + "?nuevo=regla", `No entiendo la línea «${l}». Usa: código del centro = peso`);
      fixed[id] = Number(m[2].replace(",", "."));
    }
    if (Object.keys(fixed).length === 0) fail(path + "?nuevo=regla", "Indica al menos un centro destino con su peso.");
  }
  const { error } = await db.from("allocation_rules").insert({
    company_id: cid,
    name: str(f, "name"),
    from_center_id: str(f, "from_center_id"),
    basis,
    scope_path: basis === "fijo" ? null : str(f, "scope_path"),
    fixed_shares: fixed,
    step_order: num(f, "step_order") ?? 100,
    valid_from: periodFrom(f) ?? undefined,
    ...(str(f, "target_stage") ? { target_stage: str(f, "target_stage") } : {}),
  });
  if (error) fail(path + "?nuevo=regla", error);
  done(path, `Regla ${str(f, "name")} creada`);
}

export async function deleteRule(f: FormData) {
  const { db } = await admin();
  const { error } = await db.from("allocation_rules").delete().eq("id", str(f, "id") ?? "");
  if (error) fail("/costos/prorrateo", error);
  done("/costos/prorrateo", "Regla eliminada");
}

export async function runAllocation(f: FormData) {
  const { db, cid } = await admin();
  const p = periodFrom(f);
  const path = back(f, "/costos/prorrateo");
  if (!p) fail(path, "Elige un período");
  const { error } = await db.rpc("run_allocation", { cid, p });
  if (error) fail(path, error);
  done(path, `Prorrateo de ${periodLabel(p)} aplicado`);
}

export async function reverseAllocation(f: FormData) {
  const { db } = await admin();
  const path = back(f, "/costos/prorrateo");
  const { error } = await db.rpc("reverse_allocation", { run: str(f, "id") });
  if (error) fail(path, error);
  done(path, "Prorrateo reversado");
}

// Cierre y lotes -----------------------------------------------------------------------
export async function closePeriod(f: FormData) {
  const { db, cid } = await admin();
  const p = periodFrom(f);
  const path = back(f, "/costos/contabilidad");
  if (!p) fail(path, "Elige un período");
  const { error } = await db.rpc("close_cost_period", { cid, p });
  if (error) fail(path, error);
  done(path, `${periodLabel(p)} cerrado`);
}

export async function reopenPeriod(f: FormData) {
  const { db, cid } = await admin();
  const p = periodFrom(f);
  const path = back(f, "/costos/contabilidad");
  if (!p) fail(path, "Elige un período");
  const { error } = await db.rpc("reopen_cost_period", { cid, p });
  if (error) fail(path, error);
  done(path, `${periodLabel(p)} reabierto`);
}

export async function generateBatches(f: FormData) {
  const { db, cid } = await admin();
  const p = periodFrom(f);
  const path = back(f, "/costos/contabilidad");
  if (!p) fail(path, "Elige un período");
  const [movements, centers, elements, mappings] = await Promise.all([
    loadPeriodMovements(db, cid, p), loadCenters(db, cid), loadElements(db, cid), loadMappings(db, cid),
  ]);
  const made: string[] = [];
  for (const kind of ["costos", "prorrateo"] as JournalKind[]) {
    if (movementsFor(kind, movements).length === 0) continue;
    const lines = buildJournalLines({ kind, period: p, movements, centers, elements, mappings });
    if (lines.length === 0) continue;
    const { error } = await db.rpc("create_journal_batch", { cid, p, k: kind, lines });
    if (error) fail(path, error);
    made.push(kind === "costos" ? "consumos" : "prorrateo");
  }
  if (made.length === 0) fail(path, `No hay costos registrados en ${periodLabel(p)}`);
  done(path, `Lote de ${made.join(" y ")} generado en borrador`);
}

export async function approveBatch(f: FormData) {
  const { db } = await admin();
  const path = back(f, "/costos/contabilidad");
  const { error } = await db.rpc("approve_journal_batch", { bid: str(f, "id") });
  if (error) fail(path, error);
  done(path, "Lote aprobado: listo para el ERP");
}

export async function resetBatch(f: FormData) {
  const { db } = await admin();
  const path = back(f, "/costos/contabilidad");
  const { error } = await db.rpc("reset_journal_batch", { bid: str(f, "id") });
  if (error) fail(path, error);
  done(path, "Lote devuelto a borrador");
}

export async function markPosted(f: FormData) {
  const { db } = await admin();
  const path = back(f, "/costos/contabilidad");
  const doc = str(f, "erp_document_id");
  if (!doc) fail(path, "Escribe el número del asiento en el ERP");
  const { error } = await db.rpc("mark_journal_batch_posted", { bid: str(f, "id"), doc });
  if (error) fail(path, error);
  done(path, "Lote marcado como contabilizado; el período queda bloqueado");
}

// Cuentas y claves -------------------------------------------------------------------
const SHARED_KINDS = ["servicio", "comun", "administrativo"] as const;

export async function saveMappings(f: FormData) {
  const { db, cid } = await admin();
  const path = "/costos/contabilidad";
  const elements = await loadElements(db, cid);
  const rows: Record<string, unknown>[] = [];
  for (const e of elements) {
    const debit = str(f, `debe_${e.id}`);
    const credit = str(f, `haber_${e.id}`);
    const bridge = str(f, `puente_${e.id}`);
    if (debit || credit) rows.push({ company_id: cid, cost_element_id: e.id, center_kind: null, debit_account: debit, credit_account: credit });
    if (bridge) for (const k of SHARED_KINDS) rows.push({ company_id: cid, cost_element_id: e.id, center_kind: k, debit_account: bridge, credit_account: credit });
  }
  const del = await db.from("account_mappings").delete().eq("company_id", cid);
  if (del.error) fail(path, del.error);
  if (rows.length > 0) {
    const { error } = await db.from("account_mappings").insert(rows);
    if (error) fail(path, error);
  }
  done(path, "Cuentas guardadas");
}

export async function createApiKey(f: FormData) {
  const { db, cid } = await admin();
  const path = "/costos/contabilidad";
  const k = generateErpKey();
  const { error } = await db.from("erp_api_keys").insert({ company_id: cid, name: str(f, "name") ?? "ERP", key_prefix: k.prefix, key_hash: k.hash });
  if (error) fail(path, error);
  // La clave completa se muestra una sola vez y no viaja en la dirección.
  (await cookies()).set(ERP_KEY_COOKIE, k.key, { path: "/costos", maxAge: 120, httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production" });
  done(path, "Clave creada. Cópiala ahora: no se volverá a mostrar.");
}

export async function revokeApiKey(f: FormData) {
  const { db } = await admin();
  const { error } = await db.from("erp_api_keys").update({ revoked_at: new Date().toISOString() }).eq("id", str(f, "id") ?? "");
  if (error) fail("/costos/contabilidad", error);
  done("/costos/contabilidad", "Clave revocada");
}

// Estructura del ERP ---------------------------------------------------------------------
/** Filas [código, nombre] de un Excel (primera hoja) o CSV con esas dos columnas. */
async function readCodeRows(file: File): Promise<unknown[][]> {
  const buf = Buffer.from(await file.arrayBuffer());
  if (/\.csv$|\.txt$/i.test(file.name)) {
    return buf.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/)
      .map((l) => l.split(/[;,\t]/).map((c) => c.trim().replace(/^"|"$/g, "")))
      .map((c) => [c[0], c[1], c[2]]);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  const rows: unknown[][] = [];
  const val = (v: ExcelJS.CellValue) =>
    v && typeof v === "object" ? ("result" in v ? v.result : "richText" in v ? v.richText.map((t) => t.text).join("") : String(v)) : v;
  ws?.eachRow((r) => rows.push([val(r.getCell(1).value), val(r.getCell(2).value), val(r.getCell(3).value)]));
  return rows;
}

/**
 * Importa la estructura de centros del ERP: camaroneras (1.NN) y sus centros de administración
 * y servicios (1.NN.9xx), y el catálogo de etapas. Las piscinas, corridas y etapas las crea la
 * app; como el código interno es el del ERP, toman 1.NN.NNN, 1.NN.NNN.AANN y 1.NN.NNN.AANN.EE.
 */
export async function importErpStructure(f: FormData) {
  const { db, cid } = await admin();
  const path = "/costos";
  const file = f.get("archivo");
  if (!(file instanceof File) || file.size === 0) fail(path, "Elige el archivo de centros de costos del ERP (Excel o CSV).");
  if (file.size > 5_000_000) fail(path, "El archivo es muy grande (máximo 5 MB).");
  let structure;
  try {
    structure = parseErpStructure(await readCodeRows(file));
  } catch {
    fail(path, "No se pudo leer el archivo. Usa un Excel (.xlsx) o CSV con las columnas Código y Centro de costos.");
  }
  if (structure.farms.length === 0) fail(path, "El archivo no trae camaroneras con códigos como 1.12, 1.12.001, 1.12.901.");
  const only = str(f, "camaronera");
  const farms = only ? structure.farms.filter((x) => x.code === only || x.code === `1.${only}`) : structure.farms;
  if (only && farms.length === 0) fail(path, `El archivo no trae la camaronera ${only}.`);

  const makePonds = f.get("crear_piscinas") === "on";
  const defaultHa = num(f, "hectareas");
  if (makePonds && farms.some((x) => x.ponds.some((p) => p.hectares == null)) && !(defaultHa && defaultHa > 0)) {
    fail(path, "Para crear las piscinas indica las hectáreas por defecto (o pon las hectáreas en la tercera columna del Excel).");
  }
  const { data: existing } = await db.from("farms").select("id, code").eq("company_id", cid);
  const farmIds = new Map((existing ?? []).map((x) => [x.code as string, x.id as string]));
  const { data: centers } = await db.from("cost_centers").select("id, path, farm_id").eq("company_id", cid);
  const paths = new Set((centers ?? []).map((c) => c.path as string));
  let created = 0;
  for (const farm of farms) {
    const code = farm.code.split(".")[1];
    if (!farmIds.has(code)) {
      const { data, error } = await db.from("farms").insert({ company_id: cid, code, name: farm.name || `Camaronera ${code}` }).select("id").single();
      if (error) fail(path, error);
      farmIds.set(code, data.id);
      created++;
    }
    const { data: node } = await db.from("cost_centers").select("id, path").eq("farm_id", farmIds.get(code)!).single();
    if (!node) fail(path, `No se encontró el centro de la camaronera ${code}.`);
    // 901 a 905 con sus niveles .0001 y .0001.01 (migración 0035); otros 9xx, como vienen del ERP.
    if (farm.services.some((x) => /^90[1-5]$/.test(x.code.split(".").pop()!))) {
      const { error } = await db.rpc("cost_ensure_farm_services", { fid: farmIds.get(code)! });
      if (error && error.code !== "PGRST202" && error.code !== "42883") fail(path, error);
      if (!error) farm.services.forEach((x) => { if (/^90[1-5]$/.test(x.code.split(".").pop()!)) paths.add(`${node.path}.${x.code.split(".").pop()}`); });
    }
    for (const s of farm.services) {
      const sc = s.code.split(".").pop()!;
      if (paths.has(`${node.path}.${sc}`)) continue;
      const { error } = await db.from("cost_centers").insert({ company_id: cid, parent_id: node.id, code: sc, name: s.name, kind: s.kind });
      if (error) fail(path, error);
      paths.add(`${node.path}.${sc}`);
      created++;
    }
  }
  let pondsCreated = 0;
  if (makePonds) {
    const { data: current } = await db.from("ponds").select("name, farm_id").eq("company_id", cid);
    for (const farm of farms) {
      const fid = farmIds.get(farm.code.split(".")[1])!;
      const taken = new Set((current ?? []).filter((p) => p.farm_id === fid).map((p) => pondNumber(p.name as string)));
      const rows = farm.ponds.filter((p) => !taken.has(p.number))
        .map((p) => ({ company_id: cid, farm_id: fid, name: pondNameFor(p.number), hectares: p.hectares ?? defaultHa, status: "preparacion" }));
      if (rows.length === 0) continue;
      const { error } = await db.from("ponds").insert(rows);
      if (error) fail(path, error);
      pondsCreated += rows.length;
    }
  }
  if (structure.phases.length > 0) {
    await db.from("cost_phases").upsert(structure.phases.map((p, i) => ({ company_id: cid, code: p.code, name: p.name, sort_order: (i + 1) * 10 })));
  }
  const ponds = farms.reduce((a, x) => a + x.ponds.length, 0);
  done(path, `Estructura del ERP importada: ${created} camaroneras y centros nuevos` +
    (makePonds ? `, ${pondsCreated} piscinas creadas (de ${ponds} en el archivo). Revisa sus hectáreas en Piscinas.` : `. El archivo trae ${ponds} piscinas; marca «Crear las piscinas» para crearlas.`));
}

export async function fillErpCodes() {
  const { db, cid } = await admin();
  const { data, error } = await db.rpc("fill_erp_codes", { cid });
  if (error) fail("/costos", error);
  done("/costos", `${data ?? 0} códigos del ERP completados`);
}

// Prorrateo de descargos sin centro de costo (migración 0037) -------------------------------------
const PRO_PATH = "/costos/prorrateo";
const proFriendly = (e: { code?: string; message: string }) =>
  e.code === "PGRST202" || e.code === "42883" || e.code === "42P01" ? "Falta ejecutar la migración 0037_prorrateo_descargos.sql en Supabase." : friendly(e);

/** Reparte los descargos elegidos entre las corridas con los parámetros elegidos y arma su diario. */
export async function prorratearDescargos(f: FormData) {
  const { db, cid } = await admin();
  const volver = back(f, PRO_PATH);
  const p = {
    date: str(f, "fecha"),
    line_ids: f.getAll("l").map(String).filter(Boolean),
    basis: str(f, "base") ?? "hectareas",
    farm_id: str(f, "cam"),
    cycle_ids: f.getAll("pis").map(String).filter(Boolean),
    stage: str(f, "etapa") ?? "30",
    note: str(f, "nota"),
  };
  if (p.line_ids.length === 0) fail(volver, "Elige al menos un descargo por prorratear.");
  const { error } = await db.rpc("prorratear", { cid, p });
  if (error) fail(volver, proFriendly(error));
  revalidatePath("/diarios");
  done(PRO_PATH, "Prorrateo aplicado: el costo quedó en las corridas y su diario de tipo Prorrateo está en Diarios");
}

export async function anularProrrateo(f: FormData) {
  const { db } = await admin();
  const { error } = await db.rpc("anular_prorrateo", { pid: str(f, "id"), reason: str(f, "motivo") ?? "" });
  if (error) fail(PRO_PATH, proFriendly(error));
  revalidatePath("/diarios");
  done(PRO_PATH, "Prorrateo anulado: los descargos vuelven a quedar por prorratear");
}
