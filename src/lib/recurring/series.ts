import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { db, now, schema, today } from "@/lib/db";
import { afterCardChange, setAvisoOccurrenceCancelled } from "@/lib/avisos/sync";
import { addDays } from "@/lib/tz";
import { dueAfterCompleting, firstOnOrAfter, firstPending, rolledDue, seriesOf, zonedToUtc } from "@/lib/recurrence";

/**
 * Tareas recurrentes: lo que toca la base (dic 2026). Reglas:
 *  - completar la ocurrencia pendiente la guarda en card_occurrences y mueve
 *    due_date a la siguiente; la tarea NO se completa (salvo que fuera la última);
 *  - los días no completados se SALTAN: due_date nunca se queda en el pasado;
 *  - cancelar la serie la termina desde hoy (UNTIL = ayer): el historial queda;
 *  - las tareas recurrentes NO generan créditos del Jardín (quien llama no
 *    invoca progressAfterChange para ellas).
 * Sin transacciones (ver src/lib/progress/credit.ts): cada paso es una sentencia
 * y la llave (card_id, date) impide completar dos veces la misma ocurrencia.
 */

type Card = typeof schema.cards.$inferSelect;

export const isRecurring = (card: Pick<Card, "recurrence"> | null | undefined): boolean => Boolean(card?.recurrence);

export type OccurrenceResult = {
  /** ocurrencia que se completó (o se deshizo) */
  date: string;
  /** nueva fecha pendiente; null = la serie terminó y la tarea se cerró */
  nextDue: string | null;
  avisoError?: string;
};

/** Completa la ocurrencia pendiente (due_date). `closeColumnId`: lista a la
 *  que va la tarjeta SOLO si era la última ocurrencia. */
export async function completeOccurrence(card: Card, closeColumnId?: string | null): Promise<OccurrenceResult | null> {
  const s = seriesOf(card);
  if (!s || card.completedAt) return null;
  const d = today();
  const date = card.dueDate && card.dueDate >= d ? card.dueDate : (firstOnOrAfter(s, d) ?? card.dueDate);
  if (!date) return null;
  const t = now();
  const inserted = await db
    .insert(schema.cardOccurrences)
    .values({ cardId: card.id, date, completedAt: t, prevDue: card.dueDate, gcalCancelled: false })
    .onConflictDoNothing()
    .returning({ date: schema.cardOccurrences.date });
  if (inserted.length === 0) return { date, nextDue: card.dueDate }; // ya estaba completada
  const nextDue = dueAfterCompleting(s, date, d);
  await db
    .update(schema.cards)
    .set(
      nextDue
        ? { dueDate: nextDue, updatedAt: t }
        : { completedAt: t, updatedAt: t, ...(closeColumnId ? { columnId: closeColumnId } : {}) }
    )
    .where(eq(schema.cards.id, card.id));

  // Completada antes de su hora: esa ocurrencia ya no debe sonar en Google.
  let avisoError: string | undefined;
  if (card.startTime && zonedToUtc(date, card.startTime).getTime() > Date.now()) {
    const r = await setAvisoOccurrenceCancelled(card.id, date, true);
    if (r.changed) {
      await db
        .update(schema.cardOccurrences)
        .set({ gcalCancelled: true })
        .where(and(eq(schema.cardOccurrences.cardId, card.id), eq(schema.cardOccurrences.date, date)));
    }
    avisoError = r.error;
  }
  return { date, nextDue, avisoError };
}

/** Deshace el último completado de la serie: borra su fila, devuelve la fecha
 *  pendiente y, si se había cancelado en Google, restaura esa ocurrencia.
 *  `reopenColumnId`: lista a la que vuelve si la tarea estaba cerrada. */
export async function undoLastOccurrence(card: Card, reopenColumnId?: string | null): Promise<OccurrenceResult | null> {
  const [last] = await db
    .select()
    .from(schema.cardOccurrences)
    .where(eq(schema.cardOccurrences.cardId, card.id))
    .orderBy(desc(schema.cardOccurrences.completedAt), desc(schema.cardOccurrences.date))
    .limit(1);
  // una serie cerrada por «Terminar serie» no se reabre deshaciendo una ocurrencia vieja
  if (!last || (card.completedAt && card.completedAt !== last.completedAt)) return null;
  await db
    .delete(schema.cardOccurrences)
    .where(and(eq(schema.cardOccurrences.cardId, card.id), eq(schema.cardOccurrences.date, last.date)));
  const s = seriesOf(card);
  const back = last.prevDue && last.prevDue >= today() ? last.prevDue : (s ? firstOnOrAfter(s, today()) : last.prevDue);
  await db
    .update(schema.cards)
    .set({
      dueDate: back ?? last.date,
      completedAt: null,
      updatedAt: now(),
      ...(card.completedAt && reopenColumnId ? { columnId: reopenColumnId } : {}),
    })
    .where(eq(schema.cards.id, card.id));
  let avisoError: string | undefined;
  if (last.gcalCancelled) avisoError = (await setAvisoOccurrenceCancelled(card.id, last.date, false)).error;
  if (card.completedAt) avisoError ??= await afterCardChange(card.id);
  return { date: last.date, nextDue: back ?? last.date, avisoError };
}

/**
 * Días saltados: toda tarea recurrente abierta cuya fecha quedó atrás pasa a
 * la ocurrencia de hoy (o la siguiente), sin marcar nada como hecho y sin
 * tocar Google. Si la serie ya terminó, la tarea se cierra (sin crédito).
 * Idempotente y barata: se llama al cargar Hoy, Tareas y Calendario.
 */
export async function rollRecurringCards(): Promise<number> {
  const d = today();
  const rows = await db
    .select()
    .from(schema.cards)
    .where(and(isNotNull(schema.cards.recurrence), isNull(schema.cards.completedAt), eq(schema.cards.archived, false)));
  let changed = 0;
  for (const c of rows) {
    const s = seriesOf(c);
    if (!s) continue;
    const next = rolledDue(s, c.dueDate, d);
    if (next === undefined) continue;
    const t = now();
    // la condición repetida evita pisar un cambio simultáneo
    const where = and(eq(schema.cards.id, c.id), isNull(schema.cards.completedAt));
    await db.update(schema.cards).set(next ? { dueDate: next, updatedAt: t } : { completedAt: t, updatedAt: t }).where(where);
    changed++;
  }
  return changed;
}

/**
 * «Terminar serie desde hoy»: UNTIL = ayer (u hoy, si la de hoy ya estaba
 * hecha). Las ocurrencias pasadas (hechas o no) siguen en el calendario de la
 * app y en Google; las futuras desaparecen.
 * La tarea se cierra sin crédito. Devuelve lo necesario para Deshacer.
 */
export async function endSeries(card: Card, closeColumnId?: string | null) {
  const s = seriesOf(card);
  if (!s) return null;
  const prev = { until: card.recurrenceUntil, dueDate: card.dueDate, completedAt: card.completedAt, columnId: card.columnId };
  // «Desde hoy»: la de hoy desaparece… salvo que ya estuviera hecha, que es historial.
  const d = today();
  const [doneToday] = await db
    .select({ date: schema.cardOccurrences.date })
    .from(schema.cardOccurrences)
    .where(and(eq(schema.cardOccurrences.cardId, card.id), eq(schema.cardOccurrences.date, d)))
    .limit(1);
  const until = doneToday ? d : addDays(d, -1);
  const t = now();
  await db
    .update(schema.cards)
    .set({
      recurrenceUntil: s.until && s.until < until ? s.until : until,
      completedAt: card.completedAt ?? t,
      updatedAt: t,
      ...(closeColumnId ? { columnId: closeColumnId } : {}),
    })
    .where(eq(schema.cards.id, card.id));
  const avisoError = await afterCardChange(card.id);
  return { prev, avisoError };
}

/** Deshacer «Terminar serie»: deja la serie exactamente como estaba. */
export async function restoreSeries(
  cardId: string,
  prev: { until: string | null; dueDate: string | null; completedAt: string | null; columnId: string | null }
) {
  await db
    .update(schema.cards)
    .set({
      recurrenceUntil: prev.until,
      dueDate: prev.dueDate,
      completedAt: prev.completedAt,
      columnId: prev.columnId,
      updatedAt: now(),
    })
    .where(eq(schema.cards.id, cardId));
  await rollRecurringCards();
  return afterCardChange(cardId);
}

/** Reabrir una serie cerrada que no se puede «deshacer» (se terminó con
 *  «Terminar serie» o se agotó sola): se reanuda SIN fin desde hoy. */
export async function resumeSeries(card: Card, reopenColumnId?: string | null): Promise<OccurrenceResult | null> {
  const s = seriesOf(card);
  if (!s || !card.completedAt) return null;
  const done = await db
    .select({ date: schema.cardOccurrences.date })
    .from(schema.cardOccurrences)
    .where(eq(schema.cardOccurrences.cardId, card.id));
  const open = { ...s, until: null };
  const next = firstPending(open, today(), new Set(done.map((r) => r.date))) ?? today();
  await db
    .update(schema.cards)
    .set({
      recurrenceUntil: null,
      completedAt: null,
      dueDate: next,
      updatedAt: now(),
      ...(reopenColumnId ? { columnId: reopenColumnId } : {}),
    })
    .where(eq(schema.cards.id, card.id));
  const avisoError = await afterCardChange(card.id);
  return { date: next, nextDue: next, avisoError };
}

/** Ocurrencias completadas en un rango (para el calendario). */
export async function doneOccurrences(cardIds: string[], from: string, to: string) {
  if (!cardIds.length) return [];
  return db
    .select({ cardId: schema.cardOccurrences.cardId, date: schema.cardOccurrences.date })
    .from(schema.cardOccurrences)
    .where(
      and(
        inArray(schema.cardOccurrences.cardId, cardIds),
        gte(schema.cardOccurrences.date, from),
        lte(schema.cardOccurrences.date, to)
      )
    );
}
