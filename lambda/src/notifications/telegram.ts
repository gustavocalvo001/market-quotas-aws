import { HTTP_TIMEOUT_MS } from '../http.ts';

export interface TelegramCredentials {
  token: string;
  chatId: string;
}

export async function sendTelegram(credentials: TelegramCredentials, text: string): Promise<void> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${credentials.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: credentials.chatId, text }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Telegram HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
  } catch (error) {
    // O token faz parte da URL: nunca deixa ele nem o chat id irem ao log.
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      message.replaceAll(credentials.token, '[oculto]').replaceAll(credentials.chatId, '[oculto]'),
    );
  }
}
