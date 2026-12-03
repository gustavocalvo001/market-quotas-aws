/** Converte para número e garante que é finito e maior que zero. */
export function parsePrice(value: unknown, label: string): number {
  const price = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`Valor inválido em ${label}: ${JSON.stringify(value)}`);
  }
  return price;
}
