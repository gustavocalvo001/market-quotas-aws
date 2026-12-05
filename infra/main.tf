locals {
  name = "market-quotes"

  # Parâmetros criados pela CLI, fora do Terraform, para o segredo não ir ao state.
  # Aqui entram só os nomes: um data source gravaria o valor no state.
  supabase_url_param = "/market-quotes/supabase-url"
  supabase_key_param = "/market-quotes/supabase-service-role-key"
  awesomeapi_param   = "/market-quotes/awesomeapi-token"

  telegram_token_param = "/market-quotes/telegram-bot-token"
  telegram_chat_param  = "/market-quotes/telegram-chat-id"
  report_user_param    = "/market-quotes/report-user-id"
  alert_rules_param    = "/market-quotes/alert-rules"
}

data "aws_caller_identity" "current" {}

data "archive_file" "lambda" {
  type        = "zip"
  source_file = "${path.module}/../lambda/dist/index.mjs"
  output_path = "${path.module}/build/lambda.zip"
}

resource "aws_cloudwatch_log_group" "lambda" {
  name              = "/aws/lambda/${local.name}-collector"
  retention_in_days = 14
}

resource "aws_lambda_function" "collector" {
  function_name = "${local.name}-collector"
  description   = "Coleta cotacoes e grava no Supabase"
  role          = aws_iam_role.lambda.arn

  filename         = data.archive_file.lambda.output_path
  source_code_hash = data.archive_file.lambda.output_base64sha256
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  memory_size      = 256
  timeout          = 60

  environment {
    variables = {
      SUPABASE_URL_PARAM     = local.supabase_url_param
      SUPABASE_KEY_PARAM     = local.supabase_key_param
      AWESOMEAPI_TOKEN_PARAM = local.awesomeapi_param
      TELEGRAM_TOKEN_PARAM   = local.telegram_token_param
      TELEGRAM_CHAT_PARAM    = local.telegram_chat_param
      REPORT_USER_PARAM      = local.report_user_param
      ALERT_RULES_PARAM      = local.alert_rules_param
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.lambda.name
  }

  depends_on = [aws_iam_role_policy.lambda]
}

# Sem retries na invocação assíncrona: a próxima coleta vem em 30 minutos.
resource "aws_lambda_function_event_invoke_config" "collector" {
  function_name                = aws_lambda_function.collector.function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 300
}

# O schedule não aceita tags; o grupo aceita.
resource "aws_scheduler_schedule_group" "this" {
  name = local.name
}

resource "aws_scheduler_schedule" "collector" {
  name                = "${local.name}-every-30-min"
  group_name          = aws_scheduler_schedule_group.this.name
  schedule_expression = "rate(30 minutes)"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.collector.arn
    role_arn = aws_iam_role.scheduler.arn

    retry_policy {
      maximum_retry_attempts = 0
    }
  }

  depends_on = [
    aws_iam_role_policy.scheduler,
    aws_lambda_function_event_invoke_config.collector,
  ]
}
