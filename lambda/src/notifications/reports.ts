// Relatórios diário e mensal. O CDB fica fora por enquanto.
import { brl, dateBr, dateTimeBr, monthBr, quantity, signedBrl, signedPercent } from './format.ts';
import type { Contribution, Point, ReportType, Store } from './store.ts';
import { addDays, localTime, monthBounds, previousMonth, startOfLocalDay } from './time.ts';

const ASSETS = [
  { asset: 'USD', title: '💵 Dólar' },
  { asset: 'BTC', title: '₿ Bitcoin' },
] as const;

/** Se o envio das 23:30 falhar, o relatório do dia ainda pode sair até esta hora do dia seguinte. */
const DAILY_CATCH_UP_UNTIL_HOUR = 6;

export interface Report {
  type: ReportType;
  /** daily: o dia (AAAA-MM-DD). monthly: o primeiro dia do mês. */
  period: string;
}

/** Relatórios que já podem ser enviados neste instante (o report_log evita repetir). */
export function dueReports(now: Date): Report[] {
  const { date, hour, minute } = localTime(now);
  const due: Report[] = [];
  if (hour === 23 && minute >= 30) due.push({ type: 'daily', period: date });
  else if (hour < DAILY_CATCH_UP_UNTIL_HOUR) due.push({ type: 'daily', period: addDays(date, -1) });
  if (date.endsWith('-01') && hour >= 8) {
    due.push({ type: 'monthly', period: `${previousMonth(date)}-01` });
  }
  return due;
}

export function quoteStats(points: Point[]) {
  const last = points.at(-1);
  if (!last) return null;
  const prices = points.map((point) => point.price);
  return {
    average: prices.reduce((total, price) => total + price, 0) / prices.length,
    min: Math.min(...prices),
    max: Math.max(...prices),
    last,
  };
}

export function totals(contributions: Contribution[]) {
  const sum = (pick: (c: Contribution) => number) => contributions.reduce((t, c) => t + pick(c), 0);
  const units = sum((c) => c.quantity);
  return {
    paid: sum((c) => c.amount_brl),
    quantity: units,
    // Mesma fórmula do app Pão Duro: (pago − taxas) / quantidade.
    averagePrice: units > 0 ? sum((c) => c.amount_brl - c.fees) / units : null,
  };
}

function positionLines(
  asset: 'USD' | 'BTC',
  label: string,
  contributions: Contribution[],
  lastPrice: number | null,
): string[] {
  if (contributions.length === 0) return [`${label}: sem dados (sem aportes)`];
  const position = totals(contributions);
  const held = `Quantidade: ${quantity(asset, position.quantity)} · Total pago: ${brl(position.paid)}`;
  if (lastPrice === null) return [held, `${label}: sem dados (sem cotações)`];
  const balance = position.quantity * lastPrice;
  const result = balance - position.paid;
  return [
    held,
    `${label}: ${brl(balance)}`,
    `Resultado: ${signedBrl(result)} (${signedPercent((result / position.paid) * 100)})`,
  ];
}

/**
 * lastKnown: só para o dólar em dia sem cotação (fim de semana ou feriado).
 * Saldo e resultado usam essa última cotação conhecida.
 */
export function dailySection(
  asset: 'USD' | 'BTC',
  quotes: Point[],
  contributions: Contribution[],
  lastKnown: Point | null = null,
): string[] {
  const stats = quoteStats(quotes);
  let market = ['Cotações do dia: sem dados'];
  if (stats) {
    market = [
      `Média: ${brl(stats.average)}`,
      `Mínima: ${brl(stats.min)} · Máxima: ${brl(stats.max)}`,
      `Última: ${brl(stats.last.price)} (${dateTimeBr(stats.last.quoted_at)})`,
    ];
  } else if (lastKnown) {
    market = [
      'Média, mínima e máxima: sem negociação hoje',
      `mercado fechado — última cotação de ${dateTimeBr(lastKnown.quoted_at)}: ${brl(lastKnown.price)}`,
    ];
  }
  const price = stats?.last.price ?? lastKnown?.price ?? null;
  return [...market, ...positionLines(asset, 'Saldo', contributions, price)];
}

export function monthlySection(
  asset: 'USD' | 'BTC',
  month: string,
  quotes: Point[],
  contributions: Contribution[],
): string[] {
  const stats = quoteStats(quotes);
  const market = stats
    ? [
        `Média: ${brl(stats.average)}`,
        `Faixa: ${brl(stats.min)} a ${brl(stats.max)}`,
        `Fechamento: ${brl(stats.last.price)} (${dateTimeBr(stats.last.quoted_at)})`,
      ]
    : ['Cotações do mês: sem dados'];
  const inMonth = contributions.filter((c) => c.date.startsWith(month));
  const added = totals(inMonth);
  const deposits =
    inMonth.length === 0
      ? 'Aportes no mês: sem dados'
      : `Aportes no mês: ${brl(added.paid)}` +
        (added.averagePrice === null ? '' : ` · preço médio ${brl(added.averagePrice)}`);
  return [
    ...market,
    deposits,
    ...positionLines(asset, 'Saldo no fechamento', contributions, stats?.last.price ?? null),
  ];
}

export async function buildReport(report: Report, store: Store, userId: string): Promise<string> {
  const monthly = report.type === 'monthly';
  const month = report.period.slice(0, 7);
  const bounds = monthly ? monthBounds(month) : null;
  const lastDay = bounds?.last ?? report.period;
  const from = startOfLocalDay(report.period);
  const to = startOfLocalDay(bounds?.next ?? addDays(report.period, 1));

  const [contributions, ...quotes] = await Promise.all([
    store.contributionsUntil(userId, lastDay),
    ...ASSETS.map(({ asset }) => store.quotesInRange(asset, from, to)),
  ]);

  const header = monthly
    ? `🗓️ Relatório mensal — ${monthBr(month)}`
    : `📊 Relatório diário — ${dateBr(report.period)}`;
  const sections = await Promise.all(
    ASSETS.map(async ({ asset, title }, index) => {
      const own = (contributions as Contribution[]).filter((c) => c.asset === asset);
      const points = quotes[index] as Point[];
      if (monthly) return [title, ...monthlySection(asset, month, points, own)].join('\n');
      // O bitcoin negocia todos os dias: sem cotação, é "sem dados" mesmo.
      const lastKnown =
        asset === 'USD' && points.length === 0
          ? await store.lastQuoteBefore(asset, to.toISOString())
          : null;
      return [title, ...dailySection(asset, points, own, lastKnown)].join('\n');
    }),
  );
  return [header, ...sections].join('\n\n');
}
