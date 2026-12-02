import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";

/* Tareas recurrentes (dic 2026) contra la base de pruebas (mafer_e2e), con el
 * Google SIMULADO (nunca la API real): las acciones de verdad, sin sesión ni
 * Next. Las fechas son relativas a hoy (hora de México). */

process.env.GOOGLE_SIMULATED = "1";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/auth")>();
  return { ...mod, requireAuth: async () => {} };
});

const { db, now, schema, today } = await import("@/lib/db");
const { getSetting, setSetting } = await import("@/lib/auth");
const { addDays } = await import("@/lib/tz");
const cards = await import("@/lib/actions/cards");
const { rollRecurringCards } = await import("@/lib/recurring/series");
const { repairAvisos } = await import("@/lib/avisos/sync");
const { getOrCreateBoard } = await import("@/lib/db/helpers");
const { zonedToUtc } = await import("@/lib/recurrence");

const P = "REC DB";
const HOY = today();
const ids: string[] = [];
let prevActive: string | null = null;

type Sim = { id: string; ref: string; start: string; end: string; recurrence?: string[] | null; cancelledDates?: string[] };

async function simEvents(cardId: string): Promise<Sim[]> {
  const rows = await db.select().from(schema.settings).where(like(schema.settings.key, "sim_gcal_ev:%"));
  return rows.map((r) => JSON.parse(r.value) as Sim).filter((e) => e.ref === `card:${cardId}`);
}

const cardOf = async (id: string) => (await db.select().from(schema.cards).where(eq(schema.cards.id, id)))[0];
const occOf = (id: string) => db.select().from(schema.cardOccurrences).where(eq(schema.cardOccurrences.cardId, id));
const creditOf = (id: string) => db.select().from(schema.progressCredits).where(eq(schema.progressCredits.cardId, id));

function form(o: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
}

/** Serie diaria 22:00–22:10 con aviso, creada como desde «Nueva tarea». */
async function nuevaSerie(extra: Record<string, string> = {}, projectId?: string) {
  const res = await cards.createCardAction(
    form({
      title: `${P} ${ids.length + 1}`,
      dueDate: addDays(HOY, -5),
      startTime: "22:00",
      repeat: "1",
      repeatEvery: "1",
      repeatUntil: "",
      eventMinutes: "10",
      aviso: "1",
      avisoLead: "0",
      ...(projectId ? { projectId, columnKind: "proximo" } : {}),
      ...extra,
    })
  );
  ids.push(res!.id);
  return res!.id;
}

async function limpiar() {
  if (ids.length) {
    await db.delete(schema.cardReminders).where(inArray(schema.cardReminders.cardId, ids));
    await db.delete(schema.cardOccurrences).where(inArray(schema.cardOccurrences.cardId, ids));
    await db.delete(schema.progressCredits).where(inArray(schema.progressCredits.cardId, ids));
  }
  await db.delete(schema.cards).where(like(schema.cards.title, `${P}%`));
  await db.delete(schema.projects).where(like(schema.projects.title, `${P}%`));
  await db.delete(schema.settings).where(like(schema.settings.key, "sim_gcal_ev:%"));
  await setSetting("sim_gcal_falla_ocurrencia", "0");
}

beforeAll(async () => {
  prevActive = await getSetting("avisos_activos");
  await setSetting("avisos_activos", "1");
  await setSetting("sim_gcal_falla", "0");
});
beforeEach(limpiar);
afterAll(async () => {
  await limpiar();
  await setSetting("avisos_activos", prevActive ?? "0");
});

describe("crear una serie", () => {
  it("guarda la serie y la duración; Google recibe UN evento recurrente desde el inicio", async () => {
    const id = await nuevaSerie();
    const c = await cardOf(id);
    expect(c).toMatchObject({
      recurrence: "FREQ=DAILY;INTERVAL=1",
      recurrenceStart: addDays(HOY, -5),
      recurrenceUntil: null,
      eventMinutes: 10,
      dueDate: HOY, // la próxima pendiente, no el inicio
      completedAt: null,
    });
    const ev = await simEvents(id);
    expect(ev).toHaveLength(1);
    expect(ev[0].recurrence).toEqual(["RRULE:FREQ=DAILY;INTERVAL=1"]);
    expect(ev[0].start).toBe(`${addDays(HOY, -5)}T22:00:00`);
    expect(ev[0].end).toBe(`${addDays(HOY, -5)}T22:10:00`);
  });

  it("«Reparar avisos» y guardar de nuevo no duplican la serie", async () => {
    const id = await nuevaSerie();
    await repairAvisos();
    await repairAvisos();
    await cards.saveTaskAction(form({ id, title: `${P} editada`, dueDate: addDays(HOY, -5), startTime: "22:00", repeat: "1", repeatEvery: "1", repeatUntil: "", eventMinutes: "15" }));
    const ev = await simEvents(id);
    expect(ev).toHaveLength(1);
    expect(ev[0].end).toBe(`${addDays(HOY, -5)}T22:15:00`); // la duración nueva llega a Google
    expect((await cardOf(id)).dueDate).toBe(HOY);
  });
});

describe("completar una ocurrencia", () => {
  it("no borra la serie: avanza a mañana, guarda la ocurrencia y NO da crédito del Jardín", async () => {
    const id = await nuevaSerie();
    const res = await cards.completeCardAction(id, true);
    expect(res.recurring).toEqual({ date: HOY, nextDue: addDays(HOY, 1) });
    expect(res.progress).toBeUndefined();
    const c = await cardOf(id);
    expect(c.completedAt).toBeNull();
    expect(c.dueDate).toBe(addDays(HOY, 1));
    expect((await occOf(id)).map((o) => o.date)).toEqual([HOY]);
    expect(await creditOf(id)).toEqual([]);
    const ev = await simEvents(id);
    expect(ev).toHaveLength(1); // la serie sigue en Google
    // completada antes de su hora → solo esa ocurrencia se cancela en Google
    const before = zonedToUtc(HOY, "22:00").getTime() > Date.now();
    expect(ev[0].cancelledDates ?? []).toEqual(before ? [HOY] : []);
  });

  it("Deshacer devuelve la ocurrencia de hoy y la restaura en Google", async () => {
    const id = await nuevaSerie();
    await cards.completeCardAction(id, true);
    const undo = await cards.completeCardAction(id, false, null, null);
    expect(undo.recurring?.date).toBe(HOY);
    expect((await cardOf(id)).dueDate).toBe(HOY);
    expect(await occOf(id)).toEqual([]);
    expect((await simEvents(id))[0].cancelledDates ?? []).toEqual([]);
  });

  it("completar dos veces seguidas completa hoy y mañana (por adelantado), nunca la misma dos veces", async () => {
    const id = await nuevaSerie();
    await cards.completeCardAction(id, true);
    await cards.completeCardAction(id, true);
    expect((await occOf(id)).map((o) => o.date).sort()).toEqual([HOY, addDays(HOY, 1)]);
    expect((await cardOf(id)).dueDate).toBe(addDays(HOY, 2));
  });

  it("la última ocurrencia cierra la tarea, sin crédito, y el evento se conserva con su fin", async () => {
    const id = await nuevaSerie({ repeatUntil: HOY });
    const res = await cards.completeCardAction(id, true);
    expect(res.recurring).toEqual({ date: HOY, nextDue: null });
    expect((await cardOf(id)).completedAt).not.toBeNull();
    expect(await creditOf(id)).toEqual([]);
    expect(await simEvents(id)).toHaveLength(1);
  });

  it("arrastrar a Terminado en el tablero completa la ocurrencia y la tarjeta vuelve a su lista", async () => {
    const t = now();
    const projectId = `recdb-${crypto.randomUUID().slice(0, 8)}`;
    await db.insert(schema.projects).values({ id: projectId, title: `${P} proyecto`, createdAt: t, updatedAt: t });
    const boardId = await getOrCreateBoard(projectId);
    const id = await nuevaSerie({}, projectId);
    const before = await cardOf(id);
    const [done] = await db
      .select()
      .from(schema.columns)
      .where(and(eq(schema.columns.boardId, boardId), eq(schema.columns.kind, "terminado")));
    const res = await cards.moveCardAction({ cardId: id, toColumnId: done.id, orderedIds: [id] });
    expect(res.recurring?.nextDue).toBe(addDays(HOY, 1));
    const after = await cardOf(id);
    expect(after.columnId).toBe(before.columnId);
    expect(after.completedAt).toBeNull();
    expect(await creditOf(id)).toEqual([]);
  });
});

describe("días no completados", () => {
  it("se saltan: la tarea pasa a hoy sin marcar nada como hecho y sin tocar Google", async () => {
    const id = await nuevaSerie();
    await db.update(schema.cards).set({ dueDate: addDays(HOY, -3) }).where(eq(schema.cards.id, id));
    const evBefore = await simEvents(id);
    await rollRecurringCards();
    expect((await cardOf(id)).dueDate).toBe(HOY);
    expect(await occOf(id)).toEqual([]);
    expect(await simEvents(id)).toEqual(evBefore);
  });

  it("una serie que terminó sola se cierra al saltar", async () => {
    const id = await nuevaSerie({ dueDate: addDays(HOY, -5), repeatUntil: addDays(HOY, -2) });
    await rollRecurringCards();
    expect((await cardOf(id)).completedAt).not.toBeNull();
    expect(await creditOf(id)).toEqual([]);
  });
});

describe("terminar la serie", () => {
  it("termina desde hoy (UNTIL = ayer), conserva el historial y se puede deshacer", async () => {
    const id = await nuevaSerie();
    const r0 = await cards.endSeriesAction(id);
    expect((await cardOf(id)).recurrenceUntil).toBe(addDays(HOY, -1));
    await cards.restoreSeriesAction(id, r0.prev!);

    // si la de hoy ya estaba hecha, es historial: la serie termina HOY
    await cards.completeCardAction(id, true);
    const r = await cards.endSeriesAction(id);
    expect(r.ok).toBe(true);
    const c = await cardOf(id);
    expect(c.recurrenceUntil).toBe(HOY);
    expect(c.completedAt).not.toBeNull();
    expect((await occOf(id)).map((o) => o.date)).toEqual([HOY]); // el historial se conserva
    const ev = await simEvents(id);
    expect(ev).toHaveLength(1); // el evento sigue: las pasadas quedan en Google
    expect(ev[0].recurrence?.[0]).toMatch(/^RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=\d{8}T\d{6}Z$/);
    expect(await creditOf(id)).toEqual([]);

    await cards.restoreSeriesAction(id, r.prev!);
    const back = await cardOf(id);
    expect(back.recurrenceUntil).toBeNull();
    expect(back.completedAt).toBeNull();
    expect((await simEvents(id))[0].recurrence).toEqual(["RRULE:FREQ=DAILY;INTERVAL=1"]);
  });

  it("una serie que aún no empezaba se quita de Google al terminarla", async () => {
    const id = await nuevaSerie({ dueDate: addDays(HOY, 3) });
    expect(await simEvents(id)).toHaveLength(1);
    await cards.endSeriesAction(id);
    expect(await simEvents(id)).toHaveLength(0);
  });
});

describe("compatibilidad", () => {
  it("una tarea normal sigue igual: aviso único de 15 min y su punto del Jardín", async () => {
    await db.delete(schema.progressCredits);
    await db.delete(schema.gardenRewards);
    const res = await cards.createCardAction(
      form({ title: `${P} normal`, dueDate: addDays(HOY, 1), startTime: "10:00", aviso: "1", avisoLead: "0" })
    );
    ids.push(res!.id);
    const ev = await simEvents(res!.id);
    expect(ev).toHaveLength(1);
    expect(ev[0].recurrence ?? null).toBeNull();
    expect(ev[0].end).toBe(`${addDays(HOY, 1)}T10:15:00`);
    const done = await cards.completeCardAction(res!.id, true);
    expect(done.recurring).toBeUndefined();
    expect(done.progress?.delta).toBe(1);
    expect(await simEvents(res!.id)).toHaveLength(0); // completar una tarea normal sí quita su aviso
    await db.delete(schema.progressCredits);
    await db.delete(schema.gardenRewards);
  });

  it("convertir un aviso único en serie reemplaza el evento (no deja dos)", async () => {
    const res = await cards.createCardAction(
      form({ title: `${P} a serie`, dueDate: HOY, startTime: "21:00", aviso: "1", avisoLead: "10" })
    );
    const id = res!.id;
    ids.push(id);
    await cards.saveTaskAction(form({ id, dueDate: HOY, startTime: "21:00", repeat: "1", repeatEvery: "2", repeatUntil: "" }));
    const ev = await simEvents(id);
    expect(ev).toHaveLength(1);
    expect(ev[0].recurrence).toEqual(["RRULE:FREQ=DAILY;INTERVAL=2"]);
    // y de vuelta a tarea normal
    await cards.saveTaskAction(form({ id, dueDate: HOY, startTime: "21:00", repeat: "0" }));
    const back = await simEvents(id);
    expect(back).toHaveLength(1);
    expect(back[0].recurrence ?? null).toBeNull();
    expect((await cardOf(id)).recurrence).toBeNull();
  });
});

describe("cancelaciones tras actualizar la serie (Google las descarta al cambiar el maestro)", () => {
  const MAN = addDays(HOY, 1);
  const editar = (id: string, o: Record<string, string>) =>
    cards.saveTaskAction(
      form({ id, dueDate: MAN, startTime: "11:00", repeat: "1", repeatEvery: "1", repeatUntil: "", eventMinutes: "10", ...o })
    );
  const filaAviso = async (id: string) =>
    (await db.select().from(schema.cardReminders).where(eq(schema.cardReminders.cardId, id)))[0];
  const ocurrencia = async (id: string, date: string) =>
    (await db.select().from(schema.cardOccurrences).where(and(eq(schema.cardOccurrences.cardId, id), eq(schema.cardOccurrences.date, date))))[0];

  /** Serie desde mañana 11:00 con la de mañana completada por adelantado. */
  async function serieConMananaHecha() {
    const id = await nuevaSerie({ dueDate: MAN, startTime: "11:00" });
    const r = await cards.completeCardAction(id, true);
    expect(r.recurring?.date).toBe(MAN);
    expect((await simEvents(id))[0].cancelledDates).toEqual([MAN]);
    expect((await ocurrencia(id, MAN)).gcalCancelled).toBe(true);
    return id;
  }

  it("el simulador, como Google, no conserva solo las cancelaciones al actualizar el maestro", async () => {
    const { calendarPort } = await import("@/lib/avisos/gcal");
    const { avisoEventBody, desiredAviso } = await import("@/lib/avisos/logic");
    const id = await serieConMananaHecha();
    const row = await filaAviso(id);
    const card = await cardOf(id);
    const body = avisoEventBody(card, desiredAviso(card, row)!, "https://x");
    await calendarPort().update(row.calendarId!, row.gcalEventId!, body); // update directo, sin syncAviso
    expect((await simEvents(id))[0].cancelledDates).toEqual([]);
  });

  it("cambiar 11:00 → 12:00: la ocurrencia completada sigue cancelada; Deshacer la restaura", async () => {
    const id = await serieConMananaHecha();
    const r = await editar(id, { startTime: "12:00" });
    expect(r.avisoError).toBeUndefined();
    const ev = (await simEvents(id))[0];
    expect(ev.start).toBe(`${MAN}T12:00:00`);
    expect(ev.cancelledDates).toEqual([MAN]); // reaplicada por syncAviso con la hora nueva
    expect((await filaAviso(id)).lastError).toBeNull();

    await cards.completeCardAction(id, false, null, null);
    expect((await simEvents(id))[0].cancelledDates).toEqual([]);
    expect(await ocurrencia(id, MAN)).toBeUndefined();
    expect((await cardOf(id)).dueDate).toBe(MAN);
  });

  it("cambiar la duración también conserva la cancelación", async () => {
    const id = await serieConMananaHecha();
    const r = await editar(id, { eventMinutes: "15" });
    expect(r.avisoError).toBeUndefined();
    const ev = (await simEvents(id))[0];
    expect(ev.end).toBe(`${MAN}T11:15:00`);
    expect(ev.cancelledDates).toEqual([MAN]);
  });

  it("una fecha que ya no pertenece a la serie nueva no se intenta cancelar", async () => {
    const id = await serieConMananaHecha();
    // si se intentara cancelar alguna ocurrencia, fallaría
    await setSetting("sim_gcal_falla_ocurrencia", "1");
    const r = await editar(id, { dueDate: addDays(MAN, 1) }); // la serie empieza un día después
    expect(r.avisoError).toBeUndefined();
    expect((await filaAviso(id)).lastError).toBeNull();
    expect((await simEvents(id))[0].cancelledDates).toEqual([]);
    expect((await ocurrencia(id, MAN)).gcalCancelled).toBe(true); // el historial no se toca
  });

  it("si no se puede reaplicar: last_error, no cuenta como sincronizado y «Reparar avisos» lo arregla", async () => {
    const id = await serieConMananaHecha();
    const before = (await filaAviso(id)).lastSyncedAt;
    await setSetting("sim_gcal_falla_ocurrencia", "1");
    const r = await editar(id, { startTime: "12:00" });
    expect(r.avisoError).toMatch(/no se pudo volver a quitar de Google la ocurrencia ya hecha del/);
    const fila = await filaAviso(id);
    expect(fila.lastError).toMatch(/Reparar avisos/);
    expect(fila.lastSyncedAt).toBe(before); // no se marca como sincronizado
    expect((await ocurrencia(id, MAN)).gcalCancelled).toBe(true);
    expect((await simEvents(id))[0].cancelledDates).toEqual([]);
    const { avisoStateFor } = await import("@/lib/avisos/sync");
    expect((await avisoStateFor(id))?.synced).toBe(false);

    await setSetting("sim_gcal_falla_ocurrencia", "0");
    const rep = await repairAvisos();
    expect(rep.fallidos).toBe(0);
    expect((await filaAviso(id)).lastError).toBeNull();
    expect((await simEvents(id))[0].cancelledDates).toEqual([MAN]);
    expect((await avisoStateFor(id))?.synced).toBe(true);
  });
});
