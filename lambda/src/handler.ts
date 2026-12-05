import { collect, type Summary } from './collect.ts';
import {
  getAwesomeApiToken,
  getConfig,
  getReportUserId,
  getTelegramCredentials,
  readAlertRules,
} from './config.ts';
import { errorMessage, log } from './logger.ts';
import { parseCommand, runCommand, runNotifications, withDeadline, type Dependencies } from './notifications/run.ts';
import { createStore } from './notifications/store.ts';
import { sendTelegram } from './notifications/telegram.ts';
import { fetchBinance } from './sources/binance.ts';
import { fetchCdi, shouldFetchCdi } from './sources/cdi.ts';
import { fetchUsdBrl } from './sources/usdBrl.ts';
import { getLatestCdiQuotedAt, insertQuotes } from './supabase.ts';
import type { Quote } from './types.ts';

/** Folga reservada para a Lambda encerrar a execução antes do timeout. */
const SHUTDOWN_MARGIN_MS = 3000;

const notifications: Dependencies = {
  store: async () => createStore(await getConfig()),
  send: async (text) => sendTelegram(await getTelegramCredentials(), text),
  readAlertRules,
  readReportUserId: getReportUserId,
};

export async function handler(
  event?: unknown,
  context?: { getRemainingTimeInMillis(): number },
): Promise<Summary | Awaited<ReturnType<typeof runCommand>>> {
  const now = new Date();
  const command = parseCommand(event);
  if (command) return runCommand(command, now, notifications);

  try {
    const config = await getConfig();
    let saved: Quote[] = [];
    try {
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
        async (quotes) => {
          const rows = await insertQuotes(config, quotes);
          const inserted = new Set(rows.map((row) => row.asset));
          saved = quotes.filter((quote) => inserted.has(quote.asset));
          return rows;
        },
      );
    } finally {
      // Roda também em falha parcial. Não lança, então não altera o resultado da coleta.
      const budget = (context?.getRemainingTimeInMillis() ?? 60_000) - SHUTDOWN_MARGIN_MS;
      await withDeadline(runNotifications(saved, now, notifications), budget);
    }
  } catch (error) {
    log('error', 'run_failed', { error: errorMessage(error) });
    throw error;
  }
}
