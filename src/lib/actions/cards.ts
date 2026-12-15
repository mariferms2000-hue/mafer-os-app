"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq } from "drizzle-orm";
import { db, now, today, uid, schema } from "@/lib/db";
import { requireAuth, setSetting } from "@/lib/auth";
import { createCardInColumnKind, getOrCreateBoard } from "@/lib/db/helpers";
import { normalizeDuration, normalizeEnergy } from "@/lib/estimates";
import { syncCardToGoogle } from "@/lib/google/calendar";
import { afterCardChange, avisosActive, avisoStateFor, removeAvisoBeforeDelete, setAviso, type AvisoState } from "@/lib/avisos/sync";
import { DEFAULT_AVISO_TIME } from "@/lib/avisos/logic";
import { progressAfterChange, type ProgressFeedback } from "@/lib/progress/credit";
import {
  eventMinutesFromForm,
  firstPending,
  seriesColumns,
  seriesFromForm,
  seriesOf,
  seriesProblem,
} from "@/lib/recurrence";
import {
  completeOccurrence,
  endSeries,
  isRecurring,
  restoreSeries,
  resumeSeries,
  undoLastOccurrence,
} from "@/lib/recurring/series";

/** Resultado común de las acciones que pueden tocar un aviso de Google: si
 *  Google falló, el cambio de la tarea SÍ se guardó y `avisoError` lo explica. */
export type AvisoFeedback = { avisoError?: string };

/** Tarea recurrente: qué ocurrencia se completó (o deshizo) y cuál sigue.
 *  `nextDue` null = era la última y la serie terminó. Nunca hay progreso. */
export type RecurringFeedback = { recurring?: { date: string; nextDue: string | null } };

/** id de la lista de un tipo en el tablero de la tarjeta (o null). */
async function columnOfKind(boardId: string | null, kind: string): Promise<string | null> {
  if (!boardId) return null;
  const [col] = await db
    .select({ id: schema.columns.id })
    .from(schema.columns)
    .where(and(eq(schema.columns.boardId, boardId), eq(schema.columns.kind, kind)))
    .limit(1);
  return col?.id ?? null;
}

/** Fechas ya completadas de una serie desde `from` (para no revivirlas). */
async function doneSince(cardId: string, from: string): Promise<Set<string>> {
  const rows = await db
    .select({ date: schema.cardOccurrences.date })
    .from(schema.cardOccurrences)
    .where(eq(schema.cardOccurrences.cardId, cardId));
  return new Set(rows.map((r) => r.date).filter((d) => d >= from));
}

function revalidateCardViews(projectId?: string | null) {
  revalidatePath("/");
  revalidatePath("/tareas");
  revalidatePath("/biblioteca/jardin"); // recompensas del progreso
  revalidatePath("/calendario");
  if (projectId) revalidatePath(`/proyectos/${projectId}`);
}

export async function createCardAction(formData: FormData): Promise<({ id: string } & AvisoFeedback) | undefined> {
  await requireAuth();
  const title = String(formData.get("title") ?? "").trim();
  if (!title) return undefined;
  const projectId = (formData.get("projectId") as string) || null;
  const cardId = await createCardInColumnKind({
    title,
    description: String(formData.get("description") ?? ""),
    projectId,
    columnKind: (formData.get("columnKind") as string) || "proximo",
    dueDate: (formData.get("dueDate") as string) || null,
    type: (formData.get("type") as string) || "tarea",
    duration: normalizeDuration(formData.get("duration") as string),
    energy: normalizeEnergy(formData.get("energy") as string),
    priority: (formData.get("priority") as string) || "media",
  });
  // Campos avanzados opcionales del formulario «Nueva tarea».
  const extras: Record<string, unknown> = {};
  const blockedReason = String(formData.get("blockedReason") ?? "").trim();
  const waitingFor = String(formData.get("waitingFor") ?? "").trim();
  const startTime = String(formData.get("startTime") ?? "").trim();
  const reminder = String(formData.get("reminder") ?? "").trim();
  const series = seriesFromForm(formData);
  const eventMinutes = eventMinutesFromForm(formData);
  if (seriesProblem(series, startTime || null, eventMinutes ?? null)) {
    // el formulario ya lo valida; si llega mal, la tarea se crea sin serie
    if (series) series.interval = null;
  }
  const wantsAviso = formData.get("aviso") === "1" && (await avisosActive());
  // «Avisarme» necesita hora: si la tarea no la trae, se usa la propuesta (9:00)
  if (wantsAviso && formData.get("dueDate") && !startTime) extras.startTime = DEFAULT_AVISO_TIME;
  const tags = String(formData.get("tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  if (blockedReason) extras.blockedReason = blockedReason;
  if (waitingFor) extras.waitingFor = waitingFor;
  if (startTime) extras.startTime = startTime;
  if (reminder) extras.reminder = reminder;
  if (tags.length) extras.tags = tags;
  if (series?.interval && series.start) Object.assign(extras, seriesColumns(series, today()));
  if (eventMinutes) extras.eventMinutes = eventMinutes;
  if (Object.keys(extras).length) {
    await db.update(schema.cards).set(extras).where(eq(schema.cards.id, cardId));
  }
  let avisoError: string | undefined;
  if (wantsAviso) {
    const r = await setAviso(cardId, true, formData.get("avisoLead"));
    if (!r.ok) avisoError = r.error;
  }
  revalidateCardViews(projectId);
  return { id: cardId, avisoError };
}

/** Guarda duración estimada y energía requerida (paso de clasificación).
 *  Solo se llama cuando Mafer confirma o cambia — las sugerencias nunca se
 *  guardan solas. null = «sin estimar». */
export async function setTaskEstimatesAction(id: string, duration: string | null, energy: string | null) {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card) return;
  await db
    .update(schema.cards)
    .set({ duration: normalizeDuration(duration), energy: normalizeEnergy(energy), updatedAt: now() })
    .where(eq(schema.cards.id, id));
  revalidateCardViews(card.projectId);
}

/* ── Detalle editable de tarea ───────────────────────── */

export type TaskDetailData = {
  card: typeof schema.cards.$inferSelect & { projectTitle: string | null; columnKind: string | null };
  /** «Avisarme» nuevo encendido en esta instalación (si no, se ve el selector anterior). */
  avisosOn: boolean;
  aviso: AvisoState;
  projects: { id: string; title: string }[];
  columns: { id: string; title: string; kind: string }[];
};

/** Datos frescos para abrir el detalle: la tarjeta, los proyectos activos y
 *  las listas del tablero de su proyecto actual. */
export async function getTaskDetailAction(cardId: string): Promise<TaskDetailData | null> {
  await requireAuth();
  const [row] = await db
    .select({ card: schema.cards, projectTitle: schema.projects.title, columnKind: schema.columns.kind })
    .from(schema.cards)
    .leftJoin(schema.projects, eq(schema.cards.projectId, schema.projects.id))
    .leftJoin(schema.columns, eq(schema.cards.columnId, schema.columns.id))
    .where(eq(schema.cards.id, cardId))
    .limit(1);
  if (!row) return null;
  const projects = await db
    .select({ id: schema.projects.id, title: schema.projects.title })
    .from(schema.projects)
    .where(eq(schema.projects.archived, false))
    .orderBy(asc(schema.projects.title));
  const columns = row.card.projectId ? await getProjectColumnsAction(row.card.projectId) : [];
  const avisosOn = await avisosActive();
  return {
    card: { ...row.card, projectTitle: row.projectTitle, columnKind: row.columnKind },
    avisosOn,
    aviso: avisosOn ? await avisoStateFor(cardId) : null,
    projects,
    columns,
  };
}

/** Listas del tablero de un proyecto (lo crea si el proyecto aún no tiene). */
export async function getProjectColumnsAction(projectId: string) {
  await requireAuth();
  if (!projectId) return [];
  const boardId = await getOrCreateBoard(projectId);
  return db
    .select({ id: schema.columns.id, title: schema.columns.title, kind: schema.columns.kind })
    .from(schema.columns)
    .where(eq(schema.columns.boardId, boardId))
    .orderBy(asc(schema.columns.position));
}

/** Guardado completo del detalle: campos + proyecto + lista, en una sola operación.
 *  Reglas de reasignación:
 *  - a otro proyecto → tablero del nuevo proyecto, lista elegida o Backlog, al final;
 *  - a «Sin proyecto» → se limpian tablero y lista, el resto de datos se conserva;
 *  - cambio de lista dentro del mismo proyecto → al final de la lista destino;
 *  - solo se toca completedAt si la tarjeta cambió a/desde una lista Terminado. */
export async function saveTaskAction(formData: FormData): Promise<AvisoFeedback & ProgressFeedback & RecurringFeedback> {
  await requireAuth();
  const id = String(formData.get("id"));
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card) return {};
  const avisosOn = await avisosActive();
  // «Avisarme» solo cambia si el formulario lo envía; poner fecha u hora no lo enciende
  const avisoField = avisosOn && formData.has("aviso") ? formData.get("aviso") === "1" : undefined;

  const str = (k: string) => (formData.has(k) ? String(formData.get(k) ?? "") : undefined);
  const nul = (k: string) => (formData.has(k) ? String(formData.get(k) ?? "") || null : undefined);

  // Enlaces (JSON serializado por el formulario)
  let links: { label: string; url: string }[] | undefined;
  if (formData.has("links")) {
    try {
      const parsed: unknown = JSON.parse(String(formData.get("links")));
      if (Array.isArray(parsed)) {
        links = parsed
          .filter((l): l is { label?: unknown; url?: unknown } => Boolean(l) && typeof l === "object")
          .map((l) => ({ label: String(l.label ?? "").trim(), url: String(l.url ?? "").trim() }))
          .filter((l) => l.url)
          .map((l) => ({ label: l.label || l.url, url: l.url }));
      }
    } catch {
      links = undefined; // enlaces malformados: no tocar los existentes
    }
  }

  // Proyecto y lista
  const requestedProject = formData.has("projectId") ? String(formData.get("projectId")) || null : undefined;
  const requestedColumn = formData.has("columnId") ? String(formData.get("columnId")) || null : undefined;

  let projectId = card.projectId;
  let boardId = card.boardId;
  let columnId = card.columnId;
  let position = card.position;

  const endOf = async (colId: string) => {
    const siblings = await db.select().from(schema.cards).where(eq(schema.cards.columnId, colId));
    return siblings.filter((c) => c.id !== card.id).length;
  };

  if (requestedProject !== undefined && requestedProject !== card.projectId) {
    if (!requestedProject) {
      // Sin proyecto: fuera del tablero, se conserva todo lo demás.
      projectId = null;
      boardId = null;
      columnId = null;
      position = 0;
    } else {
      projectId = requestedProject;
      boardId = await getOrCreateBoard(requestedProject);
      const cols = await db
        .select()
        .from(schema.columns)
        .where(eq(schema.columns.boardId, boardId))
        .orderBy(asc(schema.columns.position));
      const target =
        cols.find((c) => c.id === requestedColumn) ?? cols.find((c) => c.kind === "backlog") ?? cols[0] ?? null;
      columnId = target?.id ?? null;
      position = columnId ? await endOf(columnId) : 0;
    }
  } else if (requestedColumn !== undefined && requestedColumn !== card.columnId && card.boardId) {
    const [col] = requestedColumn
      ? await db
          .select()
          .from(schema.columns)
          .where(and(eq(schema.columns.id, requestedColumn), eq(schema.columns.boardId, card.boardId)))
          .limit(1)
      : [];
    if (col) {
      columnId = col.id;
      position = await endOf(col.id);
    }
  }

  // completedAt solo cambia si la tarjeta se movió de lista (a Terminado o fuera de él).
  let completedAt = card.completedAt;
  if (columnId && columnId !== card.columnId) {
    const [newCol] = await db.select().from(schema.columns).where(eq(schema.columns.id, columnId)).limit(1);
    completedAt = newCol?.kind === "terminado" ? (card.completedAt ?? now()) : null;
  }

  // Serie recurrente: «Repetir» solo cambia si el formulario lo envía.
  const series = seriesFromForm(formData);
  const eventMinutes = eventMinutesFromForm(formData);
  const startTimeAfter = formData.has("startTime") ? String(formData.get("startTime") ?? "") || null : card.startTime;
  if (seriesProblem(series, startTimeAfter, eventMinutes ?? card.eventMinutes ?? null)) {
    throw new Error("La serie o la duración no son válidas.");
  }
  const wasRecurring = isRecurring(card);
  const willRecur = series ? Boolean(series.interval) : wasRecurring;
  let seriesCols: Partial<typeof schema.cards.$inferInsert> = {};
  let dueDate = nul("dueDate");
  if (series && willRecur) {
    const cols = seriesColumns(series, today());
    seriesCols = { recurrence: cols.recurrence, recurrenceStart: cols.recurrenceStart, recurrenceUntil: cols.recurrenceUntil };
    const unchanged =
      card.recurrence === cols.recurrence && card.recurrenceStart === cols.recurrenceStart && card.recurrenceUntil === cols.recurrenceUntil;
    // misma serie: la fecha pendiente no cambia; serie nueva o editada: la
    // primera ocurrencia desde hoy que no esté ya completada
    const s = seriesOf({ ...card, ...seriesCols });
    dueDate = unchanged && card.dueDate ? card.dueDate : (s ? (firstPending(s, today(), await doneSince(id, today())) ?? s.start) : dueDate);
  } else if (series && !willRecur) {
    seriesCols = { recurrence: null, recurrenceStart: null, recurrenceUntil: null };
  }
  // En una serie, mover a/desde Terminado completa o deshace UNA ocurrencia:
  // la tarjeta se queda en su lista (ver más abajo).
  const recurringColumnChange = wasRecurring && willRecur && completedAt !== card.completedAt;
  if (recurringColumnChange) {
    completedAt = card.completedAt;
    columnId = card.columnId;
    position = card.position;
  }

  await db
    .update(schema.cards)
    .set({
      title: str("title")?.trim() || card.title,
      description: str("description"),
      type: str("type"),
      priority: str("priority"),
      duration: formData.has("duration") ? normalizeDuration(String(formData.get("duration"))) : undefined,
      energy: formData.has("energy") ? normalizeEnergy(String(formData.get("energy"))) : undefined,
      dueDate,
      startTime: nul("startTime"),
      ...seriesCols,
      eventMinutes,
      reminder: nul("reminder"),
      nextAction: str("nextAction"),
      blockedReason: str("blockedReason"),
      waitingFor: str("waitingFor"),
      tags: formData.has("tags")
        ? String(formData.get("tags"))
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : undefined,
      links,
      projectId,
      boardId,
      columnId,
      position,
      completedAt,
      updatedAt: now(),
    })
    .where(eq(schema.cards.id, id));

  let avisoError: string | undefined;
  if (avisosOn) {
    // Sistema nuevo: solo el calendario «Mafer OS · Avisos». Los recordatorios
    // anteriores no se tocan aquí: se revisan y aprueban en Ajustes → Avisos.
    const r =
      avisoField === undefined ? { ok: true as const } : await setAviso(id, avisoField, formData.get("avisoLead"));
    avisoError = r.ok ? await afterCardChange(id) : r.error;
  } else {
    // comportamiento anterior, sin cambios mientras los avisos no se activen
    await syncCardToGoogle(id).catch(() => {});
  }
  let recurring: RecurringFeedback["recurring"];
  if (recurringColumnChange) {
    const [fresh] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
    const requested = requestedColumn ?? null;
    const r = card.completedAt
      ? ((await undoLastOccurrence(fresh, requested)) ?? (await resumeSeries(fresh, requested)))
      : await completeOccurrence(fresh, requested);
    if (r) recurring = { date: r.date, nextDue: r.nextDue };
    avisoError ??= r?.avisoError;
  }
  // mover el detalle a/desde Terminado también completa/reabre: mismo progreso.
  // Las tareas recurrentes no generan créditos del Jardín.
  const progress =
    wasRecurring || willRecur ? {} : await progressAfterChange(id, Boolean(card.completedAt), Boolean(completedAt));
  revalidateCardViews(card.projectId);
  if (projectId !== card.projectId) {
    if (projectId) revalidatePath(`/proyectos/${projectId}`);
    revalidatePath("/proyectos");
  }
  return { avisoError, recurring, ...progress };
}

export async function setChecklistAction(id: string, checklist: { id: string; text: string; done: boolean }[]) {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card) return;
  await db.update(schema.cards).set({ checklist, updatedAt: now() }).where(eq(schema.cards.id, id));
  revalidateCardViews(card.projectId);
}

/** Mueve una tarjeta a otra lista/posición y persiste el orden de la lista destino y origen. */
export async function moveCardAction(input: {
  cardId: string;
  toColumnId: string;
  orderedIds: string[]; // ids en la columna destino, en orden final
  fromOrderedIds?: string[]; // ids restantes en la columna origen (si cambió de columna)
}): Promise<AvisoFeedback & ProgressFeedback & RecurringFeedback> {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, input.cardId)).limit(1);
  if (!card) return {};

  const [col] = await db.select().from(schema.columns).where(eq(schema.columns.id, input.toColumnId)).limit(1);
  if (!col) return {};

  const done = col.kind === "terminado";
  if (isRecurring(card) && Boolean(card.completedAt) !== done) {
    // Serie: arrastrar a Terminado completa la ocurrencia pendiente y la
    // tarjeta vuelve a su lista (salvo que fuera la última); sacarla de
    // Terminado deshace el último completado. Nunca da créditos.
    const r = done
      ? await completeOccurrence(card, input.toColumnId)
      : ((await undoLastOccurrence(card, input.toColumnId)) ?? (await resumeSeries(card, input.toColumnId)));
    revalidateCardViews(card.projectId);
    return { avisoError: r?.avisoError, recurring: r ? { date: r.date, nextDue: r.nextDue } : undefined };
  }
  await db
    .update(schema.cards)
    .set({
      columnId: input.toColumnId,
      completedAt: done ? (card.completedAt ?? now()) : null,
      updatedAt: now(),
    })
    .where(eq(schema.cards.id, input.cardId));

  for (let i = 0; i < input.orderedIds.length; i++) {
    await db.update(schema.cards).set({ position: i }).where(eq(schema.cards.id, input.orderedIds[i]));
  }
  if (input.fromOrderedIds) {
    for (let i = 0; i < input.fromOrderedIds.length; i++) {
      await db.update(schema.cards).set({ position: i }).where(eq(schema.cards.id, input.fromOrderedIds[i]));
    }
  }
  const avisoError = Boolean(card.completedAt) !== done ? await afterCardChange(card.id) : undefined;
  const progress = await progressAfterChange(card.id, Boolean(card.completedAt), done);
  revalidateCardViews(card.projectId);
  return { avisoError, ...progress };
}

/** Completa o reabre una tarea.
 *  Al completar, si era prioridad de HOY libera su espacio (nunca se elige otra
 *  automáticamente) y devuelve la posición liberada para poder deshacer.
 *  Al reabrir, `restorePriorityAt` re-coloca la prioridad en ese espacio, y
 *  `undoRewardId` (solo desde el Deshacer del toast) revoca la recompensa que
 *  ganó ese mismo completado — ver revokeCompletion. */
export async function completeCardAction(
  id: string,
  complete: boolean,
  restorePriorityAt?: number | null,
  undoRewardId?: string | null
): Promise<{ freedPriorityAt: number | null } & AvisoFeedback & ProgressFeedback & RecurringFeedback> {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card) return { freedPriorityAt: null };

  let freedPriorityAt: number | null = null;
  const d = today();
  if (complete) {
    const [row] = await db
      .select()
      .from(schema.todayPriorities)
      .where(and(eq(schema.todayPriorities.date, d), eq(schema.todayPriorities.cardId, id)))
      .limit(1);
    if (row) {
      freedPriorityAt = row.position;
      await db.delete(schema.todayPriorities).where(eq(schema.todayPriorities.id, row.id));
    }
  } else if (restorePriorityAt !== undefined && restorePriorityAt !== null) {
    const existing = await db
      .select()
      .from(schema.todayPriorities)
      .where(eq(schema.todayPriorities.date, d));
    if (existing.length < 3 && !existing.some((p) => p.cardId === id)) {
      await db.insert(schema.todayPriorities).values({ id: uid(), date: d, cardId: id, position: restorePriorityAt });
    }
  }

  if (isRecurring(card)) {
    // Completar = la ocurrencia pendiente; la serie y las futuras siguen.
    // Reabrir/Deshacer = el último completado. Sin créditos del Jardín.
    const r = complete
      ? await completeOccurrence(card, await columnOfKind(card.boardId, "terminado"))
      : await (async () => {
          const reopenAt = await columnOfKind(card.boardId, "proximo");
          return (await undoLastOccurrence(card, reopenAt)) ?? (card.completedAt ? await resumeSeries(card, reopenAt) : null);
        })();
    revalidateCardViews(card.projectId);
    return { freedPriorityAt, avisoError: r?.avisoError, recurring: r ? { date: r.date, nextDue: r.nextDue } : undefined };
  }

  let columnId = card.columnId;
  let position = card.position;
  if (card.boardId) {
    const targetKind = complete ? "terminado" : "proximo";
    const [col] = await db
      .select()
      .from(schema.columns)
      .where(and(eq(schema.columns.boardId, card.boardId), eq(schema.columns.kind, targetKind)))
      .limit(1);
    if (col && col.id !== card.columnId) {
      columnId = col.id;
      // al final de la lista destino, sin chocar con posiciones existentes
      const siblings = await db.select().from(schema.cards).where(eq(schema.cards.columnId, col.id));
      position = siblings.length;
    }
  }
  await db
    .update(schema.cards)
    .set({ completedAt: complete ? now() : null, columnId, position, updatedAt: now() })
    .where(eq(schema.cards.id, id));
  // completar quita el aviso de Google; deshacer/reabrir lo vuelve a crear
  const avisoError = await afterCardChange(id);
  const progress = await progressAfterChange(id, Boolean(card.completedAt), complete, undoRewardId);
  revalidateCardViews(card.projectId);
  return { freedPriorityAt, avisoError, ...progress };
}

/** Reprograma la fecha límite (o la quita con null). */
export async function rescheduleCardAction(id: string, dueDate: string | null): Promise<AvisoFeedback> {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card) return {};
  const s = seriesOf(card);
  if (s) {
    // Serie: reprogramar = saltar hasta la ocurrencia de esa fecha (o la
    // siguiente). «Sin fecha» no aplica: la serie siempre tiene una pendiente.
    if (!dueDate) return {};
    const next = firstPending(s, dueDate > today() ? dueDate : today(), await doneSince(id, today()));
    if (next) await db.update(schema.cards).set({ dueDate: next, updatedAt: now() }).where(eq(schema.cards.id, id));
    revalidateCardViews(card.projectId);
    return {};
  }
  await db.update(schema.cards).set({ dueDate, updatedAt: now() }).where(eq(schema.cards.id, id));
  const avisoError = await afterCardChange(id);
  revalidateCardViews(card.projectId);
  return { avisoError };
}

/** Mueve la tarjeta a la lista de su tablero con ese kind (p. ej. «despues»). */
export async function moveCardToKindAction(id: string, kind: string) {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card?.boardId) return;
  const [col] = await db
    .select()
    .from(schema.columns)
    .where(and(eq(schema.columns.boardId, card.boardId), eq(schema.columns.kind, kind)))
    .limit(1);
  if (!col || col.id === card.columnId) return;
  const siblings = await db.select({ id: schema.cards.id }).from(schema.cards).where(eq(schema.cards.columnId, col.id));
  await db
    .update(schema.cards)
    .set({ columnId: col.id, position: siblings.length, updatedAt: now() })
    .where(eq(schema.cards.id, id));
  revalidateCardViews(card.projectId);
}

export async function archiveCardAction(id: string, archived: boolean): Promise<AvisoFeedback> {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card) return {};
  await db.update(schema.cards).set({ archived, updatedAt: now() }).where(eq(schema.cards.id, id));
  // archivar quita el aviso; restaurar lo vuelve a crear
  const avisoError = await afterCardChange(id);
  revalidateCardViews(card.projectId);
  return { avisoError };
}

export async function deleteCardAction(id: string): Promise<AvisoFeedback> {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card) return {};
  const r = await removeAvisoBeforeDelete([id]);
  await db.delete(schema.cards).where(eq(schema.cards.id, id));
  revalidateCardViews(card.projectId);
  return { avisoError: r.ok ? undefined : r.error };
}

/* ── Prioridades del día ─────────────────────────────── */

export type PriorityAddResult =
  | { status: "added" }
  | { status: "duplicate" }
  | { status: "full"; current: { cardId: string; title: string; position: number }[] };

/** Marca una tarea como prioridad de HOY. Nunca reemplaza en silencio:
 *  si ya lo es responde «duplicate»; si los 3 espacios están llenos responde
 *  «full» con las prioridades actuales para que Mafer elija cuál reemplazar. */
export async function addTodayPriority(cardId: string): Promise<PriorityAddResult> {
  await requireAuth();
  const d = today();
  const existing = await db
    .select()
    .from(schema.todayPriorities)
    .where(eq(schema.todayPriorities.date, d))
    .orderBy(asc(schema.todayPriorities.position));
  if (existing.some((p) => p.cardId === cardId)) return { status: "duplicate" };
  if (existing.length >= 3) {
    const cards = await db.select({ id: schema.cards.id, title: schema.cards.title }).from(schema.cards);
    const titleOf = new Map(cards.map((c) => [c.id, c.title]));
    return {
      status: "full",
      current: existing.map((p) => ({ cardId: p.cardId, title: titleOf.get(p.cardId) ?? "(tarea)", position: p.position })),
    };
  }
  await db.insert(schema.todayPriorities).values({
    id: uid(),
    date: d,
    cardId,
    position: existing.length,
  });
  revalidatePath("/");
  return { status: "added" };
}

/** Reemplaza una prioridad de hoy por otra tarea, conservando su posición.
 *  Solo se llama después de que Mafer eligió explícitamente cuál sustituir. */
export async function replaceTodayPriority(oldCardId: string, newCardId: string) {
  await requireAuth();
  const d = today();
  const existing = await db
    .select()
    .from(schema.todayPriorities)
    .where(eq(schema.todayPriorities.date, d));
  if (existing.some((p) => p.cardId === newCardId)) return; // ya es prioridad: nada que hacer
  const old = existing.find((p) => p.cardId === oldCardId);
  if (!old) return;
  await db
    .update(schema.todayPriorities)
    .set({ cardId: newCardId })
    .where(eq(schema.todayPriorities.id, old.id));
  revalidatePath("/");
}

export async function removeTodayPriority(cardId: string) {
  await requireAuth();
  const d = today();
  await db
    .delete(schema.todayPriorities)
    .where(and(eq(schema.todayPriorities.date, d), eq(schema.todayPriorities.cardId, cardId)));
  revalidatePath("/");
}

export async function setEnergyTodayAction(energy: string) {
  await requireAuth();
  await setSetting(`energy:${today()}`, energy);
  revalidatePath("/");
}

/** Alta rápida directamente en una lista concreta del tablero. */
export async function createCardInColumnAction(formData: FormData) {
  await requireAuth();
  const title = String(formData.get("title") ?? "").trim();
  const columnId = String(formData.get("columnId") ?? "");
  if (!title || !columnId) return;
  const [col] = await db.select().from(schema.columns).where(eq(schema.columns.id, columnId)).limit(1);
  if (!col) return;
  const [board] = await db.select().from(schema.boards).where(eq(schema.boards.id, col.boardId)).limit(1);
  if (!board) return;
  const siblings = await db.select().from(schema.cards).where(eq(schema.cards.columnId, columnId));
  const t = now();
  await db.insert(schema.cards).values({
    id: uid(),
    title,
    projectId: board.projectId,
    boardId: board.id,
    columnId,
    position: siblings.length,
    createdAt: t,
    updatedAt: t,
  });
  revalidateCardViews(board.projectId);
}

/* ── Series recurrentes ──────────────────────────────── */

export type EndSeriesResult = AvisoFeedback & {
  ok: boolean;
  /** para Deshacer: cómo estaba la serie */
  prev?: { until: string | null; dueDate: string | null; completedAt: string | null; columnId: string | null };
};

/** «Terminar serie desde hoy»: las ocurrencias pasadas se conservan (en la app
 *  y en Google), las futuras desaparecen y la tarea se cierra sin crédito. */
export async function endSeriesAction(id: string): Promise<EndSeriesResult> {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card || !isRecurring(card)) return { ok: false };
  const r = await endSeries(card, card.completedAt ? null : await columnOfKind(card.boardId, "terminado"));
  revalidateCardViews(card.projectId);
  return r ? { ok: true, prev: r.prev, avisoError: r.avisoError } : { ok: false };
}

/** Deshacer «Terminar serie». */
export async function restoreSeriesAction(id: string, prev: NonNullable<EndSeriesResult["prev"]>): Promise<AvisoFeedback> {
  await requireAuth();
  const [card] = await db.select().from(schema.cards).where(eq(schema.cards.id, id)).limit(1);
  if (!card || !isRecurring(card)) return {};
  const avisoError = await restoreSeries(id, {
    until: typeof prev?.until === "string" ? prev.until : null,
    dueDate: typeof prev?.dueDate === "string" ? prev.dueDate : card.dueDate,
    completedAt: typeof prev?.completedAt === "string" ? prev.completedAt : null,
    columnId: typeof prev?.columnId === "string" ? prev.columnId : card.columnId,
  });
  revalidateCardViews(card.projectId);
  return { avisoError };
}
