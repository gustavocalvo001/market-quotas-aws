// Relatórios diário e mensal. O CDB fica fora por enquanto.
import { brl, dateBr, monthBr, quantity, signedBrl, signedPercent, timeBr, weekdayBr } from './format.ts';
import type { Contribution, Point, ReportType, Store } from './store.ts';
import { addDays, localTime, monthBounds, previousMonth, startOfLocalDay } from './time.ts';

const ASSETS = [
  { asset: 'USD', title: '💵 DÓLAR', name: 'Dólar' },
  { asset: 'BTC', title: '₿ BITCOIN', name: 'Bitcoin' },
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

export function resultLine(value: number, paid: number): string {
  const result = value - paid;
  if (Math.abs(result) < 0.005) return '• Resultado: R$ 0,00 (0,0%)';
  const [label, icon] = result > 0 ? ['Lucro', '✅'] : ['Prejuízo', '🔻'];
  return `• ${label}: ${signedBrl(result)} (${signedPercent((result / paid) * 100)}) ${icon}`;
}

function wallet(
  asset: 'USD' | 'BTC',
  name: string,
  valueLabel: string,
  contributions: Contribution[],
  price: number | null,
): string[] {
  if (contributions.length === 0) return [`• Você ainda não tem ${name}`];
  const position = totals(contributions);
  const held = [`• Você tem: ${quantity(asset, position.quantity)}`, `• Você pagou: ${brl(position.paid)}`];
  if (price === null) return [...held, `• ${valueLabel}: sem dados`];
  const value = position.quantity * price;
  return [...held, `• ${valueLabel}: ${brl(value)}`, resultLine(value, position.paid)];
}

/**
 * lastKnown: só para o dólar em dia sem cotação (fim de semana ou feriado).
 * A carteira usa essa última cotação conhecida.
 */
export function dailySection(
  asset: 'USD' | 'BTC',
  name: string,
  quotes: Point[],
  contributions: Contribution[],
  lastKnown: Point | null = null,
): string[] {
  const stats = quoteStats(quotes);
  let market = ['Cotação de hoje: sem dados'];
  if (stats) {
    market = [
      `Cotação agora: ${brl(stats.last.price)} (às ${timeBr(stats.last.quoted_at)})`,
      `Hoje variou de ${brl(stats.min)} a ${brl(stats.max)} · média ${brl(stats.average)}`,
    ];
  } else if (lastKnown) {
    market = [`Mercado fechado hoje · última cotação ${brl(lastKnown.price)} (${weekdayBr(lastKnown.quoted_at)})`];
  }
  const price = stats?.last.price ?? lastKnown?.price ?? null;
  return [...market, '', 'Sua carteira', ...wallet(asset, name, 'Vale hoje', contributions, price)];
}

export function monthlySection(
  asset: 'USD' | 'BTC',
  name: string,
  month: string,
  quotes: Point[],
  contributions: Contribution[],
): string[] {
  const stats = quoteStats(quotes);
  const market = stats
    ? `No mês variou de ${brl(stats.min)} a ${brl(stats.max)} · média ${brl(stats.average)}`
    : 'No mês: sem dados de cotação';
  const inMonth = contributions.filter((c) => c.date.startsWith(month));
  const added = totals(inMonth);
  const average = added.averagePrice === null ? '' : `, média de ${brl(added.averagePrice)}`;
  const bought =
    inMonth.length === 0
      ? 'Você não comprou neste mês'
      : `Você comprou: ${brl(added.paid)} (${quantity(asset, added.quantity)}${average})`;
  return [
    market,
    bought,
    '',
    'Sua carteira no fim do mês',
    ...wallet(asset, name, 'Valia', contributions, stats?.last.price ?? null),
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
    ? `📅 Fechamento de ${monthBr(month)}`
    : `📊 Resumo do dia — ${dateBr(report.period)}`;
  const sections = await Promise.all(
    ASSETS.map(async ({ asset, title, name }, index) => {
      const own = (contributions as Contribution[]).filter((c) => c.asset === asset);
      const points = quotes[index] as Point[];
      if (monthly) return [title, ...monthlySection(asset, name, month, points, own)].join('\n');
      // O bitcoin negocia todos os dias: sem cotação, é "sem dados" mesmo.
      const lastKnown =
        asset === 'USD' && points.length === 0
          ? await store.lastQuoteBefore(asset, to.toISOString())
          : null;
      return [title, ...dailySection(asset, name, points, own, lastKnown)].join('\n');
    }),
  );
  return [header, ...sections].join('\n\n');
}
