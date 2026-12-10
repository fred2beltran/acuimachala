// Tipos de agente/movimientos-inventario.mjs para la app (TypeScript).
export type LineaEgreso = { producto: string; cantidad: number; centro: string | null; cuenta: string; detalle?: string | null };
export type PedidoEgreso = {
  empresa: number; sucursal: number; modo: "vista_previa" | "activo"; transaccion: string; referencia: string;
  fecha: string; bodega: number; cedula: string; observacion: string; lineas: LineaEgreso[];
};
export type LineaResultado = LineaEgreso & { unidad: number; costo: number; total: number; saldo_anterior: number; saldo_nuevo: number };
export type EstadoEgreso = "enviado" | "se_enviaria" | "existia" | "error";
export type ResultadoEgreso = { ok: true; estado: EstadoEgreso; mensaje: string; num_comp: number | null; num_sec: string | null; total: number; lineas: LineaResultado[] };
export type RespuestaEgreso = ResultadoEgreso | { ok: false; code: string; message: string };
type Consulta = { query(sql: string, values?: unknown[]): Promise<{ rows: any[] }> };

export const MI_LOCK_SQL: string;
export const MI_YA_SQL: string;
export const MI_USUARIO_SQL: string;
export const MI_EJERCICIO_SQL: string;
export const MI_PERIODO_SQL: string;
export const MI_TCAMBIO_SQL: string;
export const MI_SECUENCIAL_SQL: string;
export const MI_ULTIMO_SEC_SQL: string;
export const MI_SECUENCIAL_UPDATE_SQL: string;
export const MI_STOCK_SQL: string;
export const MI_STOCK_UPDATE_SQL: string;
export const MI_KARDEX_MAX_SQL: string;
export const MI_KARDEX_SQL: string;
export const MI_CENTROS_SQL: string;
export const MI_CABECERA_SQL: string;
export const MI_LINEA_SQL: string;
export function r2(n: number): number;
export function r6(n: number): number;
export function siguienteSecuencial(actual: unknown, largo?: number): string | null;
export function movimientoParams(b: unknown): string | PedidoEgreso;
export function movimientoInventario(client: Consulta, p: PedidoEgreso): Promise<RespuestaEgreso>;

export type PedidoAnular = { empresa: number; modo: "vista_previa" | "activo"; transaccion: string; num_comp: number; referencia: string };
export type EstadoAnular = "anulado" | "se_anularia" | "ya_anulado" | "error";
export type RespuestaAnular = { ok: true; estado: EstadoAnular; mensaje: string } | { ok: false; code: string; message: string };
export const MI_ANULAR_BUSCAR_SQL: string;
export const MI_ANULAR_CABECERA_SQL: string;
export const MI_ANULAR_STOCK_SQL: string;
export const MI_ANULAR_KARDEX_SQL: string;
export const MI_ANULAR_LINEAS_SQL: string;
export function anularParams(b: unknown): string | PedidoAnular;
export function anularEgreso(client: Consulta & { query(sql: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }> }, p: PedidoAnular): Promise<RespuestaAnular>;

export type PedidoCostos = { empresa: number; transaccion: string; egresos: { num_comp: number; referencia: string }[] };
export type LineaCosto = { linea: number; producto: string; cantidad: number; costo: number; total: number; precio: number; costo_promedio: number; estado: string };
export type EgresoCosto = { num_comp: number; referencia: string; encontrado: boolean; estado: string | null; total: number | null; lineas: LineaCosto[] };
export type RespuestaCostos = { ok: true; egresos: EgresoCosto[] } | { ok: false; code: string; message: string };
export const MI_COSTOS_CABECERA_SQL: string;
export const MI_COSTOS_LINEAS_SQL: string;
export function costosParams(b: unknown): string | PedidoCostos;
export function costosEgresos(client: Consulta, p: PedidoCostos): Promise<RespuestaCostos>;
