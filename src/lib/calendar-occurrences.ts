import { addDays, dayOfWeek } from "@/lib/tz";
import { endTimeOf, occurrencesBetween, seriesOf } from "@/lib/recurrence";

/**
 * Ocurrencias de tareas para /calendario (dic 2026). Puro: recibe las tareas y
 * las ocurrencias completadas y devuelve lo que se pinta. Las ocurrencias de
 * una serie son VIRTUALES: se calculan para el rango visible, nunca se guardan.
 */

export type CalendarCard = {
  id: string;
  title: string;
  dueDate: string | null;
  startTime: string | null;
  projectId: string | null;
  completedAt: string | null;
  recurrence: string | null;
  recurrenceStart: string | null;
  recurrenceUntil: string | null;
  eventMinutes: number | null;
};

export type OccStatus = "pendiente" | "hecha" | "no-hecha";

export type TaskOccurrence = {
  /** `c-<id>` (tarea normal) o `c-<id>@<fecha>` (ocurrencia de una serie) */
  id: string;
  date: string;
  time: string | null;
  endTime: string | null;
  title: string;
  kind: "tarea";
  type: "tarea";
  projectId: string | null;
  recurring?: boolean;
  status?: OccStatus;
};

/** Rango que muestra cada vista (inclusive). */
export function visibleRange(vista: string, fecha: string, hoy: string): { from: string; to: string } {
  if (vista === "dia") return { from: fecha, to: fecha };
  if (vista === "semana") {
    const from = addDays(fecha, -((dayOfWeek(fecha) + 6) % 7));
    return { from, to: addDays(from, 6) };
  }
  if (vista === "agenda") return { from: hoy, to: addDays(hoy, 29) };
  const from = `${fecha.slice(0, 7)}-01`;
  const [y, m] = from.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from, to: `${from.slice(0, 8)}${String(last).padStart(2, "0")}` };
}

/**
 * Tareas normales: una ocurrencia en su fecha (solo si siguen abiertas, como
 * siempre). Series: una por cada fecha del rango, con su estado — `hecha` si
 * está en card_occurrences, `no-hecha` si ya pasó sin completarse (se saltó),
 * `pendiente` hoy y en adelante. Las series cerradas conservan su historial.
 */
export function taskOccurrences(
  cards: CalendarCard[],
  done: { cardId: string; date: string }[],
  range: { from: string; to: string },
  hoy: string
): TaskOccurrence[] {
  const doneSet = new Set(done.map((d) => `${d.cardId}@${d.date}`));
  const out: TaskOccurrence[] = [];
  for (const c of cards) {
    const base = {
      time: c.startTime,
      endTime: endTimeOf(c.startTime, c.eventMinutes),
      title: c.title,
      kind: "tarea" as const,
      type: "tarea" as const,
      projectId: c.projectId,
    };
    const s = c.recurrence ? seriesOf(c) : null;
    if (!s) {
      if (c.completedAt || !c.dueDate) continue;
      out.push({ ...base, id: `c-${c.id}`, date: c.dueDate });
      continue;
    }
    for (const date of occurrencesBetween(s, range.from, range.to)) {
      const status: OccStatus = doneSet.has(`${c.id}@${date}`)
        ? "hecha"
        : date < hoy || (c.completedAt && date >= hoy)
          ? "no-hecha"
          : "pendiente";
      out.push({ ...base, id: `c-${c.id}@${date}`, date, recurring: true, status });
    }
  }
  return out;
}
