// Consultas ao Supabase usadas por alertas e relatórios.
import type { Config } from '../config.ts';
import { HTTP_TIMEOUT_MS } from '../http.ts';
import { request } from '../supabase.ts';
import type { Asset } from '../types.ts';

export interface Point {
  price: number;
  quoted_at: string;
}

export interface Contribution {
  asset: 'USD' | 'BTC';
  date: string;
  amount_brl: number;
  quantity: number;
  fees: number;
}

export type ReportType = 'daily' | 'monthly';
export type AlertRule = 'changePct24h';

export interface Store {
  /** Última cotação com quoted_at anterior ao informado. */
  lastQuoteBefore(asset: Asset, before: string): Promise<Point | null>;
  /** Última cotação com quoted_at até o instante informado (inclusive). */
  lastQuoteUntil(asset: Asset, until: string): Promise<Point | null>;
  /** Primeira cotação depois de `after` e antes de `before`. */
  firstQuoteBetween(asset: Asset, after: string, before: string): Promise<Point | null>;
  /** Cotações em [from, to). */
  quotesInRange(asset: Asset, from: Date, to: Date): Promise<Point[]>;
  /** Aportes de USD e BTC do usuário com data até `date`. */
  contributionsUntil(userId: string, date: string): Promise<Contribution[]>;
  alertSentSince(asset: Asset, rule: AlertRule, since: Date): Promise<boolean>;
  logAlert(asset: Asset, rule: AlertRule): Promise<void>;
  reportSent(type: ReportType, period: string): Promise<boolean>;
  logReport(type: ReportType, period: string): Promise<void>;
}

export function createStore(config: Config): Store {
  const get = async (path: string) =>
    (await request(config, path, { method: 'GET' }, HTTP_TIMEOUT_MS)) as Array<Record<string, unknown>>;

  const insert = async (path: string, row: object, prefer = 'return=representation') => {
    await request(
      config,
      path,
      { method: 'POST', headers: { 'content-type': 'application/json', prefer }, body: JSON.stringify(row) },
      HTTP_TIMEOUT_MS,
    );
  };

  /** O PostgREST limita as linhas por resposta: pagina até vir uma página vazia. */
  const getAll = async (path: string) => {
    const rows: Array<Record<string, unknown>> = [];
    for (;;) {
      const page = await get(`${path}&limit=1000&offset=${rows.length}`);
      if (page.length === 0) return rows;
      rows.push(...page);
    }
  };

  const toPoint = (row: Record<string, unknown>): Point => ({
    price: Number(row.price),
    quoted_at: String(row.quoted_at),
  });

  const one = async (query: string): Promise<Point | null> => {
    const [row] = await get(`market_quotes?select=price,quoted_at&${query}&limit=1`);
    return row ? toPoint(row) : null;
  };

  const iso = (value: string) => new Date(value).toISOString();

  return {
    lastQuoteBefore: (asset, before) =>
      // before vem do próprio registro, com precisão de milissegundos.
      one(`asset=eq.${asset}&quoted_at=lt.${iso(before)}&order=quoted_at.desc`),
    lastQuoteUntil: (asset, until) =>
      one(`asset=eq.${asset}&quoted_at=lte.${iso(until)}&order=quoted_at.desc`),
    firstQuoteBetween: (asset, after, before) =>
      one(`asset=eq.${asset}&quoted_at=gt.${iso(after)}&quoted_at=lt.${iso(before)}&order=quoted_at.asc`),

    quotesInRange: async (asset, from, to) =>
      (
        await getAll(
          `market_quotes?select=price,quoted_at&asset=eq.${asset}` +
            `&quoted_at=gte.${from.toISOString()}&quoted_at=lt.${to.toISOString()}&order=quoted_at.asc`,
        )
      ).map(toPoint),

    contributionsUntil: async (userId, date) =>
      (
        await getAll(
          `investment_contributions?select=asset,date,amount_brl,quantity,fees&user_id=eq.${userId}` +
            `&asset=in.(USD,BTC)&date=lte.${date}&order=date.asc,id.asc`,
        )
      ).map((row) => ({
        asset: row.asset as 'USD' | 'BTC',
        date: String(row.date),
        amount_brl: Number(row.amount_brl),
        quantity: Number(row.quantity),
        fees: Number(row.fees),
      })),

    alertSentSince: async (asset, rule, since) =>
      (await get(`alert_log?select=id&asset=eq.${asset}&rule=eq.${rule}&sent_at=gt.${since.toISOString()}&limit=1`))
        .length > 0,
    logAlert: (asset, rule) => insert('alert_log', { asset, rule }),

    reportSent: async (type, period) =>
      (await get(`report_log?select=id&report_type=eq.${type}&period=eq.${period}&limit=1`)).length > 0,
    logReport: (type, period) =>
      insert(
        'report_log?on_conflict=report_type,period',
        { report_type: type, period },
        'resolution=ignore-duplicates,return=representation',
      ),
  };
}
