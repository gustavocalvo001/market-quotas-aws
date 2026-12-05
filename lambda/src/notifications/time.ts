// Datas dos alertas e relatórios no fuso America/Sao_Paulo.

const TIME_ZONE = 'America/Sao_Paulo';

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export interface LocalTime {
  /** AAAA-MM-DD */
  date: string;
  hour: number;
  minute: number;
}

export function localTime(instant: Date): LocalTime {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** Meia-noite local. São Paulo é UTC-3 o ano todo (sem horário de verão desde 2019). */
export function startOfLocalDay(date: string): Date {
  return new Date(`${date}T00:00:00-03:00`);
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Mês (AAAA-MM) anterior ao da data informada. */
export function previousMonth(date: string): string {
  return addDays(`${date.slice(0, 7)}-01`, -1).slice(0, 7);
}

export function monthBounds(month: string): { first: string; last: string; next: string } {
  const first = `${month}-01`;
  const next = `${addDays(first, 31).slice(0, 7)}-01`;
  return { first, last: addDays(next, -1), next };
}
