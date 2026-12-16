// Egreso de bodega de la app en el ERP: cabecera en public.saeminv y líneas en public.saedmov.
//
// Lo usan el agente (POST /v1/movimiento-inventario) y la app cuando conecta directo al ERP, para que las
// dos vías hagan exactamente lo mismo. Las consultas son FIJAS: la app solo manda los datos del descargo.
//
// Reglas (pedido de Freddy, 2026-12-09):
//  - Un descargo = una cabecera saeminv (una bodega) y una línea saedmov por cada línea del descargo.
//  - Transacción configurable (C001), módulo 10, tipo de cambio 16, forma 16, moneda 1, estado '1'
//    (pendiente de contabilizar en el ERP). Lo demás, con los valores por defecto que dio Freddy.
//  - Secuencial = saedefi.defi_trs_defi de la transacción + 1 (con bloqueo); después de usarlo se guarda ese
//    valor en saedefi (Freddy, 2026-12-09). Es la única escritura que no es INSERT. Lleva ceros a la izquierda,
//    con el largo del último egreso de esa transacción.
//  - minv_num_comp = el mayor de saeminv + 1 (bajo el bloqueo), no la secuencia identity: en el ERP de Freddy la
//    secuencia está atrás del máximo (primer envío real: número repetido). dmov_cod_dmov = número de línea (1, 2, 3…),
//    como pidió Freddy; la clave de saedmov lleva también el comprobante.
//  - Usuario: comercial.usuario por la cédula; ejercicio: saeejer del año de la fecha; periodo = mes.
//  - Stock, costo promedio y unidad: saeprbo del producto en la bodega, leídos al enviar (solo SELECT, sin bloquear filas).
//    Si no alcanza el stock, no se envía nada.
//  - Fechas y hora «del servidor» = las del servidor del ERP (CURRENT_DATE, now()).
//
// Igual que el consumo del propio ERP (guarda_pedido, revisado con Freddy el 2026-12-09, agente 1.8.0):
//  - No graba si el ejercicio (saeejer.ejer_est_ejer) no está en 'A' o el periodo del mes (saeprdo) está en 'C'.
//  - Descuenta el stock en saeprbo (prbo_dis_prod) y graba el kardex en saecost (tipo 'E') por línea, en la misma
//    transacción. Al anular, devuelve el stock y pone ese kardex en estado 0.
//  - dmov_sald_ant / dmov_nuev_sal en dinero (saldo × costo); tipo de cambio = el último de saetcam (moneda 1);
//    saedefi por empresa, sucursal, módulo 10, tipo '1' y transacción (de ahí también la forma, defi_for_defi);
//    descuentos, IVA, ICE e impuestos de la línea en 0; hora de creación con fecha; detalle por línea.
//  - Para no grabar dos veces el mismo descargo: la referencia de la app va en minv_cm2_minv y, si ya
//    existe un egreso con esa referencia, se devuelve ese y no se inserta nada.
//  - "vista_previa" corre en una transacción READ ONLY y no escribe nada.
//
// Ingreso de producción (1.10.0, Freddy 2026-12-12): la cosecha entra al ERP como ingreso 005 «Ingresos de producción»
// a la bodega de productos terminados (4). Mismo formato que el egreso, con estas diferencias:
//  - tipo "ingreso": secuencial de saedefi con defi_tip_defi '0' (el 005 de Freddy), kardex tipo 'I'.
//  - El costo lo pone la app (costo de la corrida que se lleva la cosecha), no el ERP: cada línea trae su total.
//  - Suma el stock en saeprbo y recalcula el costo promedio de la bodega (saldo × costo + ingreso) ÷ (saldo + cantidad);
//    con saldo en cero o negativo, el costo promedio pasa a ser el del ingreso.
//  - El producto debe existir en la bodega (fila en saeprbo); la app no crea productos ni bodegas en el ERP.
//  - Al anular, resta el stock (si aún está en la bodega) y pone su kardex en 0; el costo promedio no se toca.

export const MI_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('acuimachala.saeminv'))`;

export const MI_YA_SQL = `
SELECT minv_num_comp AS num_comp, minv_num_sec AS num_sec
FROM public.saeminv
WHERE minv_cod_empr = $1 AND minv_cod_tran = $2 AND minv_cm2_minv = $3
LIMIT 1`;

export const MI_USUARIO_SQL = `
SELECT usua_cod_usua AS codigo_usuario, usuario_id AS usuario_web
FROM comercial.usuario
WHERE empl_cod_empl = $1
LIMIT 1`;

export const MI_EJERCICIO_SQL = `
SELECT ejer_cod_ejer AS ejercicio, ejer_est_ejer AS estado
FROM public.saeejer
WHERE ejer_cod_empr = $1 AND EXTRACT(YEAR FROM ejer_fec_inil) = $2
LIMIT 1`;

/** Periodo (mes) del ejercicio: 'C' = cerrado. */
export const MI_PERIODO_SQL = `
SELECT prdo_est_prdo AS estado
FROM public.saeprdo
WHERE prdo_cod_empr = $1 AND prdo_cod_ejer = $2 AND prdo_num_prdo = $3`;

/** Moneda local (USD / DÓLAR) de la empresa en el ERP (saemone). Si no hay permiso o filas, cae en 1. */
export const MI_MONEDA_SQL = `
SELECT mone_cod_mone AS moneda
FROM public.saemone
WHERE mone_cod_empr = $1
ORDER BY (UPPER(COALESCE(mone_sgl_mone, '')) = 'USD' OR UPPER(COALESCE(mone_des_mone, '')) LIKE '%DOLAR%') DESC, mone_cod_mone ASC
LIMIT 1`;

/** Último tipo de cambio de la moneda local de la empresa (como el ERP: el de la fecha más reciente). */
export const MI_TCAMBIO_SQL = `
SELECT tcam_cod_tcam AS codigo
FROM public.saetcam
WHERE tcam_cod_mone = $2 AND mone_cod_empr = $1
ORDER BY tcam_fec_tcam DESC, tcam_cod_tcam DESC
LIMIT 1`;

export const MI_SECUENCIAL_SQL = `
SELECT defi_trs_defi AS secuencial, defi_for_defi AS formato
FROM public.saedefi
WHERE defi_cod_empr = $1 AND defi_cod_sucu = $2 AND defi_cod_modu = 10 AND defi_tip_defi = '1' AND defi_cod_tran = $3`;

/** Último secuencial grabado de la transacción: da el largo con ceros a la izquierda (minv_num_sec). */
export const MI_ULTIMO_SEC_SQL = `
SELECT minv_num_sec AS secuencial
FROM public.saeminv
WHERE minv_cod_empr = $1 AND minv_cod_tran = $2
ORDER BY minv_num_comp DESC
LIMIT 1`;

export const MI_SECUENCIAL_UPDATE_SQL = `
UPDATE public.saedefi SET defi_trs_defi = $4
WHERE defi_cod_empr = $1 AND defi_cod_sucu = $2 AND defi_cod_modu = 10 AND defi_tip_defi = '1' AND defi_cod_tran = $3`;

/** Ingreso (005 de Freddy): en saedefi la transacción de ingreso tiene defi_tip_defi = '0'. */
export const MI_SECUENCIAL_INGRESO_SQL = MI_SECUENCIAL_SQL.replace("defi_tip_defi = '1'", "defi_tip_defi = '0'");
export const MI_SECUENCIAL_INGRESO_UPDATE_SQL = MI_SECUENCIAL_UPDATE_SQL.replace("defi_tip_defi = '1'", "defi_tip_defi = '0'");

export const MI_STOCK_SQL = `
SELECT prbo_cod_prod AS producto, prbo_dis_prod AS stock, prbo_uco_prod AS costo, prbo_cod_unid AS unidad
FROM public.saeprbo
WHERE prbo_cod_empr = $1 AND prbo_cod_sucu = $2 AND prbo_cod_bode = $3 AND prbo_cod_prod = ANY($4::varchar[])`;

/** Mueve el stock de la bodega: resta la cantidad del egreso (o la devuelve con una cantidad negativa al anular). */
export const MI_STOCK_UPDATE_SQL = `
UPDATE public.saeprbo SET prbo_dis_prod = prbo_dis_prod - $5
WHERE prbo_cod_empr = $1 AND prbo_cod_sucu = $2 AND prbo_cod_bode = $3 AND prbo_cod_prod = $4`;

/** Ingreso: suma la cantidad y deja el costo promedio nuevo de la bodega. */
export const MI_INGRESO_STOCK_UPDATE_SQL = `
UPDATE public.saeprbo SET prbo_dis_prod = COALESCE(prbo_dis_prod, 0) + $5, prbo_uco_prod = $6
WHERE prbo_cod_empr = $1 AND prbo_cod_sucu = $2 AND prbo_cod_bode = $3 AND prbo_cod_prod = $4`;

/** Unidad del producto en otra bodega, si la fila de la bodega del ingreso no la tiene. */
export const MI_UNIDAD_SQL = `
SELECT prbo_cod_unid AS unidad
FROM public.saeprbo
WHERE prbo_cod_empr = $1 AND prbo_cod_prod = $2 AND prbo_cod_unid IS NOT NULL
LIMIT 1`;

/** Kardex del ERP: id = el mayor del producto en la empresa + 1. */
export const MI_KARDEX_MAX_SQL = `
SELECT COALESCE(MAX(cost_cod_cost), 0) AS maximo
FROM public.saecost
WHERE cost_cod_prod = $1 AND cost_cod_empr = $2`;

export const MI_KARDEX_SQL = `
INSERT INTO public.saecost (
  cost_cod_cost, cost_cod_prod, cost_num_comp, cost_cod_dmov, cost_cod_bode, cost_cod_sucu, cost_cod_empr,
  cost_num_prdo, cost_cod_ejer, cost_fec_cost, cost_can_cost, cost_val_unit, cost_est_cost, cost_tip_cost
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, 'E')`;

export const MI_KARDEX_INGRESO_SQL = MI_KARDEX_SQL.replace("1, 'E')", "1, 'I')");

export const MI_CENTROS_SQL = `
SELECT ccosn_cod_ccosn AS codigo
FROM public.saeccosn
WHERE ccosn_cod_empr = $1 AND ccosn_cod_ccosn = ANY($2::varchar[])`;

export const MI_MAX_COMP_SQL = `SELECT COALESCE(MAX(minv_num_comp), 0) + 1 AS num_comp FROM public.saeminv`;

export const MI_CABECERA_SQL = `
INSERT INTO public.saeminv (
  minv_num_comp, minv_num_plaz, minv_num_sec, minv_cod_tcam, minv_cod_mone, minv_cod_clpv, minv_cod_empr, minv_cod_sucu,
  minv_cod_tran, minv_cod_modu, minv_cod_empl, minv_cod_ftrn, minv_fmov, minv_dege_minv, minv_cod_usua,
  minv_num_prdo, minv_cod_ejer, minv_fac_prov, minv_fec_ser, minv_est_minv, minv_tot_minv, minv_fec_valo,
  minv_cm1_minv, minv_cm2_minv, minv_sucu_clpv, minv_hor_minv, minv_sno_esta, minv_ani_minv, minv_mes_minv,
  minv_aprob_sri, minv_user_web, minv_secu_sn, minv_elec_sn, minv_aprob_liqu, minv_firma_doc, minv_guia_sn,
  minv_fec_entr, minv_fec_regc
) VALUES (
  $16, 0, $1, $17, $19, NULL, $2, $3,
  $4, 10, $5, $18, $6, 0, $7,
  $8, $9, NULL, CURRENT_DATE, '1', $10, $6,
  $11, $12, 1, to_char(now(), 'YYYY-MM-DD HH24:MI:SS'), 0, $13, $14,
  'N', $15, 'S', 'S', 'N', 'N', 'N',
  $6, CURRENT_DATE
) RETURNING minv_num_comp AS num_comp`;

export const MI_LINEA_SQL = `
INSERT INTO public.saedmov (
  dmov_cod_dmov, dmov_cod_prod, dmov_cod_sucu, dmov_cod_empr, dmov_cod_bode, dmov_cod_ccos, dmov_cod_cuen, dmov_cod_unid,
  dmov_cod_ejer, dmov_num_comp, dmov_num_prdo, dmov_can_dmov, dmov_can_entr, dmov_cun_dmov, dmov_cto_dmov,
  dmov_pun_dmov, dmov_est_dmov, dmov_dis_dmov, dmov_hor_crea, dmov_cod_tran, dmov_det1_dmov, dmov_sald_ant,
  dmov_nuev_sal, dmov_cost_pro, dmov_fmov, dmov_sn_noi, dmov_sn_exe, dmov_tip_prom, dmov_det_dmov,
  dmov_pto_dmov, dmov_ds1_dmov, dmov_ds2_dmov, dmov_ds3_dmov, dmov_ds4_dmov, dmov_des_tota, dmov_imp_dmov,
  dmov_iva_dmov, dmov_iva_porc, dmov_ice_dmov, dmov_pto1_dmov
) VALUES (
  $18, $1, $2, $3, $4, $5, $6, $7,
  $8, $9, $10, $11, 0, $12, $13,
  $12, '1', 'N', LOCALTIMESTAMP(0), $14, 'S', $15,
  $16, $12, $17, 'N', 'N', 'V', $19,
  0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0
)`;

/** Mensaje del ERP con la restricción y el detalle, para saber qué falló (p. ej. qué número se repitió). */
export const errorTexto = (e) => [e?.message ?? String(e), e?.constraint && `restricción ${e.constraint}`, e?.detail]
  .filter(Boolean).join(" · ").slice(0, 400);

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const TRAN = /^[A-Z0-9]{1,5}$/;
const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const num = (v) => (v == null || v === "" ? NaN : Number(v));
/** Redondeo a 2 decimales, como el subtotal de la app y el diario. */
export const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
/** Redondeo a 6 decimales (cantidades y saldos del ERP). */
export const r6 = (n) => Math.round(n * 1e6) / 1e6;

/**
 * Siguiente secuencial con ceros a la izquierda: "000123" → "000124". El largo es el mayor entre el valor de saedefi
 * y `largo` (el del último egreso grabado), para que 123 en saedefi dé "000000124" si el ERP usa 9 dígitos.
 */
export function siguienteSecuencial(actual, largo = 0) {
  const t = limpio(actual);
  if (!/^\d{1,15}$/.test(t)) return null;
  const n = (BigInt(t) + 1n).toString();
  return n.padStart(Math.min(15, Math.max(t.length, Number(largo) || 0)), "0");
}

/**
 * Revisa el pedido. Devuelve el texto del error o los datos listos:
 * { empresa, sucursal, modo, transaccion, referencia, fecha, bodega, cedula, observacion,
 *   lineas: [{ producto, cantidad, centro, cuenta, detalle }] }.
 */
export function movimientoParams(b) {
  const empresa = Number(b?.empresa);
  const sucursal = Number(b?.sucursal);
  const bodega = Number(b?.bodega);
  if (!Number.isInteger(empresa) || empresa < 1) return "Falta la empresa del ERP (Bodega › Ajustes)";
  if (!Number.isInteger(sucursal) || sucursal < 0) return "Falta la sucursal del ERP (Bodega › Ajustes)";
  if (!Number.isInteger(bodega) || bodega < 0) return "La bodega del descargo no tiene un código numérico del ERP";
  const modo = b?.modo === "activo" ? "activo" : b?.modo === "vista_previa" ? "vista_previa" : null;
  if (!modo) return "El modo es vista_previa o activo";
  const tipo = b?.tipo == null || b.tipo === "egreso" ? "egreso" : b.tipo === "ingreso" ? "ingreso" : null;
  if (!tipo) return "El tipo es egreso o ingreso";
  const transaccion = limpio(b?.transaccion).toUpperCase();
  if (!TRAN.test(transaccion)) return "Código de transacción del ERP no válido (por ejemplo C001)";
  const referencia = limpio(b?.referencia);
  if (!referencia || referencia.length > 255) return "Falta la referencia del descargo";
  const fecha = String(b?.fecha ?? "");
  if (!FECHA.test(fecha) || Number.isNaN(Date.parse(fecha))) return "Fecha del descargo no válida";
  const cedula = limpio(b?.cedula);
  if (!/^\d{10}$/.test(cedula)) return "El usuario que envía no tiene cédula registrada (Equipo)";
  const observacion = limpio(b?.observacion).slice(0, 255);
  if (!Array.isArray(b?.lineas) || b.lineas.length === 0) return "El descargo no tiene líneas";
  if (b.lineas.length > 200) return "Máximo 200 líneas por descargo";
  const lineas = [];
  for (const [i, l] of b.lineas.entries()) {
    const producto = limpio(l?.producto);
    const cantidad = num(l?.cantidad);
    const centro = limpio(l?.centro) || null;
    const cuenta = limpio(l?.cuenta);
    const detalle = limpio(l?.detalle).slice(0, 255) || null;
    const n = i + 1;
    if (!producto || producto.length > 35) return `Línea ${n}: código de producto no válido`;
    if (!Number.isFinite(cantidad) || cantidad <= 0) return `Línea ${n}: la cantidad debe ser mayor que cero`;
    if (centro !== null && (centro.length > 35 || !/^1\.[\d.]+\d$/.test(centro))) return `Línea ${n}: centro de costo no válido`;
    if (!cuenta || cuenta.length > 35) return `Línea ${n} (${producto}): falta la cuenta contable del producto`;
    if (tipo === "ingreso") {
      // El valor del ingreso es el de la app (costo de la corrida); el costo unitario sale de él.
      const total = num(l?.total);
      if (!Number.isFinite(total) || total < 0) return `Línea ${n} (${producto}): falta el valor del ingreso`;
      lineas.push({ producto, cantidad: r6(cantidad), centro, cuenta, detalle, total: r2(total) });
      continue;
    }
    lineas.push({ producto, cantidad: r6(cantidad), centro, cuenta, detalle });
  }
  return { empresa, sucursal, modo, tipo, transaccion, referencia, fecha, bodega, cedula, observacion, lineas };
}

const falla = (message) => ({ ok: true, estado: "error", mensaje: message, num_comp: null, num_sec: null, total: 0, lineas: [] });

/**
 * Graba (o, en vista previa, simula) el egreso. `client` es un pg.Client ya conectado.
 * Devuelve { ok: true, estado, mensaje, num_comp, num_sec, total, lineas } con estado
 *   enviado | se_enviaria (vista previa) | existia (ya estaba en el ERP) | error (datos: no se escribió nada).
 * Si algo falla en el ERP, deshace todo y devuelve { ok: false, code, message }.
 */
export async function movimientoInventario(client, p) {
  const activo = p.modo === "activo";
  const ingreso = p.tipo === "ingreso";
  const nombre = ingreso ? "ingreso" : "egreso";
  const secSql = ingreso ? MI_SECUENCIAL_INGRESO_SQL : MI_SECUENCIAL_SQL;
  const salir = async (r) => { await client.query("ROLLBACK"); return r; };
  try {
    await client.query(activo ? "BEGIN" : "BEGIN READ ONLY");
    if (activo) await client.query(MI_LOCK_SQL);

    const ya = (await client.query(MI_YA_SQL, [p.empresa, p.transaccion, p.referencia])).rows[0];
    if (ya) {
      return await salir({ ok: true, estado: "existia", mensaje: `Ya estaba en el ERP (comprobante ${ya.num_comp}, secuencial ${limpio(ya.num_sec)})`,
        num_comp: Number(ya.num_comp), num_sec: limpio(ya.num_sec), total: 0, lineas: [] });
    }

    const usu = (await client.query(MI_USUARIO_SQL, [p.cedula])).rows[0];
    if (!usu || usu.codigo_usuario == null) return await salir(falla(`La cédula ${p.cedula} no tiene usuario en el ERP (comercial.usuario)`));
    const anio = Number(p.fecha.slice(0, 4));
    const mes = Number(p.fecha.slice(5, 7));
    const eje = (await client.query(MI_EJERCICIO_SQL, [p.empresa, anio])).rows[0];
    if (!eje) return await salir(falla(`El ERP no tiene ejercicio para ${anio}`));
    // Periodo contable cerrado: el ERP tampoco deja grabar (ejercicio distinto de 'A' o mes en 'C').
    if (limpio(eje.estado) !== "A") return await salir(falla(`El ejercicio ${anio} está cerrado en el ERP: no se puede grabar el ${nombre}`));
    const prdo = (await client.query(MI_PERIODO_SQL, [p.empresa, Number(eje.ejercicio), mes])).rows[0];
    if (limpio(prdo?.estado) === "C") return await salir(falla(`El periodo ${String(mes).padStart(2, "0")}/${anio} está cerrado en el ERP: no se puede grabar el ${nombre}`));
    // Moneda local de la empresa en saemone (p. ej. 1 en empresa 1, 27 en empresa 14). Si no hay permiso aún, cae en 1.
    let moneda = 1;
    await client.query("SAVEPOINT moneda");
    try {
      const mone = (await client.query(MI_MONEDA_SQL, [p.empresa])).rows[0];
      await client.query("RELEASE SAVEPOINT moneda");
      if (mone?.moneda != null && Number.isFinite(Number(mone.moneda))) moneda = Number(mone.moneda);
    } catch (e) {
      if (!["42501", "42P01", "42703"].includes(e?.code)) throw e;
      await client.query("ROLLBACK TO SAVEPOINT moneda");
    }
    const tcam = (await client.query(MI_TCAMBIO_SQL, [p.empresa, moneda])).rows[0];
    let tipoCambio;
    if (tcam?.codigo != null && Number.isFinite(Number(tcam.codigo))) {
      tipoCambio = Number(tcam.codigo);
    } else if (p.empresa === 1 && moneda === 1) {
      tipoCambio = 16;
    } else {
      return await salir(falla(`El ERP no tiene tipo de cambio en saetcam para la empresa ${p.empresa} y moneda ${moneda}`));
    }

    const sec = (await client.query(secSql + (activo ? " FOR UPDATE" : ""), [p.empresa, p.sucursal, p.transaccion])).rows;
    if (sec.length !== 1) return await salir(falla(`El ERP no tiene secuencial para la transacción ${p.transaccion} (saedefi${ingreso ? ", tipo 0 de ingreso" : ""})`));
    const actual = limpio(sec[0].secuencial);
    const forma = /^\d+$/.test(limpio(sec[0].formato)) ? limpio(sec[0].formato) : "16";
    const ultimo = limpio((await client.query(MI_ULTIMO_SEC_SQL, [p.empresa, p.transaccion])).rows[0]?.secuencial);
    const numSec = siguienteSecuencial(actual, /^\d+$/.test(ultimo) ? ultimo.length : 0);
    if (!numSec) return await salir(falla(`El secuencial de ${p.transaccion} en saedefi no es un número: «${actual}»`));

    const productos = [...new Set(p.lineas.map((l) => l.producto))];
    // Desde 1.8.0 el egreso descuenta el stock como el ERP: en modo activo se bloquean esas filas de saeprbo.
    const stockRows = (await client.query(MI_STOCK_SQL + (activo ? " FOR UPDATE" : ""), [p.empresa, p.sucursal, p.bodega, productos])).rows;
    const stock = new Map(stockRows.map((r) => [limpio(r.producto), r]));
    const centros = [...new Set(p.lineas.map((l) => l.centro).filter(Boolean))];
    const hay = new Set(centros.length ? (await client.query(MI_CENTROS_SQL, [p.empresa, centros])).rows.map((r) => limpio(r.codigo)) : []);

    const saldo = new Map();
    const lineas = [];
    const errores = [];
    const costoProm = new Map();
    for (const [i, l] of p.lineas.entries()) {
      const s = stock.get(l.producto);
      const n = i + 1;
      if (ingreso) {
        if (!s) { errores.push(`Línea ${n}: el producto ${l.producto} no está creado en la bodega ${p.bodega} del ERP: créalo allá (producto en la bodega) y vuelve a enviar`); continue; }
        let unidad = s.unidad;
        if (unidad == null) unidad = (await client.query(MI_UNIDAD_SQL, [p.empresa, l.producto])).rows[0]?.unidad ?? null;
        if (unidad == null) { errores.push(`Línea ${n}: el ERP no tiene unidad para ${l.producto}`); continue; }
        if (l.centro && !hay.has(l.centro)) { errores.push(`Línea ${n}: el centro de costo ${l.centro} aún no está creado en el ERP`); continue; }
        const antes = saldo.has(l.producto) ? saldo.get(l.producto) : r6(num(s.stock) || 0);
        const costoAntes = costoProm.has(l.producto) ? costoProm.get(l.producto) : num(s.costo);
        const despues = r6(antes + l.cantidad);
        const costo = r6(l.total / l.cantidad);
        // Costo promedio ponderado de la bodega; con saldo en cero o negativo, el del ingreso.
        const promedio = antes > 0 && Number.isFinite(costoAntes) && costoAntes >= 0 && despues > 0
          ? r6((antes * costoAntes + l.total) / despues) : costo;
        saldo.set(l.producto, despues);
        costoProm.set(l.producto, promedio);
        lineas.push({ ...l, unidad: Number(unidad), costo, total: l.total, saldo_anterior: antes, saldo_nuevo: despues,
          costo_anterior: Number.isFinite(costoAntes) ? costoAntes : null, costo_promedio: promedio });
        continue;
      }
      if (!s) { errores.push(`Línea ${n}: el producto ${l.producto} no está en la bodega ${p.bodega} del ERP`); continue; }
      const costo = num(s.costo);
      if (!Number.isFinite(costo) || costo < 0) { errores.push(`Línea ${n}: el ERP no tiene costo promedio para ${l.producto}`); continue; }
      if (s.unidad == null) { errores.push(`Línea ${n}: el ERP no tiene unidad para ${l.producto}`); continue; }
      if (l.centro && !hay.has(l.centro)) { errores.push(`Línea ${n}: el centro de costo ${l.centro} aún no está creado en el ERP`); continue; }
      const antes = saldo.has(l.producto) ? saldo.get(l.producto) : r6(num(s.stock) || 0);
      const despues = r6(antes - l.cantidad);
      if (despues < 0) { errores.push(`Línea ${n}: no alcanza el stock de ${l.producto} en el ERP (hay ${antes}, se piden ${l.cantidad})`); continue; }
      saldo.set(l.producto, despues);
      lineas.push({ ...l, unidad: Number(s.unidad), costo, total: r2(l.cantidad * costo), saldo_anterior: antes, saldo_nuevo: despues });
    }
    if (errores.length) return await salir(falla(errores.join(". ")));

    const total = r2(lineas.reduce((a, l) => a + l.total, 0));
    if (!activo) {
      return await salir({ ok: true, estado: "se_enviaria", mensaje: `Se grabaría el ${nombre} ${p.transaccion} con el secuencial ${numSec}`,
        num_comp: null, num_sec: numSec, total, lineas });
    }

    // Comprobante = máximo + 1. Si el ERP grabó otro movimiento en ese instante (número repetido), se toma el siguiente.
    let numComp = 0;
    for (let intento = 1; ; intento++) {
      numComp = Number((await client.query(MI_MAX_COMP_SQL)).rows[0].num_comp);
      await client.query("SAVEPOINT cabecera");
      try {
        await client.query(MI_CABECERA_SQL, [
          numSec, p.empresa, p.sucursal, p.transaccion, p.cedula, p.fecha, Number(usu.codigo_usuario),
          mes, Number(eje.ejercicio), total, p.observacion || null, p.referencia,
          String(anio), String(mes), usu.usuario_web == null ? null : Number(usu.usuario_web), numComp, tipoCambio, forma, moneda,
        ]);
        await client.query("RELEASE SAVEPOINT cabecera");
        break;
      } catch (e) {
        if (e?.code !== "23505" || intento >= 3) throw e;
        await client.query("ROLLBACK TO SAVEPOINT cabecera");
      }
    }
    const kardex = new Map();
    for (const [i, l] of lineas.entries()) {
      // Saldos en dinero, como el ERP: (stock − cantidad) × costo. En el ingreso: saldo × costo promedio antes y después.
      const saldoAnt = ingreso ? r6(l.saldo_anterior * (l.costo_anterior ?? 0)) : r6(l.saldo_anterior * l.costo);
      const saldoNuevo = ingreso ? r6(l.saldo_nuevo * l.costo_promedio) : r6(l.saldo_nuevo * l.costo);
      await client.query(MI_LINEA_SQL, [
        l.producto, p.sucursal, p.empresa, p.bodega, l.centro, l.cuenta, l.unidad,
        Number(eje.ejercicio), numComp, mes, l.cantidad, l.costo, l.total,
        p.transaccion, saldoAnt, saldoNuevo, p.fecha, i + 1, l.detalle ?? null,
      ]);
      if (ingreso) await client.query(MI_INGRESO_STOCK_UPDATE_SQL, [p.empresa, p.sucursal, p.bodega, l.producto, l.cantidad, l.costo_promedio]);
      else await client.query(MI_STOCK_UPDATE_SQL, [p.empresa, p.sucursal, p.bodega, l.producto, l.cantidad]);
      if (!kardex.has(l.producto)) kardex.set(l.producto, Number((await client.query(MI_KARDEX_MAX_SQL, [l.producto, p.empresa])).rows[0]?.maximo) || 0);
      const id = kardex.get(l.producto) + 1;
      kardex.set(l.producto, id);
      await client.query(ingreso ? MI_KARDEX_INGRESO_SQL : MI_KARDEX_SQL, [
        id, l.producto, numComp, i + 1, p.bodega, p.sucursal, p.empresa, mes, Number(eje.ejercicio), p.fecha, l.saldo_nuevo, l.costo,
      ]);
    }
    await client.query(ingreso ? MI_SECUENCIAL_INGRESO_UPDATE_SQL : MI_SECUENCIAL_UPDATE_SQL, [p.empresa, p.sucursal, p.transaccion, numSec]);
    await client.query("COMMIT");
    return { ok: true, estado: "enviado", mensaje: `Grabado en el ERP: ${p.transaccion} comprobante ${numComp}, secuencial ${numSec}`,
      num_comp: numComp, num_sec: numSec, total, lineas };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, code: e?.code ?? "", message: errorTexto(e) };
  }
}

// ---------------------------------------------------------------------------------------------------------
// Anulación (Freddy, 2026-12-09): si se anula en la app un movimiento que ya está en el ERP, se replica allá.
//  - Solo si el egreso sigue pendiente de contabilizar (minv_est_minv = '1'). Contabilizado en el ERP: no se anula.
//  - Se busca por número de comprobante, transacción y la referencia de la app, para no tocar otro egreso.
// Desde 1.9.0, igual que la anulación del ERP (eliminar_movimiento, inventario_anulacion; Freddy, 2026-12-10):
//  - Si el egreso tiene asiento contable (minv_comp_cont distinto de vacío y de 0), no se anula.
//  - Copia tal cual la cabecera y las líneas a saeminv_an y saedmov_an, antes de poner en cero.
//  - Pone en cero los mismos campos que el ERP en saedmov y saeminv (estado '0').
//  - Registra la anulación en saeuminv_an (empresa, sucursal, ejercicio, asiento, comprobante, usuario web = usuario_id, fecha, 'AN').
//  - Devuelve el stock a saeprbo y pone el kardex en 0 (desde 1.8.0, solo si el egreso descontó stock).
export const MI_ANULAR_BUSCAR_SQL = `
SELECT minv_num_comp AS num_comp, minv_num_sec AS num_sec, minv_est_minv AS estado, minv_comp_cont AS asiento,
       minv_cod_sucu AS sucursal, minv_cod_ejer AS ejercicio, minv_user_web AS usuario
FROM public.saeminv
WHERE minv_cod_empr = $1 AND minv_cod_tran = $2 AND minv_num_comp = $3 AND minv_cm2_minv = $4`;

/**
 * Copia de auditoría antes de anular, como el ERP (INSERT INTO saeminv_an SELECT * FROM saeminv ...). En el ERP de
 * Freddy saeminv tiene columnas que saeminv_an no tiene (minv_est_merma, minv_fpag_prov, minv_cta_prov), así que
 * SELECT * fallaría: se copian por nombre las columnas que están en las dos tablas.
 */
export const MI_ANULAR_COLUMNAS_SQL = `
SELECT a.column_name AS columna
FROM information_schema.columns a
JOIN information_schema.columns b ON b.table_schema = 'public' AND b.table_name = $2 AND b.column_name = a.column_name
WHERE a.table_schema = 'public' AND a.table_name = $1
ORDER BY a.ordinal_position`;

const ident = (c) => '"' + String(c).replace(/"/g, '""') + '"';
/** INSERT de la copia con las columnas comunes (nombres leídos del catálogo, entre comillas). */
export function copiaSql(tabla, columnas, where) {
  const cols = columnas.map(ident).join(", ");
  return `INSERT INTO public.${tabla}_an (${cols})\nSELECT ${cols} FROM public.${tabla}\nWHERE ${where}`;
}
export const MI_ANULAR_COPIA_CABECERA_WHERE = "minv_cod_empr = $1 AND minv_cod_tran = $2 AND minv_num_comp = $3";
export const MI_ANULAR_COPIA_LINEAS_WHERE = "dmov_cod_empr = $1 AND dmov_num_comp = $2";

export const MI_ANULAR_CABECERA_SQL = `
UPDATE public.saeminv
SET minv_est_minv = '0', minv_tot_minv = 0, minv_con_iva = 0, minv_sin_iva = 0, minv_iva_valo = 0, minv_otr_valo = 0,
    minv_fle_minv = 0, minv_imp_tot = 0, minv_dge_valo = 0
WHERE minv_cod_empr = $1 AND minv_cod_tran = $2 AND minv_num_comp = $3 AND minv_est_minv = '1'`;

/** Líneas a devolver al stock: solo si el egreso descontó stock (1.8.0 en adelante, tiene kardex 'E' en saecost). */
export const MI_ANULAR_STOCK_SQL = `
SELECT d.dmov_cod_prod AS producto, d.dmov_cod_sucu AS sucursal, d.dmov_cod_bode AS bodega, d.dmov_can_dmov AS cantidad
FROM public.saedmov d
WHERE d.dmov_cod_empr = $1 AND d.dmov_num_comp = $2 AND d.dmov_est_dmov = '1'
  AND EXISTS (SELECT 1 FROM public.saecost c
              WHERE c.cost_cod_empr = $1 AND c.cost_num_comp = $2 AND c.cost_tip_cost = 'E' AND c.cost_cod_prod = d.dmov_cod_prod)
ORDER BY d.dmov_cod_dmov`;

export const MI_ANULAR_KARDEX_SQL = `
UPDATE public.saecost SET cost_est_cost = 0
WHERE cost_cod_empr = $1 AND cost_num_comp = $2 AND cost_tip_cost = 'E'`;

/** Ingreso (1.10.0): líneas con kardex 'I' y el stock que hay hoy en la bodega, para restarlo al anular. */
export const MI_ANULAR_STOCK_INGRESO_SQL = `
SELECT d.dmov_cod_prod AS producto, d.dmov_cod_sucu AS sucursal, d.dmov_cod_bode AS bodega, d.dmov_can_dmov AS cantidad,
       (SELECT b.prbo_dis_prod FROM public.saeprbo b
        WHERE b.prbo_cod_empr = $1 AND b.prbo_cod_sucu = d.dmov_cod_sucu AND b.prbo_cod_bode = d.dmov_cod_bode AND b.prbo_cod_prod = d.dmov_cod_prod) AS stock
FROM public.saedmov d
WHERE d.dmov_cod_empr = $1 AND d.dmov_num_comp = $2 AND d.dmov_est_dmov = '1'
  AND EXISTS (SELECT 1 FROM public.saecost c
              WHERE c.cost_cod_empr = $1 AND c.cost_num_comp = $2 AND c.cost_tip_cost = 'I' AND c.cost_cod_prod = d.dmov_cod_prod)
ORDER BY d.dmov_cod_dmov`;

export const MI_ANULAR_KARDEX_INGRESO_SQL = MI_ANULAR_KARDEX_SQL.replace("cost_tip_cost = 'E'", "cost_tip_cost = 'I'");

export const MI_ANULAR_LINEAS_SQL = `
UPDATE public.saedmov
SET dmov_can_dmov = 0, dmov_can_entr = 0, dmov_cun_dmov = 0, dmov_cto_dmov = 0, dmov_con_dmov = '0', dmov_pun_dmov = 0,
    dmov_pto_dmov = 0, dmov_ds1_dmov = 0, dmov_ds2_dmov = 0, dmov_ds3_dmov = 0, dmov_ds4_dmov = 0, dmov_des_tota = 0,
    dmov_imp_dmov = 0, dmov_iva_dmov = 0, dmov_ice_dmov = 0, dmov_pto1_dmov = 0, dmov_est_dmov = '0', dmov_cod_lote = NULL
WHERE dmov_cod_empr = $1 AND dmov_num_comp = $2`;

/**
 * Auditoría de usuario de la anulación, como el ERP. Sin asiento (solo se anula sin contabilidad): uminv_cod_asto NULL;
 * fecha = la del servidor del ERP (en el ERP se ve solo la fecha). saeuminv_an tiene un id (uminv_cod_uminv): si la
 * columna no tiene valor por defecto ni es identity, se pone el mayor + 1 (bajo el bloqueo de la transacción).
 */
export const MI_ANULAR_ID_AUDITORIA_SQL = `
SELECT (column_default IS NOT NULL OR is_identity = 'YES') AS automatico
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'saeuminv_an' AND column_name = 'uminv_cod_uminv'`;

export const MI_ANULAR_AUDITORIA_SQL = `
INSERT INTO public.saeuminv_an (
  uminv_cod_empr, uminv_cod_sucu, uminv_cod_ejer, uminv_cod_asto, uminv_num_comp, uminv_usua_uminv,
  uminv_fec_ingre, uminv_usua_rest, uminv_fec_resta, uminv_est_uminv
) VALUES ($1, $2, $3, NULL, $4, $5, CURRENT_DATE, NULL, NULL, 'AN')`;

export const MI_ANULAR_AUDITORIA_ID_SQL = `
INSERT INTO public.saeuminv_an (
  uminv_cod_uminv, uminv_cod_empr, uminv_cod_sucu, uminv_cod_ejer, uminv_cod_asto, uminv_num_comp, uminv_usua_uminv,
  uminv_fec_ingre, uminv_usua_rest, uminv_fec_resta, uminv_est_uminv
) SELECT COALESCE(MAX(uminv_cod_uminv), 0) + 1, $1, $2, $3, NULL, $4, $5, CURRENT_DATE, NULL, NULL, 'AN'
FROM public.saeuminv_an`;

/** Asiento contable del egreso: vacío o 0 = sin contabilidad (el ERP usa minv_comp_cont como $cod_asto). */
export const tieneAsiento = (v) => { const t = limpio(v); return t !== "" && !/^0+$/.test(t); };

/**
 * Revisa el pedido de anulación. Devuelve el texto del error o { empresa, modo, transaccion, num_comp, referencia, cedula }.
 * cedula = quien anula en la app (para saeuminv_an); si no viene, se usa el usuario que grabó el egreso.
 */
export function anularParams(b) {
  const empresa = Number(b?.empresa);
  if (!Number.isInteger(empresa) || empresa < 1) return "Falta la empresa del ERP (Bodega › Ajustes)";
  const modo = b?.modo === "activo" ? "activo" : b?.modo === "vista_previa" ? "vista_previa" : null;
  if (!modo) return "El modo es vista_previa o activo";
  const transaccion = limpio(b?.transaccion).toUpperCase();
  if (!TRAN.test(transaccion)) return "Código de transacción del ERP no válido (por ejemplo C001)";
  const num_comp = Number(b?.num_comp);
  if (!Number.isInteger(num_comp) || num_comp < 1) return "Falta el número de comprobante del ERP";
  const referencia = limpio(b?.referencia);
  if (!referencia || referencia.length > 255) return "Falta la referencia del movimiento";
  const cedula = limpio(b?.cedula);
  if (cedula && !/^\d{10}$/.test(cedula)) return "La cédula de quien anula no es válida";
  const tipo = b?.tipo == null || b.tipo === "egreso" ? "egreso" : b.tipo === "ingreso" ? "ingreso" : null;
  if (!tipo) return "El tipo es egreso o ingreso";
  return { empresa, modo, tipo, transaccion, num_comp, referencia, cedula: cedula || null };
}

/**
 * Anula (o, en vista previa, revisa) un egreso en el ERP. Devuelve { ok: true, estado, mensaje } con estado
 *   anulado | se_anularia | ya_anulado | error (no se puede: contabilizado o no encontrado).
 */
export async function anularEgreso(client, p) {
  const activo = p.modo === "activo";
  try {
    await client.query(activo ? "BEGIN" : "BEGIN READ ONLY");
    if (activo) await client.query(MI_LOCK_SQL);
    const row = (await client.query(MI_ANULAR_BUSCAR_SQL + (activo ? " FOR UPDATE" : ""), [p.empresa, p.transaccion, p.num_comp, p.referencia])).rows[0];
    const fin = async (estado, mensaje) => { await client.query(estado === "anulado" ? "COMMIT" : "ROLLBACK"); return { ok: true, estado, mensaje }; };
    if (!row) return await fin("error", `No se encontró en el ERP el comprobante ${p.num_comp} (${p.transaccion}) de ${p.referencia}`);
    const estado = limpio(row.estado);
    if (estado === "0") return await fin("ya_anulado", `El comprobante ${p.num_comp} ya estaba anulado en el ERP`);
    if (estado !== "1") return await fin("error", `El comprobante ${p.num_comp} ya está contabilizado en el ERP (estado ${estado || "vacío"}): no se puede anular desde la app`);
    if (tieneAsiento(row.asiento)) return await fin("error", `El comprobante ${p.num_comp} tiene asiento contable en el ERP (${limpio(row.asiento)}): no se puede anular desde la app`);
    if (!activo) return await fin("se_anularia", `Se anularía en el ERP el comprobante ${p.num_comp}, secuencial ${limpio(row.num_sec)}`);
    // Antes de poner las cantidades en 0: qué devolver al stock (solo egresos que lo descontaron).
    // Ingreso: qué restar; si ya salió de la bodega (vendido o despachado), no se anula.
    const ingreso = p.tipo === "ingreso";
    const devolver = (await client.query(ingreso ? MI_ANULAR_STOCK_INGRESO_SQL : MI_ANULAR_STOCK_SQL, [p.empresa, p.num_comp])).rows;
    if (ingreso) {
      const falta = devolver.filter((d) => r6(num(d.stock) || 0) < r6(Number(d.cantidad)));
      if (falta.length) {
        return await fin("error", falta.map((d) => `En la bodega ${limpio(d.bodega)} quedan ${r6(num(d.stock) || 0)} de ${limpio(d.producto)} y el ingreso fue de ${r6(Number(d.cantidad))}: ya salió camarón de ese ingreso, no se puede anular desde la app`).join(". "));
      }
    }
    // Auditoría como el ERP: copia tal cual a saeminv_an y saedmov_an antes de poner en cero.
    const columnas = async (t) => (await client.query(MI_ANULAR_COLUMNAS_SQL, [t, `${t}_an`])).rows.map((r) => r.columna);
    const colsMinv = await columnas("saeminv");
    const colsDmov = await columnas("saedmov");
    if (!colsMinv.includes("minv_num_comp") || !colsDmov.includes("dmov_num_comp")) {
      return await fin("error", "Faltan en el ERP las tablas de auditoría saeminv_an o saedmov_an (o el usuario no puede verlas)");
    }
    await client.query(copiaSql("saeminv", colsMinv, MI_ANULAR_COPIA_CABECERA_WHERE), [p.empresa, p.transaccion, p.num_comp]);
    await client.query(copiaSql("saedmov", colsDmov, MI_ANULAR_COPIA_LINEAS_WHERE), [p.empresa, p.num_comp]);
    const r = await client.query(MI_ANULAR_CABECERA_SQL, [p.empresa, p.transaccion, p.num_comp]);
    if (r.rowCount !== 1) return await fin("error", `El comprobante ${p.num_comp} cambió de estado en el ERP: vuelve a intentar`);
    await client.query(MI_ANULAR_LINEAS_SQL, [p.empresa, p.num_comp]);
    for (const d of devolver) {
      // Egreso: devuelve (resta una cantidad negativa). Ingreso: resta lo que había entrado.
      await client.query(MI_STOCK_UPDATE_SQL, [p.empresa, Number(d.sucursal), Number(d.bodega), limpio(d.producto), ingreso ? Number(d.cantidad) : -Number(d.cantidad)]);
    }
    if (devolver.length) await client.query(ingreso ? MI_ANULAR_KARDEX_INGRESO_SQL : MI_ANULAR_KARDEX_SQL, [p.empresa, p.num_comp]);
    // Usuario de quien anula: el ERP guarda en uminv_usua_uminv el usuario_id de comercial.usuario (el del login web,
    // Freddy 2026-12-10: con usua_cod_usua salía el nombre de otra persona). Si no hay cédula, el usuario web que grabó el egreso.
    const usu = p.cedula ? (await client.query(MI_USUARIO_SQL, [p.cedula])).rows[0] : null;
    const usuario = usu?.usuario_web != null ? Number(usu.usuario_web) : row.usuario == null ? null : Number(row.usuario);
    const id = (await client.query(MI_ANULAR_ID_AUDITORIA_SQL)).rows[0];
    const auditoria = id && !id.automatico ? MI_ANULAR_AUDITORIA_ID_SQL : MI_ANULAR_AUDITORIA_SQL;
    await client.query(auditoria, [p.empresa, Number(row.sucursal), Number(row.ejercicio), p.num_comp, usuario]);
    return await fin("anulado", `Anulado en el ERP: comprobante ${p.num_comp}, secuencial ${limpio(row.num_sec)}`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, code: e?.code ?? "", message: errorTexto(e) };
  }
}

// ---------------------------------------------------------------------------------------------------------
// Costo recalculado por el ERP (1.7.0, Freddy 2026-12-09): el proceso de costo promedio del ERP REESCRIBE el costo
// de las líneas saedmov cuando hay una devolución, una modificación o una anulación. La app relee esas líneas de los
// egresos que grabó y, si el costo cambió, ajusta el descargo o la siembra. Solo lectura (transacción READ ONLY).
//  - Se busca cada egreso por empresa, transacción, comprobante y la referencia de la app (minv_cm2_minv).
//  - El recálculo del ERP reescribe dmov_cun_dmov y dmov_cost_pro (y minv_tot_minv), no dmov_cto_dmov (Freddy):
//    costo unitario = dmov_cun_dmov; total = cantidad × costo, a 2 decimales.
//  - El ERP solo recalcula los egresos en estado '1' (pendientes de contabilizar); el estado va en la respuesta para
//    que la app deje de releer los que ya están contabilizados.
export const MI_COSTOS_CABECERA_SQL = `
SELECT minv_num_comp AS num_comp, minv_cm2_minv AS referencia, minv_est_minv AS estado, minv_tot_minv AS total
FROM public.saeminv
WHERE minv_cod_empr = $1 AND minv_cod_tran = $2 AND minv_num_comp = ANY($3::int[])`;

export const MI_COSTOS_LINEAS_SQL = `
SELECT dmov_num_comp AS num_comp, dmov_cod_dmov AS linea, dmov_cod_prod AS producto, dmov_can_dmov AS cantidad,
       dmov_cun_dmov AS costo, dmov_cto_dmov AS total, dmov_pun_dmov AS precio, dmov_cost_pro AS costo_promedio, dmov_est_dmov AS estado
FROM public.saedmov
WHERE dmov_cod_empr = $1 AND dmov_cod_tran = $2 AND dmov_num_comp = ANY($3::int[])
ORDER BY dmov_num_comp, dmov_cod_dmov`;

/** Revisa el pedido de costos. Devuelve el texto del error o { empresa, transaccion, egresos: [{ num_comp, referencia }] }. */
export function costosParams(b) {
  const empresa = Number(b?.empresa);
  if (!Number.isInteger(empresa) || empresa < 1) return "Falta la empresa del ERP (Bodega › Ajustes)";
  const transaccion = limpio(b?.transaccion).toUpperCase();
  if (!TRAN.test(transaccion)) return "Código de transacción del ERP no válido (por ejemplo C001)";
  if (!Array.isArray(b?.egresos) || b.egresos.length === 0) return "No hay egresos que revisar";
  if (b.egresos.length > 500) return "Máximo 500 egresos por consulta";
  const egresos = [];
  for (const e of b.egresos) {
    const num_comp = Number(e?.num_comp);
    const referencia = limpio(e?.referencia);
    if (!Number.isInteger(num_comp) || num_comp < 1) return "Número de comprobante no válido";
    if (!referencia || referencia.length > 255) return `Falta la referencia del comprobante ${num_comp}`;
    egresos.push({ num_comp, referencia });
  }
  return { empresa, transaccion, egresos };
}

/**
 * Lee el costo actual de las líneas de cada egreso. Devuelve { ok: true, egresos: [{ num_comp, referencia, encontrado,
 * estado, total, lineas: [{ linea, producto, cantidad, costo, total, precio, costo_promedio, estado }] }] }.
 * Un comprobante con otra referencia (no es de la app) se devuelve como no encontrado.
 */
export async function costosEgresos(client, p) {
  try {
    await client.query("BEGIN READ ONLY");
    const nums = p.egresos.map((e) => e.num_comp);
    const cab = new Map((await client.query(MI_COSTOS_CABECERA_SQL, [p.empresa, p.transaccion, nums])).rows.map((r) => [Number(r.num_comp), r]));
    const lineas = new Map();
    for (const r of (await client.query(MI_COSTOS_LINEAS_SQL, [p.empresa, p.transaccion, nums])).rows) {
      const k = Number(r.num_comp);
      if (!lineas.has(k)) lineas.set(k, []);
      lineas.get(k).push({
        linea: Number(r.linea), producto: limpio(r.producto), cantidad: r6(num(r.cantidad) || 0), costo: num(r.costo),
        total: Number.isFinite(num(r.costo)) ? r2((num(r.cantidad) || 0) * num(r.costo)) : NaN,
        precio: num(r.precio), costo_promedio: num(r.costo_promedio), estado: limpio(r.estado),
      });
    }
    await client.query("ROLLBACK");
    return {
      ok: true,
      egresos: p.egresos.map((e) => {
        const h = cab.get(e.num_comp);
        if (!h || limpio(h.referencia) !== e.referencia) return { num_comp: e.num_comp, referencia: e.referencia, encontrado: false, estado: null, total: null, lineas: [] };
        return { num_comp: e.num_comp, referencia: e.referencia, encontrado: true, estado: limpio(h.estado), total: num(h.total), lineas: lineas.get(e.num_comp) ?? [] };
      }),
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, code: e?.code ?? "", message: errorTexto(e) };
  }
}
