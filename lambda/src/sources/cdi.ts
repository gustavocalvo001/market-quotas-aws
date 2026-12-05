import { fetchJson, HttpError } from '../http.ts';
import { log } from '../logger.ts';
import type { Quote } from '../types.ts';
import { parsePrice } from '../validate.ts';

const URL_CDI = 'https://api.bcb.gov.br/dados/serie/bcdata.sgs.4389/dados/ultimos/1?formato=json';

const CDI_START_HOUR_UTC = 12;
// Brasília é UTC-3 o ano todo (sem horário de verão desde 2019).
const BRASILIA_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Dia útil (segunda a sexta) anterior à data de hoje em Brasília, como AAAA-MM-DD. */
export function previousWeekday(now: Date): string {
  const date = new Date(now.getTime() - BRASILIA_OFFSET_MS);
  do {
    date.setUTCDate(date.getUTCDate() - 1);
  } while (date.getUTCDay() === 0 || date.getUTCDay() === 6);
  return date.toISOString().slice(0, 10);
}

/**
 * Decide se vale consultar o Banco Central nesta execução.
 *
 * latestQuotedAt é o quoted_at do último CDI gravado (a data de referência).
 * Se ele já cobre o dia útil anterior, não há dado novo a esperar. Em feriados
 * a regra consulta de novo a cada execução, e o banco ignora a duplicata.
 */
export function shouldFetchCdi(latestQuotedAt: string | null, now: Date): boolean {
  // Tabela sem CDI (primeira execução): busca em qualquer horário.
  if (latestQuotedAt === null) return true;
  if (now.getUTCHours() < CDI_START_HOUR_UTC) return false;
  const latestDate = new Date(new Date(latestQuotedAt).getTime() - BRASILIA_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  return latestDate < previousWeekday(now);
}

export function parseCdi(body: unknown): Quote {
  const last = Array.isArray(body) ? (body.at(-1) as { data?: unknown; valor?: unknown }) : undefined;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(last?.data));
  if (!match) {
    throw new Error(`Data inválida no CDI: ${JSON.stringify(last?.data)}`);
  }
  const [, day, month, year] = match;
  return {
    asset: 'CDI',
    price: parsePrice(last?.valor, 'bcb.valor'),
    source: 'bcb-sgs',
    quoted_at: new Date(`${year}-${month}-${day}T00:00:00-03:00`).toISOString(),
  };
}

/** Devolve null quando o Banco Central responde 304: não há dado novo. */
export async function fetchCdi(): Promise<Quote | null> {
  try {
    return parseCdi(await fetchJson(URL_CDI));
  } catch (error) {
    if (error instanceof HttpError && error.status === 304) {
      log('info', 'cdi_not_modified');
      return null;
    }
    throw error;
  }
}
