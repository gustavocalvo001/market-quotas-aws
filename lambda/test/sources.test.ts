import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collect } from '../src/collect.ts';
import { parseBinance } from '../src/sources/binance.ts';
import { fetchCdi, parseCdi, previousWeekday, shouldFetchCdi } from '../src/sources/cdi.ts';
import { fetchUsdBrl, parseUsdBrl } from '../src/sources/usdBrl.ts';
import type { Quote } from '../src/types.ts';
import { parsePrice } from '../src/validate.ts';

const quote: Quote = { asset: 'USD', price: 5.5, source: 'teste', quoted_at: '2026-11-30T12:00:00.000Z' };

describe('parsePrice', () => {
  it('aceita número positivo em texto', () => {
    assert.equal(parsePrice('5.5685', 'x'), 5.5685);
  });

  it('rejeita zero, negativo, vazio, texto, infinito e ausente', () => {
    for (const value of [0, -1, '', 'abc', 'Infinity', null, undefined, true]) {
      assert.throws(() => parsePrice(value, 'x'));
    }
  });
});

describe('parsers', () => {
  it('USD usa bid e o timestamp da API', () => {
    const result = parseUsdBrl({ USDBRL: { bid: '5.5685', timestamp: '1796082175' } });
    assert.equal(result.price, 5.5685);
    assert.equal(result.quoted_at, new Date(1796082175 * 1000).toISOString());
  });

  it('Binance confere o símbolo', () => {
    const now = new Date('2026-11-30T12:00:00Z');
    assert.equal(parseBinance({ symbol: 'BTCBRL', price: '332313.0' }, 'BTC', now).price, 332313);
    assert.throws(() => parseBinance({ symbol: 'USDTBRL', price: '5.5' }, 'BTC', now));
  });

  it('CDI usa a data de referência à meia-noite de Brasília', () => {
    const result = parseCdi([{ data: '27/11/2026', valor: '13.65' }]);
    assert.equal(result.price, 13.65);
    assert.equal(result.quoted_at, '2026-11-27T03:00:00.000Z');
  });

  it('rejeita resposta com formato inesperado', () => {
    assert.throws(() => parseUsdBrl({}));
    assert.throws(() => parseCdi([]));
    assert.throws(() => parseCdi({ erro: 'x' }));
  });
});

describe('chave da AwesomeAPI', () => {
  const token = 'token-de-teste';

  it('vai no header x-api-key e não na URL', async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ USDBRL: { bid: '5.5', timestamp: '1796082175' } }),
    );
    await fetchUsdBrl(token);
    const [url, init] = mock.mock.calls[0]!.arguments as unknown as [string, RequestInit];
    assert.equal(url.includes(token), false);
    assert.equal((init.headers as Record<string, string>)['x-api-key'], token);
  });

  it('não aparece na mensagem de erro', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(`chave ${token} recusada`, { status: 401 }));
    await assert.rejects(fetchUsdBrl(token), (error: Error) => {
      assert.match(error.message, /HTTP 401/);
      assert.equal(error.message.includes(token), false);
      return true;
    });
  });
});

describe('regra do CDI', () => {
  const friday = '2026-11-27T03:00:00+00:00';

  it('calcula o dia útil anterior pulando o fim de semana', () => {
    assert.equal(previousWeekday(new Date('2026-11-30T12:00:00Z')), '2026-11-27');
    assert.equal(previousWeekday(new Date('2026-12-01T12:00:00Z')), '2026-11-30');
    assert.equal(previousWeekday(new Date('2026-11-28T12:00:00Z')), '2026-11-27');
  });

  it('busca quando a tabela não tem CDI', () => {
    assert.equal(shouldFetchCdi(null, new Date('2026-11-30T03:00:00Z')), true);
  });

  it('não busca antes das 12h UTC', () => {
    assert.equal(shouldFetchCdi(friday, new Date('2026-12-01T11:59:00Z')), false);
  });

  it('não busca se o dia útil anterior já foi gravado', () => {
    assert.equal(shouldFetchCdi(friday, new Date('2026-11-29T15:00:00Z')), false);
    assert.equal(shouldFetchCdi(friday, new Date('2026-11-30T15:00:00Z')), false);
  });

  it('busca quando falta o dia útil anterior', () => {
    assert.equal(shouldFetchCdi(friday, new Date('2026-12-01T12:00:00Z')), true);
  });
});

describe('CDI com HTTP 304', () => {
  it('é "sem dado novo": a fonte é pulada e a execução não falha', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 304 }));
    const summary = await collect([{ name: 'CDI', fetch: fetchCdi }], async () => []);
    assert.equal(summary.collected, 0);
  });

  it('outros erros HTTP continuam sendo falha', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('erro', { status: 500 }));
    await assert.rejects(collect([{ name: 'CDI', fetch: fetchCdi }], async () => []), /Falha nas fontes: CDI/);
  });
});

describe('collect', () => {
  const ok = { name: 'USD', fetch: async () => quote };
  const broken = {
    name: 'BTC',
    fetch: async (): Promise<Quote> => {
      throw new Error('fora do ar');
    },
  };

  it('grava o que deu certo e depois lança erro na falha parcial', async () => {
    const saved: Quote[] = [];
    await assert.rejects(
      collect([ok, broken], async (quotes) => {
        saved.push(...quotes);
        return quotes;
      }),
      /Falha nas fontes: BTC/,
    );
    assert.deepEqual(saved, [quote]);
  });

  it('não trata duplicata ignorada como erro', async () => {
    const summary = await collect([ok], async () => []);
    assert.deepEqual(summary, { collected: 1, inserted: 0, duplicatesIgnored: 1 });
  });

  it('não chama o insert sem cotações e ignora fonte pulada', async () => {
    const summary = await collect([{ name: 'CDI', fetch: async () => null }], async () => {
      assert.fail('insert não deveria ser chamado');
    });
    assert.equal(summary.collected, 0);
  });
});
