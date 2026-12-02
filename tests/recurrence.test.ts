import { describe, expect, it } from "vitest";
import {
  addMinutesToTime,
  dueAfterCompleting,
  endTimeOf,
  firstOnOrAfter,
  firstPending,
  fitsInDay,
  isOccurrence,
  nextOccurrence,
  normalizeEventMinutes,
  normalizeInterval,
  occurrencesBetween,
  parseRule,
  rolledDue,
  rruleLine,
  ruleText,
  seriesColumns,
  seriesFromForm,
  seriesOf,
  seriesProblem,
  untilUtc,
  zonedToUtc,
  type Series,
} from "../src/lib/recurrence";
import { avisoEventBody, avisoInPast, desiredAviso } from "../src/lib/avisos/logic";
import { taskOccurrences, visibleRange, type CalendarCard } from "../src/lib/calendar-occurrences";

/* Tareas recurrentes (dic 2026): reglas, saltos, Google y calendario. */

const daily = (start: string, until: string | null = null, interval = 1): Series => ({
  rule: { freq: "DAILY", interval },
  start,
  until,
});

describe("reglas admitidas", () => {
  it("solo diaria / cada N días (1–30)", () => {
    expect(parseRule("FREQ=DAILY;INTERVAL=1")).toEqual({ freq: "DAILY", interval: 1 });
    expect(parseRule("FREQ=DAILY;INTERVAL=30")).toEqual({ freq: "DAILY", interval: 30 });
    expect(parseRule("FREQ=DAILY;INTERVAL=31")).toBeNull();
    expect(parseRule("FREQ=DAILY;INTERVAL=0")).toBeNull();
    expect(parseRule("FREQ=WEEKLY;INTERVAL=1")).toBeNull();
    expect(parseRule("FREQ=DAILY;INTERVAL=1;COUNT=3")).toBeNull();
    expect(parseRule(null)).toBeNull();
    expect(ruleText(2)).toBe("FREQ=DAILY;INTERVAL=2");
    expect(normalizeInterval("3")).toBe(3);
    expect(normalizeInterval("2.5")).toBeNull();
    expect(normalizeInterval(0)).toBeNull();
  });
});

describe("ocurrencias", () => {
  it("expande solo el rango pedido, con inicio y fin a mitad de rango", () => {
    expect(occurrencesBetween(daily("2026-12-03", "2026-12-05"), "2026-12-01", "2026-12-31")).toEqual([
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
    ]);
    // serie larga sin fin: solo las del rango, nunca la serie entera
    expect(occurrencesBetween(daily("2020-01-01"), "2026-12-30", "2027-01-02")).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
  });

  it("cada 2 días se alinea con el inicio, no con el rango", () => {
    expect(occurrencesBetween(daily("2026-12-01", null, 2), "2026-12-02", "2026-12-08")).toEqual([
      "2026-12-03",
      "2026-12-05",
      "2026-12-07",
    ]);
    expect(isOccurrence(daily("2026-12-01", null, 2), "2026-12-04")).toBe(false);
    expect(isOccurrence(daily("2026-12-01", null, 2), "2026-12-05")).toBe(true);
    expect(firstOnOrAfter(daily("2026-12-01", null, 2), "2026-12-02")).toBe("2026-12-03");
    expect(nextOccurrence(daily("2026-12-01", null, 2), "2026-12-03")).toBe("2026-12-05");
  });

  it("la serie terminada no tiene siguiente", () => {
    expect(firstOnOrAfter(daily("2026-12-01", "2026-12-05"), "2026-12-06")).toBeNull();
    expect(nextOccurrence(daily("2026-12-01", "2026-12-05"), "2026-12-05")).toBeNull();
  });

  it("cruza meses y años bisiestos", () => {
    expect(occurrencesBetween(daily("2028-02-27"), "2028-02-27", "2028-03-01")).toEqual([
      "2028-02-27",
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
    ]);
  });
});

describe("completar y saltar", () => {
  const s = daily("2026-11-20");
  const HOY = "2026-12-01";

  it("completar la de hoy deja pendiente la de mañana (la serie sigue)", () => {
    expect(dueAfterCompleting(s, HOY, HOY)).toBe("2026-12-02");
  });

  it("completar por adelantado la de mañana deja la de pasado mañana", () => {
    expect(dueAfterCompleting(s, "2026-12-02", HOY)).toBe("2026-12-03");
  });

  it("los días no completados se saltan: nunca vuelve al pasado", () => {
    expect(dueAfterCompleting(s, "2026-11-25", HOY)).toBe(HOY);
    expect(rolledDue(s, "2026-11-25", HOY)).toBe(HOY);
    expect(rolledDue(s, HOY, HOY)).toBeUndefined(); // ya está al día
    expect(rolledDue(s, "2026-12-05", HOY)).toBeUndefined();
    expect(rolledDue(daily("2026-11-01", "2026-11-30"), "2026-11-28", HOY)).toBeNull(); // la serie terminó
  });

  it("cada 3 días: saltar lleva a la siguiente ocurrencia real", () => {
    const s3 = daily("2026-11-20", null, 3); // 20, 23, 26, 29, 2 dic…
    expect(rolledDue(s3, "2026-11-26", HOY)).toBe("2026-12-02");
  });

  it("la última ocurrencia cierra la serie", () => {
    expect(dueAfterCompleting(daily("2026-11-20", HOY), HOY, HOY)).toBeNull();
  });

  it("no revive ocurrencias ya completadas", () => {
    expect(firstPending(s, HOY, new Set([HOY, "2026-12-02"]))).toBe("2026-12-03");
  });
});

describe("formulario", () => {
  const fd = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };

  it("lee «Repetir» y valida", () => {
    expect(seriesFromForm(fd({}))).toBeUndefined();
    expect(seriesFromForm(fd({ repeat: "0" }))).toEqual({ interval: null, start: null, until: null });
    const ok = seriesFromForm(fd({ repeat: "1", repeatEvery: "2", dueDate: "2026-12-01", repeatUntil: "" }));
    expect(ok).toEqual({ interval: 2, start: "2026-12-01", until: null });
    expect(seriesProblem(ok, "11:00", 10)).toBeNull();
    expect(seriesProblem(seriesFromForm(fd({ repeat: "1", repeatEvery: "0", dueDate: "2026-12-01" })), null, null)).toMatch(/cada cuántos/);
    expect(seriesProblem(seriesFromForm(fd({ repeat: "1", repeatEvery: "1" })), null, null)).toMatch(/inicio/);
    expect(
      seriesProblem(seriesFromForm(fd({ repeat: "1", repeatEvery: "1", dueDate: "2026-12-05", repeatUntil: "2026-12-01" })), null, null)
    ).toMatch(/antes de empezar/);
    expect(seriesProblem(undefined, "23:55", 10)).toMatch(/medianoche/);
  });

  it("la fecha pendiente de una serie nueva es la primera desde hoy", () => {
    expect(seriesColumns({ interval: 1, start: "2026-11-01", until: null }, "2026-12-01")).toEqual({
      recurrence: "FREQ=DAILY;INTERVAL=1",
      recurrenceStart: "2026-11-01",
      recurrenceUntil: null,
      dueDate: "2026-12-01",
    });
    expect(seriesColumns({ interval: null, start: null, until: null }, "2026-12-01")).toEqual({
      recurrence: null,
      recurrenceStart: null,
      recurrenceUntil: null,
    });
  });
});

describe("duración", () => {
  it("valida 1–720 y no cruza la medianoche", () => {
    expect(normalizeEventMinutes("10")).toBe(10);
    expect(normalizeEventMinutes("")).toBeNull();
    expect(normalizeEventMinutes(0)).toBeNull();
    expect(normalizeEventMinutes(721)).toBeNull();
    expect(addMinutesToTime("11:00", 10)).toEqual({ time: "11:10", dayOffset: 0 });
    expect(endTimeOf("17:00", 15)).toBe("17:15");
    expect(endTimeOf("17:00", null)).toBeNull();
    expect(fitsInDay("23:50", 10)).toBe(true);
    expect(fitsInDay("23:55", 10)).toBe(false);
  });
});

describe("hora de México → UTC (Google)", () => {
  it("UNTIL es el fin del último día en México, en UTC", () => {
    expect(zonedToUtc("2026-12-01", "11:00").toISOString()).toBe("2026-12-01T17:00:00.000Z");
    expect(untilUtc("2026-12-31")).toBe("20270101T055959Z");
  });

  it("RRULE diaria con y sin fin", () => {
    expect(rruleLine(daily("2026-12-01"))).toBe("RRULE:FREQ=DAILY;INTERVAL=1");
    expect(rruleLine(daily("2026-12-01", "2026-12-31", 2))).toBe("RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20270101T055959Z");
  });
});

describe("aviso de una serie en Google", () => {
  const URL = "https://mafer-os-app.vercel.app";
  const base = {
    id: "s1",
    title: "Medicina",
    dueDate: "2026-12-03", // próxima pendiente: NO es el inicio del evento
    startTime: "11:00",
    completedAt: null,
    archived: false,
    recurrence: "FREQ=DAILY;INTERVAL=1",
    recurrenceStart: "2026-11-20",
    recurrenceUntil: null,
    eventMinutes: 10,
  };
  const row = { leadMinutes: 0 };

  it("UN evento que empieza en el inicio fijo de la serie, con su duración", () => {
    const when = desiredAviso(base, row)!;
    expect(when.date).toBe("2026-11-20");
    const b = avisoEventBody(base, when, URL);
    expect(b.start).toEqual({ dateTime: "2026-11-20T11:00:00", timeZone: "America/Mexico_City" });
    expect(b.end).toEqual({ dateTime: "2026-11-20T11:10:00", timeZone: "America/Mexico_City" });
    expect(b.recurrence).toEqual(["RRULE:FREQ=DAILY;INTERVAL=1"]);
    expect(b.extendedProperties.private).toEqual({ maferOsRef: "card:s1", maferOsAviso: "1" });
  });

  it("completar la tarea (serie cerrada) NO borra el evento: queda con su UNTIL", () => {
    const closed = { ...base, completedAt: "2026-12-01T18:00:00Z", recurrenceUntil: "2026-11-30" };
    const when = desiredAviso(closed, row)!;
    expect(when).not.toBeNull();
    expect(avisoEventBody(closed, when, URL).recurrence).toEqual(["RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=20261201T055959Z"]);
  });

  it("archivar o cancelar antes de empezar sí lo quita", () => {
    expect(desiredAviso({ ...base, archived: true }, row)).toBeNull();
    expect(desiredAviso({ ...base, recurrenceUntil: "2026-11-19" }, row)).toBeNull();
  });

  it("una serie solo «ya pasó» cuando terminó", () => {
    expect(avisoInPast(desiredAviso(base, row)!, "2026-12-01")).toBe(false);
    expect(avisoInPast(desiredAviso({ ...base, recurrenceUntil: "2026-11-25" }, row)!, "2026-12-01")).toBe(true);
  });

  it("las tareas normales siguen igual: 15 min por defecto, sin recurrence", () => {
    const one = { ...base, recurrence: null, recurrenceStart: null, eventMinutes: null };
    const when = desiredAviso(one, row)!;
    expect(when).toEqual({ date: "2026-12-03", time: "11:00", lead: 0, minutes: 15 });
    const b = avisoEventBody(one, when, URL);
    expect(b.end.dateTime).toBe("2026-12-03T11:15:00");
    expect(b.recurrence).toBeUndefined();
  });

  it("seriesOf ignora reglas no admitidas", () => {
    expect(seriesOf({ recurrence: "FREQ=WEEKLY;INTERVAL=1", recurrenceStart: "2026-12-01", recurrenceUntil: null })).toBeNull();
  });
});

describe("/calendario: todas las ocurrencias del rango", () => {
  const HOY = "2026-12-10";
  const serie: CalendarCard = {
    id: "s1",
    title: "Medicina",
    dueDate: "2026-12-11",
    startTime: "11:00",
    projectId: null,
    completedAt: null,
    recurrence: "FREQ=DAILY;INTERVAL=1",
    recurrenceStart: "2026-12-01",
    recurrenceUntil: null,
    eventMinutes: 10,
  };
  const normal: CalendarCard = { ...serie, id: "n1", title: "Normal", recurrence: null, recurrenceStart: null, eventMinutes: null };

  it("rangos de Mes, Semana, Día y Agenda", () => {
    expect(visibleRange("mes", "2026-12-10", HOY)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(visibleRange("semana", "2026-12-10", HOY)).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(visibleRange("dia", "2026-12-10", HOY)).toEqual({ from: "2026-12-10", to: "2026-12-10" });
    expect(visibleRange("agenda", "2026-12-20", HOY)).toEqual({ from: "2026-12-10", to: "2027-01-08" });
    expect(visibleRange("mes", "2028-02-05", HOY).to).toBe("2028-02-29");
  });

  it("expande la serie (hecha / no hecha / pendiente) y deja la tarea normal igual", () => {
    const occ = taskOccurrences(
      [serie, normal],
      [{ cardId: "s1", date: "2026-12-09" }, { cardId: "s1", date: "2026-12-10" }],
      { from: "2026-12-07", to: "2026-12-13" },
      HOY
    );
    const s = occ.filter((o) => o.recurring);
    expect(s.map((o) => o.date)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(s.map((o) => o.status)).toEqual(["no-hecha", "no-hecha", "hecha", "hecha", "pendiente", "pendiente", "pendiente"]);
    expect(new Set(s.map((o) => o.id)).size).toBe(7); // ids únicos
    expect(s[0]).toMatchObject({ id: "c-s1@2026-12-07", time: "11:00", endTime: "11:10" });
    const n = occ.filter((o) => !o.recurring);
    expect(n).toEqual([expect.objectContaining({ id: "c-n1", date: "2026-12-11", endTime: null })]);
  });

  it("una serie terminada conserva su historial y no muestra futuras", () => {
    const ended = { ...serie, completedAt: "2026-12-10T12:00:00Z", recurrenceUntil: "2026-12-09" };
    const occ = taskOccurrences([ended], [], { from: "2026-12-07", to: "2026-12-13" }, HOY);
    expect(occ.map((o) => o.date)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
  });

  it("una tarea normal completada ya no aparece (como antes)", () => {
    expect(taskOccurrences([{ ...normal, completedAt: "x" }], [], { from: "2026-12-01", to: "2026-12-31" }, HOY)).toEqual([]);
  });
});
