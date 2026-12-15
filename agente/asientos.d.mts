// Tipos de agente/asientos.mjs para la app (TypeScript).
export type LineaAsiento = { cuenta: string; nombre?: string | null; centro: string | null; debe: number; haber: number; detalle?: string | null };
export type PedidoAsiento = {
  empresa: number; sucursal: number; modo: "vista_previa" | "activo"; tidu: string; estado: string;
  referencia: string; fecha: string; cedula: string; detalle: string; lineas: LineaAsiento[];
};
export type EstadoAsiento = "enviado" | "se_enviaria" | "existia" | "error";
export type ResultadoAsiento = { ok: true; estado: EstadoAsiento; mensaje: string; codigo: string | null; total: number; lineas: number };
export type RespuestaAsiento = ResultadoAsiento | { ok: false; code: string; message: string };
type Consulta = { query(sql: string, values?: unknown[]): Promise<{ rows: any[] }> };

export const AS_LOCK_SQL: string;
export const AS_YA_SQL: string;
export const AS_USUARIO_SQL: string;
export const AS_EJERCICIO_SQL: string;
export const AS_PERIODO_SQL: string;
export const AS_TIDU_SQL: string;
export const AS_MAX_SQL: string;
export const AS_CENTROS_SQL: string;
export const AS_CUENTAS_SQL: string;
export const AS_CABECERA_SQL: string;
export const AS_LINEAS_SQL: string;
export function r2(n: number): number;
export function siguienteCodigo(tidu: string, mes: number, ultimo: unknown): string | null;
export function asientoParams(b: unknown): string | PedidoAsiento;
export function grabarAsiento(client: Consulta, p: PedidoAsiento): Promise<RespuestaAsiento>;
