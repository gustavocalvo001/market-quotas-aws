import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { alertMessage, crossed, parsePriceAlerts } from '../src/notifications/alerts.ts';
import { brl, quantity, signedBrl, signedPercent, weekdayBr } from '../src/notifications/format.ts';
import { buildReport, dueReports, resultLine, totals } from '../src/notifications/reports.ts';
import { forcedReport, parseCommand, runCommand, runNotifications, withDeadline, type Dependencies } from '../src/notifications/run.ts';
import { createStore, type Store } from '../src/notifications/store.ts';
import { sendTelegram } from '../src/notifications/telegram.ts';
import { monthBounds } from '../src/notifications/time.ts';
import type { Quote } from '../src/types.ts';

const USER = '00000000-0000-0000-0000-000000000000';
const quote = (asset: 'USD' | 'BTC' | 'CDI', price: number): Quote => ({
  asset,
  price,
  source: 'teste',
  quoted_at: '2026-12-08T15:00:00.000Z',
});
const usd = (price: number) => quote('USD', price);
const point = (price: number, quoted_at = '2026-12-07T15:00:00.000Z') => ({ price, quoted_at });
const row = (asset: string, direction: string, target_price: unknown) => ({ asset, direction, target_price });
const now = new Date('2026-12-08T15:00:00Z');

function fakeStore(overrides: Partial<Store> = {}): Store {
  return {
    lastQuoteBefore: async () => null,
    activeAlerts: async () => [],
    quotesInRange: async () => [],
    contributionsUntil: async () => [],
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
    readReportUserId: async () => USER,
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

  it('abrevia o dia da semana no horário de São Paulo', () => {
    assert.equal(weekdayBr('2026-12-04T22:07:09Z'), 'sex, 04/12');
    assert.equal(weekdayBr('2026-12-05T02:00:00Z'), 'sex, 04/12');
    assert.equal(weekdayBr('2026-12-05T15:00:00Z'), 'sáb, 05/12');
    assert.equal(weekdayBr('2026-12-06T15:00:00Z'), 'dom, 06/12');
  });

  it('descreve lucro, prejuízo e resultado zero', () => {
    assert.equal(resultLine(201.78, 200), '• Lucro: +R$ 1,78 (+0,9%) ✅');
    assert.equal(resultLine(196.8, 200), '• Prejuízo: −R$ 3,20 (−1,6%) 🔻');
    assert.equal(resultLine(200, 200), '• Resultado: R$ 0,00 (0,0%)');
    assert.equal(resultLine(199.996, 200), '• Resultado: R$ 0,00 (0,0%)');
  });
});

describe('alertas', () => {
  it('usa os textos definidos', () => {
    assert.equal(
      alertMessage({ asset: 'USD', direction: 'below', target: 5.55 }, 5.54),
      '💵 Hora de comprar dólar! Chegou a R$ 5,55 — agora R$ 5,54',
    );
    assert.equal(
      alertMessage({ asset: 'BTC', direction: 'below', target: 250000 }, 249800),
      '₿ Hora de comprar Bitcoin! Chegou a R$ 250.000,00 — agora R$ 249.800,00',
    );
    assert.equal(
      alertMessage({ asset: 'USD', direction: 'above', target: 6 }, 6.02),
      '📈 Dólar subiu acima de R$ 6,00 — agora R$ 6,02',
    );
    assert.equal(
      alertMessage({ asset: 'BTC', direction: 'above', target: 300000 }, 300500),
      '📈 Bitcoin subiu acima de R$ 300.000,00 — agora R$ 300.500,00',
    );
    assert.match(alertMessage({ asset: 'USD', direction: 'below', target: 5.55 }, 5.5497), /agora R\$ 5,5497$/);
  });

  it('dispara só na travessia do limite', () => {
    assert.equal(crossed('below', 5.41, 5.39, 5.4), true);
    assert.equal(crossed('below', 5.39, 5.38, 5.4), false);
    assert.equal(crossed('above', 5.99, 6.01, 6), true);
    assert.equal(crossed('above', 6.01, 6.02, 6), false);
  });

  it('dispara quando o preço fica igual ao alvo, sem repetir depois', () => {
    assert.equal(crossed('below', 5.41, 5.4, 5.4), true);
    assert.equal(crossed('above', 5.99, 6, 6), true);
    // A cotação anterior já era o alvo: o aviso já saiu.
    assert.equal(crossed('below', 5.4, 5.4, 5.4), false);
    assert.equal(crossed('below', 5.4, 5.39, 5.4), false);
    assert.equal(crossed('above', 6, 6, 6), false);
    assert.equal(crossed('above', 6, 6.01, 6), false);
    assert.equal(
      alertMessage({ asset: 'USD', direction: 'below', target: 5.55 }, 5.55),
      '💵 Hora de comprar dólar! Chegou a R$ 5,55 — agora R$ 5,55',
    );
  });

  it('descarta linhas fora do formato', () => {
    const { alerts, ignored } = parsePriceAlerts([
      row('USD', 'below', '5.55'),
      row('CDB', 'below', 1),
      row('BTC', 'lado', 1),
      row('BTC', 'above', 0),
    ]);
    assert.deepEqual(alerts, [{ asset: 'USD', direction: 'below', target: 5.55 }]);
    assert.equal(ignored, 3);
  });

  it('lê os alertas do usuário e envia só na travessia', async () => {
    const asked: string[] = [];
    for (const [previous, expected] of [[5.41, 1], [5.39, 0]] as const) {
      const { deps, sent } = fakeDeps(
        fakeStore({
          lastQuoteBefore: async () => point(previous),
          activeAlerts: async (userId) => {
            asked.push(userId);
            return [row('USD', 'below', 5.4)];
          },
        }),
      );
      await runNotifications([usd(5.38)], now, deps);
      assert.equal(sent.length, expected);
    }
    assert.deepEqual(asked, [USER, USER]);
  });

  it('avalia vários alvos e uma falha de envio não impede os outros', async () => {
    const sent: string[] = [];
    const { deps } = fakeDeps(
      fakeStore({
        lastQuoteBefore: async () => point(5.6),
        activeAlerts: async () => [row('USD', 'below', 5.55), row('USD', 'below', 5.5), row('BTC', 'below', 1)],
      }),
      {
        send: async (text) => {
          if (text.includes('5,55')) throw new Error('fora');
          sent.push(text);
        },
      },
    );
    await runNotifications([usd(5.45)], now, deps);
    assert.deepEqual(sent, ['💵 Hora de comprar dólar! Chegou a R$ 5,50 — agora R$ 5,45']);
  });

  it('não envia sem cotação anterior e não consulta sem dólar ou bitcoin novos', async () => {
    let reads = 0;
    const { deps, sent } = fakeDeps(
      fakeStore({
        activeAlerts: async () => {
          reads += 1;
          return [row('USD', 'below', 5.4)];
        },
      }),
    );
    await runNotifications([usd(5.38)], now, deps);
    await runNotifications([quote('CDI', 13.65)], now, deps);
    await runNotifications([], now, deps);
    assert.equal(sent.length, 0);
    assert.equal(reads, 1);
  });

  it('consulta só os alertas ativos do usuário', async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async () => Response.json([]));
    await createStore({ supabaseUrl: 'https://exemplo.test', supabaseKey: 'k' }).activeAlerts(USER);
    const url = new URL(String(mock.mock.calls[0]!.arguments[0]));
    assert.equal(url.pathname, '/rest/v1/price_alerts');
    assert.equal(url.searchParams.get('select'), 'asset,direction,target_price');
    assert.equal(url.searchParams.get('user_id'), `eq.${USER}`);
    assert.equal(url.searchParams.get('active'), 'is.true');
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
  const buy = (asset: 'USD' | 'BTC', date: string, amount_brl: number, units: number, fees = 0) => ({
    asset,
    date,
    amount_brl,
    quantity: units,
    fees,
  });

  it('monta o diário', async () => {
    const store = fakeStore({
      contributionsUntil: async () => [buy('USD', '2026-12-01', 200, 35.4)],
      quotesInRange: async (asset) =>
        asset === 'USD'
          ? [point(5.7, '2026-12-06T22:01:00Z')]
          : [
              point(253984, '2026-12-06T04:00:00Z'),
              point(277065, '2026-12-06T10:00:00Z'),
              point(262385.08, '2026-12-06T15:00:00Z'),
              point(276480, '2026-12-07T02:46:00Z'),
            ],
    });
    assert.equal(
      await buildReport({ type: 'daily', period: '2026-12-06' }, store, USER),
      `📊 Resumo do dia — 06/12/2026

💵 DÓLAR
Cotação agora: R$ 5,70 (às 19:01)
Hoje variou de R$ 5,70 a R$ 5,70 · média R$ 5,70

Sua carteira
• Você tem: US$ 35,40
• Você pagou: R$ 200,00
• Vale hoje: R$ 201,78
• Lucro: +R$ 1,78 (+0,9%) ✅

₿ BITCOIN
Cotação agora: R$ 276.480,00 (às 23:46)
Hoje variou de R$ 253.984,00 a R$ 277.065,00 · média R$ 267.478,52

Sua carteira
• Você ainda não tem Bitcoin`,
    );
  });

  it('dólar sem cotação no dia usa a última conhecida', async () => {
    const asked: string[] = [];
    const closed = fakeStore({
      contributionsUntil: async () => [buy('USD', '2026-12-01', 200, 35.4)],
      lastQuoteBefore: async (asset, before) => {
        asked.push(`${asset} ${before}`);
        return point(5.7, '2026-12-04T22:07:09Z');
      },
    });
    const text = await buildReport({ type: 'daily', period: '2026-12-05' }, closed, USER);
    assert.match(
      text,
      /💵 DÓLAR\nMercado fechado hoje · última cotação R\$ 5,70 \(sex, 04\/12\)\n\nSua carteira\n/,
    );
    assert.match(text, /• Vale hoje: R\$ 201,78\n• Lucro: \+R\$ 1,78/);
    // O bitcoin não tem mercado fechado, e só entram cotações até o fim do dia do relatório.
    assert.match(text, /₿ BITCOIN\nCotação de hoje: sem dados/);
    assert.deepEqual(asked, ['USD 2026-12-06T03:00:00.000Z']);
  });

  it('sem nenhuma cotação conhecida, mostra a carteira sem valor', async () => {
    const empty = fakeStore({ contributionsUntil: async () => [buy('USD', '2026-12-01', 200, 35.4)] });
    const text = await buildReport({ type: 'daily', period: '2026-12-05' }, empty, USER);
    assert.match(text, /💵 DÓLAR\nCotação de hoje: sem dados\n/);
    assert.match(text, /• Você pagou: R\$ 200,00\n• Vale hoje: sem dados\n\n₿/);
  });

  it('monta o mensal, com e sem compras no mês', async () => {
    const store = fakeStore({
      contributionsUntil: async () => [
        buy('USD', '2026-10-10', 200, 35.4),
        buy('BTC', '2026-10-10', 1000, 0.004),
        buy('USD', '2026-11-10', 500, 89.93),
      ],
      quotesInRange: async (asset) =>
        asset === 'USD' ? [point(5.53), point(5.57), point(5.55)] : [point(260000)],
    });
    assert.equal(
      await buildReport({ type: 'monthly', period: '2026-11-01' }, store, USER),
      `📅 Fechamento de novembro/2026

💵 DÓLAR
No mês variou de R$ 5,53 a R$ 5,57 · média R$ 5,55
Você comprou: R$ 500,00 (US$ 89,93, média de R$ 5,56)

Sua carteira no fim do mês
• Você tem: US$ 125,33
• Você pagou: R$ 700,00
• Valia: R$ 695,58
• Prejuízo: −R$ 4,42 (−0,6%) 🔻

₿ BITCOIN
No mês variou de R$ 260.000,00 a R$ 260.000,00 · média R$ 260.000,00
Você não comprou neste mês

Sua carteira no fim do mês
• Você tem: 0,004 BTC
• Você pagou: R$ 1.000,00
• Valia: R$ 1.040,00
• Lucro: +R$ 40,00 (+4,0%) ✅`,
    );
  });

  it('soma como o app: preço médio sem as taxas', () => {
    const list = [buy('USD', '2026-10-10', 500, 100), buy('USD', '2026-11-10', 560, 100, 10)];
    assert.deepEqual(totals(list), { paid: 1060, quantity: 200, averagePrice: 5.25 });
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
    const broken = fakeStore({ lastQuoteBefore: fail, activeAlerts: async () => [row('USD', 'below', 5.4)] });
    await runNotifications([usd(5.38)], at, fakeDeps(broken).deps);
    // Falha ao ler a tabela: segue sem alertas, e o relatório do horário ainda sai.
    const noTable = fakeDeps(fakeStore({ activeAlerts: fail }));
    await runNotifications([usd(5.38)], at, noTable.deps);
    await runNotifications([], at, fakeDeps(fakeStore(), { send: fail }).deps);
    await runCommand({ testMessage: true }, at, fakeDeps(fakeStore(), { send: fail }).deps);
    await withDeadline(new Promise<void>(() => {}), 1);
    t.mock.restoreAll();

    assert.equal(noTable.sent.length, 1);
    const errors = lines
      .map((line) => JSON.parse(line) as { level: string; scope?: string; message: string })
      .filter((entry) => entry.level === 'error');
    assert.deepEqual(
      [...new Set(errors.map((entry) => entry.message))].sort(),
      ['alert_failed', 'command_failed', 'notifications_timeout', 'price_alerts_unavailable', 'report_failed'],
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
