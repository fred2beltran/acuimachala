"use server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import ExcelJS from "exceljs";
import { buildJournalLines, farmPathCode, movementsFor, parseErpStructure, periodLabel, type JournalKind } from "@/lib/costos";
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
  return v && v.startsWith("/costos") ? v : fallback;
};
const withMsg = (path: string, key: "ok" | "error", msg: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(msg)}`;
function done(path: string, msg: string): never {
  revalidatePath("/costos", "layout");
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
  const { db } = await admin();
  const id = str(f, "id");
  const path = back(f, "/costos");
  const patch: Record<string, unknown> = { name: str(f, "name"), erp_code: str(f, "erp_code"), hectares: num(f, "hectares") };
  const parent = str(f, "parent_id");
  if (parent) patch.parent_id = parent;
  const code = str(f, "code");
  if (code) patch.code = code.toUpperCase();
  const kind = str(f, "kind");
  if (kind) patch.kind = kind;
  const { error } = await db.from("cost_centers").update(patch).eq("id", id ?? "");
  if (error) fail(path, error);
  done(path.replace(/[?&]editar=[^&]*/, ""), "Centro actualizado");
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
    // Solo aplica en corridas; sin la migración 0008 no se envía.
    ...(str(f, "phase_code") ? { phase_code: str(f, "phase_code") } : {}),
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
    // Una línea por destino: "EMP.P1.C202609 = 60".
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
async function readCodeRows(file: File): Promise<[unknown, unknown][]> {
  const buf = Buffer.from(await file.arrayBuffer());
  if (/\.csv$|\.txt$/i.test(file.name)) {
    return buf.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/)
      .map((l) => l.split(/[;,\t]/).map((c) => c.trim().replace(/^"|"$/g, "")))
      .map((c) => [c[0], c[1]] as [unknown, unknown]);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  const rows: [unknown, unknown][] = [];
  const val = (v: ExcelJS.CellValue) =>
    v && typeof v === "object" ? ("result" in v ? v.result : "richText" in v ? v.richText.map((t) => t.text).join("") : String(v)) : v;
  ws?.eachRow((r) => rows.push([val(r.getCell(1).value), val(r.getCell(2).value)]));
  return rows;
}

/**
 * Importa la estructura de centros del ERP: código de la raíz, camaroneras (agrupadores) y
 * sus centros de administración y servicios (9xx). Las piscinas y corridas los crea la app;
 * su código del ERP se completa solo al quedar dentro de su camaronera.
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
  const farms = only ? structure.farms.filter((x) => x.code === only) : structure.farms;
  if (only && farms.length === 0) fail(path, `El archivo no trae la camaronera ${only}.`);

  const { data: centers } = await db.from("cost_centers").select("id, parent_id, code, erp_code").eq("company_id", cid);
  const root = (centers ?? []).find((c) => c.parent_id == null);
  if (!root) fail(path, "Falta la raíz del árbol. ¿Se aplicó la migración 0007?");
  const byErp = new Map((centers ?? []).filter((c) => c.erp_code).map((c) => [c.erp_code as string, c.id as string]));
  let created = 0;
  const ensure = async (erp: string, row: Record<string, unknown>) => {
    if (byErp.has(erp)) return byErp.get(erp)!;
    const { data, error } = await db.from("cost_centers").insert({ company_id: cid, erp_code: erp, ...row }).select("id").single();
    if (error) fail(path, error);
    created++;
    byErp.set(erp, data.id);
    return data.id as string;
  };

  // Una sola camaronera: esta empresa ES esa camaronera (la raíz toma su código).
  // Varias: la raíz es el grupo y cada camaronera es un agrupador debajo.
  const rootErp = only ?? structure.root;
  if (rootErp && root.erp_code !== rootErp) {
    const { error } = await db.from("cost_centers").update({ erp_code: rootErp }).eq("id", root.id);
    if (error) fail(path, error);
    byErp.set(rootErp, root.id);
  }
  for (const farm of farms) {
    const farmId = only ? root.id : await ensure(farm.code, { parent_id: root.id, code: farmPathCode(farm.code), name: farm.name, kind: "agrupador" });
    for (const s of farm.services) {
      await ensure(s.code, { parent_id: farmId, code: `S${s.code.split(".").pop()}`, name: s.name, kind: s.kind });
    }
  }
  if (structure.phases.length > 0) {
    await db.from("cost_phases").upsert(structure.phases.map((p, i) => ({ company_id: cid, code: p.code, name: p.name, sort_order: (i + 1) * 10 })));
  }
  const { data: filled } = await db.rpc("fill_erp_codes", { cid });
  const ponds = farms.reduce((a, x) => a + x.ponds.length, 0);
  done(path, `Estructura del ERP importada: ${created} centros nuevos, ${filled ?? 0} códigos completados. ` +
    (only ? "Las piscinas toman su código por el número de su nombre." : `Mueve cada piscina a su camaronera (Editar → Dentro de) y su código se completa solo. El ERP trae ${ponds} piscinas.`));
}

export async function fillErpCodes() {
  const { db, cid } = await admin();
  const { data, error } = await db.rpc("fill_erp_codes", { cid });
  if (error) fail("/costos", error);
  done("/costos", `${data ?? 0} códigos del ERP completados`);
}
