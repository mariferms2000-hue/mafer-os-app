import { TIMEZONE, addDays } from "@/lib/tz";

/**
 * Tareas recurrentes (dic 2026) — reglas puras, sin base de datos ni Google.
 *
 * Una serie vive en la tarea:
 *   recurrence       "FREQ=DAILY;INTERVAL=n"  (null = tarea normal)
 *   recurrence_start YYYY-MM-DD  inicio FIJO de la serie (nunca se mueve al completar)
 *   recurrence_until YYYY-MM-DD  último día incluido (null = sin fin)
 *   due_date         la PRÓXIMA ocurrencia pendiente (lo que usan Hoy y Tareas)
 *
 * Solo se acepta una lista cerrada de reglas para que la app y Google calculen
 * siempre las mismas fechas. Ninguna función de aquí recorre la serie entera:
 * todo se calcula con aritmética sobre el rango pedido.
 */

export const MAX_INTERVAL = 30;
export const RULE_PREFIX = "FREQ=DAILY;INTERVAL=";

/** Opciones que ofrece el formulario (la «Otra» acepta 1–30). */
export const INTERVAL_OPTIONS = [
  { days: 1, label: "Cada día" },
  { days: 2, label: "Cada 2 días" },
  { days: 3, label: "Cada 3 días" },
  { days: 7, label: "Cada 7 días" },
] as const;

export type Rule = { freq: "DAILY"; interval: number };

export type Series = {
  rule: Rule;
  start: string; // YYYY-MM-DD
  until: string | null; // YYYY-MM-DD inclusive
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const isYmd = (v: unknown): v is string => typeof v === "string" && YMD.test(v);

/** Regla → texto guardado (y enviado a Google). */
export function ruleText(interval: number): string {
  return `${RULE_PREFIX}${interval}`;
}

/** Texto guardado → regla, o null si no es una regla admitida. */
export function parseRule(text: string | null | undefined): Rule | null {
  if (!text || !text.startsWith(RULE_PREFIX)) return null;
  const raw = text.slice(RULE_PREFIX.length);
  if (!/^\d{1,2}$/.test(raw)) return null;
  const interval = Number(raw);
  return interval >= 1 && interval <= MAX_INTERVAL ? { freq: "DAILY", interval } : null;
}

/** Normaliza lo que manda el formulario: número de días 1–30, o null. */
export function normalizeInterval(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_INTERVAL ? n : null;
}

export function intervalLabel(interval: number): string {
  return interval === 1 ? "Cada día" : `Cada ${interval} días`;
}

/** Descripción corta de la serie, para el detalle y el calendario. */
export function seriesLabel(rule: Rule, until: string | null): string {
  return until ? `${intervalLabel(rule.interval)} hasta el ${until}` : intervalLabel(rule.interval);
}

/** Días entre dos fechas de calendario (b − a). */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** Primera ocurrencia en o después de `from`, o null si la serie terminó antes. */
export function firstOnOrAfter(s: Series, from: string): string | null {
  let d = s.start;
  if (from > s.start) {
    const k = Math.ceil(daysBetween(s.start, from) / s.rule.interval);
    d = addDays(s.start, k * s.rule.interval);
  }
  return s.until && d > s.until ? null : d;
}

/** Primera ocurrencia en o después de `from` que no esté ya completada. */
export function firstPending(s: Series, from: string, done: Set<string>): string | null {
  let d = firstOnOrAfter(s, from);
  for (let i = 0; d && done.has(d) && i < 400; i++) d = nextOccurrence(s, d);
  return d;
}

/** Primera ocurrencia estrictamente después de `after`. */
export function nextOccurrence(s: Series, after: string): string | null {
  return firstOnOrAfter(s, addDays(after, 1));
}

/** ¿Es `date` una ocurrencia de la serie? */
export function isOccurrence(s: Series, date: string): boolean {
  if (date < s.start || (s.until && date > s.until)) return false;
  return daysBetween(s.start, date) % s.rule.interval === 0;
}

/** Ocurrencias dentro de [from, to] (inclusive). Tope de seguridad de 400. */
export function occurrencesBetween(s: Series, from: string, to: string): string[] {
  const out: string[] = [];
  const last = s.until && s.until < to ? s.until : to;
  let d = firstOnOrAfter(s, from);
  while (d && d <= last && out.length < 400) {
    out.push(d);
    d = addDays(d, s.rule.interval);
  }
  return out;
}

/**
 * Fecha pendiente después de completar la ocurrencia `done`. Los días no
 * completados se SALTAN: nunca devuelve una fecha anterior a hoy.
 */
export function dueAfterCompleting(s: Series, done: string, today: string): string | null {
  const floor = done > addDays(today, -1) ? done : addDays(today, -1);
  return nextOccurrence(s, floor);
}

/**
 * La ocurrencia que debe mostrar la tarea si quedó atrás (días saltados): la de
 * hoy o la siguiente. `undefined` = no hay que cambiar nada; `null` = la serie
 * ya terminó.
 */
export function rolledDue(s: Series, due: string | null, today: string): string | null | undefined {
  if (due && due >= today) return undefined;
  return firstOnOrAfter(s, today);
}

/** Serie a partir de las columnas de la tarea, o null si no es recurrente. */
export function seriesOf(card: {
  recurrence: string | null;
  recurrenceStart: string | null;
  recurrenceUntil: string | null;
  dueDate?: string | null;
}): Series | null {
  const rule = parseRule(card.recurrence);
  const start = card.recurrenceStart ?? card.dueDate ?? null;
  if (!rule || !isYmd(start)) return null;
  return { rule, start, until: isYmd(card.recurrenceUntil) ? card.recurrenceUntil : null };
}

/* ── Duración del bloque ─────────────────────────────────────────────────── */

export const DEFAULT_EVENT_MINUTES = 15;
export const MAX_EVENT_MINUTES = 720;
export const EVENT_MINUTE_OPTIONS = [5, 10, 15, 30, 45, 60] as const;

/** Minutos válidos (1–720), o null = usar el valor predeterminado. */
export function normalizeEventMinutes(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_EVENT_MINUTES ? n : null;
}

export function minutesLabel(n: number): string {
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Suma minutos a una hora HH:MM; `dayOffset` = cuántos días cruzó. */
export function addMinutesToTime(time: string, minutes: number): { time: string; dayOffset: number } {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + minutes;
  const rest = ((total % 1440) + 1440) % 1440;
  return {
    time: `${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`,
    dayOffset: Math.floor(total / 1440),
  };
}

/** ¿El bloque termina el mismo día? (no se permite cruzar la medianoche) */
export function fitsInDay(time: string, minutes: number): boolean {
  const r = addMinutesToTime(time, minutes);
  return r.dayOffset === 0 || (r.dayOffset === 1 && r.time === "00:00"); // terminar justo a medianoche sí vale
}

/** Hora de fin para mostrar, o null si la tarea no tiene hora o duración. */
export function endTimeOf(startTime: string | null, minutes: number | null): string | null {
  if (!startTime || !minutes) return null;
  return fitsInDay(startTime, minutes) ? addMinutesToTime(startTime, minutes).time : null;
}

/* ── Hora de México ↔ UTC ────────────────────────────────────────────────── */

function offsetMinutes(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - instant) / 60_000);
}

/** Instante UTC de una fecha y hora locales de la zona de la app. */
export function zonedToUtc(date: string, time: string, timeZone: string = TIMEZONE): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi, s = 0] = time.split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = guess - offsetMinutes(guess, timeZone) * 60_000;
  t = guess - offsetMinutes(t, timeZone) * 60_000; // corrige en los cambios de horario
  return new Date(t);
}

/** `UNTIL` para Google: el fin del último día en hora de México, en UTC
 *  (`YYYYMMDDTHHMMSSZ`), que es lo que exige un evento con zona horaria. */
export function untilUtc(until: string, timeZone: string = TIMEZONE): string {
  return zonedToUtc(until, "23:59:59", timeZone).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/** Línea RRULE completa para Google. */
export function rruleLine(s: Series, timeZone: string = TIMEZONE): string {
  return `RRULE:FREQ=DAILY;INTERVAL=${s.rule.interval}${s.until ? `;UNTIL=${untilUtc(s.until, timeZone)}` : ""}`;
}

/* ── Formulario ──────────────────────────────────────────────────────────── */

export type SeriesColumns = {
  recurrence: string | null;
  recurrenceStart: string | null;
  recurrenceUntil: string | null;
  dueDate?: string;
};

export type SeriesInput = {
  /** días entre ocurrencias; null = no recurrente */
  interval: number | null;
  start: string | null;
  until: string | null;
};

/** Lee «Repetir» del formulario. undefined = el formulario no lo envió. */
export function seriesFromForm(fd: FormData): SeriesInput | undefined {
  if (!fd.has("repeat")) return undefined;
  if (fd.get("repeat") !== "1") return { interval: null, start: null, until: null };
  const start = String(fd.get("dueDate") ?? "");
  const until = String(fd.get("repeatUntil") ?? "");
  return {
    interval: normalizeInterval(fd.get("repeatEvery")) ?? 0, // 0 = inválido: seriesProblem lo rechaza
    start: isYmd(start) ? start : null,
    until: isYmd(until) ? until : null,
  };
}

/** Problema del formulario de serie y duración, o null. */
export function seriesProblem(input: SeriesInput | undefined, startTime: string | null, minutes: number | null): string | null {
  const repeating = input && !(input.interval === null && input.start === null && input.until === null);
  if (input && repeating) {
    if (!input.interval) return "Elige cada cuántos días se repite (1 a 30).";
    if (!input.start) return "Una tarea que se repite necesita fecha de inicio.";
    if (input.until && input.until < input.start) return "La serie no puede terminar antes de empezar.";
  }
  if (minutes && startTime && !fitsInDay(startTime, minutes)) return "El bloque no puede pasar de la medianoche.";
  return null;
}

/** Columnas de la tarea para una serie nueva o editada (due_date incluida). */
export function seriesColumns(input: SeriesInput, today: string): SeriesColumns {
  if (!input.interval || !input.start) {
    return { recurrence: null, recurrenceStart: null, recurrenceUntil: null };
  }
  const s = { rule: { freq: "DAILY" as const, interval: input.interval }, start: input.start, until: input.until };
  const due = firstOnOrAfter(s, today);
  return {
    recurrence: ruleText(input.interval),
    recurrenceStart: input.start,
    recurrenceUntil: input.until,
    // sin ocurrencias pendientes la fecha se queda en el inicio
    dueDate: due ?? input.start,
  };
}

export const eventMinutesFromForm = (fd: FormData): number | null | undefined =>
  fd.has("eventMinutes") ? normalizeEventMinutes(fd.get("eventMinutes")) : undefined;

