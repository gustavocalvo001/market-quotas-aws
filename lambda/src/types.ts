export type Asset = 'USD' | 'BTC' | 'USDT' | 'CDI';

export interface Quote {
  asset: Asset;
  price: number;
  source: string;
  quoted_at: string;
}
