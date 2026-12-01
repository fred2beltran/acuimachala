// Fechas fáciles de leer: "1 dic 2026" en vez de "2026-12-01".
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
export const TIME_ZONE = "America/Guayaquil";

/** "2026-12-01" → "1 dic 2026". Acepta también fechas ISO con hora (usa solo el día). */
export function fmtDate(d: string | null | undefined, opts: { year?: boolean } = {}): string {
  if (!d) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  if (!m) return d;
  const [, y, mo, day] = m;
  const s = `${Number(day)} ${MONTHS[Number(mo) - 1]}`;
  return opts.year === false ? s : `${s} ${y}`;
}

/** Fecha y hora ISO → "1 dic 2026, 06:30" en hora de Ecuador. */
export function fmtDateTime(iso: string | null | undefined, timeZone: string = TIME_ZONE): string {
  if (!iso) return "—";
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(t)
      .map((p) => [p.type, p.value]),
  );
  return `${fmtDate(`${parts.year}-${parts.month}-${parts.day}`)}, ${parts.hour}:${parts.minute}`;
}
