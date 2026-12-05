import { errorMessage, log } from '../logger.ts';

/**
 * Erro de alerta, relatório ou Telegram. O campo scope alimenta o metric filter
 * do segundo alarme (infra/monitoring.tf): não renomear sem alterar o filtro.
 */
export function logNotificationError(
  message: string,
  fields: Record<string, unknown>,
  error?: unknown,
): void {
  log('error', message, {
    ...fields,
    ...(error === undefined ? {} : { error: errorMessage(error) }),
    scope: 'notifications',
  });
}
