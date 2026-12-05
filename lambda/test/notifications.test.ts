import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crossed, crossingMessage, parseAlertRules, pickReference, runAlerts } from '../src/notifications/alerts.ts';
import { brl, quantity, signedBrl, signedPercent } from '../src/notifications/format.ts';
import { buildReport, dueReports, totals } from '../src/notifications/reports.ts';
import { forcedReport, parseCommand, runCommand, runNotifications, withDeadline, type Dependencies } from '../src/notifications/run.ts';
import { createStore, type Store } from '../src/notifications/store.ts';
import { sendTelegram } from '../src/notifications/telegram.ts';
import { monthBounds } from '../src/notifications/time.ts';
import type { Quote } from '../src/types.ts';

const usd = (price: number): Quote => ({ asset: 'USD', price, source: 'teste', quoted_at: '2026-12-08T15:00:00.000Z' });
const point = (price: number, quoted_at = '2026-12-07T15:00:00.000Z') => ({ price, quoted_at });
const now = new Date('2026-12-08T15:00:00Z');

function fakeStore(overrides: Partial<Store> = {}): Store {
  return {
    lastQuoteBefore: async () => null,
    lastQuoteUntil: async () => null,
    firstQuoteBetween: async () => null,
    quotesInRange: async () => [],
    contributionsUntil: async () => [],
    alertSentSince: async () => false,
    logAlert: async () => {},
    reportSent: async () => false,
    logReport: async () => {},
    ...overrides,
  };
}

function fakeDeps(store: Store, overrides: Partial<Dependencies> = {}) {
  const sent: string[] = [];
  const deps: Dependencies = {
    store: async () => store,
    send: async (text) => void sent.push(text),
    readAlertRules: async () => '{"USD":{"below":5.4}}',
    readReportUserId: async () => '00000000-0000-0000-0000-000000000000',
    ...overrides,
  };
  return { deps, sent };
}

describe('formatação pt-BR', () => {
  it('formata reais, percentuais e quantidades', () => {
    assert.equal(brl(1234.56), 'R$ 1.234,56');
    assert.equal(signedBrl(-12), '−R$ 12,00');
    assert.equal(signedBrl(12), '+R$ 12,00');
    assert.equal(signedPercent(-1.23), '−1,2%');
    assert.equal(signedPercent(0.01), '0,0%');
    assert.equal(quantity('BTC', 0.123456789), '0,12345679 BTC');
    assert.equal(quantity('USD', 1000), 'US$ 1.000,00');
  });
});

describe('alertas', () => {
  it('monta a mensagem do exemplo', () => {
    assert.equal(
      crossingMessage('USD', 'below', 5.4, 5.38, -1.2),
      '💵 Dólar caiu abaixo de R$ 5,40 — agora R$ 5,38 (−1,2% em 24h)',
    );
    assert.match(crossingMessage('USD', 'below', 5.4, 5.3991, null), /agora R\$ 5,3991$/);
  });

  it('dispara só na travessia do limite', () => {
    assert.equal(crossed('below', 5.41, 5.39, 5.4), true);
    assert.equal(crossed('below', 5.39, 5.38, 5.4), false);
    assert.equal(crossed('above', 5.99, 6.01, 6), true);
    assert.equal(crossed('above', 6.01, 6.02, 6), false);
  });

  it('envia na travessia e não repete na execução seguinte', async () => {
    for (const [previous, expected] of [[5.41, 1], [5.39, 0]] as const) {
      const { deps, sent } = fakeDeps(fakeStore({ lastQuoteBefore: async () => point(previous) }));
      await runNotifications([usd(5.38)], now, deps);
      assert.equal(sent.length, expected);
    }
  });

  it('envia o cruzamento mesmo se a consulta de 24h falhar', async () => {
    const { deps, sent } = fakeDeps(
      fakeStore({
        lastQuoteBefore: async () => point(5.41),
        lastQuoteUntil: async () => { throw new Error('fora'); },
      }),
    );
    await runNotifications([usd(5.38)], now, deps);
    assert.deepEqual(sent, ['💵 Dólar caiu abaixo de R$ 5,40 — agora R$ 5,38']);
  });

  it('não envia sem cotação anterior nem sem cotação nova', async () => {
    const { deps, sent } = fakeDeps(fakeStore());
    await runNotifications([usd(5.38)], now, deps);
    await runNotifications([], now, deps);
    assert.equal(sent.length, 0);
  });

  it('respeita o intervalo de 6h e grava só depois do envio', async () => {
    const logged: string[] = [];
    const base = { lastQuoteUntil: async () => point(5), logAlert: async () => void logged.push('ok') };
    const rules = { USD: { changePct24h: 5 } };
    const sent: string[] = [];
    await runAlerts([usd(5.5)], rules, fakeStore({ ...base, alertSentSince: async () => true }), async (t) => void sent.push(t), now);
    assert.equal(sent.length, 0);
    await runAlerts([usd(5.5)], rules, fakeStore(base), async () => { throw new Error('fora'); }, now);
    assert.equal(logged.length, 0);
    await runAlerts([usd(5.5)], rules, fakeStore(base), async (t) => void sent.push(t), now);
    assert.deepEqual(sent, ['💵 Dólar subiu 10,0% em 24h — agora R$ 5,50']);
    assert.equal(logged.length, 1);
  });

  it('escolhe a referência de 24h', () => {
    const target = new Date('2026-12-07T15:00:00Z');
    const near = point(2, '2026-12-07T15:10:00Z');
    const old = point(1, '2026-12-07T14:00:00Z');
    assert.equal(pickReference(old, near, target), near);
    const friday = point(3, '2026-12-04T22:00:00Z');
    assert.equal(pickReference(friday, point(4, '2026-12-08T12:00:00Z'), target), friday);
    assert.equal(pickReference(point(1, '2026-12-01T00:00:00Z'), null, target), null);
  });

  it('valida as regras', () => {
    const { rules, problems } = parseAlertRules('﻿{"USD":{"below":5.4,"x":1},"CDB":{},"BTC":{"changePct24h":"5"}}');
    assert.deepEqual(rules, { USD: { below: 5.4 }, BTC: {} });
    assert.equal(problems.length, 3);
    assert.throws(() => parseAlertRules('{USD:{below:5}}'));
    assert.throws(() => parseAlertRules('[]'));
  });

  it('segue sem alertas com regras ausentes ou JSON inválido', async () => {
    for (const readAlertRules of [async () => 'quebrado', async () => { throw new Error('ParameterNotFound'); }]) {
      const { deps, sent } = fakeDeps(fakeStore(), { readAlertRules });
      await runNotifications([usd(5.38)], now, deps);
      assert.equal(sent.length, 0);
    }
  });
});

describe('quando os relatórios saem (horário de São Paulo)', () => {
  const due = (local: string) => dueReports(new Date(`${local}-03:00`));

  it('diário a partir das 23:30, com nova tentativa até as 06:00', () => {
    assert.deepEqual(due('2026-12-05T23:29:00'), []);
    assert.deepEqual(due('2026-12-05T23:46:00'), [{ type: 'daily', period: '2026-12-05' }]);
    assert.deepEqual(due('2026-12-06T00:16:00'), [{ type: 'daily', period: '2026-12-05' }]);
    assert.deepEqual(due('2026-12-06T06:16:00'), []);
  });

  it('mensal no dia 1º a partir das 08:00', () => {
    assert.deepEqual(due('2027-01-01T07:46:00'), []);
    assert.deepEqual(due('2027-01-01T08:16:00'), [{ type: 'monthly', period: '2026-12-01' }]);
    assert.deepEqual(due('2027-01-02T08:16:00'), []);
    assert.deepEqual(monthBounds('2028-02'), { first: '2028-02-01', last: '2028-02-29', next: '2028-03-01' });
  });

  it('não reenvia e grava só após envio OK', async () => {
    const at = new Date('2026-12-05T23:46:00-03:00');
    const logged: string[] = [];
    const logReport = async () => void logged.push('ok');
    const already = fakeDeps(fakeStore({ reportSent: async () => true, logReport }));
    await runNotifications([], at, already.deps);
    assert.equal(already.sent.length, 0);
    const broken = fakeDeps(fakeStore({ logReport }), { send: async () => { throw new Error('fora'); } });
    await runNotifications([], at, broken.deps);
    assert.equal(logged.length, 0);
    const ok = fakeDeps(fakeStore({ logReport }));
    await runNotifications([], at, ok.deps);
    assert.equal(ok.sent.length, 1);
    assert.equal(logged.length, 1);
  });
});

describe('conteúdo dos relatórios', () => {
  const contributions = [
    { asset: 'USD' as const, date: '2026-10-10', amount_brl: 500, quantity: 100, fees: 0 },
    { asset: 'USD' as const, date: '2026-11-10', amount_brl: 560, quantity: 100, fees: 10 },
  ];
  const store = fakeStore({
    contributionsUntil: async () => contributions,
    quotesInRange: async (asset) =>
      asset === 'USD' ? [point(5, '2026-11-05T12:00:00Z'), point(6, '2026-11-30T22:00:00Z')] : [],
  });

  it('calcula saldo e resultado no diário e indica sem dados', async () => {
    const text = await buildReport({ type: 'daily', period: '2026-11-30' }, store, 'x');
    assert.match(text, /Média: R\$ 5,50/);
    assert.match(text, /Última: R\$ 6,00 \(30\/11 às 19:00\)/);
    assert.match(text, /Saldo: R\$ 1\.200,00\nResultado: \+R\$ 140,00 \(\+13,2%\)/);
    assert.match(text, /₿ Bitcoin\nCotações do dia: sem dados\nSaldo: sem dados \(sem aportes\)/);
  });

  it('dólar sem cotação no dia usa a última conhecida', async () => {
    const asked: string[] = [];
    const closed = fakeStore({
      contributionsUntil: async () => contributions,
      lastQuoteBefore: async (asset, before) => {
        asked.push(`${asset} ${before}`);
        return point(5.7, '2026-12-04T22:07:09Z');
      },
    });
    const text = await buildReport({ type: 'daily', period: '2026-12-05' }, closed, 'x');
    assert.match(
      text,
      /💵 Dólar\nMédia, mínima e máxima: sem negociação hoje\nmercado fechado — última cotação de 04\/12 às 19:07: R\$ 5,70\n/,
    );
    assert.match(text, /Saldo: R\$ 1\.140,00\nResultado: \+R\$ 80,00 \(\+7,5%\)/);
    // O bitcoin não tem mercado fechado, e só entram cotações até o fim do dia do relatório.
    assert.match(text, /₿ Bitcoin\nCotações do dia: sem dados/);
    assert.deepEqual(asked, ['USD 2026-12-06T03:00:00.000Z']);
  });

  it('sem nenhuma cotação conhecida, o dólar fica sem dados', async () => {
    const empty = fakeStore({ contributionsUntil: async () => contributions });
    const text = await buildReport({ type: 'daily', period: '2026-12-05' }, empty, 'x');
    assert.match(text, /💵 Dólar\nCotações do dia: sem dados\n.*\nSaldo: sem dados \(sem cotações\)/);
  });

  it('calcula aportes do mês no mensal', async () => {
    const text = await buildReport({ type: 'monthly', period: '2026-11-01' }, store, 'x');
    assert.match(text, /Relatório mensal — novembro\/2026/);
    assert.match(text, /Faixa: R\$ 5,00 a R\$ 6,00/);
    assert.match(text, /Aportes no mês: R\$ 560,00 · preço médio R\$ 5,50/);
    assert.match(text, /Saldo no fechamento: R\$ 1\.200,00/);
  });

  it('soma como o app: preço médio sem as taxas', () => {
    assert.deepEqual(totals(contributions), { paid: 1060, quantity: 200, averagePrice: 5.25 });
  });
});

describe('comandos de teste', () => {
  it('só trata como comando um evento com forceReport ou testMessage', () => {
    assert.equal(parseCommand({}), null);
    assert.equal(parseCommand(undefined), null);
    assert.notEqual(parseCommand({ forceReport: 'daily' }), null);
  });

  it('define o período e rejeita valores inválidos', () => {
    assert.deepEqual(forcedReport({ forceReport: 'daily' }, now), { type: 'daily', period: '2026-12-08' });
    assert.deepEqual(forcedReport({ forceReport: 'monthly', period: '2026-11' }, now), { type: 'monthly', period: '2026-11-01' });
    assert.throws(() => forcedReport({ forceReport: 'monthly', period: '2026-13' }, now));
    assert.throws(() => forcedReport({ forceReport: 'daily', period: '2026-02-30' }, now));
    assert.throws(() => forcedReport({ forceReport: 'semanal' }, now));
  });

  it('envia na hora sem tocar no report_log', async () => {
    const touched = () => { throw new Error('não deveria usar o report_log'); };
    const { deps, sent } = fakeDeps(fakeStore({ reportSent: touched, logReport: touched }));
    const result = await runCommand({ forceReport: 'daily' }, now, deps);
    assert.equal(result.sent, true);
    assert.equal(sent.length, 1);
  });

  it('devolve o erro sem lançar', async () => {
    const { deps } = fakeDeps(fakeStore(), { send: async () => { throw new Error('fora'); } });
    assert.equal((await runCommand({ testMessage: true }, now, deps)).sent, false);
  });
});

describe('erros de notificação nos logs', () => {
  it('saem marcados com o scope usado pelo metric filter', async (t) => {
    const lines: string[] = [];
    // Captura só as linhas de log: o executor de testes também usa o stdout.
    const write = process.stdout.write.bind(process.stdout) as (...args: unknown[]) => boolean;
    t.mock.method(process.stdout, 'write', (...args: unknown[]) => {
      const [chunk] = args;
      if (typeof chunk !== 'string' || !chunk.startsWith('{')) return write(...args);
      lines.push(chunk);
      return true;
    });
    const fail = async (): Promise<never> => { throw new Error('fora'); };
    const at = new Date('2026-12-05T23:46:00-03:00');
    await runNotifications([usd(5.38)], at, fakeDeps(fakeStore({ lastQuoteBefore: fail })).deps);
    await runNotifications([usd(5.38)], at, fakeDeps(fakeStore(), { readAlertRules: fail }).deps);
    await runNotifications([], at, fakeDeps(fakeStore(), { send: fail }).deps);
    await runCommand({ testMessage: true }, at, fakeDeps(fakeStore(), { send: fail }).deps);
    await withDeadline(new Promise<void>(() => {}), 1);
    t.mock.restoreAll();

    const errors = lines
      .map((line) => JSON.parse(line) as { level: string; scope?: string; message: string })
      .filter((entry) => entry.level === 'error');
    assert.deepEqual(
      [...new Set(errors.map((entry) => entry.message))].sort(),
      ['alert_failed', 'alert_rules_unavailable', 'command_failed', 'notifications_timeout', 'report_failed'],
    );
    assert.ok(errors.every((entry) => entry.scope === 'notifications'));
  });
});

describe('proteções', () => {
  it('o prazo encerra notificações travadas', async () => {
    await withDeadline(new Promise<void>(() => {}), 10);
  });

  it('pagina as consultas até a página vazia', async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async (url: string) => {
      const offset = Number(new URL(url).searchParams.get('offset'));
      const size = offset === 0 ? 1000 : offset === 1000 ? 440 : 0;
      return Response.json(Array.from({ length: size }, () => point(1)));
    });
    const store = createStore({ supabaseUrl: 'https://exemplo.test', supabaseKey: 'k' });
    assert.equal((await store.quotesInRange('BTC', now, now)).length, 1440);
    assert.equal(mock.mock.callCount(), 3);
  });

  it('não expõe o token nem o chat id em erros do Telegram', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('token-secreto chat-123', { status: 401 }));
    await assert.rejects(sendTelegram({ token: 'token-secreto', chatId: 'chat-123' }, 'oi'), (error: Error) => {
      assert.match(error.message, /HTTP 401/);
      assert.doesNotMatch(error.message, /token-secreto|chat-123/);
      return true;
    });
  });
});
