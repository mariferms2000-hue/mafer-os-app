-- Mafer OS · tareas recurrentes y duración del bloque · migración 0005
-- Solo CREA una tabla y AGREGA cuatro columnas opcionales a cards. No modifica
-- ni borra ninguna tabla ni fila existente: con las cuatro columnas en NULL
-- cada tarea se comporta exactamente como antes. Se puede ejecutar dos veces
-- sin efecto.
CREATE TABLE IF NOT EXISTS "card_occurrences" (
	"card_id" text NOT NULL,
	"date" text NOT NULL,
	"completed_at" text NOT NULL,
	"prev_due" text,
	"gcal_cancelled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "card_occurrences_card_id_date_pk" PRIMARY KEY("card_id","date")
);
--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN IF NOT EXISTS "recurrence" text;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN IF NOT EXISTS "recurrence_start" text;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN IF NOT EXISTS "recurrence_until" text;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN IF NOT EXISTS "event_minutes" integer;
