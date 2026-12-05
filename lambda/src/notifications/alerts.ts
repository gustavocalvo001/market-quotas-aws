// Alertas de preço: cruzamento de limite e variação em 24h.
import { log } from '../logger.ts';
import type { Quote } from '../types.ts';
import { brl, percent, signedPercent } from './format.ts';
import { logNotificationError } from './log.ts';
import type { Point, Store } from './store.ts';

const ASSETS = {
  USD: { emoji: '💵', name: 'Dólar' },
  BTC: { emoji: '₿', name: 'Bitcoin' },
  USDT: { emoji: '🪙', name: 'USDT' },
} as const;

export type AlertAsset = keyof typeof ASSETS;

export interface AssetRules {
  below?: number;
  above?: number;
  changePct24h?: number;
}

export type AlertRules = Partial<Record<AlertAsset, AssetRules>>;

const HOUR_MS = 60 * 60 * 1000;
const CHANGE_COOLDOWN_MS = 6 * HOUR_MS;
/** Quanto uma cotação posterior ao alvo de 24h pode se afastar dele. */
const AFTER_TOLERANCE_MS = HOUR_MS;
/** Lacuna máxima antes do alvo: cobre o dólar parado no fim de semana e em um feriado. */
const MAX_GAP_MS = 72 * HOUR_MS;

/** Lança se o JSON for inválido. Entradas inválidas são descartadas e relatadas. */
export function parseAlertRules(text: string): { rules: AlertRules; problems: string[] } {
  const data: unknown = JSON.parse(text.replace(/^﻿/, ''));
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject(data)) throw new Error('alert-rules precisa ser um objeto JSON');

  const rules: AlertRules = {};
  const problems: string[] = [];
  for (const [asset, entry] of Object.entries(data)) {
    if (!Object.hasOwn(ASSETS, asset) || !isObject(entry)) {
      problems.push(`ativo ou formato inválido: ${asset}`);
      continue;
    }
    const parsed: AssetRules = {};
    for (const [key, value] of Object.entries(entry)) {
      const known = key === 'below' || key === 'above' || key === 'changePct24h';
      if (known && typeof value === 'number' && Number.isFinite(value) && value > 0) parsed[key] = value;
      else problems.push(`regra inválida: ${asset}.${key}`);
    }
    rules[asset as AlertAsset] = parsed;
  }
  return { rules, problems };
}

/** Só dispara na travessia: a cotação anterior estava fora e a atual está dentro. */
export function crossed(kind: 'below' | 'above', previous: number, current: number, limit: number): boolean {
  return kind === 'below' ? previous >= limit && current < limit : previous <= limit && current > limit;
}

/**
 * Cotação de referência de 24h: a mais próxima do alvo. Quando há lacuna
 * (fim de semana no dólar), vale a última conhecida antes do alvo.
 */
export function pickReference(before: Point | null, after: Point | null, target: Date): Point | null {
  const distance = (point: Point) => Math.abs(new Date(point.quoted_at).getTime() - target.getTime());
  if (after && distance(after) <= AFTER_TOLERANCE_MS && (!before || distance(after) < distance(before))) {
    return after;
  }
  return before && distance(before) <= MAX_GAP_MS ? before : null;
}

/** Usa 2 casas; passa a 4 quando o arredondamento faria o preço parecer igual ao limite. */
function priceNear(price: number, limit: number): string {
  return brl(price) === brl(limit) ? brl(price, 4) : brl(price);
}

export function crossingMessage(
  asset: AlertAsset,
  kind: 'below' | 'above',
  limit: number,
  price: number,
  change: number | null,
): string {
  const { emoji, name } = ASSETS[asset];
  const moved = kind === 'below' ? 'caiu abaixo de' : 'subiu acima de';
  const suffix = change === null ? '' : ` (${signedPercent(change)} em 24h)`;
  return `${emoji} ${name} ${moved} ${brl(limit)} — agora ${priceNear(price, limit)}${suffix}`;
}

export function changeMessage(asset: AlertAsset, change: number, price: number): string {
  const { emoji, name } = ASSETS[asset];
  return `${emoji} ${name} ${change > 0 ? 'subiu' : 'caiu'} ${percent(change)} em 24h — agora ${brl(price)}`;
}

async function change24h(quote: Quote, store: Store): Promise<number | null> {
  const target = new Date(new Date(quote.quoted_at).getTime() - 24 * HOUR_MS);
  const [before, after] = await Promise.all([
    store.lastQuoteUntil(quote.asset, target.toISOString()),
    store.firstQuoteBetween(quote.asset, target.toISOString(), quote.quoted_at),
  ]);
  const reference = pickReference(before, after, target);
  return reference ? (quote.price / reference.price - 1) * 100 : null;
}

async function alertsForQuote(
  quote: Quote,
  rules: AssetRules,
  store: Store,
  send: (text: string) => Promise<void>,
  now: Date,
): Promise<void> {
  const asset = quote.asset as AlertAsset;
  const previous =
    rules.below || rules.above ? await store.lastQuoteBefore(asset, quote.quoted_at) : null;
  const crossings = (['below', 'above'] as const).filter((kind) => {
    const limit = rules[kind];
    return limit !== undefined && previous !== null && crossed(kind, previous.price, quote.price, limit);
  });
  if (crossings.length === 0 && !rules.changePct24h) return;

  // A variação é complemento da mensagem: se a consulta falhar, o cruzamento
  // (que não se repete) ainda é enviado.
  const change = await change24h(quote, store).catch((error: unknown) => {
    logNotificationError('alert_change_failed', { asset }, error);
    return null;
  });

  for (const kind of crossings) {
    await send(crossingMessage(asset, kind, rules[kind]!, quote.price, change));
    log('info', 'alert_sent', { asset, rule: kind });
  }

  if (!rules.changePct24h) return;
  if (change === null) {
    log('info', 'alert_no_reference', { asset });
    return;
  }
  if (Math.abs(change) < rules.changePct24h) return;
  if (await store.alertSentSince(asset, 'changePct24h', new Date(now.getTime() - CHANGE_COOLDOWN_MS))) return;
  await send(changeMessage(asset, change, quote.price));
  // Grava só depois do envio: se o Telegram falhar, a próxima execução tenta de novo.
  await store.logAlert(asset, 'changePct24h');
  log('info', 'alert_sent', { asset, rule: 'changePct24h' });
}

/** Avalia só cotações recém-gravadas: uma duplicata ignorada não repete o alerta. */
export async function runAlerts(
  saved: Quote[],
  rules: AlertRules,
  store: Store,
  send: (text: string) => Promise<void>,
  now: Date,
): Promise<void> {
  const targets = saved.filter((quote) => rules[quote.asset as AlertAsset]);
  const results = await Promise.allSettled(
    targets.map((quote) => alertsForQuote(quote, rules[quote.asset as AlertAsset]!, store, send, now)),
  );
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      logNotificationError('alert_failed', { asset: targets[index]!.asset }, result.reason);
    }
  });
}
