# market-quotes-aws

Coletor serverless de cotações que alimenta o módulo Investimentos do app **Pão Duro** (React + Supabase).

## Problema

O módulo Investimentos precisa de dólar, bitcoin, USDT e CDI atualizados e com histórico. Buscar isso no navegador exporia o app a limites e indisponibilidade das APIs e não guardaria histórico. Este projeto coleta os valores a cada 30 minutos e os grava no Supabase, de onde o app apenas lê.

| Ativo | Fonte | Unidade | `quoted_at` |
|---|---|---|---|
| USD | AwesomeAPI (`bid`) | BRL | horário informado pela API |
| BTC, USDT | Binance (`data-api.binance.vision`) | BRL | horário da coleta |
| CDI | Banco Central, SGS série 4389 | % a.a. (base 252) | data de referência |

A AwesomeAPI usa uma chave gratuita, enviada no header `x-api-key`. Binance e Banco Central não usam chave.

## Arquitetura

```mermaid
flowchart LR
  S[EventBridge Scheduler<br/>a cada 30 min] --> L[Lambda<br/>Node.js 22, arm64, 256 MB]
  P[(SSM Parameter Store<br/>SecureString)] --> L
  L --> A[AwesomeAPI]
  L --> B[Binance]
  L --> C[Banco Central SGS]
  L -->|REST| DB[(Supabase<br/>market_quotes)]
  DB --> APP[App Pão Duro]
  DB --> L
  L --> TG[Telegram<br/>alertas e relatórios]
  L --> LOG[CloudWatch Logs<br/>14 dias]
  L -.métrica Errors.-> AL[Alarme: coleta] --> SNS[SNS] --> E[E-mail]
  LOG -.metric filter.-> AN[Alarme: notificações] --> SNS
```

Região: `us-east-2` (Ohio).

### Por que `us-east-2`

O plano inicial usava `us-east-1` e foi alterado para `sa-east-1` (São Paulo), por causa de relatos de que a Binance recusa acessos dos EUA com HTTP 451. No deploy, uma Service Control Policy (SCP) da organização AWS negou os serviços do projeto em São Paulo. Entre as regiões testadas, só `us-east-2` permitiu as consultas a Lambda, SSM e Scheduler. A conta foi mantida no Free plan, sem upgrade para alterar essa restrição.

Na primeira invocação em `us-east-2` (30/11/2026, horário de Brasília), `data-api.binance.vision` respondeu para BTC e USDT, sem HTTP 451. Se isso mudar, o plano B a avaliar é a API pública do Mercado Bitcoin, ainda não testada nem implementada.

Se for usar este projeto em outra conta, confira quais regiões ela permite e ajuste a variável `region` e os comandos abaixo.

## Chave da AwesomeAPI

O projeto começou sem chave. Nas duas primeiras execuções na AWS, a AwesomeAPI respondeu HTTP 429 `QuotaExceeded`, enquanto as outras fontes funcionaram. A causa não foi confirmada; a hipótese é o limite sem chave em IPs compartilhados da Lambda. Por isso a coleta do USD passou a usar uma [chave gratuita](https://docs.awesomeapi.com.br/instrucoes-api-key). A chave é lida do SSM só por essa fonte: uma falha nela não interrompe as outras. Na primeira invocação manual com a chave, o USD foi coletado e gravado.

## Comportamento

- Cada fonte é isolada (`Promise.allSettled`). O que deu certo é gravado e, se alguma fonte falhou, a execução termina com erro para disparar o alarme.
- Só entram valores numéricos maiores que zero.
- A restrição `unique (asset, quoted_at)` com `on_conflict` ignora cotações repetidas sem derrubar o lote. Duplicata não é erro.
- Não há retries, nem no Scheduler nem na invocação assíncrona.
- CDI: a partir das 12h UTC, o Banco Central só é consultado se o CDI do último dia útil (segunda a sexta) ainda não estiver gravado. Em geral é uma consulta por dia útil. Em feriados, ou enquanto o dado não é publicado, a consulta se repete a cada execução. Com a tabela sem CDI, a busca acontece em qualquer horário. Se o Banco Central responder HTTP 304, é "sem dado novo": a fonte é pulada (`source_skipped`), sem erro, e a consulta se repete na execução seguinte.
- Logs em JSON, uma linha por evento.

## Alertas e Relatórios

Depois de gravar as cotações, a mesma Lambda envia mensagens pelo Telegram. Falhas aqui **não falham a execução**. Elas são registradas como erro estruturado com `"scope":"notifications"`, que um metric filter transforma na métrica `MarketQuotes/NotificationErrors`. Um segundo alarme (pelo menos 1 em 1h; sem dados não dispara) avisa pelo mesmo tópico SNS. Falhas dos comandos de teste também contam. O prazo das notificações termina antes do timeout da Lambda (60 s).

### Alertas

Vêm da tabela `public.price_alerts` do Supabase, configurada pelo app. A cada execução com cotação nova de dólar ou bitcoin, a Lambda lê os alertas com `user_id` igual ao `report-user-id` e `active = true`:

| Coluna | Valores |
|---|---|
| `asset` | `USD` ou `BTC` |
| `direction` | `below` ou `above` |
| `target_price` | preço-alvo em R$ |

- Dispara só na **travessia**, e o preço igual ao alvo conta como atingido: `below` exige anterior > alvo e nova <= alvo; `above` exige anterior < alvo e nova >= alvo. Um alerta criado com o preço já no alvo ou além dele só dispara depois que o preço sair e cruzar de novo.
- Só cotações recém-gravadas são avaliadas: uma duplicata ignorada não repete alerta.
- Se o envio falhar, aquele alerta se perde.
- Se a tabela não puder ser lida, a coleta segue sem alertas e o erro conta no alarme de notificações.

Mensagens:

```text
💵 Hora de comprar dólar! Chegou a R$ 5,55 — agora R$ 5,54
₿ Hora de comprar Bitcoin! Chegou a R$ 250.000,00 — agora R$ 249.800,00
📈 Dólar subiu acima de R$ 6,00 — agora R$ 6,02
```

### Relatórios (horário de São Paulo)

| Relatório | Quando | Conteúdo, para dólar e bitcoin |
|---|---|---|
| Diário (`📊 Resumo do dia`) | primeira execução a partir das 23:30 | cotação atual, faixa e média do dia; carteira: quantidade, total pago, valor e lucro ou prejuízo |
| Mensal (`📅 Fechamento`) | primeira execução do dia 1º a partir das 08:00 | faixa e média do mês anterior; compras do mês; carteira no fim do mês |

- Valor da carteira = quantidade acumulada × última cotação do período. Lucro ou prejuízo = valor − total pago (`amount_brl`). A média das compras segue a fórmula do app: (pago − taxas) / quantidade.
- No diário, se o dólar não teve cotação no dia (fim de semana ou feriado), aparece "Mercado fechado hoje · última cotação R$ X (dia, DD/MM)", e a carteira usa essa cotação. Não há calendário de feriados: um dia inteiro de falha na fonte teria a mesma mensagem.
- Sem aportes: "Você ainda não tem Dólar" ou "Bitcoin". Sem compras no mês: "Você não comprou neste mês". O CDB fica fora por enquanto.
- Envio único, controlado pela tabela `report_log`, gravada só depois do envio. Se o diário falhar, há nova tentativa a cada execução até as 06:00 do dia seguinte; o mensal, até o fim do dia 1º.

### Configuração

1. Rode [supabase/alerts-reports.sql](supabase/alerts-reports.sql) no SQL Editor. Ele requer a tabela `investment_contributions` do app. A tabela `alert_log`, criada por ele, não é mais usada.
2. A tabela `price_alerts` é criada pelo app, não por este projeto. A `service_role` precisa de `select` nela.
3. Crie os parâmetros no SSM:

| Parâmetro | Tipo | Conteúdo |
|---|---|---|
| `/market-quotes/telegram-bot-token` | SecureString | token do bot |
| `/market-quotes/telegram-chat-id` | SecureString | chat que recebe as mensagens |
| `/market-quotes/report-user-id` | String | `user_id` do Supabase usado nos alertas e relatórios |

### Teste

Os comandos abaixo enviam na hora, sem coletar cotações, sem avaliar alertas e sem gravar no `report_log`:

| Evento | Efeito |
|---|---|
| `{"testMessage":true}` | mensagem de teste |
| `{"forceReport":"daily"}` | relatório de hoje (aceita `"period":"AAAA-MM-DD"`) |
| `{"forceReport":"monthly","period":"2026-11"}` | relatório do mês (sem `period`, o anterior) |

```powershell
'{"forceReport":"daily"}' | Set-Content -Encoding ascii event.json
aws lambda invoke --region us-east-2 --function-name market-quotes-collector --payload fileb://event.json --log-type Tail --query LogResult --output text response.json |
  ForEach-Object { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($_)) }
Get-Content response.json
Remove-Item event.json
```

## Custo estimado

Cerca de 1.460 execuções por mês.

| Serviço | Uso mensal estimado | Franquia gratuita | Custo |
|---|---|---|---|
| Lambda | ~1,5 mil requisições, até ~22 mil GB-s no pior caso (256 MB, 60 s) | 1 milhão e 400 mil GB-s | US$ 0 |
| EventBridge Scheduler | ~1,5 mil invocações | 14 milhões | US$ 0 |
| SSM Parameter Store | 6 parâmetros Standard | sem cobrança no uso padrão | US$ 0 |
| KMS | até ~7,5 mil chamadas | 20 mil | US$ 0 |
| CloudWatch Logs e alarmes | poucos MB, 2 alarmes, 1 métrica personalizada | 5 GB, 10 alarmes, 10 métricas | US$ 0 |
| SNS (e-mail) | poucos envios | 1.000 | US$ 0 |

Valores estimados; confira as páginas de preço da AWS. No **Free plan**, a conta é encerrada ao fim de 6 meses ou quando os créditos acabam. Para manter o coletor no ar, é preciso migrar para o plano pago antes disso.

## Deploy

Pré-requisitos: Node.js 22.18 ou superior, Terraform, AWS CLI configurado, um projeto no Supabase e uma chave gratuita da AwesomeAPI. Comandos em PowerShell, a partir da raiz do repositório.

### 1. Banco

Rode [supabase/schema.sql](supabase/schema.sql) no SQL Editor do Supabase. Para os alertas e relatórios, siga também a [configuração](#configuração) deles.

### 2. Segredos no SSM

Os parâmetros são criados fora do Terraform para os valores não irem para o state. `Read-Host` evita que eles fiquem no histórico do PowerShell.

```powershell
$url = Read-Host "URL do projeto Supabase (https://xxxx.supabase.co)"
aws ssm put-parameter --region us-east-2 --name "/market-quotes/supabase-url" --type SecureString --value $url --tags Key=Project,Value=market-quotes Key=Owner,Value=gustavo

$secure = Read-Host "Chave secreta do Supabase (sb_secret_...)" -AsSecureString
$key = [System.Net.NetworkCredential]::new('', $secure).Password
aws ssm put-parameter --region us-east-2 --name "/market-quotes/supabase-service-role-key" --type SecureString --value $key --tags Key=Project,Value=market-quotes Key=Owner,Value=gustavo
Remove-Variable url, key, secure

$secure = Read-Host "Chave da AwesomeAPI" -AsSecureString
$token = [System.Net.NetworkCredential]::new('', $secure).Password.Trim()
aws ssm put-parameter --region us-east-2 --name "/market-quotes/awesomeapi-token" --type SecureString --value $token --tags Key=Project,Value=market-quotes Key=Owner,Value=gustavo
Remove-Variable token, secure
```

Para trocar um valor existente, use `--overwrite` no lugar de `--tags` (a AWS CLI não aceita os dois juntos).

### 3. Build

```powershell
cd lambda
npm ci
npm run typecheck
npm test
npm run build
cd ..
```

### 4. Infraestrutura

```powershell
cd infra
Copy-Item terraform.tfvars.example terraform.tfvars   # preencha o e-mail
terraform init
terraform plan -out tfplan
terraform apply tfplan   # só depois de revisar o plano
```

Confirme a assinatura do SNS pelo link enviado ao seu e-mail.

### 5. Teste

```powershell
aws lambda invoke --region us-east-2 --function-name market-quotes-collector --log-type Tail --query LogResult --output text response.json |
  ForEach-Object { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($_)) }
Get-Content response.json
```

No SQL Editor: `select * from public.latest_quotes;`

## Decisões técnicas

- **Serverless:** uma tarefa de poucos segundos a cada 30 minutos não justifica um servidor ligado. Não há máquina para atualizar e o uso cabe nas franquias gratuitas.
- **SSM Parameter Store em vez de Secrets Manager:** parâmetros Standard com `SecureString` criptografam o segredo sem o custo mensal por segredo do Secrets Manager. Não há necessidade de rotação automática aqui. A leitura fica em cache enquanto o ambiente da Lambda vive.
- **Segredo fora do Terraform:** o state guarda valores em texto puro. O Terraform conhece só os nomes dos parâmetros.
- **Mínimo privilégio:** a Lambda escreve apenas no próprio log group e lê apenas os seis parâmetros do projeto, listados um a um. O Scheduler só pode invocar esta função.
- **Endpoint da Binance:** `data-api.binance.vision` é o endereço só de dados públicos de mercado. A escolha da região está explicada em [Por que `us-east-2`](#por-que-us-east-2).
- **Segurança no banco:** o RLS libera leitura para usuários autenticados e não há policy de insert. A view usa `security_invoker` para respeitar o RLS. A chave secreta ignora o RLS e fica somente no SSM.
- **Sem dependências no pacote:** `fetch` nativo; o AWS SDK v3 vem do runtime. O esbuild gera um único arquivo.
