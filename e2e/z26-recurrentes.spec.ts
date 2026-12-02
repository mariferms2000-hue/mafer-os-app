import { test, expect, type Page } from "@playwright/test";
import fs from "fs";
import path from "path";
import { PASSWORD } from "./lib/credentials";
import { run, q } from "./lib/test-db";

/* Tareas recurrentes (dic 2026): una serie diaria 11:00–11:10 con aviso, de
 * principio a fin en el navegador. Google SIMULADO (GOOGLE_SIMULATED=1): los
 * «eventos» son filas sim_gcal_ev:* de la base de pruebas. */

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

const QA_DIR = path.join(__dirname, "..", "docs", "qa", "recurrentes");
const P = "SERIE E2E";
const TITLE = `${P} Medicina`;

function hoyMx(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());
}
function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
const HOY = hoyMx();
const AYER = addDays(HOY, -1);
const MANANA = addDays(HOY, 1);

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  const confirm = page.getByLabel(/confirma/i);
  if (await confirm.count()) await confirm.fill(PASSWORD);
  await page.getByRole("button", { name: /entrar|crear|empezar/i }).click();
  await page.waitForURL("/");
}

type Sim = { id: string; calendarId: string; start: string; end: string; ref: string; recurrence?: string[] | null; cancelledDates?: string[] };
async function seriesEvents(cardId: string): Promise<Sim[]> {
  const rows = await q<{ value: string }>("SELECT value FROM settings WHERE key LIKE 'sim_gcal_ev:%'");
  return rows.map((r) => JSON.parse(r.value) as Sim).filter((e) => e.ref === `card:${cardId}`);
}
async function cardRow(id: string) {
  const r = await q<{ due_date: string; completed_at: string | null; recurrence: string | null; recurrence_start: string | null; recurrence_until: string | null; event_minutes: number | null }>(
    `SELECT due_date, completed_at, recurrence, recurrence_start, recurrence_until, event_minutes FROM cards WHERE id = '${id}'`
  );
  return r[0];
}
async function cardId(): Promise<string> {
  const r = await q<{ id: string }>(`SELECT id FROM cards WHERE title = '${TITLE}'`);
  expect(r).toHaveLength(1);
  return r[0].id;
}
const occ = (id: string, date: string) => `occ-c-${id}@${date}`;

async function limpiar() {
  await run(`DELETE FROM card_occurrences WHERE card_id IN (SELECT id FROM cards WHERE title LIKE '${P}%')`);
  await run(`DELETE FROM progress_credits WHERE card_id IN (SELECT id FROM cards WHERE title LIKE '${P}%')`);
  await run(`DELETE FROM card_reminders WHERE card_id IN (SELECT id FROM cards WHERE title LIKE '${P}%')`);
  await run(`DELETE FROM cards WHERE title LIKE '${P}%'`);
  await run(`DELETE FROM settings WHERE key LIKE 'sim_gcal%' OR key IN ('google_avisos_calendar_id')`);
}

test.beforeAll(async () => {
  await limpiar();
  await run(
    "INSERT INTO settings (key, value, updated_at) VALUES ('avisos_activos', '1', now()::text) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
  );
});
test.afterAll(async () => {
  await limpiar();
  await run("DELETE FROM settings WHERE key = 'avisos_activos'");
});

test("crear una serie diaria 11:00–11:10 con aviso: un solo evento recurrente en Google", async ({ page }) => {
  await login(page);
  await page.goto("/tareas");
  await page.getByTestId("new-task").click();
  await page.getByTestId("new-task-title").fill(TITLE);
  await page.getByTestId("new-task-more").click();
  await page.getByTestId("new-task-date").fill(AYER);
  await page.getByTestId("new-task-time").fill("11:00");
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("event-minutes").getByRole("radio", { name: "10 min" }).click();
  await expect(dialog.getByTestId("event-minutes-hint")).toHaveText("Bloque de 11:00 a 11:10.");
  await dialog.getByTestId("repeat-switch").click();
  await expect(dialog.getByTestId("repeat-switch")).toHaveText(/Se repite: cada día/);
  await dialog.getByTestId("aviso-switch").click();
  fs.mkdirSync(QA_DIR, { recursive: true });
  await dialog.screenshot({ path: path.join(QA_DIR, "01-nueva-serie.png") });
  await page.getByTestId("new-task-save").click();
  await expect(page.getByText("Tarea creada ✓")).toBeVisible({ timeout: 15_000 });

  const id = await cardId();
  expect(await cardRow(id)).toMatchObject({
    recurrence: "FREQ=DAILY;INTERVAL=1",
    recurrence_start: AYER,
    recurrence_until: null,
    event_minutes: 10,
    due_date: HOY, // ayer se saltó: la próxima pendiente es hoy
    completed_at: null,
  });
  const ev = await seriesEvents(id);
  expect(ev).toHaveLength(1);
  expect(ev[0]).toMatchObject({
    calendarId: "sim-avisos",
    start: `${AYER}T11:00:00`,
    end: `${AYER}T11:10:00`,
    recurrence: ["RRULE:FREQ=DAILY;INTERVAL=1"],
  });

  // Tareas muestra la tarea UNA vez (la próxima ocurrencia), no una por día
  await page.goto("/tareas");
  await expect(page.getByText(TITLE, { exact: true })).toHaveCount(1);
});

test("/calendario muestra todas las ocurrencias en Mes, Semana, Día y Agenda", async ({ page }) => {
  await login(page);
  const id = await cardId();

  // Semana: los 7 días desde ayer en adelante dentro de la semana visible
  await page.goto(`/calendario?vista=semana&fecha=${HOY}`);
  await expect(page.getByTestId(occ(id, HOY))).toBeVisible();
  await expect(page.getByTestId(occ(id, AYER))).toHaveAttribute("data-status", "no-hecha");
  await expect(page.getByTestId(occ(id, HOY))).toHaveAttribute("data-status", "pendiente");
  await expect(page.getByTestId(occ(id, HOY))).toContainText("11:00–11:10");
  await page.screenshot({ path: path.join(QA_DIR, "02-semana.png"), fullPage: true });

  // Mes: una por cada día del mes desde el inicio de la serie
  await page.goto(`/calendario?vista=mes&fecha=${HOY}`);
  const monthStart = `${HOY.slice(0, 7)}-01`;
  const [y, m] = HOY.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstShown = AYER > monthStart ? AYER : monthStart;
  const expected = lastDay - Number(firstShown.slice(8)) + 1;
  await expect(page.locator(`[data-testid^="occ-c-${id}@"]`)).toHaveCount(expected);
  await page.screenshot({ path: path.join(QA_DIR, "03-mes.png"), fullPage: true });

  // Día
  await page.goto(`/calendario?vista=dia&fecha=${MANANA}`);
  await expect(page.getByTestId("day-view").getByTestId(occ(id, MANANA))).toContainText("11:00–11:10");

  // Agenda: 30 días desde hoy → 30 ocurrencias
  await page.goto(`/calendario?vista=agenda`);
  await expect(page.locator(`[data-testid^="occ-c-${id}@"]`)).toHaveCount(30);

  // ninguna fila por ocurrencia en la base: todo es virtual
  expect(await q(`SELECT 1 FROM card_occurrences WHERE card_id = '${id}'`)).toHaveLength(0);
  expect(await q(`SELECT 1 FROM cards WHERE title = '${TITLE}'`)).toHaveLength(1);
});

test("marcar hecha la de hoy no borra la serie; Deshacer la devuelve", async ({ page }) => {
  await login(page);
  const id = await cardId();

  // abrir desde una ocurrencia del calendario abre la tarea de la serie
  await page.goto(`/calendario?vista=dia&fecha=${HOY}`);
  await page.getByTestId("day-view").getByTestId(occ(id, HOY)).click();
  const detail = page.getByTestId("card-detail");
  await expect(detail.getByTestId("card-complete")).toHaveText(/Marcar hecha/);
  await detail.getByTestId("card-complete").click();
  const toast = page.locator('[role="status"]').filter({ hasText: "La serie sigue" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await expect(toast).not.toContainText("Progreso"); // sin crédito del Jardín

  let row = await cardRow(id);
  expect(row.completed_at).toBeNull();
  expect(row.due_date).toBe(MANANA);
  expect(await q(`SELECT date FROM card_occurrences WHERE card_id = '${id}'`)).toEqual([{ date: HOY }]);
  expect(await q(`SELECT 1 FROM progress_credits WHERE card_id = '${id}'`)).toHaveLength(0);
  expect(await seriesEvents(id)).toHaveLength(1); // la serie sigue en Google

  await page.goto(`/calendario?vista=semana&fecha=${HOY}`);
  await expect(page.getByTestId(occ(id, HOY))).toHaveAttribute("data-status", "hecha");
  await expect(page.getByTestId(occ(id, MANANA))).toHaveAttribute("data-status", "pendiente");
  await page.screenshot({ path: path.join(QA_DIR, "04-semana-hecha.png"), fullPage: true });

  // Deshacer desde el toast
  await page.goto(`/?abrir=${id}`);
  await page.getByTestId("card-detail").getByTestId("card-complete").click();
  await page.locator('[role="status"]').filter({ hasText: "La serie sigue" }).getByRole("button", { name: "Deshacer" }).click();
  await expect.poll(async () => (await cardRow(id)).due_date).toBe(MANANA);
  // se deshizo el segundo completado (mañana): hoy sigue hecha
  expect(await q(`SELECT date FROM card_occurrences WHERE card_id = '${id}'`)).toEqual([{ date: HOY }]);
  // Google se actualiza al final de la acción: se espera a que quede restaurada
  await expect.poll(async () => (await seriesEvents(id))[0].cancelledDates ?? []).not.toContain(MANANA);
  row = await cardRow(id);
  expect(row.completed_at).toBeNull();
});

test("cambiar la duración actualiza la misma serie en Google", async ({ page }) => {
  await login(page);
  const id = await cardId();
  const before = await seriesEvents(id);
  await page.goto(`/?abrir=${id}`);
  const detail = page.getByTestId("card-detail");
  await expect(detail.getByTestId("card-due-input")).toHaveValue(AYER); // la fecha es el inicio de la serie
  await detail.getByTestId("event-minutes").getByRole("radio", { name: "15 min" }).click();
  await detail.getByTestId("card-save").click();
  // guardar una serie encadena varias consultas a Supabase: desde la Mac (~95 ms c/u) pasa de 5 s
  await expect(page.getByText("Tarea actualizada ✓")).toBeVisible({ timeout: 15_000 });
  const ev = await seriesEvents(id);
  expect(ev).toHaveLength(1);
  expect(ev[0].id).toBe(before[0].id);
  expect(ev[0].end).toBe(`${AYER}T11:15:00`);
  expect((await cardRow(id)).due_date).toBe(MANANA); // editar no revive la de hoy (ya hecha)
});

test("terminar la serie desde hoy conserva el pasado y quita el futuro", async ({ page }) => {
  await login(page);
  const id = await cardId();
  await page.goto(`/?abrir=${id}`);
  await page.getByTestId("card-detail").getByTestId("end-series").click();
  await expect(page.getByText("Serie terminada desde hoy. Las ocurrencias pasadas se conservan.")).toBeVisible({ timeout: 15_000 });

  const row = await cardRow(id);
  expect(row.recurrence_until).toBe(HOY); // la de hoy ya estaba hecha: es historial
  expect(row.completed_at).not.toBeNull();
  expect(await q(`SELECT 1 FROM progress_credits WHERE card_id = '${id}'`)).toHaveLength(0);
  const ev = await seriesEvents(id);
  expect(ev).toHaveLength(1);
  expect(ev[0].recurrence?.[0]).toMatch(/^RRULE:FREQ=DAILY;INTERVAL=1;UNTIL=\d{8}T055959Z$/);

  await page.goto(`/calendario?vista=semana&fecha=${HOY}`);
  await expect(page.getByTestId(occ(id, AYER))).toHaveAttribute("data-status", "no-hecha"); // el pasado se conserva
  await expect(page.getByTestId(occ(id, HOY))).toHaveAttribute("data-status", "hecha");
  await expect(page.getByTestId(occ(id, MANANA))).toHaveCount(0);
  await page.screenshot({ path: path.join(QA_DIR, "05-serie-terminada.png"), fullPage: true });
});
