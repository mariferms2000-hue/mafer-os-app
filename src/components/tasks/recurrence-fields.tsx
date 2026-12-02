"use client";

import { useState } from "react";
import { Repeat } from "lucide-react";
import {
  DEFAULT_EVENT_MINUTES,
  EVENT_MINUTE_OPTIONS,
  INTERVAL_OPTIONS,
  MAX_EVENT_MINUTES,
  MAX_INTERVAL,
  endTimeOf,
  intervalLabel,
  minutesLabel,
} from "@/lib/recurrence";

/**
 * «🔁 Repetir» de una tarea. Envía `repeat` (1/0), `repeatEvery` (días) y
 * `repeatUntil` (fecha opcional). La fecha de la tarea es el INICIO de la serie.
 * Componentes propios (chips), sin selectores nativos.
 */
export function RepeatFields({
  on,
  onToggle,
  every,
  onEvery,
  until,
  onUntil,
  nextDue,
}: {
  on: boolean;
  onToggle: (next: boolean) => void;
  every: number;
  onEvery: (days: number) => void;
  until: string;
  onUntil: (ymd: string) => void;
  /** próxima ocurrencia pendiente (solo en una serie que ya existe) */
  nextDue?: string | null;
}) {
  const preset = INTERVAL_OPTIONS.some((o) => o.days === every);
  const [custom, setCustom] = useState(!preset);
  return (
    <div className="flex flex-col gap-2" data-testid="repeat-fields">
      <input type="hidden" name="repeat" value={on ? "1" : "0"} />
      {on && <input type="hidden" name="repeatEvery" value={String(every)} />}
      {on && <input type="hidden" name="repeatUntil" value={until} />}
      <button
        type="button"
        role="switch"
        aria-checked={on}
        className={`chip !min-h-9 self-start transition-colors ${on ? "chip-on" : "hover:bg-sand"}`}
        data-testid="repeat-switch"
        onClick={() => onToggle(!on)}
      >
        <Repeat size={14} aria-hidden />
        {on ? `Se repite: ${intervalLabel(every).toLowerCase()}` : "Repetir"}
      </button>
      {on && (
        <>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="¿Cada cuánto?" data-testid="repeat-every">
            {INTERVAL_OPTIONS.map((o) => (
              <button
                key={o.days}
                type="button"
                role="radio"
                aria-checked={!custom && every === o.days}
                className={`chip !min-h-8 transition-colors ${!custom && every === o.days ? "chip-on-alt" : "hover:bg-sand"}`}
                onClick={() => {
                  setCustom(false);
                  onEvery(o.days);
                }}
              >
                {o.label}
              </button>
            ))}
            <button
              type="button"
              role="radio"
              aria-checked={custom}
              className={`chip !min-h-8 transition-colors ${custom ? "chip-on-alt" : "hover:bg-sand"}`}
              onClick={() => setCustom(true)}
              data-testid="repeat-custom"
            >
              Otro
            </button>
          </div>
          {custom && (
            <label className="flex items-center gap-2 text-sm text-stone">
              Cada
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_INTERVAL}
                className="input !w-20 !min-h-9"
                value={every}
                onChange={(e) => onEvery(Number(e.target.value))}
                data-testid="repeat-every-input"
              />
              días
            </label>
          )}
          <div>
            <label className="label" htmlFor="repeat-until">Termina (opcional)</label>
            <div className="flex items-center gap-2">
              <input
                id="repeat-until"
                type="date"
                className="input flex-1"
                value={until}
                onChange={(e) => onUntil(e.target.value)}
                data-testid="repeat-until"
              />
              {until && (
                <button type="button" className="text-xs text-stone hover:text-blocked" onClick={() => onUntil("")}>
                  Sin fin
                </button>
              )}
            </div>
          </div>
          <p className="text-xs text-stone-soft">
            La fecha de arriba es el inicio de la serie. Completar una ocurrencia no borra las siguientes; los
            días que no completes se saltan.
            {nextDue ? ` Próxima pendiente: ${nextDue}.` : ""}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Duración del bloque (p. ej. 11:00–11:10). Envía `eventMinutes`; vacío = 15
 * min, como hasta ahora. Google recibe la misma duración.
 */
export function EventMinutesField({
  value,
  onChange,
  startTime,
}: {
  value: number | null;
  onChange: (minutes: number | null) => void;
  startTime: string;
}) {
  const shown = value ?? DEFAULT_EVENT_MINUTES;
  const preset = EVENT_MINUTE_OPTIONS.some((m) => m === shown);
  const [custom, setCustom] = useState(!preset);
  const end = endTimeOf(startTime || null, shown);
  return (
    <div className="flex flex-col gap-2" data-testid="event-minutes">
      <input type="hidden" name="eventMinutes" value={value === null ? "" : String(value)} />
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Duración del bloque">
        {EVENT_MINUTE_OPTIONS.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={!custom && shown === m}
            className={`chip !min-h-8 transition-colors ${!custom && shown === m ? "chip-on-alt" : "hover:bg-sand"}`}
            onClick={() => {
              setCustom(false);
              onChange(m === DEFAULT_EVENT_MINUTES && value === null ? null : m);
            }}
          >
            {minutesLabel(m)}
          </button>
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={custom}
          className={`chip !min-h-8 transition-colors ${custom ? "chip-on-alt" : "hover:bg-sand"}`}
          onClick={() => setCustom(true)}
          data-testid="event-minutes-custom"
        >
          Otra
        </button>
      </div>
      {custom && (
        <label className="flex items-center gap-2 text-sm text-stone">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_EVENT_MINUTES}
            className="input !w-24 !min-h-9"
            value={shown}
            onChange={(e) => onChange(Number(e.target.value) || null)}
            data-testid="event-minutes-input"
          />
          minutos
        </label>
      )}
      <p className="text-xs text-stone-soft" data-testid="event-minutes-hint">
        {startTime
          ? end
            ? `Bloque de ${startTime} a ${end}.`
            : "El bloque no puede pasar de la medianoche."
          : "Ponle hora para usar la duración."}
      </p>
    </div>
  );
}
