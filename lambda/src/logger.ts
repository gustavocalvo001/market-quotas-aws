type Level = 'info' | 'warn' | 'error';

// Escreve direto no stdout: cada linha chega ao CloudWatch como um JSON puro,
// sem o prefixo que o console.log da Lambda adiciona.
export function log(level: Level, message: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ ...fields, level, message })}\n`);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
