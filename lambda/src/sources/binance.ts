import { fetchJson } from '../http.ts';
import type { Quote } from '../types.ts';
import { parsePrice } from '../validate.ts';

// Endpoint oficial da Binance só para dados públicos de mercado.
const BASE_URL = 'https://data-api.binance.vision/api/v3/ticker/price';

export function parseBinance(body: unknown, asset: 'BTC' | 'USDT', now: Date): Quote {
  const data = body as { symbol?: unknown; price?: unknown } | null;
  if (data?.symbol !== `${asset}BRL`) {
    throw new Error(`Símbolo inesperado da Binance: ${JSON.stringify(data?.symbol)}`);
  }
  return {
    asset,
    price: parsePrice(data.price, `binance.${asset}BRL`),
    source: 'binance',
    // A API não informa o horário do preço: usa o momento da coleta.
    quoted_at: now.toISOString(),
  };
}

export async function fetchBinance(asset: 'BTC' | 'USDT', now: Date): Promise<Quote> {
  return parseBinance(await fetchJson(`${BASE_URL}?symbol=${asset}BRL`), asset, now);
}
