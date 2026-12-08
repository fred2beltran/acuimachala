// Crear en el ERP (tabla public.saeccosn) los centros de costo de la estructura de la app.
//
// Lo usan el agente (POST /v1/centros-costo) y la app cuando conecta directo al ERP, para que las
// dos vías hagan exactamente lo mismo. Las consultas son FIJAS: la app solo manda los datos de cada fila.
//
// Reglas (filas reales del ERP de Freddy, dic 2026):
//  - Agrupadores (niveles 1 a 4) con punto final y movimiento 0: '1.12.', '1.12.001.', '1.12.001.2601.'.
//  - Nivel 5 (etapa, donde se carga el costo) sin punto y movimiento 1: '1.12.001.2601.30'.
//  - Padre = código del nivel de arriba ('1.12.001.2601.'); orden = siguiente correlativo de la empresa.
//  - Estado 'N', proyecto e impresión 'N', porcentaje y distribución 0, ciudad 0; fecha de creación = hoy.
//  - Solo INSERT de lo que falta. Nunca UPDATE ni DELETE: si el código ya existe, no se toca.
//  - "vista_previa" corre en una transacción READ ONLY y no escribe nada.

export const CC_EXISTENTES_SQL = `
SELECT ccosn_cod_ccosn AS codigo, ccosn_nom_ccosn AS nombre, ccosn_cod_padr AS padre
FROM public.saeccosn
WHERE ccosn_cod_empr = $1 AND ccosn_cod_ccosn = ANY($2::varchar[])`;

export const CC_ORDEN_SQL = `
SELECT COALESCE(MAX(ccosn_ord_ccosn), 0) AS orden FROM public.saeccosn WHERE ccosn_cod_empr = $1`;

export const CC_INSERT_SQL = `
INSERT INTO public.saeccosn (
  ccosn_cod_ccosn, ccosn_cod_empr, ccosn_nom_ccosn, ccosn_porc_ccosn, ccosn_cod_sucu, ccosn_ini_ccosn,
  ccosn_cod_padr, ccosn_ord_ccosn, ccosn_niv_ccosn, ccosn_mov_ccosn, ccosn_val_distri, ccosn_proy_sn,
  ccosn_impr_sn, ccosn_cod_ciud, ccosn_est_ccosn, ccosn_cod_usuc, ccons_fec_crea
) VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8, $9, 0, 'N', 'N', 0, 'N', $10, CURRENT_DATE)`;

/** Bloqueo para que dos envíos de la app no tomen el mismo número de orden. */
export const CC_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('acuimachala.saeccosn'))`;

const CODIGO = /^1\.(\d+\.)*(\d+)?$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const mismoNombre = (a, b) => limpio(a).toUpperCase() === limpio(b).toUpperCase();

/**
 * Revisa el pedido. Devuelve el texto del error o los datos listos:
 * { empresa, sucursal, modo, filas: [{ codigo, padre, nombre, nivel, movimiento, inicio, usuario }] }.
 */
export function centrosParams(b) {
  const empresa = Number(b?.empresa);
  const sucursal = Number(b?.sucursal);
  if (!Number.isInteger(empresa) || empresa < 1) return "Falta la empresa del ERP (Bodega › Ajustes)";
  if (!Number.isInteger(sucursal) || sucursal < 0) return "Falta la sucursal del ERP (Bodega › Ajustes)";
  const modo = b?.modo === "activo" ? "activo" : b?.modo === "vista_previa" ? "vista_previa" : null;
  if (!modo) return "El modo es vista_previa o activo";
  if (!Array.isArray(b?.filas) || b.filas.length === 0) return "No hay centros de costo para enviar";
  if (b.filas.length > 500) return "Máximo 500 centros de costo por envío";
  const filas = [];
  for (const f of b.filas) {
    const codigo = limpio(f?.codigo);
    const padre = limpio(f?.padre);
    const nombre = limpio(f?.nombre);
    const nivel = Number(f?.nivel);
    const movimiento = Number(f?.movimiento);
    const inicio = f?.inicio == null || f.inicio === "" ? null : String(f.inicio);
    const usuario = limpio(f?.usuario) || "0";
    if (!CODIGO.test(codigo) || codigo.length > 35) return `Código no válido: ${codigo || "(vacío)"}`;
    if (!CODIGO.test(padre) || padre.length > 35 || !padre.endsWith(".") || !codigo.startsWith(padre) || codigo === padre)
      return `Padre no válido para ${codigo}: ${padre || "(vacío)"}`;
    if (!nombre || nombre.length > 80) return `Nombre no válido para ${codigo} (máximo 80 caracteres)`;
    if (!Number.isInteger(nivel) || nivel < 2 || nivel > 5) return `Nivel no válido para ${codigo}`;
    if (movimiento !== (nivel === 5 ? 1 : 0)) return `Solo el nivel 5 recibe movimientos (${codigo})`;
    if ((nivel === 5) === codigo.endsWith(".")) return `El nivel 5 va sin punto final y los agrupadores con punto (${codigo})`;
    if (inicio !== null && !FECHA.test(inicio)) return `Fecha de inicio no válida para ${codigo}`;
    if (usuario.length > 10) return `Usuario del ERP demasiado largo para ${codigo}`;
    filas.push({ codigo, padre, nombre, nivel, movimiento, inicio, usuario });
  }
  if (new Set(filas.map((f) => f.codigo)).size !== filas.length) return "Hay códigos repetidos en el envío";
  filas.sort((a, b) => a.nivel - b.nivel || a.codigo.localeCompare(b.codigo));
  return { empresa, sucursal, modo, filas };
}

/**
 * Crea (o, en vista previa, simula) los centros de costo. `client` es un pg.Client ya conectado.
 * Devuelve { ok: true, resultados: [{ codigo, estado, mensaje, orden }] } con estado
 *   enviado | se_crearia (vista previa) | existia | conflicto (existe con otro nombre o padre) | error.
 * Si algo falla en el ERP, deshace todo y devuelve { ok: false, code, message }.
 */
export async function centrosCosto(client, p) {
  const activo = p.modo === "activo";
  try {
    await client.query(activo ? "BEGIN" : "BEGIN READ ONLY");
    if (activo) await client.query(CC_LOCK_SQL);
    const codigos = [...new Set(p.filas.flatMap((f) => [f.codigo, f.padre]))];
    const ex = await client.query(CC_EXISTENTES_SQL, [p.empresa, codigos]);
    const existentes = new Map(ex.rows.map((r) => [limpio(r.codigo), r]));
    let orden = Number((await client.query(CC_ORDEN_SQL, [p.empresa])).rows[0]?.orden ?? 0);
    const creados = new Set();
    const resultados = [];
    for (const f of p.filas) {
      const ya = existentes.get(f.codigo);
      if (ya) {
        const difiere = [];
        if (!mismoNombre(ya.nombre, f.nombre)) difiere.push(`nombre «${limpio(ya.nombre)}»`);
        if (limpio(ya.padre) !== f.padre) difiere.push(`padre ${limpio(ya.padre) || "(vacío)"}`);
        resultados.push(difiere.length
          ? { codigo: f.codigo, estado: "conflicto", mensaje: `Ya existe en el ERP con ${difiere.join(" y ")}; no se modificó`, orden: null }
          : { codigo: f.codigo, estado: "existia", mensaje: "Ya estaba en el ERP", orden: null });
        continue;
      }
      if (!existentes.has(f.padre) && !creados.has(f.padre)) {
        resultados.push({ codigo: f.codigo, estado: "error", mensaje: `Falta en el ERP el centro padre ${f.padre}`, orden: null });
        continue;
      }
      orden += 1;
      if (activo) {
        await client.query(CC_INSERT_SQL, [f.codigo, p.empresa, f.nombre, p.sucursal, f.inicio, f.padre, orden, String(f.nivel), f.movimiento, f.usuario]);
      }
      creados.add(f.codigo);
      resultados.push({ codigo: f.codigo, estado: activo ? "enviado" : "se_crearia", mensaje: activo ? "Creado en el ERP" : "Se crearía en el ERP", orden });
    }
    await client.query(activo ? "COMMIT" : "ROLLBACK");
    return { ok: true, resultados };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  }
}
