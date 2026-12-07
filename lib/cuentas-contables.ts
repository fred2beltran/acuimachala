// Cuentas contables por producto: de qué cuenta sale (haber) y a qué cuenta va (debe) el costo de
// cada producto del ERP cuando se mueve en la app. Sirve para armar el diario contable de cada
// movimiento (descargo de bodega, siembra, cosecha…). El formato del Excel es el de contabilidad:
// codigo producto | cta_debito | nombre_deb | cta_credito | nombre_cre [| movimiento] [| nombre producto] [| prorratea]

/** Movimientos de la app que generan diario. "todos" es la cuenta por defecto del producto. */
export const MOVEMENTS = {
  todos: "Todos los movimientos",
  descargo: "Descargo de bodega",
  siembra: "Siembra",
  cosecha: "Cosecha",
} as const;
export type Movement = keyof typeof MOVEMENTS;
export const isMovement = (v: unknown): v is Movement => typeof v === "string" && v in MOVEMENTS;

export type ProductAccount = {
  product_code: string;
  product_name: string | null;
  movement: Movement;
  debit_account: string;
  debit_name: string | null;
  credit_account: string;
  credit_name: string | null;
  /** El costo del producto se prorratea. null: el Excel no lo dice (se conserva lo que había). */
  prorratea: boolean | null;
};

export type ParseResult = { rows: ProductAccount[]; errors: string[] };

/** Quita espacios, incluidos los no separables ( ) que trae el Excel del ERP. */
export const clean = (v: unknown): string => {
  if (v == null) return "";
  const s = typeof v === "number" ? String(v) : String(v);
  return s.replace(/[   ﻿]/g, " ").replace(/\s+/g, " ").trim();
};

/** Código de cuenta: números separados por punto (1.1.03.01.001). */
export const ACCOUNT_RE = /^\d+(\.\d+)*$/;
export const isAccount = (v: string) => ACCOUNT_RE.test(v);

const norm = (v: unknown) =>
  clean(v).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Nombre de columna del Excel → campo. Acepta los encabezados del formato base y variantes comunes. */
const HEADERS: Record<string, keyof ProductAccount> = {
  codigo_producto: "product_code", codigo: "product_code", producto: "product_code", cod_producto: "product_code",
  nombre_producto: "product_name", descripcion: "product_name", nombre: "product_name",
  cta_debito: "debit_account", cuenta_debito: "debit_account", debe: "debit_account", cta_debe: "debit_account",
  nombre_deb: "debit_name", nombre_debito: "debit_name", nombre_debe: "debit_name",
  cta_credito: "credit_account", cuenta_credito: "credit_account", haber: "credit_account", cta_haber: "credit_account",
  nombre_cre: "credit_name", nombre_credito: "credit_name", nombre_haber: "credit_name",
  movimiento: "movement", tipo_movimiento: "movement", evento: "movement",
  prorratea: "prorratea", prorrateo: "prorratea", prorratear: "prorratea",
};
/** Orden del formato base cuando el archivo no trae encabezados. */
const DEFAULT_ORDER: (keyof ProductAccount)[] = ["product_code", "debit_account", "debit_name", "credit_account", "credit_name", "movement", "product_name"];

/** Casilla Prorratea del Excel: "si", "x", "1", "verdadero" → true; "no", "0", "falso" → false; vacío → null. undefined si no se reconoce. */
export function parseProrratea(v: unknown): boolean | null | undefined {
  if (typeof v === "boolean") return v;
  const s = norm(v);
  if (!s) return null;
  if (["si", "s", "x", "1", "true", "verdadero", "yes"].includes(s)) return true;
  if (["no", "n", "0", "false", "falso"].includes(s)) return false;
  return undefined;
}

/** "Descargo de bodega", "descargo", "" → "descargo"; null si no se reconoce. */
export function parseMovement(v: unknown): Movement | null {
  const s = norm(v);
  if (!s || s === "todos" || s === "todos_los_movimientos" || s === "general") return "todos";
  if (isMovement(s)) return s;
  const hit = (Object.keys(MOVEMENTS) as Movement[]).find((k) => norm(MOVEMENTS[k]) === s);
  if (hit) return hit;
  if (s.startsWith("descargo") || s === "bodega" || s === "alimento") return "descargo";
  return null;
}

/**
 * Lee las filas del Excel (primera hoja, ya convertidas a valores). Devuelve las filas válidas y los
 * errores por fila (número de fila del Excel). Una fila repetida (mismo producto y movimiento) gana la última.
 */
export function parseAccountRows(raw: unknown[][]): ParseResult {
  const errors: string[] = [];
  const first = raw.findIndex((r) => r.some((c) => clean(c) !== ""));
  if (first < 0) return { rows: [], errors: ["El archivo está vacío."] };
  const head = raw[first].map(norm);
  const hasHeader = head.some((h) => HEADERS[h] === "product_code") && head.some((h) => HEADERS[h] === "debit_account");
  const cols = new Map<keyof ProductAccount, number>();
  if (hasHeader) head.forEach((h, i) => { const k = HEADERS[h]; if (k && !cols.has(k)) cols.set(k, i); });
  else DEFAULT_ORDER.forEach((k, i) => cols.set(k, i));
  for (const need of ["product_code", "debit_account", "credit_account"] as const) {
    if (!cols.has(need)) return { rows: [], errors: [`Falta la columna ${need === "product_code" ? "codigo producto" : need === "debit_account" ? "cta_debito" : "cta_credito"}.`] };
  }
  const get = (r: unknown[], k: keyof ProductAccount) => (cols.has(k) ? clean(r[cols.get(k)!]) : "");

  const byKey = new Map<string, ProductAccount>();
  for (let i = hasHeader ? first + 1 : first; i < raw.length; i++) {
    const r = raw[i] ?? [];
    if (r.every((c) => clean(c) === "")) continue;
    const line = i + 1;
    const code = get(r, "product_code");
    const debit = get(r, "debit_account");
    const credit = get(r, "credit_account");
    const movement = parseMovement(get(r, "movement"));
    const prorratea = cols.has("prorratea") ? parseProrratea(r[cols.get("prorratea")!]) : null;
    const bad: string[] = [];
    if (!code) bad.push("falta el código del producto");
    if (!debit) bad.push("falta la cuenta débito");
    else if (!isAccount(debit)) bad.push(`la cuenta débito «${debit}» no es un código de cuenta`);
    if (!credit) bad.push("falta la cuenta crédito");
    else if (!isAccount(credit)) bad.push(`la cuenta crédito «${credit}» no es un código de cuenta`);
    if (!movement) bad.push(`el movimiento «${get(r, "movement")}» no existe (usa ${Object.keys(MOVEMENTS).join(", ")})`);
    if (prorratea === undefined) bad.push(`prorratea «${get(r, "prorratea")}» debe ser si, no o vacío`);
    if (bad.length) { errors.push(`Fila ${line}: ${bad.join("; ")}.`); continue; }
    const row: ProductAccount = {
      product_code: code, product_name: get(r, "product_name") || null, movement: movement!,
      debit_account: debit, debit_name: get(r, "debit_name") || null,
      credit_account: credit, credit_name: get(r, "credit_name") || null,
      prorratea: prorratea ?? null,
    };
    byKey.set(`${code}|${row.movement}`, row);
  }
  return { rows: [...byKey.values()], errors };
}

/**
 * Cuentas para el diario de un movimiento: la del movimiento si existe, si no la general ("todos").
 * null si el producto no tiene cuentas configuradas.
 */
export function accountsFor<T extends Pick<ProductAccount, "product_code" | "movement">>(list: T[], code: string, movement: Movement): T | null {
  const c = clean(code);
  return list.find((a) => a.product_code === c && a.movement === movement)
    ?? list.find((a) => a.product_code === c && a.movement === "todos")
    ?? null;
}
