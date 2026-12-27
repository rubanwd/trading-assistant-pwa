/** Місцевий час рахує код: Cron у Cloudflare працює лише в UTC. */

export interface LocalTime {
  /** Місцева дата, YYYY-MM-DD. */
  date: string;
  /** Хвилини від місцевої півночі. */
  minutes: number;
  /** День тижня: 0 неділя … 6 субота. */
  weekday: number;
}

export function localTime(now: number, timeZone: string): LocalTime {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")),
  };
}

export function parseClock(value: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Чи місцевий час (хвилини від півночі) потрапляє в тихі години. Проміжок може переходити через північ (23:00–07:00);
 * без налаштування, з некоректним часом або з однаковими початком і кінцем тихих годин немає.
 */
export function inQuietHours(minutes: number, quiet: { from?: string; to?: string } | null): boolean {
  const from = parseClock(quiet?.from ?? "");
  const to = parseClock(quiet?.to ?? "");
  if (from === null || to === null || from === to) return false;
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}
