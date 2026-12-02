# Tareas recurrentes · pasos para producción (pendiente de aprobación)

Rama `feat/avisos-recurrentes`. Nada de esto se ha hecho en producción.

## Qué cambia en la base (migración `drizzle/0005_recurrencia.sql`)

Solo aditiva e idempotente (`IF NOT EXISTS`):

- `cards`: cuatro columnas opcionales — `recurrence`, `recurrence_start`,
  `recurrence_until`, `event_minutes`. En NULL, la tarea se comporta como antes.
- Tabla nueva `card_occurrences` (ocurrencias completadas de una serie).

## Orden obligatorio

**La migración va ANTES del despliegue.** A diferencia de `card_reminders`
(tabla aparte, con comprobación «base no preparada»), las columnas nuevas están
en `cards`: el código nuevo las lee en cada consulta de tareas. Desplegar sin
migrar rompería Hoy, Tareas y Calendario. Al revés no hay problema: el código
actual ignora columnas que no conoce.

1. Respaldo completo de producción y verificarlo (Ajustes → Respaldo).
2. Aplicar `0005_recurrencia.sql` en el SQL Editor de Supabase (base `postgres`).
3. Comprobar: `SELECT column_name FROM information_schema.columns WHERE table_name = 'cards' AND column_name IN ('recurrence','recurrence_start','recurrence_until','event_minutes');` → 4 filas.
4. Merge a `main` y despliegue.
5. Prueba real autorizada con «(PRUEBA)» (ver abajo) antes de crear series reales.

## Prueba real pendiente con Google (solo con autorización)

El simulador no puede comprobar dos comportamientos de la API real:

- cancelar UNA ocurrencia (`events.instances` + `patch status=cancelled`) al
  completarla antes de su hora, y restaurarla al deshacer;
- que `events.update` del maestro (cambiar duración/alerta) conserve esa
  ocurrencia cancelada.

Con `scripts/google-prueba.mjs` y `GOOGLE_CALENDAR_SUFFIX=" (PRUEBA)"`, contra la
base `mafer_e2e`. Los 9 eventos MACA de «Mafer OS · Avisos» se crearon a mano:
si no llevan la marca privada `maferOsRef=card:<id>` + `maferOsAviso=1`, quedan
fuera de todo lo que la app busca, actualiza o borra. **Sin verificar todavía**:
comprobarlo en solo lectura antes de cualquier prueba real.

## Reversión

Volver al despliegue anterior. Las columnas y la tabla pueden quedarse: el
código anterior no las usa.
