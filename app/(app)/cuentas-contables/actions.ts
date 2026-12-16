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
const withMsg = (key: "ok" | "error", msg: string, connId?: string | null, extra = "") => {
  const conn = connId ? `&conn=${encodeURIComponent(connId)}` : "";
  return `${PATH}?${key}=${encodeURIComponent(msg)}${conn}${extra}`;
};
function done(msg: string, connId?: string | null): never {
  revalidatePath(PATH);
  revalidatePath("/ajustes/erp");
  redirect(withMsg("ok", msg, connId));
}
function fail(error: { code?: string; message: string } | string, connId?: string | null, extra = ""): never {
  redirect(withMsg("error", typeof error === "string" ? error : friendly(error), connId, extra));
}
function friendly(error: { code?: string; message: string }): string {
  switch (error.code) {
    case "42P01": case "PGRST205": case "PGRST202": case "42883": return MISSING;
    case "42501": return "Solo la administración puede cambiar las cuentas contables.";
    case "42703": case "PGRST204": return "Falta ejecutar la migración 0036_prorratea_producto.sql en Supabase.";
    case "23505": return "Ese producto ya tiene cuentas para ese movimiento en esta conexión. Edita la fila que ya existe.";
    case "23514": return "Algún código de cuenta no es válido: usa solo números y puntos (1.1.03.01.001).";
    default: return error.message;
  }
}

async function adminWithConn(f?: FormData, explicitConnId?: string | null) {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  const cid = ctx.membership.company_id;
  const requested = explicitConnId ?? (f ? str(f, "connection_id") : null) ?? ctx.connectionId;
  const valid = requested ? ctx.allConnections.find((c) => c.id === requested) : null;
  if (!valid) fail("Selecciona una conexión ERP válida de la empresa.");
  return { db: ctx.supabase, cid, connectionId: valid.id, connectionCode: valid.code ?? valid.name };
}

/** Cuentas del diario de transferencias biológicas pre-criadero → piscina (por conexión). */
export async function saveTransferAccounts(f: FormData) {
  const { db, cid, connectionId } = await adminWithConn(f);
  const row = {
    transfer_debit_account: str(f, "transfer_debit_account"),
    transfer_debit_name: str(f, "transfer_debit_name"),
    transfer_credit_account: str(f, "transfer_credit_account"),
    transfer_credit_name: str(f, "transfer_credit_name"),
  };
  if (row.transfer_debit_account && !isAccount(row.transfer_debit_account)) fail("La cuenta de recepción de juveniles debe ser un código como 1.2.03.01.001.", connectionId);
  if (row.transfer_credit_account && !isAccount(row.transfer_credit_account)) fail("La cuenta de liquidación y transferencia debe ser un código como 1.2.03.01.001.", connectionId);
  const { error } = await db.from("erp_connection_settings").upsert({ company_id: cid, connection_id: connectionId, ...row }, { onConflict: "company_id,connection_id" });
  if (error) fail(error, connectionId);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["transferencia"] satisfies Source[], p_connection: connectionId });
  revalidatePath("/diarios");
  done("Cuentas de transferencias guardadas", connectionId);
}

/** Contrapartida (debe) del diario de prorrateo de descargos sin centro de costo (por conexión). */
export async function saveProrrateoAccount(f: FormData) {
  const { db, cid, connectionId } = await adminWithConn(f);
  const account = str(f, "prorrateo_account");
  if (!account || !isAccount(account)) fail("La cuenta del prorrateo debe ser un código como 1.2.03.01.001.", connectionId);
  const { error } = await db.from("erp_connection_settings").upsert({ company_id: cid, connection_id: connectionId, prorrateo_account: account, prorrateo_account_name: str(f, "prorrateo_account_name") }, { onConflict: "company_id,connection_id" });
  if (error) fail(error, connectionId);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["prorrateo"] satisfies Source[], p_connection: connectionId });
  revalidatePath("/diarios");
  done("Cuenta del prorrateo guardada", connectionId);
}

/** Cuentas del diario de la cosecha, la mortalidad anormal y el ajuste de cierre (por conexión). */
export async function saveHarvestAccounts(f: FormData) {
  const { db, cid, connectionId } = await adminWithConn(f);
  const keys = ["harvest_entero", "harvest_cola", "animals", "mortality", "close"] as const;
  const row: Record<string, string | null> = {};
  for (const k of keys) {
    const account = str(f, `${k}_account`);
    if (account && !isAccount(account)) fail(`La cuenta ${account} debe ser un código como 1.2.03.01.001.`, connectionId);
    if (!account && k !== "close") fail("Las cuentas de la cosecha y de la mortalidad son obligatorias; solo la del ajuste de cierre puede quedar vacía.", connectionId);
    row[`${k}_account`] = account;
    row[`${k}_name`] = str(f, `${k}_name`);
  }
  const { error } = await db.from("erp_connection_settings").upsert({ company_id: cid, connection_id: connectionId, ...row }, { onConflict: "company_id,connection_id" });
  if (error) fail(error, connectionId);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["cosecha", "ajuste_corrida"] satisfies Source[], p_connection: connectionId });
  revalidatePath("/diarios");
  done("Cuentas de la cosecha guardadas", connectionId);
}

/** Cuentas y parámetros del ajuste a Valor Razonable (NIC 41, por conexión). */
export async function saveVrAccounts(f: FormData) {
  const { db, cid, connectionId } = await adminWithConn(f);
  const keys = ["vr_asset", "vr_gain", "vr_loss"] as const;
  const row: Record<string, string | number | null> = {};
  for (const k of keys) {
    const account = str(f, `${k}_account`);
    if (!account || !isAccount(account)) fail(`La cuenta ${account ?? k} debe ser un código como 1.2.03.01.002.`, connectionId);
    row[`${k}_account`] = account;
    row[`${k}_name`] = str(f, `${k}_name`);
  }
  const tax = Number((str(f, "vr_tax_rate") ?? "25").replace(",", "."));
  const minW = Number((str(f, "vr_min_weight_g") ?? "5").replace(",", "."));
  if (!Number.isFinite(tax) || tax < 0 || tax > 100) fail("La tarifa de Impuesto a la Renta debe estar entre 0 y 100.", connectionId);
  if (!Number.isFinite(minW) || minW < 0) fail("El peso mínimo en gramos debe ser mayor o igual a 0.", connectionId);
  row.vr_tax_rate = tax;
  row.vr_min_weight_g = minW;
  const { error } = await db.from("erp_connection_settings").upsert({ company_id: cid, connection_id: connectionId, ...row }, { onConflict: "company_id,connection_id" });
  if (error) fail(error, connectionId);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["valor_razonable"] satisfies Source[], p_connection: connectionId });
  revalidatePath("/diarios");
  revalidatePath("/costos/valor-razonable");
  done("Cuentas de Valor Razonable (NIC 41) guardadas", connectionId);
}

/** Crea o cambia las cuentas de un producto en la conexión seleccionada. */
export async function saveAccount(f: FormData) {
  const { db, cid, connectionId, connectionCode } = await adminWithConn(f);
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
  if (!row.product_code) fail("Escribe el código del producto del ERP.", connectionId, back);
  if (!isMovement(row.movement)) fail("Elige el movimiento.", connectionId, back);
  if (!row.debit_account || !isAccount(row.debit_account)) fail("La cuenta débito debe ser un código como 1.2.03.01.001.", connectionId, back);
  if (!row.credit_account || !isAccount(row.credit_account)) fail("La cuenta crédito debe ser un código como 1.1.03.01.001.", connectionId, back);
  const { error } = id
    ? await db.from("product_accounts").update({ ...row, updated_at: new Date().toISOString() }).eq("id", id).eq("company_id", cid).eq("connection_id", connectionId)
    : await db.from("product_accounts").insert({ ...row, company_id: cid, connection_id: connectionId });
  if (error) fail(error, connectionId, back);
  done(`Cuentas de ${row.product_code} guardadas en ${connectionCode}`, connectionId);
}

export async function deleteAccount(id: string, connId?: string | null) {
  const { db, cid, connectionId } = await adminWithConn(undefined, connId);
  const { error } = await db.from("product_accounts").delete().eq("id", id).eq("company_id", cid).eq("connection_id", connectionId);
  if (error) fail(error, connectionId);
  done("Cuentas borradas", connectionId);
}

/** Valores de todas las celdas de la primera hoja (fórmulas por su resultado, texto enriquecido como texto). */
async function readSheet(file: File): Promise<unknown[][]> {
  const buf = Buffer.from(await file.arrayBuffer());
  if (/\.(csv|txt)$/i.test(file.name)) {
    return buf.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/)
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

/** Carga el Excel de cuentas por producto (formato de contabilidad) para la conexión seleccionada. */
export async function importAccounts(f: FormData) {
  const { db, cid, connectionId, connectionCode } = await adminWithConn(f);
  const file = f.get("archivo");
  if (!(file instanceof File) || file.size === 0) fail("Elige el Excel de cuentas contables.", connectionId);
  if (file.size > 5_000_000) fail("El archivo es muy grande (máximo 5 MB).", connectionId);
  let parsed;
  try {
    parsed = parseAccountRows(await readSheet(file));
  } catch {
    fail("No se pudo leer el archivo. Usa un Excel (.xlsx) con las columnas codigo producto, cta_debito, nombre_deb, cta_credito y nombre_cre.", connectionId);
  }
  if (parsed.errors.length > 0) {
    const shown = parsed.errors.slice(0, 5).join(" ");
    const more = parsed.errors.length > 5 ? ` Y ${parsed.errors.length - 5} filas más con errores.` : "";
    fail(`No se cargó nada. Corrige el archivo: ${shown}${more}`, connectionId);
  }
  if (parsed.rows.length === 0) fail("El archivo no trae filas con cuentas.", connectionId);
  const replace = f.get("modo") === "reemplazar";
  const { data, error } = await db.rpc("import_product_accounts", { cid, rows: parsed.rows, replace_all: replace, p_connection: connectionId });
  if (error) fail(error, connectionId);
  const r = (data ?? {}) as { nuevas?: number; actualizadas?: number; borradas?: number };
  const parts = [`${r.nuevas ?? 0} nuevas`, `${r.actualizadas ?? 0} actualizadas`];
  if (replace) parts.push(`${r.borradas ?? 0} borradas`);
  done(`Excel cargado en ${connectionCode}: ${parsed.rows.length} filas (${parts.join(", ")})`, connectionId);
}
