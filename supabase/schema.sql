-- market-quotes-aws: rodar uma vez no SQL Editor do Supabase.
-- Se algum comando falhar, a transação inteira é desfeita.
begin;

create table public.market_quotes (
  id         bigint generated always as identity primary key,
  asset      text        not null check (asset in ('USD','BTC','USDT','CDI')),
  price      numeric     not null check (price > 0),
  source     text        not null,
  quoted_at  timestamptz not null,
  created_at timestamptz not null default now()
);

comment on column public.market_quotes.price is
  'USD, BTC e USDT em BRL; CDI em % a.a. (base 252)';

-- Evita duplicatas. O insert usa on_conflict=asset,quoted_at e ignora repetidas.
alter table public.market_quotes
  add constraint market_quotes_asset_quoted_at_key unique (asset, quoted_at);

create index market_quotes_asset_quoted_at_idx
  on public.market_quotes (asset, quoted_at desc);

alter table public.market_quotes enable row level security;

-- Sem policy de INSERT: só a service_role (que ignora o RLS) grava.
create policy "authenticated can read market quotes"
  on public.market_quotes
  for select
  to authenticated
  using (true);

revoke all on public.market_quotes from anon, authenticated;
grant select on public.market_quotes to authenticated;
grant select, insert on public.market_quotes to service_role;

-- security_invoker: sem isso, a view ignoraria o RLS de quem consulta.
create view public.latest_quotes
with (security_invoker = true) as
select distinct on (asset)
  id, asset, price, source, quoted_at, created_at
from public.market_quotes
order by asset, quoted_at desc, created_at desc;

revoke all on public.latest_quotes from anon, authenticated;
grant select on public.latest_quotes to authenticated, service_role;

commit;
