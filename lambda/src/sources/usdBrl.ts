import { fetchJson } from '../http.ts';
import type { Quote } from '../types.ts';
import { parsePrice } from '../validate.ts';

const URL_USD_BRL = 'https://economia.awesomeapi.com.br/json/last/USD-BRL';

export function parseUsdBrl(body: unknown): Quote {
  const data = (body as { USDBRL?: { bid?: unknown; timestamp?: unknown } } | null)?.USDBRL;
  const price = parsePrice(data?.bid, 'awesomeapi.bid');
  // Horário informado pela API, em segundos. Fora do pregão ele se repete.
  const seconds = parsePrice(data?.timestamp, 'awesomeapi.timestamp');
  return {
    asset: 'USD',
    price,
    source: 'awesomeapi',
    quoted_at: new Date(seconds * 1000).toISOString(),
  };
}

export async function fetchUsdBrl(token: string): Promise<Quote> {
  try {
    // A chave vai no header, e não na URL, para não aparecer em logs de acesso.
    return parseUsdBrl(await fetchJson(URL_USD_BRL, { 'x-api-key': token }));
  } catch (error) {
    // A mensagem pode trazer parte da resposta da API: nunca deixa a chave ir ao log.
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replaceAll(token, '[oculto]'));
  }
}
