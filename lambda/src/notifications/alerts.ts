// Alertas de preço, configurados pelo app na tabela price_alerts.
import { log } from '../logger.ts';
import type { Quote } from '../types.ts';
import { brl } from './format.ts';
import { logNotificationError } from './log.ts';
import type { Store } from './store.ts';

export interface PriceAlert {
  asset: 'USD' | 'BTC';
  direction: 'below' | 'above';
  target: number;
}

/** Converte as linhas da tabela. Linhas fora do formato são descartadas e contadas. */
export function parsePriceAlerts(rows: Array<Record<string, unknown>>) {
  const alerts: PriceAlert[] = [];
  for (const { asset, direction, target_price } of rows) {
    const target = Number(target_price);
    if (
      (asset === 'USD' || asset === 'BTC') &&
      (direction === 'below' || direction === 'above') &&
      Number.isFinite(target) &&
      target > 0
    ) {
      alerts.push({ asset, direction, target });
    }
  }
  return { alerts, ignored: rows.length - alerts.length };
}

/** Só dispara na travessia: a cotação anterior estava fora e a atual atingiu ou passou o alvo. */
export function crossed(kind: 'below' | 'above', previous: number, current: number, limit: number): boolean {
  return kind === 'below' ? previous > limit && current <= limit : previous < limit && current >= limit;
}

export function alertMessage({ asset, direction, target }: PriceAlert, price: number): string {
  const limit = brl(target, 4);
  // Usa 4 casas quando o arredondamento faria o preço parecer igual ao alvo.
  const now = brl(price) === brl(target) ? brl(price, 4) : brl(price);
  if (direction === 'above') {
    return `📈 ${asset === 'USD' ? 'Dólar' : 'Bitcoin'} subiu acima de ${limit} — agora ${now}`;
  }
  const call = asset === 'USD' ? '💵 Hora de comprar dólar!' : '₿ Hora de comprar Bitcoin!';
  return `${call} Chegou a ${limit} — agora ${now}`;
}

/** Avalia só cotações recém-gravadas: uma duplicata ignorada não repete o alerta. */
export async function runAlerts(
  saved: Quote[],
  alerts: PriceAlert[],
  store: Store,
  send: (text: string) => Promise<void>,
): Promise<void> {
  const quotes = saved.filter((quote) => alerts.some((alert) => alert.asset === quote.asset));
  const results = await Promise.allSettled(
    quotes.map(async (quote) => {
      const previous = await store.lastQuoteBefore(quote.asset, quote.quoted_at);
      if (!previous) return;
      const triggered = alerts.filter(
        (alert) =>
          alert.asset === quote.asset && crossed(alert.direction, previous.price, quote.price, alert.target),
      );
      for (const alert of triggered) {
        // A falha de um envio não impede os outros alertas.
        try {
          await send(alertMessage(alert, quote.price));
          log('info', 'alert_sent', { asset: alert.asset, direction: alert.direction });
        } catch (error) {
          logNotificationError('alert_failed', { asset: alert.asset, direction: alert.direction }, error);
        }
      }
    }),
  );
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      logNotificationError('alert_failed', { asset: quotes[index]!.asset }, result.reason);
    }
  });
}
