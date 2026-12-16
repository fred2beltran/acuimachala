// Tipos de agente/asientos.mjs para la app (TypeScript).
export type LineaAsiento = { cuenta: string; nombre?: string | null; centro: string | null; debe: number; haber: number; detalle?: string | null };
export type PedidoAsiento = {
  empresa: number; sucursal: number; modo: "vista_previa" | "activo"; tidu: string; estado: string;
  referencia: string; fecha: string; cedula: string; detalle: string; lineas: LineaAsiento[];
  /** Transacción de inventario (C001, 005…): asto_cod_tdoc y dasi_cod_tran. */
  transaccion?: string | null;
  /** Documento de la app (dasi_num_depo). */
  documento?: string | null;
  /** Movimientos de inventario (saeminv) que contabiliza el asiento: quedan mayorizados. */
  comprobantes?: { transaccion: string; num_comp: number }[];
};
export type EstadoAsiento = "enviado" | "se_enviaria" | "existia" | "error";
export type InfoAsiento = {
  codigo: string; tipo: string; tipo_nombre: string | null; fecha: string | null; estado: string; estado_nombre: string; total: number;
  detalle: string | null; usuario: string | null; grabado: string | null; lineas: number; mayorizados: number;
};
export type ResultadoAsiento = { ok: true; estado: EstadoAsiento; mensaje: string; codigo: string | null; total: number; lineas: number; info?: InfoAsiento | null };
export type PedidoConsulta = { empresa: number; sucursal: number; codigos: string[] };
export type RespuestaConsulta = { ok: true; estado: "consultado"; asientos: (InfoAsiento | { codigo: string; encontrado: false })[] } | { ok: false; code: string; message: string };
export const AS_INFO_SQL: string;
export const ESTADO_ASIENTO: Record<string, string>;
export function infoAsiento(r: unknown): InfoAsiento | null;
export function consultaParams(b: unknown): string | PedidoConsulta;
export function consultarAsientos(client: Consulta, p: PedidoConsulta): Promise<RespuestaConsulta>;
export type RespuestaAsiento = ResultadoAsiento | { ok: false; code: string; message: string };
type Consulta = { query(sql: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }> };

export const AS_LOCK_SQL: string;
export const AS_YA_SQL: string;
export const AS_USUARIO_SQL: string;
export const AS_EJERCICIO_SQL: string;
export const AS_PERIODO_SQL: string;
export const AS_MONEDA_SQL: string;
export const AS_TIDU_SQL: string;
export const AS_MAX_SQL: string;
export const AS_SECU_SQL: string;
export const AS_SECU_UPDATE_SQL: string;
export const AS_SECU_INSERT_SQL: string;
export const AS_MAYORIZAR_MINV_SQL: string;
export function numeroAsiento(v: unknown): number;
export function siguienteTexto(v: unknown, largo?: number): string;
export const AS_CENTROS_SQL: string;
export const AS_CUENTAS_SQL: string;
export const AS_CABECERA_SQL: string;
export const AS_LINEAS_SQL: string;
export function r2(n: number): number;
export function siguienteCodigo(tidu: string, mes: number, ultimo: unknown): string | null;
export function asientoParams(b: unknown): string | PedidoAsiento;
export function grabarAsiento(client: Consulta, p: PedidoAsiento): Promise<RespuestaAsiento>;
export type PedidoAnular = { empresa: number; sucursal: number; modo: "activo" | "vista_previa"; codigo: string; cedula: string };
export type ResultadoAnular = { ok: true; estado: "anulado" | "se_anularia" | "ya_anulado" | "error"; mensaje: string; codigo: string; liberados: number };
export type RespuestaAnular = ResultadoAnular | { ok: false; code: string; message: string };
export function anularParams(b: unknown): string | PedidoAnular;
export function anularAsiento(client: Consulta, p: PedidoAnular): Promise<RespuestaAnular>;
export function copiaAsientoSql(tabla: string, columnas: string[]): string;
export const AS_DESMAYORIZAR_MINV_SQL: string;
