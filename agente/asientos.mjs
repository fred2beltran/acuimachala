// Diarios contables de la app en el ERP (agente 1.11.0): cabecera en public.saeasto y líneas en public.saedasi.
//
// Lo usan el agente (POST /v1/asiento) y la app cuando conecta directo al ERP, para que las dos vías hagan lo mismo.
// Las consultas son FIJAS: la app solo manda los datos del diario.
//
// Reglas (Freddy, 2026-12-15; estructura de sus consultas a saeasto/saedasi/saetidu):
//  - Un diario de la app (un tipo de movimiento en un mes) = un asiento: una cabecera saeasto y una línea saedasi por
//    cuenta y centro de costo. Debe = dasi_dml_dasi, haber = dasi_cml_dasi (moneda local); moneda extranjera en 0.
//  - Tipo de diario (saetidu) según el movimiento, elegido por Freddy: descargo y siembra 010, cosecha 009, lo demás 051.
//    El módulo (asto_cod_modu) y el tipo de movimiento (DI) salen de saetidu.
//  - Código del asiento como el ERP: tipo (3) + mes (2) + secuencial de 8 dígitos (p. ej. 0101200000001). El secuencial es
//    el mayor del tipo en ese mes y ejercicio + 1, con bloqueo. asto_num_mayo = el mismo código cuando entra mayorizado (MY), como en los asientos del ERP.
//  - Fecha = último día del mes; ejercicio de saeejer por el año (en 'A') y periodo del mes no cerrado ('C'), como el egreso.
//  - Usuario por la cédula en comercial.usuario: usua_cod_usua (asto_cod_usua), usuario_user (asto_usu_asto, 10 letras) y
//    usuario_id (asto_user_web / dasi_user_web).
//  - Cada cuenta y centro de costo debe existir en el ERP (centros en saeccosn). Si falta algo no se graba nada.
//  - Para no grabar dos veces el mismo diario: la referencia de la app abre asto_det_asto («<referencia> | <detalle>»);
//    si ya hay un asiento con esa referencia, se devuelve ese y no se inserta nada.
//  - "vista_previa" corre en una transacción READ ONLY y no escribe nada.
//  - Todas las líneas en un solo INSERT (unnest), en la misma transacción que la cabecera.
//
// Igual que la mayorización del ERP (mayorizacion.inc.php y la contabilización de inventario, revisado con Freddy el
// 2026-12-15):
//  - Secuencial del asiento en saesecu (secu_asi_comp y secu_dia_comp, por empresa, sucursal, tipo, módulo, ejercicio y
//    periodo), con 8 dígitos; se toma, se suma 1 y se guarda allí en la misma transacción. Nunca queda por debajo del
//    mayor código ya grabado del tipo en el mes.
//  - Cabecera con asto_cod_tdoc = transacción, detalle y fechas del movimiento; líneas con dasi_dme/cme iguales a
//    dasi_dml/cml, tipo de cambio 1, dasi_cod_tran = transacción, dasi_num_depo = documento, dasi_cod_dir 0,
//    dasi_cta_ret '', dasi_cru_dasi 'AC' y el nombre de la cuenta de saecuen.cuen_nom_cuen.
//  - Los movimientos de inventario que el asiento contabiliza (egresos C001 de descargos y siembras, ingreso 005 de la
//    cosecha) quedan como el ERP los deja al mayorizar: minv_est_minv 'M', minv_comp_cont y minv_tran_minv = código
//    del asiento. Así el ERP no los vuelve a contabilizar. Solo se marcan los que siguen pendientes (estado '1').

export const AS_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('acuimachala.saeasto'))`;

export const AS_YA_SQL = `
SELECT asto_cod_asto AS codigo, asto_est_asto AS estado, asto_vat_asto AS total
FROM public.saeasto
WHERE asto_cod_empr = $1 AND asto_cod_sucu = $2 AND left(asto_det_asto, length($3) + 2) = $3 || ' |'
  AND coalesce(asto_est_asto, '') <> 'AN'
ORDER BY asto_fec_serv DESC NULLS LAST
LIMIT 1`;

/**
 * Lo que el usuario necesita ver del asiento en el ERP (consulta de solo lectura): tipo de diario y su nombre, fecha,
 * estado, total, detalle, usuario y hora de grabación, número de líneas y movimientos de inventario que contabiliza.
 */
export const AS_INFO_SQL = `
SELECT a.asto_cod_asto AS codigo, a.asto_cod_tidu AS tipo, t.tidu_des_tidu AS tipo_nombre, a.asto_fec_asto AS fecha,
       a.asto_est_asto AS estado, a.asto_vat_asto AS total, a.asto_det_asto AS detalle, a.asto_usu_asto AS usuario,
       a.asto_fec_serv AS grabado,
       (SELECT count(*) FROM public.saedasi d WHERE d.asto_cod_empr = a.asto_cod_empr AND d.asto_cod_sucu = a.asto_cod_sucu
           AND d.asto_cod_ejer = a.asto_cod_ejer AND d.asto_cod_asto = a.asto_cod_asto) AS lineas,
       (SELECT count(*) FROM public.saeminv m WHERE m.minv_cod_empr = a.asto_cod_empr AND m.minv_cod_sucu = a.asto_cod_sucu
           AND m.minv_comp_cont = a.asto_cod_asto) AS mayorizados
FROM public.saeasto a
LEFT JOIN public.saetidu t ON t.tidu_cod_empr = a.asto_cod_empr AND t.tidu_cod_tidu = a.asto_cod_tidu AND t.tidu_cod_modu = a.asto_cod_modu
WHERE a.asto_cod_empr = $1 AND a.asto_cod_sucu = $2 AND a.asto_cod_asto = ANY($3::varchar[])`;

/** Estado del asiento en palabras: MY mayorizado, PE pendiente, AN anulado. */
export const ESTADO_ASIENTO = { MY: "Mayorizado", PE: "Pendiente", AN: "Anulado" };

/** Fila de AS_INFO_SQL como JSON (fechas en texto, números como números). */
export function infoAsiento(r) {
  if (!r) return null;
  const fecha = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? null : String(v).slice(0, 10));
  const hora = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
  const estado = limpio(r.estado);
  return {
    codigo: limpio(r.codigo), tipo: limpio(r.tipo), tipo_nombre: limpio(r.tipo_nombre) || null, fecha: fecha(r.fecha),
    estado, estado_nombre: ESTADO_ASIENTO[estado] ?? estado, total: r2(num(r.total) || 0), detalle: limpio(r.detalle) || null,
    usuario: limpio(r.usuario) || null, grabado: hora(r.grabado), lineas: Number(r.lineas) || 0, mayorizados: Number(r.mayorizados) || 0,
  };
}

/** Pedido de consulta de asientos: empresa, sucursal y hasta 500 códigos. */
export function consultaParams(b) {
  const empresa = Number(b?.empresa);
  const sucursal = Number(b?.sucursal);
  if (!Number.isInteger(empresa) || empresa < 1) return "Falta la empresa del ERP (Bodega › Ajustes)";
  if (!Number.isInteger(sucursal) || sucursal < 0) return "Falta la sucursal del ERP (Bodega › Ajustes)";
  if (!Array.isArray(b?.codigos) || b.codigos.length === 0 || b.codigos.length > 500) return "Faltan los códigos de asiento (hasta 500)";
  const codigos = [...new Set(b.codigos.map(limpio))];
  if (codigos.some((c) => !/^\d{13}$/.test(c))) return "Código de asiento no válido";
  return { empresa, sucursal, codigos };
}

/** Lee del ERP, en solo lectura, cómo están los asientos (POST /v1/asientos-estado). */
export async function consultarAsientos(client, p) {
  try {
    await client.query("BEGIN READ ONLY");
    const rows = (await client.query(AS_INFO_SQL, [p.empresa, p.sucursal, p.codigos])).rows;
    await client.query("COMMIT");
    const por = new Map(rows.map((r) => [limpio(r.codigo), infoAsiento(r)]));
    return { ok: true, estado: "consultado", asientos: p.codigos.map((c) => por.get(c) ?? { codigo: c, encontrado: false }) };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  }
}

export const AS_USUARIO_SQL = `
SELECT usua_cod_usua AS codigo_usuario, usuario_id AS usuario_web, usuario_user AS usuario
FROM comercial.usuario
WHERE empl_cod_empl = $1
LIMIT 1`;

export const AS_EJERCICIO_SQL = `
SELECT ejer_cod_ejer AS ejercicio, ejer_est_ejer AS estado
FROM public.saeejer
WHERE ejer_cod_empr = $1 AND EXTRACT(YEAR FROM ejer_fec_inil) = $2
LIMIT 1`;

export const AS_PERIODO_SQL = `
SELECT prdo_est_prdo AS estado
FROM public.saeprdo
WHERE prdo_cod_empr = $1 AND prdo_cod_ejer = $2 AND prdo_num_prdo = $3`;

/** Moneda local (USD / DÓLAR) de la empresa en el ERP (saemone). Si no hay permiso o filas, cae en 1. */
export const AS_MONEDA_SQL = `
SELECT mone_cod_mone AS moneda
FROM public.saemone
WHERE mone_cod_empr = $1
ORDER BY (UPPER(COALESCE(mone_sgl_mone, '')) = 'USD' OR UPPER(COALESCE(mone_des_mone, '')) LIKE '%DOLAR%') DESC, mone_cod_mone ASC
LIMIT 1`;

export const AS_TIDU_SQL = `
SELECT tidu_cod_modu AS modulo, tidu_tip_tidu AS tipo, tidu_des_tidu AS nombre
FROM public.saetidu
WHERE tidu_cod_empr = $1 AND tidu_cod_tidu = $2
ORDER BY tidu_cod_modu
LIMIT 1`;

/** Secuencial del ERP para el tipo de diario en el mes (saesecu). */
export const AS_SECU_SQL = `
SELECT secu_asi_comp AS asiento, secu_dia_comp AS diario
FROM public.saesecu
WHERE secu_cod_empr = $1 AND secu_cod_sucu = $2 AND secu_cod_tidu = $3 AND secu_cod_modu = $4 AND secu_cod_ejer = $5 AND secu_num_prdo = $6`;

export const AS_SECU_UPDATE_SQL = `
UPDATE public.saesecu SET secu_asi_comp = $7, secu_dia_comp = $8
WHERE secu_cod_empr = $1 AND secu_cod_sucu = $2 AND secu_cod_tidu = $3 AND secu_cod_modu = $4 AND secu_cod_ejer = $5 AND secu_num_prdo = $6`;

export const AS_SECU_INSERT_SQL = `
INSERT INTO public.saesecu (secu_cod_empr, secu_cod_sucu, secu_cod_tidu, secu_cod_modu, secu_cod_ejer, secu_num_prdo, secu_asi_comp, secu_dia_comp)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;

/** Movimientos de inventario que contabiliza el asiento: quedan mayorizados como los deja el ERP. */
export const AS_MAYORIZAR_MINV_SQL = `
UPDATE public.saeminv SET minv_est_minv = 'M', minv_comp_cont = $5, minv_tran_minv = $5
WHERE minv_cod_empr = $1 AND minv_cod_sucu = $2 AND minv_cod_tran = $3 AND minv_num_comp = $4 AND minv_est_minv = '1'`;

/** Mayor código del tipo en el mes: los 13 caracteres tipo+mes+8 dígitos. */
export const AS_MAX_SQL = `
SELECT max(asto_cod_asto) AS codigo
FROM public.saeasto
WHERE asto_cod_empr = $1 AND asto_cod_sucu = $2 AND asto_cod_ejer = $3 AND asto_cod_asto LIKE $4 AND length(asto_cod_asto) = 13`;

export const AS_CENTROS_SQL = `
SELECT ccosn_cod_ccosn AS codigo
FROM public.saeccosn
WHERE ccosn_cod_empr = $1 AND ccosn_cod_ccosn = ANY($2::varchar[])`;

/** Plan de cuentas del ERP (si la tabla tiene otro nombre, la revisión se salta y lo dice el mensaje). */
export const AS_CUENTAS_SQL = `
SELECT cuen_cod_cuen AS codigo, cuen_nom_cuen AS nombre
FROM public.saecuen
WHERE cuen_cod_empr = $1 AND cuen_cod_cuen = ANY($2::varchar[])`;

export const AS_CABECERA_SQL = `
INSERT INTO public.saeasto (
  asto_cod_asto, asto_cod_empr, asto_cod_sucu, asto_cod_ejer, asto_num_prdo, asto_cod_mone, asto_cod_usua, asto_cod_modu,
  asto_ben_asto, asto_vat_asto, asto_fec_asto, asto_det_asto, asto_est_asto, asto_num_mayo, asto_fec_emis,
  asto_tipo_mov, asto_ban_ret, asto_ban_ret_iva, asto_cot_asto, asto_for_impr, asto_cod_empl, asto_cod_tidu,
  asto_usu_asto, asto_fec_serv, asto_user_web, asto_cod_tdoc
) VALUES (
  $1, $2, $3, $4, $5, $19, $6, $7,
  $8, $9, $10, $11, $12, $1, $10,
  $13, 'NO', 'NO', 1, 1, $14, $15,
  $16, LOCALTIMESTAMP(0), $17, $18
)`;

export const AS_LINEAS_SQL = `
INSERT INTO public.saedasi (
  asto_cod_asto, asto_cod_empr, asto_cod_sucu, dasi_num_prdo, asto_cod_ejer, dasi_cod_cuen, ccos_cod_ccos,
  dasi_dml_dasi, dasi_cml_dasi, dasi_dme_dasi, dasi_cme_dasi, dasi_tip_camb, dasi_det_asi, dasi_nom_ctac, dasi_user_web,
  dasi_cod_clie, dasi_cod_tran, dasi_cod_ret, dasi_cod_dir, dasi_cta_ret, dasi_cru_dasi, dasi_num_depo
)
SELECT $1, $2, $3, $4, $5, l.cuenta, l.centro, l.debe, l.haber, l.debe, l.haber, 1, l.detalle, l.nombre, $6,
  NULL, $13, NULL, 0, '', 'AC', $14
FROM unnest($7::varchar[], $8::varchar[], $9::numeric[], $10::numeric[], $11::varchar[], $12::varchar[])
  WITH ORDINALITY AS l(cuenta, centro, debe, haber, detalle, nombre, n)
ORDER BY l.n`;

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const num = (v) => (v == null || v === "" ? NaN : Number(v));
export const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const centavos = (n) => Math.round(n * 100);

/** Siguiente código: "0101200000007" → "0101200000008"; sin asientos del tipo en el mes, tipo+mes+00000001. */
export function siguienteCodigo(tidu, mes, ultimo) {
  const base = `${tidu}${String(mes).padStart(2, "0")}`;
  const u = limpio(ultimo);
  const n = u.startsWith(base) && /^\d{8}$/.test(u.slice(5)) ? Number(u.slice(5)) + 1 : 1;
  return n > 99999999 ? null : base + String(n).padStart(8, "0");
}

/** Número del secuencial de saesecu: «00000007» → 7; si guarda el código completo (13), sus 8 últimos dígitos. */
export function numeroAsiento(v) {
  const t = limpio(v);
  if (/^\d{13}$/.test(t)) return Number(t.slice(5));
  return /^\d{1,12}$/.test(t) ? Number(t) : 0;
}
/** Secuencial de texto + 1, con ceros a la izquierda (como secuencial(…, 8) del ERP). */
export function siguienteTexto(v, largo = 8) {
  const t = limpio(v);
  const n = /^\d{1,15}$/.test(t) ? Number(t) + 1 : 1;
  return String(n).padStart(Math.max(largo, t.length), "0");
}

/**
 * Revisa el pedido. Devuelve el texto del error o los datos listos:
 * { empresa, sucursal, modo, tidu, estado, referencia, fecha, cedula, detalle, lineas: [{ cuenta, nombre, centro, debe, haber, detalle }] }.
 */
export function asientoParams(b) {
  const empresa = Number(b?.empresa);
  const sucursal = Number(b?.sucursal);
  if (!Number.isInteger(empresa) || empresa < 1) return "Falta la empresa del ERP (Bodega › Ajustes)";
  if (!Number.isInteger(sucursal) || sucursal < 0) return "Falta la sucursal del ERP (Bodega › Ajustes)";
  const modo = b?.modo === "activo" ? "activo" : b?.modo === "vista_previa" ? "vista_previa" : null;
  if (!modo) return "El modo es vista_previa o activo";
  const tidu = limpio(b?.tidu);
  if (!/^\d{3}$/.test(tidu)) return "El tipo de diario del ERP son 3 dígitos (por ejemplo 051)";
  const estado = limpio(b?.estado).toUpperCase();
  if (!/^[A-Z]{1,2}$/.test(estado)) return "Estado del asiento no válido (1 o 2 letras, por ejemplo MY)";
  const referencia = limpio(b?.referencia).replace(/\|/g, "/");
  if (!referencia || referencia.length > 120) return "Falta la referencia del diario";
  const fecha = String(b?.fecha ?? "");
  if (!FECHA.test(fecha) || Number.isNaN(Date.parse(fecha))) return "Fecha del diario no válida";
  const cedula = limpio(b?.cedula);
  if (!/^\d{10}$/.test(cedula)) return "El usuario que envía no tiene cédula registrada (Equipo)";
  const detalle = limpio(b?.detalle).replace(/\|/g, "/").slice(0, 255);
  const transaccion = limpio(b?.transaccion).toUpperCase() || null;
  if (transaccion !== null && !/^[A-Z0-9]{1,5}$/.test(transaccion)) return "Código de transacción del ERP no válido (por ejemplo C001)";
  const documento = limpio(b?.documento).slice(0, 20) || null;
  const comprobantes = [];
  if (b?.comprobantes != null) {
    if (!Array.isArray(b.comprobantes) || b.comprobantes.length > 3000) return "Lista de comprobantes inválida (hasta 3000)";
    for (const x of b.comprobantes) {
      const tran = limpio(x?.transaccion).toUpperCase();
      const comp = Number(x?.num_comp);
      if (!/^[A-Z0-9]{1,5}$/.test(tran) || !Number.isInteger(comp) || comp < 1) return "Comprobante de inventario no válido";
      comprobantes.push({ transaccion: tran, num_comp: comp });
    }
  }
  if (!Array.isArray(b?.lineas) || b.lineas.length < 2) return "El diario necesita al menos dos líneas";
  if (b.lineas.length > 3000) return "Máximo 3000 líneas por diario";
  const lineas = [];
  let debe = 0, haber = 0;
  for (const [i, l] of b.lineas.entries()) {
    const n = i + 1;
    const cuenta = limpio(l?.cuenta);
    const centro = limpio(l?.centro) || null;
    const d = r2(num(l?.debe) || 0), h = r2(num(l?.haber) || 0);
    if (!cuenta || cuenta.length > 35) return `Línea ${n}: falta la cuenta contable`;
    if (centro !== null && (centro.length > 18 || !/^1\.[\d.]+\d$/.test(centro))) return `Línea ${n}: centro de costo no válido (${centro})`;
    if (!Number.isFinite(d) || !Number.isFinite(h) || d < 0 || h < 0) return `Línea ${n} (${cuenta}): valores no válidos`;
    if ((d > 0) === (h > 0)) return `Línea ${n} (${cuenta}): cada línea va al debe o al haber, no a los dos ni en cero`;
    debe += centavos(d); haber += centavos(h);
    lineas.push({ cuenta, nombre: limpio(l?.nombre).slice(0, 255) || null, centro, debe: d, haber: h, detalle: limpio(l?.detalle).slice(0, 255) || null });
  }
  if (debe !== haber) return `El diario no cuadra: debe ${(debe / 100).toFixed(2)}, haber ${(haber / 100).toFixed(2)}`;
  return { empresa, sucursal, modo, tidu, estado, referencia, fecha, cedula, detalle, transaccion, documento, comprobantes, lineas };
}

const falla = (mensaje) => ({ ok: true, estado: "error", mensaje, codigo: null, total: 0, lineas: 0 });

/**
 * Graba (o, en vista previa, simula) el asiento. `client` es un pg.Client ya conectado.
 * Devuelve { ok: true, estado, mensaje, codigo, total, lineas } con estado
 *   enviado | se_enviaria (vista previa) | existia (ya estaba en el ERP) | error (datos: no se escribió nada).
 * Si algo falla en el ERP, deshace todo y devuelve { ok: false, code, message }.
 */
export async function grabarAsiento(client, p) {
  const activo = p.modo === "activo";
  const salir = async (r) => { await client.query("ROLLBACK"); return r; };
  try {
    await client.query(activo ? "BEGIN" : "BEGIN READ ONLY");
    if (activo) await client.query(AS_LOCK_SQL);

    const ya = (await client.query(AS_YA_SQL, [p.empresa, p.sucursal, p.referencia])).rows[0];
    if (ya) {
      const info = infoAsiento((await client.query(AS_INFO_SQL, [p.empresa, p.sucursal, [limpio(ya.codigo)]])).rows[0]);
      return await salir({ ok: true, estado: "existia", mensaje: `Ya estaba en el ERP: asiento ${limpio(ya.codigo)}`,
        codigo: limpio(ya.codigo), total: r2(num(ya.total) || 0), lineas: info?.lineas ?? 0, info });
    }

    const usu = (await client.query(AS_USUARIO_SQL, [p.cedula])).rows[0];
    if (!usu || usu.codigo_usuario == null) return await salir(falla(`La cédula ${p.cedula} no tiene usuario en el ERP (comercial.usuario)`));
    const anio = Number(p.fecha.slice(0, 4));
    const mes = Number(p.fecha.slice(5, 7));
    const eje = (await client.query(AS_EJERCICIO_SQL, [p.empresa, anio])).rows[0];
    if (!eje) return await salir(falla(`El ERP no tiene ejercicio para ${anio}`));
    if (limpio(eje.estado) !== "A") return await salir(falla(`El ejercicio ${anio} está cerrado en el ERP: no se puede grabar el diario`));
    const ejercicio = Number(eje.ejercicio);
    const prdo = (await client.query(AS_PERIODO_SQL, [p.empresa, ejercicio, mes])).rows[0];
    if (!prdo) return await salir(falla(`El ERP no tiene el periodo ${String(mes).padStart(2, "0")}/${anio}`));
    if (limpio(prdo.estado) === "C") return await salir(falla(`El periodo ${String(mes).padStart(2, "0")}/${anio} está cerrado en el ERP: no se puede grabar el diario`));

    const tidu = (await client.query(AS_TIDU_SQL, [p.empresa, p.tidu])).rows[0];
    if (!tidu) return await salir(falla(`El tipo de diario ${p.tidu} no existe en el ERP (saetidu)`));

    // Moneda local de la empresa en saemone (p. ej. 1 en empresa 1, 27 en empresa 14). Si no hay permiso aún, cae en 1.
    let moneda = 1;
    await client.query("SAVEPOINT moneda");
    try {
      const mone = (await client.query(AS_MONEDA_SQL, [p.empresa])).rows[0];
      await client.query("RELEASE SAVEPOINT moneda");
      if (mone?.moneda != null && Number.isFinite(Number(mone.moneda))) moneda = Number(mone.moneda);
    } catch (e) {
      if (!["42501", "42P01", "42703"].includes(e?.code)) throw e;
      await client.query("ROLLBACK TO SAVEPOINT moneda");
    }

    // Centros de costo y cuentas: todos deben existir en el ERP.
    const errores = [];
    const centros = [...new Set(p.lineas.map((l) => l.centro).filter(Boolean))];
    if (centros.length) {
      const hay = new Set((await client.query(AS_CENTROS_SQL, [p.empresa, centros])).rows.map((r) => limpio(r.codigo)));
      const faltan = centros.filter((c) => !hay.has(c));
      if (faltan.length) errores.push(`Centros de costo que aún no están en el ERP: ${faltan.slice(0, 10).join(", ")}${faltan.length > 10 ? ` y ${faltan.length - 10} más` : ""}`);
    }
    const cuentas = [...new Set(p.lineas.map((l) => l.cuenta))];
    const nombres = new Map();
    let avisoCuentas = "";
    await client.query("SAVEPOINT cuentas");
    try {
      for (const r of (await client.query(AS_CUENTAS_SQL, [p.empresa, cuentas])).rows) nombres.set(limpio(r.codigo), limpio(r.nombre));
      await client.query("RELEASE SAVEPOINT cuentas");
      const faltan = cuentas.filter((c) => !nombres.has(c));
      if (faltan.length) errores.push(`Cuentas que no existen en el plan de cuentas del ERP: ${faltan.join(", ")}`);
    } catch (e) {
      if (!["42P01", "42703"].includes(e?.code)) throw e;
      await client.query("ROLLBACK TO SAVEPOINT cuentas");
      avisoCuentas = " (no se pudo revisar el plan de cuentas: la tabla saecuen tiene otro nombre)";
    }
    if (errores.length) return await salir(falla(errores.join(". ")));

    const total = r2(p.lineas.reduce((a, l) => a + l.debe, 0));
    const ultimo = (await client.query(AS_MAX_SQL, [p.empresa, p.sucursal, ejercicio, `${p.tidu}${String(mes).padStart(2, "0")}%`])).rows[0]?.codigo;
    // Secuencial del ERP (saesecu), como mayorizacion_class::secu_asto(). Nunca por debajo del mayor código grabado.
    const modulo = Number(tidu.modulo);
    const secuVals = [p.empresa, p.sucursal, p.tidu, modulo, ejercicio, mes];
    let secu = null;
    let avisoSecu = "";
    await client.query("SAVEPOINT secu");
    try {
      secu = (await client.query(AS_SECU_SQL + (activo ? " FOR UPDATE" : ""), secuVals)).rows[0] ?? null;
      await client.query("RELEASE SAVEPOINT secu");
    } catch (e) {
      if (!["42P01", "42703"].includes(e?.code)) throw e;
      await client.query("ROLLBACK TO SAVEPOINT secu");
      if (activo) return await salir(falla(`No se pudo leer el secuencial de asientos del ERP (saesecu: ${String(e?.message ?? e).slice(0, 120)}). No se grabó nada`));
      avisoSecu = " (no se pudo leer saesecu: revisa sus columnas antes de activar)";
    }
    const desdeSecu = secu ? numeroAsiento(secu.asiento) : 0;
    const desdeMax = Number(siguienteCodigo(p.tidu, mes, ultimo)?.slice(5) ?? 1) - 1;
    const numero = Math.max(desdeSecu, desdeMax) + 1;
    let codigo = numero > 99999999 ? null : `${p.tidu}${String(mes).padStart(2, "0")}${String(numero).padStart(8, "0")}`;
    if (!codigo) return await salir(falla(`Se acabaron los números del tipo ${p.tidu} en el mes`));
    const diario = siguienteTexto(secu?.diario, 8);
    if (!activo) {
      return await salir({ ok: true, estado: "se_enviaria", mensaje: `Se grabaría el asiento ${codigo} (${limpio(tidu.nombre)}) por ${total.toFixed(2)}${avisoCuentas}${avisoSecu}`,
        codigo, total, lineas: p.lineas.length,
        info: { codigo, tipo: p.tidu, tipo_nombre: limpio(tidu.nombre) || null, fecha: p.fecha, estado: p.estado, estado_nombre: ESTADO_ASIENTO[p.estado] ?? p.estado,
          total, detalle: `${p.referencia} | ${p.detalle}`.slice(0, 1500), usuario: limpio(usu.usuario).toUpperCase().slice(0, 10) || null, grabado: null,
          lineas: p.lineas.length, mayorizados: p.comprobantes.length } });
    }

    const usuario = limpio(usu.usuario).toUpperCase().slice(0, 10) || String(usu.codigo_usuario);
    const web = usu.usuario_web == null ? null : Number(usu.usuario_web);
    const det = `${p.referencia} | ${p.detalle}`.slice(0, 1500);
    // Si el ERP grabó otro asiento del mismo tipo en ese instante (código repetido), se toma el siguiente.
    for (let intento = 1; ; intento++) {
      await client.query("SAVEPOINT cabecera");
      try {
        await client.query(AS_CABECERA_SQL, [
          codigo, p.empresa, p.sucursal, ejercicio, mes, Number(usu.codigo_usuario), Number(tidu.modulo),
          p.detalle || p.referencia, total, p.fecha, det, p.estado,
          limpio(tidu.tipo).slice(0, 2) || "DI", p.cedula, p.tidu, usuario, web, p.transaccion, moneda,
        ]);
        await client.query("RELEASE SAVEPOINT cabecera");
        break;
      } catch (e) {
        if (e?.code !== "23505" || intento >= 3) throw e;
        await client.query("ROLLBACK TO SAVEPOINT cabecera");
        codigo = siguienteCodigo(p.tidu, mes, codigo);
      }
    }
    await client.query(AS_LINEAS_SQL, [
      codigo, p.empresa, p.sucursal, mes, ejercicio, web,
      p.lineas.map((l) => l.cuenta), p.lineas.map((l) => l.centro), p.lineas.map((l) => l.debe), p.lineas.map((l) => l.haber),
      p.lineas.map((l) => l.detalle ?? p.detalle), p.lineas.map((l) => nombres.get(l.cuenta) || l.nombre),
      p.transaccion, p.documento,
    ]);
    // Secuencial guardado en saesecu (con el mismo largo que tenía).
    const numTxt = String(Number(codigo.slice(5)));
    // En el ERP de Freddy saesecu guarda el código completo (tipo + mes + 8 dígitos) en secu_asi_comp y secu_dia_comp,
    // y los dos van iguales (consulta del 2026-12-15): se guardan los dos con el código del asiento.
    const completo = !secu || /^\d{13}$/.test(limpio(secu.asiento));
    const asiTxt = completo ? codigo : numTxt.padStart(Math.max(8, limpio(secu?.asiento).length), "0");
    const diaTxt = completo ? codigo : diario;
    if (secu) await client.query(AS_SECU_UPDATE_SQL, [...secuVals, asiTxt, diaTxt]);
    else await client.query(AS_SECU_INSERT_SQL, [...secuVals, asiTxt, diaTxt]);
    // Movimientos de inventario contabilizados por este asiento: mayorizados, como los deja el ERP.
    let marcados = 0;
    for (const c of p.comprobantes) {
      const r = await client.query(AS_MAYORIZAR_MINV_SQL, [p.empresa, p.sucursal, c.transaccion, c.num_comp, codigo]);
      marcados += r.rowCount ?? 0;
    }
    await client.query("COMMIT");
    const mayo = p.comprobantes.length ? `; ${marcados} de ${p.comprobantes.length} movimientos de inventario quedaron mayorizados` : "";
    return { ok: true, estado: "enviado", mensaje: `Grabado en el ERP: asiento ${codigo} por ${total.toFixed(2)}${mayo}${avisoCuentas}`, codigo, total, lineas: p.lineas.length,
      info: { codigo, tipo: p.tidu, tipo_nombre: limpio(tidu.nombre) || null, fecha: p.fecha, estado: p.estado, estado_nombre: ESTADO_ASIENTO[p.estado] ?? p.estado,
        total, detalle: det, usuario, grabado: new Date().toISOString(), lineas: p.lineas.length, mayorizados: marcados } };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  }
}

// ── Anulación de asientos (1.13) ─────────────────────────────────────────────────────────────────────────────────
// Pedido de Freddy (2026-12-15): anular desde la app los asientos que la app grabó. Como en la anulación de egresos:
//  - Solo asientos de la app (asto_det_asto empieza con «ACUIMACHALA »), con el ejercicio abierto y el periodo sin cerrar.
//  - Copia tal cual la cabecera y las líneas a saeasto_an y saedasi_an (columnas comunes) y deja el asiento en 'AN'.
//  - Los movimientos de inventario que ese asiento mayorizó (saeminv.minv_comp_cont = código, estado 'M') vuelven a '1'
//    sin asiento, para poder contabilizarlos de nuevo o anularlos.
//  Como la ruta B de anulación del ERP (inventario_anulacion_ad, eliminar_movimiento, PHP pasado por Freddy): respaldo en
//  saedasi_an y saeasto_an, detalle contable en cero, saeasto 'AN' con asto_vat_asto 0, asto_usu_modi = usuario_id del
//  ERP y asto_fec_modi = fecha y hora. Sin asiento de reversa.
//  Diferencia a propósito: el ERP anula a la vez el comprobante de inventario; aquí solo el asiento, y el inventario
//  vuelve a pendiente de contabilizar ('1', minv_comp_cont/minv_tran_minv NULL). Anular el movimiento es otro paso
//  (/v1/anular-movimiento, ruta A), así anular una siembra = anular su asiento + anular su egreso = ruta B.

export const AS_ANULAR_LEER_SQL = `
SELECT asto_cod_asto AS codigo, asto_cod_ejer AS ejercicio, asto_num_prdo AS periodo, asto_est_asto AS estado,
       asto_det_asto AS detalle, asto_vat_asto AS total, asto_fec_asto AS fecha
FROM public.saeasto
WHERE asto_cod_empr = $1 AND asto_cod_sucu = $2 AND asto_cod_asto = $3
FOR UPDATE`;
export const AS_EJERCICIO_POR_CODIGO_SQL = `
SELECT ejer_est_ejer AS estado FROM public.saeejer WHERE ejer_cod_empr = $1 AND ejer_cod_ejer = $2`;
export const AS_COLUMNAS_COMUNES_SQL = `
SELECT a.column_name AS columna
FROM information_schema.columns a
JOIN information_schema.columns b ON b.table_schema = 'public' AND b.table_name = $2 AND b.column_name = a.column_name
WHERE a.table_schema = 'public' AND a.table_name = $1
ORDER BY a.ordinal_position`;
const identAs = (c) => '"' + String(c).replace(/"/g, '""') + '"';
/** INSERT de la copia de auditoría con las columnas que están en las dos tablas. */
export function copiaAsientoSql(tabla, columnas) {
  const cols = columnas.map(identAs).join(", ");
  return `INSERT INTO public.${tabla}_an (${cols})\nSELECT ${cols} FROM public.${tabla}\n` +
    "WHERE asto_cod_empr = $1 AND asto_cod_sucu = $2 AND asto_cod_ejer = $3 AND asto_cod_asto = $4";
}
export const AS_ANULAR_LINEAS_SQL = `
UPDATE public.saedasi SET dasi_dml_dasi = 0, dasi_cml_dasi = 0, dasi_dme_dasi = 0, dasi_cme_dasi = 0
WHERE asto_cod_empr = $1 AND asto_cod_sucu = $2 AND asto_cod_ejer = $3 AND asto_cod_asto = $4`;
export const AS_ANULAR_SQL = `
UPDATE public.saeasto SET asto_est_asto = 'AN', asto_vat_asto = 0, asto_usu_modi = $5, asto_fec_modi = LOCALTIMESTAMP(0)
WHERE asto_cod_empr = $1 AND asto_cod_sucu = $2 AND asto_cod_ejer = $3 AND asto_cod_asto = $4`;
export const AS_DESMAYORIZAR_MINV_SQL = `
UPDATE public.saeminv SET minv_est_minv = '1', minv_comp_cont = NULL, minv_tran_minv = NULL
WHERE minv_cod_empr = $1 AND minv_cod_sucu = $2 AND minv_comp_cont = $3 AND minv_est_minv = 'M'`;
export const AS_CONTAR_MINV_SQL = `
SELECT count(*) AS n FROM public.saeminv
WHERE minv_cod_empr = $1 AND minv_cod_sucu = $2 AND minv_comp_cont = $3 AND minv_est_minv = 'M'`;

/** Pedido de anulación: { empresa, sucursal, modo, codigo, cedula (quien anula) }. */
export function anularParams(b) {
  const empresa = Number(b?.empresa);
  const sucursal = Number(b?.sucursal);
  if (!Number.isInteger(empresa) || empresa < 1) return "Falta la empresa del ERP (Bodega › Ajustes)";
  if (!Number.isInteger(sucursal) || sucursal < 0) return "Falta la sucursal del ERP (Bodega › Ajustes)";
  const modo = b?.modo === "activo" ? "activo" : "vista_previa";
  const codigo = limpio(b?.codigo);
  if (!/^\d{13}$/.test(codigo)) return "Código de asiento no válido";
  const cedula = limpio(b?.cedula);
  if (!/^\d{10,13}$/.test(cedula)) return "Falta tu cédula (Equipo) para anular en el ERP con tu usuario";
  return { empresa, sucursal, modo, codigo, cedula };
}

/**
 * Anula (o, en vista previa, revisa) un asiento que grabó la app. Devuelve { ok: true, estado, mensaje, codigo, liberados }
 * con estado anulado | se_anularia | ya_anulado | error. Si algo falla en el ERP, deshace todo y devuelve { ok: false, … }.
 */
export async function anularAsiento(client, p) {
  const activo = p.modo === "activo";
  const fin = async (estado, mensaje, extra = {}) => {
    await client.query(activo && estado === "anulado" ? "COMMIT" : "ROLLBACK");
    return { ok: true, estado, mensaje, codigo: p.codigo, liberados: 0, ...extra };
  };
  try {
    await client.query(activo ? "BEGIN" : "BEGIN READ ONLY");
    if (activo) await client.query(AS_LOCK_SQL);
    const a = (await client.query(AS_ANULAR_LEER_SQL.replace("FOR UPDATE", activo ? "FOR UPDATE" : ""), [p.empresa, p.sucursal, p.codigo])).rows[0];
    if (!a) return await fin("error", `El asiento ${p.codigo} no está en el ERP`);
    if (limpio(a.estado) === "AN") return await fin("ya_anulado", `El asiento ${p.codigo} ya estaba anulado en el ERP`);
    if (!limpio(a.detalle).startsWith("ACUIMACHALA ")) return await fin("error", `El asiento ${p.codigo} no lo grabó la app: anúlalo en el ERP`);
    const eje = (await client.query(AS_EJERCICIO_POR_CODIGO_SQL, [p.empresa, a.ejercicio])).rows[0];
    if (!eje || limpio(eje.estado) !== "A") return await fin("error", "El ejercicio del asiento está cerrado en el ERP: no se puede anular");
    const prdo = (await client.query(AS_PERIODO_SQL, [p.empresa, a.ejercicio, a.periodo])).rows[0];
    if (prdo && limpio(prdo.estado) === "C") return await fin("error", `El periodo ${String(a.periodo).padStart(2, "0")} está cerrado en el ERP: no se puede anular`);
    const columnas = async (t) => (await client.query(AS_COLUMNAS_COMUNES_SQL, [t, `${t}_an`])).rows.map((r) => r.columna);
    const [cab, lin] = [await columnas("saeasto"), await columnas("saedasi")];
    if (!cab.length || !lin.length) return await fin("error", "Faltan en el ERP las tablas de auditoría saeasto_an o saedasi_an (o el usuario no puede verlas)");
    const usu = (await client.query(AS_USUARIO_SQL, [p.cedula])).rows[0];
    if (!usu || usu.usuario_web == null) return await fin("error", `La cédula ${p.cedula} no tiene usuario en el ERP (comercial.usuario)`);
    const minv = Number((await client.query(AS_CONTAR_MINV_SQL, [p.empresa, p.sucursal, p.codigo])).rows[0]?.n) || 0;
    if (!activo) return await fin("se_anularia", `Se anularía el asiento ${p.codigo}${minv ? ` y ${minv} movimientos de inventario volverían a pendiente de contabilizar` : ""}`, { liberados: minv });

    const k = [p.empresa, p.sucursal, a.ejercicio, p.codigo];
    // Sin columna de id en las líneas copiadas (dasi_cod_dasi es serial en saedasi_an también): se copian igual.
    await client.query(copiaAsientoSql("saeasto", cab), k);
    await client.query(copiaAsientoSql("saedasi", lin), k);
    await client.query(AS_ANULAR_LINEAS_SQL, k);
    await client.query(AS_ANULAR_SQL, [...k, Number(usu.usuario_web)]);
    const r = await client.query(AS_DESMAYORIZAR_MINV_SQL, [p.empresa, p.sucursal, p.codigo]);
    const liberados = r.rowCount ?? 0;
    return await fin("anulado", `Asiento ${p.codigo} anulado en el ERP${liberados ? `; ${liberados} movimientos de inventario volvieron a pendiente de contabilizar` : ""}`, { liberados });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  }
}
