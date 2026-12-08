-- Alertas e relatórios no Telegram: rodar uma vez no SQL Editor do Supabase.
-- Requer public.market_quotes (schema.sql) e public.investment_contributions (app Pão Duro).
begin;

-- Relatórios já enviados (envio único por período).
-- period: no diário, o dia; no mensal, o primeiro dia do mês.
create table public.report_log (
  id          bigint generated always as identity primary key,
  report_type text        not null check (report_type in ('daily','monthly')),
  period      date        not null,
  sent_at     timestamptz not null default now(),
  constraint report_log_type_period_key unique (report_type, period)
);

-- Sem uso desde que os alertas passaram a vir de price_alerts (tabela do app).
-- Guardava os alertas de variação em 24h já enviados.
create table public.alert_log (
  id      bigint generated always as identity primary key,
  asset   text        not null check (asset in ('USD','BTC','USDT')),
  rule    text        not null check (rule in ('changePct24h')),
  sent_at timestamptz not null default now()
);

create index alert_log_asset_rule_sent_at_idx
  on public.alert_log (asset, rule, sent_at desc);

-- RLS ligado e sem policies: só a chave secreta (service_role) acessa.
alter table public.report_log enable row level security;
alter table public.alert_log  enable row level security;

revoke all on public.report_log, public.alert_log from anon, authenticated;
grant select, insert on public.report_log, public.alert_log to service_role;

-- A Lambda lê os aportes do usuário dos relatórios.
grant select on public.investment_contributions to service_role;

commit;
