import type { Config } from './config.ts';
import { HTTP_TIMEOUT_MS } from './http.ts';
import type { Quote } from './types.ts';

const CHECK_TIMEOUT_MS = 2500;

export async function request(
  config: Config,
  path: string,
  init: RequestInit & { headers?: Record<string, string> },
  timeoutMs: number,
): Promise<unknown> {
  const response = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...init,
    // As chaves sb_secret_ não são JWT: vão só no header apikey.
    headers: { apikey: config.supabaseKey, ...init.headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300);
    throw new Error(`Supabase HTTP ${response.status}: ${body}`);
  }
  return response.json();
}

export async function getLatestCdiQuotedAt(config: Config): Promise<string | null> {
  const rows = (await request(
    config,
    'market_quotes?select=quoted_at&asset=eq.CDI&order=quoted_at.desc&limit=1',
    { method: 'GET' },
    CHECK_TIMEOUT_MS,
  )) as Array<{ quoted_at: string }>;
  return rows[0]?.quoted_at ?? null;
}

/** Insere em lote e devolve só as linhas novas. Duplicatas são ignoradas. */
export async function insertQuotes(config: Config, quotes: Quote[]): Promise<Array<{ asset: string }>> {
  return (await request(
    config,
    // on_conflict aponta para a restrição unique (asset, quoted_at).
    // Sem ele, o PostgREST considera só a chave primária.
    'market_quotes?on_conflict=asset,quoted_at&select=asset',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        prefer: 'resolution=ignore-duplicates,return=representation',
      },
      body: JSON.stringify(quotes),
    },
    HTTP_TIMEOUT_MS,
  )) as Array<{ asset: string }>;
}
