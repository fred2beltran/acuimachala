"use server";
// Acciones centralizadas de Configuración ERP (/ajustes/erp): cada parámetro, bodega, cuenta global
// y clave API se guarda de forma estrictamente independiente por conexión (AZ / PL) en erp_connection_settings.
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { num } from "@/lib/bodega";
import { isAccount } from "@/lib/cuentas-contables";
import { SOURCES, type Source } from "@/lib/diarios";
import { ERP_KEY_COOKIE, generateErpKey } from "@/lib/erp-key";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function adminWithConn(f: FormData, tab: string) {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  const cid = ctx.membership.company_id;
  const targetConn = s(f, "connection_id") || ctx.connectionId || ctx.allConnections[0]?.id || "";
  const conn = ctx.allConnections.find((c) => c.id === targetConn);
  if (!conn) {
    redirect(`/ajustes/erp?tab=${tab}&error=${encodeURIComponent("Elige una conexión ERP válida de la empresa")}`);
  }
  const back = (kind: "ok" | "error", msg: string, hash = ""): never =>
    redirect(`/ajustes/erp?conn=${conn.id}&tab=${tab}&${kind}=${encodeURIComponent(msg)}${hash}`);
  return { db: ctx.supabase, cid, userId: ctx.user.id, conn, back };
}

const dbError = (e: { code?: string; message: string }) =>
  e.code === "23505" ? "Ya existe ese código en esta conexión"
  : e.code === "23514" ? "Hay un valor fuera de lo permitido. Revisa los códigos y números."
  : e.code === "42501" ? "Solo la administración puede cambiar la configuración ERP."
  : e.message;

/** Empresa, sucursal y tope de confirmación de campo de la conexión seleccionada. */
export async function saveErpGeneral(f: FormData) {
  const { db, cid, userId, conn, back } = await adminWithConn(f, "conexion");
  const limit = s(f, "confirm_limit_usd");
  const erpCompany = s(f, "erp_company") || "1";
  const erpBranch = s(f, "erp_branch") || "1";
  const { error } = await db.from("erp_connection_settings").upsert(
    {
      company_id: cid,
      connection_id: conn.id,
      erp_company: erpCompany,
      erp_branch: erpBranch,
      confirm_limit_usd: limit ? num(limit) : null,
      updated_at: new Date().toISOString(),
      updated_by: userId,
    },
    { onConflict: "company_id,connection_id" },
  );
  if (error) back("error", dbError(error), "#general");
  revalidatePath("/ajustes/erp");
  revalidatePath("/bodega");
  back("ok", `Parámetros generales de ${conn.code || conn.name} guardados`, "#general");
}

/** Crear o editar una bodega perteneciente a la conexión seleccionada. */
export async function saveErpWarehouse(f: FormData) {
  const { db, cid, conn, back } = await adminWithConn(f, "conexion");
  const id = s(f, "id");
  const row = {
    erp_code: s(f, "erp_code"),
    name: s(f, "name"),
    farm_id: s(f, "farm_id") || null,
    active: f.get("active") !== "0",
  };
  if (!row.erp_code || !row.name) back("error", "Escribe el código del ERP y el nombre de la bodega", "#bodegas");
  const { error } = id
    ? await db.from("warehouses").update(row).eq("id", id).eq("company_id", cid).eq("connection_id", conn.id)
    : await db.from("warehouses").insert({ ...row, company_id: cid, connection_id: conn.id });
  if (error) back("error", dbError(error), "#bodegas");
  revalidatePath("/ajustes/erp");
  revalidatePath("/bodega");
  back("ok", `${id ? "Bodega actualizada" : "Bodega creada"} en ${conn.code || conn.name}`, "#bodegas");
}

/** Modo de envío de centros de costo (saeccosn) para la conexión seleccionada. */
export async function saveErpCentrosMode(f: FormData) {
  const { db, cid, userId, conn, back } = await adminWithConn(f, "integracion");
  const mode = s(f, "erp_cc_mode");
  if (!["apagado", "vista_previa", "activo"].includes(mode)) back("error", "Elige un modo válido", "#centros-erp");
  const { error } = await db.from("erp_connection_settings").upsert(
    { company_id: cid, connection_id: conn.id, erp_cc_mode: mode, updated_at: new Date().toISOString(), updated_by: userId },
    { onConflict: "company_id,connection_id" },
  );
  if (error) back("error", dbError(error), "#centros-erp");
  revalidatePath("/ajustes/erp");
  revalidatePath("/centros-erp");
  back("ok", `Centros de costo en ${conn.code || conn.name}: ${mode === "activo" ? "activo" : mode === "apagado" ? "apagado" : "vista previa"}`, "#centros-erp");
}

/** Modo y transacción de descargos/siembras en el ERP (C001) para la conexión seleccionada. */
export async function saveErpInvSettings(f: FormData) {
  const { db, cid, userId, conn, back } = await adminWithConn(f, "integracion");
  const mode = s(f, "erp_inv_mode");
  const tran = s(f, "erp_inv_tran").toUpperCase();
  if (!["apagado", "vista_previa", "activo"].includes(mode)) back("error", "Elige un modo válido", "#egresos-erp");
  if (!/^[A-Z0-9]{1,5}$/.test(tran)) back("error", "La transacción del ERP debe tener hasta 5 letras o números (ej. C001)", "#egresos-erp");
  const { error } = await db.from("erp_connection_settings").upsert(
    {
      company_id: cid,
      connection_id: conn.id,
      erp_inv_mode: mode,
      erp_inv_tran: tran,
      updated_at: new Date().toISOString(),
      updated_by: userId,
    },
    { onConflict: "company_id,connection_id" },
  );
  if (error) back("error", dbError(error), "#egresos-erp");
  revalidatePath("/ajustes/erp");
  revalidatePath("/bodega");
  back("ok", `Descargos ERP en ${conn.code || conn.name} actualizados (${tran})`, "#egresos-erp");
}

/** Configuración de cosecha como ingreso de producción (005) y cuentas de inventario para la conexión seleccionada. */
export async function saveErpIngSettings(f: FormData) {
  const { db, cid, userId, conn, back } = await adminWithConn(f, "integracion");
  const H = "#cosecha-erp";
  const mode = s(f, "erp_ing_mode");
  const tran = s(f, "erp_ing_tran").toUpperCase();
  const bodega = s(f, "harvest_warehouse_code");
  const entero = s(f, "harvest_item_code");
  const cola = s(f, "harvest_item_code_cola");
  const enteroAcc = s(f, "harvest_entero_account") || "1.1.07.01.001";
  const enteroName = s(f, "harvest_entero_name") || "CAMARÓN ENTERO COSECHADO";
  const colaAcc = s(f, "harvest_cola_account") || "1.1.07.01.002";
  const colaName = s(f, "harvest_cola_name") || "CAMARÓN COLA COSECHADO";
  if (!["apagado", "vista_previa", "activo"].includes(mode)) back("error", "Elige un modo válido", H);
  if (!/^[A-Z0-9]{1,5}$/.test(tran)) back("error", "La transacción del ERP debe tener hasta 5 letras o números (ej. 005)", H);
  if (!/^\d{1,10}$/.test(bodega)) back("error", "La bodega del ERP debe ser numérica (ej. 4)", H);
  if (!entero || !cola || entero.length > 40 || cola.length > 40) back("error", "Escribe los códigos del ERP del camarón entero y cola", H);
  if (!isAccount(enteroAcc) || !isAccount(colaAcc)) back("error", "La cuenta de inventario debe usar números y puntos (ej. 1.1.07.01.001)", H);

  const { error } = await db.from("erp_connection_settings").upsert(
    {
      company_id: cid,
      connection_id: conn.id,
      erp_ing_mode: mode,
      erp_ing_tran: tran,
      harvest_warehouse_code: bodega,
      harvest_item_code: entero,
      harvest_item_code_cola: cola,
      harvest_entero_account: enteroAcc,
      harvest_entero_name: enteroName,
      harvest_cola_account: colaAcc,
      harvest_cola_name: colaName,
      updated_at: new Date().toISOString(),
      updated_by: userId,
    },
    { onConflict: "company_id,connection_id" },
  );
  if (error) back("error", dbError(error), H);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["cosecha"] satisfies Source[], p_connection: conn.id });
  revalidatePath("/ajustes/erp");
  revalidatePath("/bodega");
  revalidatePath("/diarios");
  revalidatePath("/cuentas-contables");
  back("ok", `Cosecha en el ERP (${conn.code || conn.name}) guardada`, H);
}

/** Diarios en el ERP (saeasto + saedasi): modo, estado, tipos saetidu e integración línea/lote por conexión. */
export async function saveErpAstoSettings(f: FormData) {
  const { db, cid, userId, conn, back } = await adminWithConn(f, "diarios");
  const H = "#diarios-erp";
  const mode = s(f, "erp_asto_mode");
  const estado = s(f, "erp_asto_estado").toUpperCase();
  if (!["apagado", "vista_previa", "activo"].includes(mode)) back("error", "Elige un modo válido", H);
  if (!/^[A-Z]{1,2}$/.test(estado)) back("error", "El estado del asiento son 1 o 2 letras (MY = mayorizado)", H);

  const tidu: Record<string, string> = {};
  const integracion: Record<string, string> = {};
  for (const k of Object.keys(SOURCES) as Source[]) {
    const tv = s(f, `tidu_${k}`);
    if (!/^\d{3}$/.test(tv)) back("error", `El tipo de diario de ${SOURCES[k]} son 3 dígitos (ej. 051)`, H);
    tidu[k] = tv;
    const iv = s(f, `integ_${k}`);
    if (iv && iv !== "linea" && iv !== "lote") back("error", `Elige en línea o en lote para ${SOURCES[k]}`, H);
    if (iv) integracion[k] = iv;
  }

  const { error } = await db.from("erp_connection_settings").upsert(
    {
      company_id: cid,
      connection_id: conn.id,
      erp_asto_mode: mode,
      erp_asto_estado: estado,
      erp_asto_tidu: tidu,
      ...(Object.keys(integracion).length ? { erp_asto_integracion: integracion } : {}),
      updated_at: new Date().toISOString(),
      updated_by: userId,
    },
    { onConflict: "company_id,connection_id" },
  );
  if (error) back("error", dbError(error), H);
  revalidatePath("/ajustes/erp");
  revalidatePath("/diarios");
  back("ok", `Configuración de diarios ERP de ${conn.code || conn.name} guardada`, H);
}

/** Cuentas globales de la conexión (Activo Biológico, Prorrateo, Transferencias, Mortalidad, Cierre y NIC 41). */
export async function saveErpGlobalAccounts(f: FormData) {
  const { db, cid, userId, conn, back } = await adminWithConn(f, "diarios");
  const H = "#cuentas-globales";
  const reqAcc = (k: string, label: string) => {
    const v = s(f, k);
    if (!v || !isAccount(v)) back("error", `${label} debe ser un código contable válido (ej. 1.2.03.01.001)`, H);
    return v;
  };
  const optAcc = (k: string, label: string) => {
    const v = s(f, k);
    if (v && !isAccount(v)) back("error", `${label} debe ser un código contable válido (ej. 1.2.03.01.001)`, H);
    return v || null;
  };

  const tax = Number((s(f, "vr_tax_rate") || "25").replace(",", "."));
  const minW = Number((s(f, "vr_min_weight_g") || "5").replace(",", "."));
  if (!Number.isFinite(tax) || tax < 0 || tax > 100) back("error", "La tarifa de IR debe estar entre 0 y 100", H);
  if (!Number.isFinite(minW) || minW < 0) back("error", "El peso mínimo en gramos debe ser mayor o igual a 0", H);

  const row = {
    company_id: cid,
    connection_id: conn.id,
    animals_account: reqAcc("animals_account", "Cuenta de Animales Vivos"),
    animals_name: s(f, "animals_name") || "ANIMALES VIVOS EN CRECIMIENTO",
    prorrateo_account: reqAcc("prorrateo_account", "Cuenta de Prorrateo"),
    prorrateo_account_name: s(f, "prorrateo_account_name") || "ANIMALES VIVOS EN CRECIMIENTO",
    transfer_debit_account: optAcc("transfer_debit_account", "Cuenta de Recepción de Juveniles"),
    transfer_debit_name: s(f, "transfer_debit_name") || null,
    transfer_credit_account: optAcc("transfer_credit_account", "Cuenta de Liquidación y Transferencia"),
    transfer_credit_name: s(f, "transfer_credit_name") || null,
    mortality_account: reqAcc("mortality_account", "Cuenta de Mortalidad Anormal"),
    mortality_name: s(f, "mortality_name") || "CAPACIDAD NO UTILIZADA Y MORTALIDAD ANORMAL",
    close_account: optAcc("close_account", "Cuenta de Ajuste de Cierre"),
    close_name: s(f, "close_name") || null,
    vr_asset_account: reqAcc("vr_asset_account", "Cuenta Activo Biológico NIC 41"),
    vr_asset_name: s(f, "vr_asset_name") || "ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE (NIC 41)",
    vr_gain_account: reqAcc("vr_gain_account", "Cuenta Ganancia NIC 41"),
    vr_gain_name: s(f, "vr_gain_name") || "GANANCIA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)",
    vr_loss_account: reqAcc("vr_loss_account", "Cuenta Pérdida NIC 41"),
    vr_loss_name: s(f, "vr_loss_name") || "PÉRDIDA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)",
    vr_tax_rate: tax,
    vr_min_weight_g: minW,
    updated_at: new Date().toISOString(),
    updated_by: userId,
  };

  const { error } = await db.from("erp_connection_settings").upsert(row, { onConflict: "company_id,connection_id" });
  if (error) back("error", dbError(error), H);

  await db.rpc("accounting_rebuild", {
    cid,
    d1: "2000-01-01",
    d2: "2999-12-31",
    p_sources: ["cosecha", "prorrateo", "transferencia", "ajuste_corrida", "valor_razonable"] satisfies Source[],
    p_connection: conn.id,
  });
  revalidatePath("/ajustes/erp");
  revalidatePath("/diarios");
  revalidatePath("/cuentas-contables");
  revalidatePath("/costos/valor-razonable");
  back("ok", `Cuentas globales de ${conn.code || conn.name} guardadas y diarios sin exportar actualizados`, H);
}

/** Crea una clave API externa ligada exclusivamente a la conexión seleccionada. */
export async function createErpApiKey(f: FormData) {
  const { db, cid, conn, back } = await adminWithConn(f, "api");
  const k = generateErpKey();
  const label = s(f, "name") || `API ${conn.code || conn.name}`;
  const { error } = await db.from("erp_api_keys").insert({
    company_id: cid,
    connection_id: conn.id,
    name: label,
    key_prefix: k.prefix,
    key_hash: k.hash,
  });
  if (error) back("error", dbError(error), "#api-keys");
  (await cookies()).set(ERP_KEY_COOKIE, k.key, {
    httpOnly: true,
    sameSite: "lax",
    path: "/ajustes/erp",
    maxAge: 180,
    secure: process.env.NODE_ENV === "production",
  });
  revalidatePath("/ajustes/erp");
  back("ok", `Clave creada para ${conn.code || conn.name}. Cópiala ahora: no se volverá a mostrar.`, "#api-keys");
}

/** Revoca una clave API de la conexión seleccionada. */
export async function revokeErpApiKey(f: FormData) {
  const { db, cid, conn, back } = await adminWithConn(f, "api");
  const id = s(f, "id");
  const { error } = await db
    .from("erp_api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("company_id", cid)
    .eq("connection_id", conn.id);
  if (error) back("error", dbError(error), "#api-keys");
  revalidatePath("/ajustes/erp");
  back("ok", "Clave revocada", "#api-keys");
}
