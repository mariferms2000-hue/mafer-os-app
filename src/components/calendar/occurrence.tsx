"use client";

import { CalendarDays, CalendarClock, Users, Flag, Bell, CircleCheckBig, Repeat, Check, type LucideIcon } from "lucide-react";
import { openTaskUrl } from "@/components/tasks/task-detail";
import { openEventUrl } from "@/components/calendar/event-detail";

export type Occurrence = {
  id: string;
  date: string;
  time: string | null;
  endTime?: string | null;
  title: string;
  kind: "evento" | "tarea";
  type: string; // cita|reunion|deadline|recordatorio|evento|tarea
  projectId: string | null;
  href?: string;
  /** ocurrencia virtual de una tarea recurrente */
  recurring?: boolean;
  /** solo en series: hecha · pendiente · no-hecha (pasada sin completar) */
  status?: "pendiente" | "hecha" | "no-hecha";
};

/** Hora a mostrar: «11:00–11:10» en tareas con duración, «11:00» si no. */
function timeLabel(o: Occurrence): string | null {
  if (!o.time) return null;
  return o.kind === "tarea" && o.endTime ? `${o.time}–${o.endTime}` : o.time;
}

const STATUS_LABEL = { hecha: "hecha", "no-hecha": "no hecha", pendiente: "pendiente" } as const;

/** Estilo de una ocurrencia de serie: hecha (tachada con palomita) o pasada sin hacer (atenuada). */
function statusClass(o: Occurrence): string {
  if (o.status === "hecha") return "line-through decoration-1 opacity-70";
  if (o.status === "no-hecha") return "opacity-50";
  return "";
}

/** Marcas pequeñas de serie: 🔁 y, si se hizo, una palomita. */
function SeriesMarks({ o, size = 10 }: { o: Occurrence; size?: number }) {
  if (!o.recurring) return null;
  return (
    <>
      <Repeat size={size} className="shrink-0" aria-label="Se repite" />
      {o.status === "hecha" && <Check size={size} className="shrink-0 text-done" aria-label="Hecha" />}
      <span className="sr-only">({STATUS_LABEL[o.status ?? "pendiente"]})</span>
    </>
  );
}

export const TYPE_META: Record<string, { icon: LucideIcon; label: string; chip: string }> = {
  cita: { icon: CalendarClock, label: "Cita", chip: "chip-cita" },
  reunion: { icon: Users, label: "Reunión", chip: "chip-sage" },
  deadline: { icon: Flag, label: "Deadline", chip: "chip-blocked" },
  recordatorio: { icon: Bell, label: "Recordatorio", chip: "chip-waiting" },
  evento: { icon: CalendarDays, label: "Evento", chip: "chip-sage" },
  tarea: { icon: CircleCheckBig, label: "Tarea", chip: "" },
};

/** El id de la ocurrencia lleva el prefijo `e-`/`c-` (y en las series el
 *  sufijo `@fecha`) para ser único en la lista combinada; aquí se quitan para
 *  recuperar el id real de la tarjeta o evento. Abrir cualquier ocurrencia de
 *  una serie abre la tarea de la serie. */
export function rawId(o: Pick<Occurrence, "id">) {
  return o.id.slice(2).split("@")[0];
}

/** Abre el mismo detalle que ya usa el resto de la app: la tarea (si la
 *  ocurrencia viene de una tarjeta con fecha) o el evento. */
export function openOccurrence(o: Occurrence) {
  if (o.kind === "tarea") openTaskUrl(rawId(o));
  else openEventUrl(rawId(o));
}

/** Línea de agenda / vista día: usada tanto para eventos como para tareas. */
export function OccLine({ o }: { o: Occurrence }) {
  const meta = TYPE_META[o.type] ?? TYPE_META.evento;
  const Icon = meta.icon;
  return (
    <button
      type="button"
      onClick={() => openOccurrence(o)}
      className="w-full flex items-center gap-2 text-sm py-1 min-w-0 text-left"
      data-testid={`occ-${o.id}`}
      data-status={o.status}
    >
      <span className={`chip shrink-0 ${meta.chip}`} title={meta.label}>
        <Icon size={11} aria-hidden /> {timeLabel(o) ?? "Día"}
      </span>
      <SeriesMarks o={o} size={12} />
      <span className={`truncate hover:underline underline-offset-4 ${statusClass(o)}`}>{o.title}</span>
    </button>
  );
}

/** Chip compacto de la vista Mes. */
export function MonthChip({ o }: { o: Occurrence }) {
  const meta = TYPE_META[o.type] ?? TYPE_META.evento;
  const Icon = meta.icon;
  return (
    <li>
      <button
        type="button"
        onClick={() => openOccurrence(o)}
        title={`${meta.label}: ${o.title}`}
        data-testid={`occ-${o.id}`}
        data-status={o.status}
        className={`w-full flex items-center gap-1 truncate rounded-md px-1.5 py-0.5 text-[11px] leading-tight text-left ${
          o.kind === "evento" ? "bg-sage-soft text-forest-deep" : "bg-beige text-ink-green"
        }`}
      >
        <Icon size={10} className="shrink-0" aria-hidden />
        <SeriesMarks o={o} />
        {o.time && <span className="font-semibold shrink-0">{o.time}</span>}
        <span className={`truncate ${statusClass(o)}`}>{o.title}</span>
      </button>
    </li>
  );
}

/** Bloque de la vista Semana. */
export function WeekChip({ o }: { o: Occurrence }) {
  const meta = TYPE_META[o.type] ?? TYPE_META.evento;
  const Icon = meta.icon;
  return (
    <button
      type="button"
      onClick={() => openOccurrence(o)}
      title={`${meta.label}: ${o.title}`}
      data-testid={`occ-${o.id}`}
      data-status={o.status}
      className={`w-full rounded-md px-1.5 py-1 text-[11px] leading-tight text-left ${
        o.kind === "evento" ? "bg-sage-soft text-forest-deep" : "bg-beige text-ink-green"
      }`}
    >
      <span className="flex items-center gap-1 font-semibold">
        <Icon size={10} aria-hidden /> {timeLabel(o) ?? "Día"}
        <SeriesMarks o={o} />
      </span>
      <span className={`block truncate ${statusClass(o)}`}>{o.title}</span>
    </button>
  );
}
