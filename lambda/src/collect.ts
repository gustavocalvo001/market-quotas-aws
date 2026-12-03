import { errorMessage, log } from './logger.ts';
import type { Quote } from './types.ts';

export interface Source {
  name: string;
  /** Devolve null quando não há o que coletar nesta execução. */
  fetch: () => Promise<Quote | null>;
}

export interface Summary {
  collected: number;
  inserted: number;
  duplicatesIgnored: number;
}

/**
 * Coleta todas as fontes de forma isolada, grava o que deu certo e só então
 * lança erro se alguma falhou, para a falha contar na métrica Errors.
 */
export async function collect(
  sources: Source[],
  insert: (quotes: Quote[]) => Promise<unknown[]>,
): Promise<Summary> {
  const results = await Promise.allSettled(sources.map((source) => source.fetch()));

  const quotes: Quote[] = [];
  const failed: string[] = [];

  results.forEach((result, index) => {
    const name = sources[index]!.name;
    if (result.status === 'rejected') {
      failed.push(name);
      log('error', 'source_failed', { source: name, error: errorMessage(result.reason) });
    } else if (result.value) {
      quotes.push(result.value);
      const { source: provider, ...quote } = result.value;
      log('info', 'source_ok', { source: name, provider, ...quote });
    } else {
      log('info', 'source_skipped', { source: name });
    }
  });

  const inserted = quotes.length > 0 ? (await insert(quotes)).length : 0;
  const summary: Summary = {
    collected: quotes.length,
    inserted,
    duplicatesIgnored: quotes.length - inserted,
  };
  log('info', 'run_finished', { ...summary, failed });

  if (failed.length > 0) {
    throw new Error(`Falha nas fontes: ${failed.join(', ')}`);
  }
  return summary;
}
