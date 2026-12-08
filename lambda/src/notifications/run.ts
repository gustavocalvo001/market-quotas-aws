// Orquestra alertas e relatórios. Nada aqui lança erro: a coleta é o principal.
import { errorMessage, log } from '../logger.ts';
import type { Quote } from '../types.ts';
import { parsePriceAlerts, runAlerts } from './alerts.ts';
import { logNotificationError } from './log.ts';
import { buildReport, dueReports, type Report } from './reports.ts';
import type { Store } from './store.ts';
import { addDays, localTime, previousMonth } from './time.ts';

export interface Dependencies {
  store: () => Promise<Store>;
  send: (text: string) => Promise<void>;
  readReportUserId: () => Promise<string>;
}

async function alerts(saved: Quote[], deps: Dependencies): Promise<void> {
  if (!saved.some((quote) => quote.asset === 'USD' || quote.asset === 'BTC')) return;
  let store: Store;
  let parsed;
  try {
    store = await deps.store();
    parsed = parsePriceAlerts(await store.activeAlerts(await deps.readReportUserId()));
  } catch (error) {
    logNotificationError('price_alerts_unavailable', {}, error);
    return;
  }
  log('info', 'price_alerts_loaded', { active: parsed.alerts.length, ignored: parsed.ignored });
  await runAlerts(saved, parsed.alerts, store, deps.send);
}

async function scheduledReport(report: Report, deps: Dependencies): Promise<void> {
  try {
    const store = await deps.store();
    if (await store.reportSent(report.type, report.period)) return;
    await deps.send(await buildReport(report, store, await deps.readReportUserId()));
    // Grava só depois do envio: se algo falhar antes, a próxima execução tenta de novo.
    await store.logReport(report.type, report.period);
    log('info', 'report_sent', { ...report });
  } catch (error) {
    logNotificationError('report_failed', { ...report }, error);
  }
}

export async function runNotifications(saved: Quote[], now: Date, deps: Dependencies): Promise<void> {
  const tasks = [alerts(saved, deps), ...dueReports(now).map((report) => scheduledReport(report, deps))];
  for (const result of await Promise.allSettled(tasks)) {
    if (result.status === 'rejected') logNotificationError('notifications_failed', {}, result.reason);
  }
}

/** Limita o tempo das notificações para a Lambda nunca estourar o timeout por causa delas. */
export async function withDeadline(task: Promise<void>, milliseconds: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logNotificationError('notifications_timeout', { milliseconds });
      resolve();
    }, Math.max(0, milliseconds));
  });
  try {
    await Promise.race([task, deadline]);
  } catch (error) {
    logNotificationError('notifications_failed', {}, error);
  } finally {
    clearTimeout(timer);
  }
}

// --- Comandos de teste, invocados manualmente ---

export interface Command {
  testMessage?: unknown;
  forceReport?: unknown;
  period?: unknown;
}

/** Devolve o comando de teste, ou null para uma execução normal do schedule. */
export function parseCommand(event: unknown): Command | null {
  if (typeof event !== 'object' || event === null) return null;
  return 'forceReport' in event || 'testMessage' in event ? (event as Command) : null;
}

export function forcedReport(command: Command, now: Date): Report {
  const today = localTime(now).date;
  const { forceReport: type, period } = command;
  if (type === 'daily') {
    const day = period === undefined ? today : String(period);
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(day) || addDays(day, 0) !== day) {
      throw new Error('period do diário deve ser uma data AAAA-MM-DD');
    }
    return { type, period: day };
  }
  if (type === 'monthly') {
    const month = period === undefined ? previousMonth(today) : String(period);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('period do mensal deve ser AAAA-MM');
    return { type, period: `${month}-01` };
  }
  throw new Error('forceReport deve ser "daily" ou "monthly"');
}

/** Envia na hora, sem coletar, sem alertas e sem gravar no report_log. */
export async function runCommand(command: Command, now: Date, deps: Dependencies) {
  try {
    if (command.forceReport === undefined) {
      if (command.testMessage !== true) throw new Error('use {"testMessage": true}');
      await deps.send('✅ market-quotes: mensagem de teste.');
      log('info', 'test_message_sent');
      return { sent: true };
    }
    const report = forcedReport(command, now);
    await deps.send(await buildReport(report, await deps.store(), await deps.readReportUserId()));
    log('info', 'report_sent', { ...report, forced: true });
    return { sent: true, ...report };
  } catch (error) {
    logNotificationError('command_failed', {}, error);
    return { sent: false, error: errorMessage(error) };
  }
}
