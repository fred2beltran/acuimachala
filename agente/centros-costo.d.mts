// Tipos de agente/centros-costo.mjs para la app (TypeScript).
export type FilaCentro = { codigo: string; padre: string; nombre: string; nivel: number; movimiento: number; inicio: string | null; usuario: string };
export type PedidoCentros = { empresa: number; sucursal: number; modo: "vista_previa" | "activo"; filas: FilaCentro[] };
export type EstadoCentro = "enviado" | "se_crearia" | "existia" | "conflicto" | "error";
export type ResultadoCentro = { codigo: string; estado: EstadoCentro; mensaje: string; orden: number | null };
export type RespuestaCentros = { ok: true; resultados: ResultadoCentro[] } | { ok: false; code: string; message: string };
type Consulta = { query(sql: string, values?: unknown[]): Promise<{ rows: any[] }> };

export const CC_EXISTENTES_SQL: string;
export const CC_ORDEN_SQL: string;
export const CC_INSERT_SQL: string;
export const CC_LOCK_SQL: string;
export function mismoNombre(a: unknown, b: unknown): boolean;
export function centrosParams(b: unknown): string | PedidoCentros;
export function centrosCosto(client: Consulta, p: PedidoCentros): Promise<RespuestaCentros>;
