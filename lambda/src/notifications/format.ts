// Formatação pt-BR das mensagens.
import { localTime } from './time.ts';

const MINUS = '−';

function number(value: number, min: number, max: number): string {
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: min,
    maximumFractionDigits: max,
  }).format(value);
}

export function brl(value: number, maxDecimals = 2): string {
  const sign = value < 0 && Math.abs(value) >= 0.005 ? MINUS : '';
  return `${sign}R$ ${number(Math.abs(value), 2, maxDecimals)}`;
}

export function signedBrl(value: number): string {
  return value >= 0.005 ? `+${brl(value)}` : brl(value);
}

/** Percentual com sinal e uma casa: +1,2% / −1,2% / 0,0% */
export function signedPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const sign = rounded > 0 ? '+' : rounded < 0 ? MINUS : '';
  return `${sign}${percent(rounded)}`;
}

function percent(value: number): string {
  return `${number(Math.abs(value), 1, 1)}%`;
}

export function quantity(asset: 'USD' | 'BTC', value: number): string {
  return asset === 'BTC' ? `${number(value, 0, 8)} BTC` : `US$ ${number(value, 2, 2)}`;
}

/** AAAA-MM-DD → DD/MM/AAAA */
export function dateBr(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

/** Instante → "HH:MM" no horário de São Paulo. */
export function timeBr(iso: string): string {
  const { hour, minute } = localTime(new Date(iso));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hour)}:${pad(minute)}`;
}

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** Instante → "sex, 04/12" no horário de São Paulo. */
export function weekdayBr(iso: string): string {
  const { date } = localTime(new Date(iso));
  const weekday = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
  return `${weekday}, ${dateBr(date).slice(0, 5)}`;
}

const MONTHS = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

/** AAAA-MM → "novembro/2026" */
export function monthBr(month: string): string {
  const [year, index] = month.split('-');
  return `${MONTHS[Number(index) - 1]}/${year}`;
}
