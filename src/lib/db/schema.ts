import { pgTable, text, integer, boolean, jsonb, index, primaryKey } from "drizzle-orm/pg-core";

/** Clave-valor para configuración local: hash de contraseña, nombre, energía del día,
 *  tokens de Google (solo servidor), estado del onboarding. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const projects = pgTable("projects", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").default(""),
  objective: text("objective").default(""),
  area: text("area").default("personal"), // personal | profesional | aprendizaje | familia
  status: text("status").notNull().default("activo"), // activo | pausado | esperando | terminado | archivado
  priority: text("priority").default("media"), // baja | media | alta
  health: text("health").default("bien"), // bien | atencion | riesgo
  nextAction: text("next_action").default(""), // texto heredado; si hay tarjeta vinculada, manda la tarjeta
  nextActionCardId: text("next_action_card_id"), // la siguiente acción como TAREA REAL (sin FK: se valida en código)
  resumeNote: text("resume_note").default(""), // «Contexto para retomar» editado a mano
  startDate: text("start_date"),
  targetDate: text("target_date"),
  color: text("color").default("sage"),
  icon: text("icon").default("folder"),
  links: jsonb("links").$type<{ label: string; url: string }[]>().default([]),
  notes: text("notes").default(""),
  isStarter: boolean("is_starter").default(false),
  archived: boolean("archived").default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const boards = pgTable("boards", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  title: text("title").notNull().default("Tablero"),
  prefs: jsonb("prefs").$type<{ density?: string }>().default({}),
});

export const columns = pgTable("columns", {
  id: text("id").primaryKey(),
  boardId: text("board_id").notNull().references(() => boards.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  kind: text("kind").notNull().default("custom"), // backlog|proximo|proceso|esperando|bloqueado|despues|terminado|custom
  position: integer("position").notNull().default(0),
});

export type ChecklistItem = { id: string; text: string; done: boolean };

export const cards = pgTable("cards", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").default(""),
  projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
  boardId: text("board_id").references(() => boards.id, { onDelete: "cascade" }),
  columnId: text("column_id").references(() => columns.id, { onDelete: "set null" }),
  position: integer("position").notNull().default(0),
  type: text("type").notNull().default("tarea"), // tarea|idea|pregunta|decision|recurso|aprendizaje|seguimiento
  priority: text("priority").default("media"),
  duration: text("duration"), // under_10|ten_to_30|thirty_to_60|over_60|null (sin estimar) — ver src/lib/estimates.ts
  energy: text("energy"), // low|medium|high|null (sin estimar) — energía REQUERIDA por la tarea, no la del día
  dueDate: text("due_date"),
  startTime: text("start_time"), // HH:MM
  reminder: text("reminder"), // none | gcal-timed | gcal-allday
  nextAction: text("next_action").default(""),
  blockedReason: text("blocked_reason").default(""),
  waitingFor: text("waiting_for").default(""),
  tags: jsonb("tags").$type<string[]>().default([]),
  checklist: jsonb("checklist").$type<ChecklistItem[]>().default([]),
  links: jsonb("links").$type<{ label: string; url: string }[]>().default([]),
  gcalEventId: text("gcal_event_id"),
  isStarter: boolean("is_starter").default(false),
  archived: boolean("archived").default(false),
  completedAt: text("completed_at"),
  // Serie recurrente (dic 2026, migración 0005) — ver src/lib/recurrence.ts.
  // null en las cuatro = tarea normal, exactamente como antes.
  recurrence: text("recurrence"), // "FREQ=DAILY;INTERVAL=n"
  recurrenceStart: text("recurrence_start"), // YYYY-MM-DD, inicio fijo de la serie
  recurrenceUntil: text("recurrence_until"), // YYYY-MM-DD, último día incluido; null = sin fin
  // Duración del bloque en minutos (aviso de Google y calendario). NO es
  // `duration` (la estimación under_10…). null = 15 min, como hasta ahora.
  eventMinutes: integer("event_minutes"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** Las 3 prioridades del día. */
export const todayPriorities = pgTable("today_priorities", {
  id: text("id").primaryKey(),
  date: text("date").notNull(), // YYYY-MM-DD
  cardId: text("card_id").notNull().references(() => cards.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
});

export const inboxItems = pgTable("inbox_items", {
  id: text("id").primaryKey(),
  content: text("content").notNull(),
  note: text("note").default(""),
  typeHint: text("type_hint"), // tarea|idea|proyecto|aprendizaje|journal|decision|recurso
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  date: text("date"),
  processed: boolean("processed").default(false),
  convertedTo: text("converted_to"), // "tipo:id"
  isStarter: boolean("is_starter").default(false),
  createdAt: text("created_at").notNull(),
});

export const journalEntries = pgTable("journal_entries", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  body: text("body").default(""),
  date: text("date").notNull(),
  mood: text("mood"), // opcional
  energy: text("energy"),
  tags: jsonb("tags").$type<string[]>().default([]),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  learningId: text("learning_id"),
  templateType: text("template_type").default("libre"), // libre|diaria|semanal|proyecto|decision|aprendizaje|gratitud
  favorite: boolean("favorite").default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const learningTopics = pgTable("learning_topics", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  motivation: text("motivation").default(""),
  outcome: text("outcome").default(""), // qué significa "suficientemente bueno"
  depth: text("depth").default("exploracion"), // exploracion|fundamentos|aplicacion|dominio
  status: text("status").notNull().default("idea"), // idea|activo|pausado|terminado|archivado
  keyQuestions: jsonb("key_questions").$type<string[]>().default([]),
  sprint: jsonb("sprint")
    .$type<{ goal?: string; start?: string; end?: string; steps?: ChecklistItem[] }>()
    .default({}),
  notes: text("notes").default(""),
  exercises: jsonb("exercises").$type<ChecklistItem[]>().default([]),
  evidenceClass: text("evidence_class").default("sin-clasificar"),
  // evidencia-solida | evidencia-limitada | marco-tradicional | hipotesis | reflexion-personal | sin-clasificar
  result: text("result").default(""),
  progress: integer("progress").default(0), // 0-100
  reviewDate: text("review_date"),
  isStarter: boolean("is_starter").default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const ideas = pgTable("ideas", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").default(""),
  category: text("category").default("general"), // proyecto|estudio|negocio|experimento|general
  status: text("status").notNull().default("incubando"), // incubando|algun-dia|graduada|archivada|rechazada
  graduatedTo: text("graduated_to"), // "tipo:id"
  isStarter: boolean("is_starter").default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const prompts = pgTable("prompts", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  tool: text("tool").default("claude-code"),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  category: text("category").default("general"),
  purpose: text("purpose").default(""),
  requiredFiles: text("required_files").default(""),
  expectedOutput: text("expected_output").default(""),
  version: text("version").default("1.0"),
  notes: text("notes").default(""),
  favorite: boolean("favorite").default(false),
  isStarter: boolean("is_starter").default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const aiTools = pgTable("ai_tools", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  icon: text("icon").default("sparkles"),
  bestFor: text("best_for").default(""),
  whenToUse: text("when_to_use").default(""),
  whenNotToUse: text("when_not_to_use").default(""),
  complexity: text("complexity").default("baja"), // baja|media|alta
  needsFiles: boolean("needs_files").default(false),
  involvesCode: boolean("involves_code").default(false),
  expectedOutput: text("expected_output").default(""),
  examples: jsonb("examples").$type<string[]>().default([]),
  position: integer("position").default(0),
});

export const agentsSkills = pgTable("agents_skills", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull(), // agente|skill|comando
  source: text("source").default("MACA"),
  purpose: text("purpose").default(""),
  input: text("input").default(""),
  output: text("output").default(""),
  whenToUse: text("when_to_use").default(""),
  whenNotToUse: text("when_not_to_use").default(""),
  command: text("command").default(""),
  relationships: jsonb("relationships").$type<string[]>().default([]),
  sourcePath: text("source_path").default(""),
  status: text("status").default("activo"), // activo|experimental|planeado|deprecado|no-encontrado
  scope: text("scope").default("maca"), // maca|global|mafer-os|otro
  fileModified: text("file_modified"), // fecha de última modificación del archivo fuente
});

export const decisions = pgTable("decisions", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  date: text("date").notNull(),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  context: text("context").default(""),
  decision: text("decision").default(""),
  reason: text("reason").default(""),
  consequences: text("consequences").default(""),
  replaces: text("replaces").default(""),
  reviewDate: text("review_date"),
  createdAt: text("created_at").notNull(),
});

export const resources = pgTable("resources", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  type: text("type").default("articulo"), // video|articulo|sitio|libro|documento|curso|archivo|herramienta
  url: text("url").default(""),
  topic: text("topic").default(""),
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  learningId: text("learning_id"),
  notes: text("notes").default(""),
  status: text("status").default("pendiente"), // pendiente|en-proceso|revisado
  favorite: boolean("favorite").default(false),
  isStarter: boolean("is_starter").default(false),
  createdAt: text("created_at").notNull(),
});

/** Eventos de calendario propios (reuniones, fechas importantes) no ligados a una tarjeta. */
export const events = pgTable("events", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  date: text("date").notNull(),
  startTime: text("start_time"),
  endTime: text("end_time"),
  type: text("type").default("evento"), // cita|evento|reunion|deadline|recordatorio
  projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
  notes: text("notes").default(""),
  gcalEventId: text("gcal_event_id"),
  isStarter: boolean("is_starter").default(false),
  createdAt: text("created_at").notNull(),
});

/** Viaje: rango de días propio, independiente de events/cards (sin FK a
 *  proyectos ni tareas — fuera de alcance en su primera versión). Fechas
 *  inclusivas en ambos extremos, formato YYYY-MM-DD igual que el resto del
 *  calendario. */
export const trips = pgTable("trips", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  destination: text("destination"),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  notes: text("notes").default(""),
  createdAt: text("created_at").notNull(),
});

/** Sesiones de revisión (diaria/semanal): progreso guardado e historial simple. */
export const reviews = pgTable("reviews", {
  id: text("id").primaryKey(),
  type: text("type").notNull(), // diaria | semanal
  date: text("date").notNull(), // YYYY-MM-DD de inicio
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"), // null = en curso / incompleta
  completed: boolean("completed").default(false),
  step: integer("step").notNull().default(1),
  processed: integer("processed").notNull().default(0),
  summary: text("summary").default(""),
  meta: jsonb("meta").$type<{ inboxStart?: number }>().default({}),
});

/** Focus Garden (Fase 7B): sesiones de enfoque vinculadas (opcionalmente) a una
 *  tarea real. La fuente de verdad del tiempo son los timestamps persistidos
 *  (phase_started_at + segundos consolidados), nunca un contador en memoria.
 *  finished_at null = sesión abierta/recuperable (mismo patrón que reviews). */
export const focusSessions = pgTable("focus_sessions", {
  id: text("id").primaryKey(),
  cardId: text("card_id"), // referencia blanda a cards (como next_action_card_id)
  preset: text("preset").notNull(), // arranque|ligero|pomodoro|profundo|personalizado
  plannedFocusMin: integer("planned_focus_min").notNull(),
  plannedBreakMin: integer("planned_break_min").notNull().default(0),
  phase: text("phase").notNull(), // enfoque|pausado|enfoque-listo|descanso|descanso-pausado
  phaseStartedAt: text("phase_started_at").notNull(), // inicio ISO de la fase actual
  elapsedFocusSeconds: integer("elapsed_focus_seconds").notNull().default(0), // consolidado en cada transición
  elapsedBreakSeconds: integer("elapsed_break_seconds").notNull().default(0),
  date: text("date").notNull(), // YYYY-MM-DD (para el acumulado diario)
  startedAt: text("started_at").notNull(),
  finishedAt: text("finished_at"), // null = abierta/recuperable
  outcome: text("outcome"), // completa|terminada-antes|descartada
  creditedMinutes: integer("credited_minutes").notNull().default(0), // minutos abonados a la planta al cerrar
  createdAt: text("created_at").notNull(),
});

/** La planta actual y el jardín: progreso acumulativo por planta, sin reloj,
 *  sin decaimiento. La etapa se DERIVA de accumulated_minutes (focus-logic.ts).
 *  completed_at null = planta actual; al completarse pasa al jardín y nace otra.
 *  Identidad (7E.2): especie + visual_seed + renderer_version se fijan UNA vez al
 *  nacer (newPlantIdentity en plant-render.ts) y nunca se recalculan — la apariencia
 *  de una planta es estable para siempre. name/note sin interfaz en v1. */
export const focusPlants = pgTable("focus_plants", {
  id: text("id").primaryKey(),
  species: text("species").notNull().default("brote-comun"), // helecho|monstera|suculenta|lavanda|olivo ('brote-comun' fue solo el placeholder pre-7E.2; el backfill lo reasignó)
  accumulatedMinutes: integer("accumulated_minutes").notNull().default(0),
  visualSeed: integer("visual_seed").notNull().default(0), // uint32 fijado al nacer; nunca se recalcula
  rendererVersion: integer("renderer_version").notNull().default(1), // congela la ruta de render con la que nació
  name: text("name"), // nullable; renombrar queda fuera de la interfaz v1
  note: text("note"), // nullable; notas quedan fuera de la interfaz v1
  startedAt: text("started_at").notNull(),
  completedAt: text("completed_at"),
});

/** Asignación de minutos de una sesión a una planta (7E.2). Una sesión normal
 *  produce UNA fila; una sesión que completa una planta produce DOS (cierre de la
 *  anterior + excedente a la semilla nueva). Invariante: para toda sesión cerrada
 *  después de la migración 0006, SUM(credited_minutes) de sus filas == el
 *  credited_minutes de la sesión. Las sesiones anteriores no tienen filas y quedan
 *  honestamente «sin planta asociada». Referencias blandas, como card_id. */
export const focusSessionPlantAllocations = pgTable("focus_session_plant_allocations", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull(), // referencia blanda a focus_sessions
  plantId: text("plant_id").notNull(), // referencia blanda a focus_plants
  creditedMinutes: integer("credited_minutes").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("idx_fspa_session").on(table.sessionId),
  index("idx_fspa_plant").on(table.plantId),
]);

export const recentViews = pgTable("recent_views", {
  id: text("id").primaryKey(), // `${type}:${entityId}`
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  title: text("title").notNull(),
  href: text("href").notNull(),
  viewedAt: text("viewed_at").notNull(),
});

/** Avisos de tareas en Google Calendar (Bloque 3, oct 2026). Una fila = la tarea
 *  pidió «🔔 Avisarme». Es aditiva: no cambia `cards` y los recordatorios
 *  anteriores (`cards.reminder` = gcal-*, `cards.gcal_event_id` en el calendario
 *  «Mafer OS») siguen intactos hasta que Mafer aprueba moverlos.
 *  - El aviso usa la fecha y la hora de la tarea; sin fecha u hora, o con la
 *    tarea completada/archivada, no hay evento en Google pero la fila se conserva
 *    (al reabrir o poner fecha el aviso vuelve).
 *  - `calendar_id`/`gcal_event_id`: dónde vive hoy el evento (calendario
 *    «Mafer OS · Avisos»). `last_error`: último fallo visible, null si quedó bien.
 *  Referencia blanda a cards (sin FK): al eliminar una tarea se borra primero su
 *  evento; si Google falla, la fila no estorba y el evento queda identificable. */
export const cardReminders = pgTable("card_reminders", {
  cardId: text("card_id").primaryKey(),
  leadMinutes: integer("lead_minutes").notNull().default(0),
  calendarId: text("calendar_id"),
  gcalEventId: text("gcal_event_id"),
  lastError: text("last_error"),
  lastSyncedAt: text("last_synced_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** Ocurrencias COMPLETADAS de una tarea recurrente (dic 2026). Las pendientes
 *  nunca se guardan: el calendario las calcula. Referencia lógica a cards, sin
 *  FK (como card_reminders).
 *  - prev_due: la fecha pendiente antes de completar, para «Deshacer».
 *  - gcal_cancelled: se canceló esa ocurrencia en Google (se completó antes de
 *    su hora); deshacer la restaura. */
export const cardOccurrences = pgTable("card_occurrences", {
  cardId: text("card_id").notNull(),
  date: text("date").notNull(),
  completedAt: text("completed_at").notNull(),
  prevDue: text("prev_due"),
  gcalCancelled: boolean("gcal_cancelled").notNull().default(false),
}, (table) => [primaryKey({ columns: [table.cardId, table.date] })]);

/** Progreso por tareas completadas (oct 2026). Una fila = esa tarea ya dio su
 *  punto, para siempre: `card_id` es la llave, así que completar → reabrir →
 *  completar nunca suma dos veces.
 *  - Referencia LÓGICA a cards, sin FK (como card_reminders): eliminar la tarea
 *    no borra su crédito (un CASCADE lo borraría, un RESTRICT impediría
 *    eliminarla) y los ids son UUID que nunca se reutilizan, así que tampoco
 *    puede volver a ganarse. Solo el código de Deshacer/reabrir quita créditos.
 *  - kind: 'tarea' cuenta · 'previa' = ya estaba completada al lanzar la
 *    función (relleno de la migración 0003): ocupa la llave y nunca cuenta.
 *  - reward_id: la recompensa que consumió el punto; null = está en la barra.
 *    Referencia lógica a garden_rewards, también sin FK. */
export const progressCredits = pgTable("progress_credits", {
  cardId: text("card_id").primaryKey(),
  kind: text("kind").notNull().default("tarea"), // tarea | previa
  rewardId: text("reward_id"),
  creditedAt: text("credited_at").notNull(),
}, (table) => [index("idx_progress_credits_reward").on(table.rewardId)]);

/** Recompensas del Jardín: inventario (used_at null) e historial en una tabla.
 *  item: agua | fertilizante (después, cosmetico:<clave>).
 *  - used_at: cuándo se usó (F4); null = sigue en el inventario.
 *  - used_on: la planta en la que se usó (referencia lógica a focus_plants, sin
 *    FK). Sirve para Deshacer y para el historial; null en las no usadas. */
export const gardenRewards = pgTable("garden_rewards", {
  id: text("id").primaryKey(),
  item: text("item").notNull(),
  earnedAt: text("earned_at").notNull(),
  usedAt: text("used_at"),
  usedOn: text("used_on"),
});

/** Cuidado de las plantas del Jardín (F4). Tabla aditiva: focus_plants no
 *  cambia. Una fila por planta que alguna vez tuvo sed, se regó o se fertilizó;
 *  sin fila = hidratada y sin fertilizar.
 *  - thirsty_since: desde cuándo tiene sed; null = hidratada. Nunca empeora ni
 *    afecta minutos o etapas.
 *  - watered_at: último riego (ordena a quién le toca la próxima sed).
 *  - fertilized_at: la planta (completada) ya desbloqueó su versión especial;
 *    queda desbloqueada para siempre. Cuál de las fertilizadas se luce como
 *    especial vive en settings (`garden_special_plant`): una sola a la vez.
 *  Referencia lógica a focus_plants (sin FK), como progress_credits. */
export const gardenPlantCare = pgTable("garden_plant_care", {
  plantId: text("plant_id").primaryKey(),
  thirstySince: text("thirsty_since"),
  wateredAt: text("watered_at"),
  fertilizedAt: text("fertilized_at"),
  updatedAt: text("updated_at").notNull(),
});
