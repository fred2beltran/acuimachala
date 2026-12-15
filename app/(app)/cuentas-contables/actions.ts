"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import ExcelJS from "exceljs";
import { requireCompany } from "@/lib/data";
import { clean, isAccount, isMovement, parseAccountRows } from "@/lib/cuentas-contables";
import type { Source } from "@/lib/diarios";

const PATH = "/cuentas-contables";
const MISSING = "Falta ejecutar la migración 0023_cuentas_contables_producto.sql en Supabase.";

const str = (f: FormData, k: string) => clean(f.get(k)) || null;
const withMsg = (key: "ok" | "error", msg: string, extra = "") =>
  `${PATH}?${key}=${encodeURIComponent(msg)}${extra}`;
function done(msg: string): never {
  revalidatePath(PATH);
  redirect(withMsg("ok", msg));
}
function fail(error: { code?: string; message: string } | string, extra = ""): never {
  redirect(withMsg("error", typeof error === "string" ? error : friendly(error), extra));
}
function friendly(error: { code?: string; message: string }): string {
  switch (error.code) {
    case "42P01": case "PGRST205": case "PGRST202": case "42883": return MISSING;
    case "42501": return "Solo la administración puede cambiar las cuentas contables.";
    case "42703": case "PGRST204": return "Falta ejecutar la migración 0036_prorratea_producto.sql en Supabase.";
    case "23505": return "Ese producto ya tiene cuentas para ese movimiento. Edita la fila que ya existe.";
    case "23514": return "Algún código de cuenta no es válido: usa solo números y puntos (1.1.03.01.001).";
    default: return error.message;
  }
}
async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id };
}

/** Cuentas del diario de transferencias biológicas pre-criadero → piscina (migración 0034). */
export async function saveTransferAccounts(f: FormData) {
  const { db, cid } = await admin();
  const row = {
    transfer_debit_account: str(f, "transfer_debit_account"),
    transfer_debit_name: str(f, "transfer_debit_name"),
    transfer_credit_account: str(f, "transfer_credit_account"),
    transfer_credit_name: str(f, "transfer_credit_name"),
  };
  if (row.transfer_debit_account && !isAccount(row.transfer_debit_account)) fail("La cuenta de recepción de juveniles debe ser un código como 1.2.03.01.001.");
  if (row.transfer_credit_account && !isAccount(row.transfer_credit_account)) fail("La cuenta de liquidación y transferencia debe ser un código como 1.2.03.01.001.");
  const { error } = await db.from("inventory_settings").upsert({ company_id: cid, ...row }, { onConflict: "company_id" });
  if (error) fail(error.code === "42703" || error.code === "PGRST204" ? "Falta ejecutar la migración 0034_precriaderos_transferencias.sql en Supabase." : error);
  // Los diarios de transferencias no exportados se vuelven a armar con las cuentas nuevas.
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["transferencia"] satisfies Source[] });
  revalidatePath("/diarios");
  done("Cuentas de transferencias guardadas");
}

/** Contrapartida (debe) del diario de prorrateo de descargos sin centro de costo (migración 0038). */
export async function saveProrrateoAccount(f: FormData) {
  const { db, cid } = await admin();
  const account = str(f, "prorrateo_account");
  if (!account || !isAccount(account)) fail("La cuenta del prorrateo debe ser un código como 1.2.03.01.001.");
  const { error } = await db.from("inventory_settings").upsert({ company_id: cid, prorrateo_account: account, prorrateo_account_name: str(f, "prorrateo_account_name") }, { onConflict: "company_id" });
  if (error) fail(error.code === "42703" || error.code === "PGRST204" ? "Falta ejecutar la migración 0038_prorrateo_contrapartida.sql en Supabase." : error);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["prorrateo"] satisfies Source[] });
  revalidatePath("/diarios");
  done("Cuenta del prorrateo guardada");
}

/** Cuentas del diario de la cosecha, la mortalidad anormal y el ajuste de cierre (migración 0048). */
export async function saveHarvestAccounts(f: FormData) {
  const { db, cid } = await admin();
  const keys = ["harvest_entero", "harvest_cola", "animals", "mortality", "close"] as const;
  const row: Record<string, string | null> = {};
  for (const k of keys) {
    const account = str(f, `${k}_account`);
    if (account && !isAccount(account)) fail(`La cuenta ${account} debe ser un código como 1.2.03.01.001.`);
    if (!account && k !== "close") fail("Las cuentas de la cosecha y de la mortalidad son obligatorias; solo la del ajuste de cierre puede quedar vacía.");
    row[`${k}_account`] = account;
    row[`${k}_name`] = str(f, `${k}_name`);
  }
  const { error } = await db.from("inventory_settings").upsert({ company_id: cid, ...row }, { onConflict: "company_id" });
  if (error) fail(error.code === "42703" || error.code === "PGRST204" ? "Falta ejecutar la migración 0048_cosecha_costeo.sql en Supabase." : error);
  // Los diarios de cosechas, mortalidades y cierres no exportados se vuelven a armar con las cuentas nuevas.
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["cosecha", "ajuste_corrida"] satisfies Source[] });
  revalidatePath("/diarios");
  done("Cuentas de la cosecha guardadas");
}

/** Cuentas y parámetros del ajuste a Valor Razonable (NIC 41, migración 0060). */
export async function saveVrAccounts(f: FormData) {
  const { db, cid } = await admin();
  const keys = ["vr_asset", "vr_gain", "vr_loss"] as const;
  const row: Record<string, string | number | null> = {};
  for (const k of keys) {
    const account = str(f, `${k}_account`);
    if (!account || !isAccount(account)) fail(`La cuenta ${account ?? k} debe ser un código como 1.2.03.01.002.`);
    row[`${k}_account`] = account;
    row[`${k}_name`] = str(f, `${k}_name`);
  }
  const tax = Number((str(f, "vr_tax_rate") ?? "25").replace(",", "."));
  const minW = Number((str(f, "vr_min_weight_g") ?? "5").replace(",", "."));
  if (!Number.isFinite(tax) || tax < 0 || tax > 100) fail("La tarifa de Impuesto a la Renta debe estar entre 0 y 100.");
  if (!Number.isFinite(minW) || minW < 0) fail("El peso mínimo en gramos debe ser mayor o igual a 0.");
  row.vr_tax_rate = tax;
  row.vr_min_weight_g = minW;
  const { error } = await db.from("inventory_settings").upsert({ company_id: cid, ...row }, { onConflict: "company_id" });
  if (error) fail(error.code === "42703" || error.code === "PGRST204" ? "Falta ejecutar la migración 0060_valor_razonable_nic41.sql en Supabase." : error);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["valor_razonable"] satisfies Source[] });
  revalidatePath("/diarios");
  revalidatePath("/costos/valor-razonable");
  done("Cuentas de Valor Razonable (NIC 41) guardadas");
}

/** Crea o cambia las cuentas de un producto. */
export async function saveAccount(f: FormData) {
  const { db, cid } = await admin();
  const id = str(f, "id");
  const back = id ? `&editar=${id}` : "&editar=nuevo";
  const row = {
    product_code: str(f, "product_code"),
    product_name: str(f, "product_name"),
    movement: str(f, "movement") ?? "todos",
    debit_account: str(f, "debit_account"),
    debit_name: str(f, "debit_name"),
    credit_account: str(f, "credit_account"),
    credit_name: str(f, "credit_name"),
    prorratea: f.get("prorratea") === "on",
  };
  if (!row.product_code) fail("Escribe el código del producto del ERP.", back);
  if (!isMovement(row.movement)) fail("Elige el movimiento.", back);
  if (!row.debit_account || !isAccount(row.debit_account)) fail("La cuenta débito debe ser un código como 1.2.03.01.001.", back);
  if (!row.credit_account || !isAccount(row.credit_account)) fail("La cuenta crédito debe ser un código como 1.1.03.01.001.", back);
  const { error } = id
    ? await db.from("product_accounts").update({ ...row, updated_at: new Date().toISOString() }).eq("id", id).eq("company_id", cid)
    : await db.from("product_accounts").insert({ ...row, company_id: cid });
  if (error) fail(error, back);
  done(`Cuentas de ${row.product_code} guardadas`);
}

export async function deleteAccount(id: string) {
  const { db, cid } = await admin();
  const { error } = await db.from("product_accounts").delete().eq("id", id).eq("company_id", cid);
  if (error) fail(error);
  done("Cuentas borradas");
}

/** Valores de todas las celdas de la primera hoja (fórmulas por su resultado, texto enriquecido como texto). */
async function readSheet(file: File): Promise<unknown[][]> {
  const buf = Buffer.from(await file.arrayBuffer());
  if (/\.(csv|txt)$/i.test(file.name)) {
    return buf.toString("utf8").replace(/^﻿/, "").split(/\r?\n/)
      .map((l) => l.split(/[;\t]|,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.trim().replace(/^"|"$/g, "")));
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  const val = (v: ExcelJS.CellValue): unknown =>
    v && typeof v === "object" && !(v instanceof Date)
      ? "result" in v ? v.result : "richText" in v ? v.richText.map((t) => t.text).join("") : "text" in v ? v.text : String(v)
      : v;
  const rows: unknown[][] = [];
  ws?.eachRow({ includeEmpty: true }, (r) => {
    const cells: unknown[] = [];
    for (let c = 1; c <= Math.max(r.cellCount, 7); c++) cells.push(val(r.getCell(c).value));
    rows[r.number - 1] = cells;
  });
  return Array.from(rows, (r) => r ?? []);
}

/** Carga el Excel de cuentas por producto (formato de contabilidad). */
export async function importAccounts(f: FormData) {
  const { db, cid } = await admin();
  const file = f.get("archivo");
  if (!(file instanceof File) || file.size === 0) fail("Elige el Excel de cuentas contables.");
  if (file.size > 5_000_000) fail("El archivo es muy grande (máximo 5 MB).");
  let parsed;
  try {
    parsed = parseAccountRows(await readSheet(file));
  } catch {
    fail("No se pudo leer el archivo. Usa un Excel (.xlsx) con las columnas codigo producto, cta_debito, nombre_deb, cta_credito y nombre_cre.");
  }
  if (parsed.errors.length > 0) {
    const shown = parsed.errors.slice(0, 5).join(" ");
    const more = parsed.errors.length > 5 ? ` Y ${parsed.errors.length - 5} filas más con errores.` : "";
    fail(`No se cargó nada. Corrige el archivo: ${shown}${more}`);
  }
  if (parsed.rows.length === 0) fail("El archivo no trae filas con cuentas.");
  const replace = f.get("modo") === "reemplazar";
  const { data, error } = await db.rpc("import_product_accounts", { cid, rows: parsed.rows, replace_all: replace });
  if (error) fail(error);
  const r = (data ?? {}) as { nuevas?: number; actualizadas?: number; borradas?: number };
  const parts = [`${r.nuevas ?? 0} nuevas`, `${r.actualizadas ?? 0} actualizadas`];
  if (replace) parts.push(`${r.borradas ?? 0} borradas`);
  done(`Excel cargado: ${parsed.rows.length} filas (${parts.join(", ")})`);
}
