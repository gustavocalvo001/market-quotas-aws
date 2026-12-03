import { collect, type Summary } from './collect.ts';
import { getAwesomeApiToken, getConfig } from './config.ts';
import { errorMessage, log } from './logger.ts';
import { fetchBinance } from './sources/binance.ts';
import { fetchCdi, shouldFetchCdi } from './sources/cdi.ts';
import { fetchUsdBrl } from './sources/usdBrl.ts';
import { getLatestCdiQuotedAt, insertQuotes } from './supabase.ts';

export async function handler(): Promise<Summary> {
  const now = new Date();
  try {
    const config = await getConfig();
    return await collect(
      [
        { name: 'USD', fetch: async () => fetchUsdBrl(await getAwesomeApiToken()) },
        { name: 'BTC', fetch: () => fetchBinance('BTC', now) },
        { name: 'USDT', fetch: () => fetchBinance('USDT', now) },
        {
          name: 'CDI',
          fetch: async () =>
            shouldFetchCdi(await getLatestCdiQuotedAt(config), now) ? fetchCdi() : null,
        },
      ],
      (quotes) => insertQuotes(config, quotes),
    );
  } catch (error) {
    log('error', 'run_failed', { error: errorMessage(error) });
    throw error;
  }
}
