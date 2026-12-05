resource "aws_sns_topic" "alarms" {
  name = "${local.name}-alarms"
}

# A assinatura só vale depois que o link enviado por e-mail for confirmado.
resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

# Falhas de alerta, relatório ou Telegram não derrubam a execução, então não
# aparecem em Errors. A métrica sai dos logs estruturados (scope = notifications).
resource "aws_cloudwatch_log_metric_filter" "notification_errors" {
  name           = "${local.name}-notification-errors"
  log_group_name = aws_cloudwatch_log_group.lambda.name
  pattern        = "{ ($.level = \"error\") && ($.scope = \"notifications\") }"

  # Sem default_value: sem erros, não há dado.
  metric_transformation {
    namespace = "MarketQuotes"
    name      = "NotificationErrors"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "notification_errors" {
  alarm_name        = "${local.name}-notification-errors"
  alarm_description = "Pelo menos 1 falha de alerta, relatorio ou Telegram em 1 hora"

  namespace   = aws_cloudwatch_log_metric_filter.notification_errors.metric_transformation[0].namespace
  metric_name = aws_cloudwatch_log_metric_filter.notification_errors.metric_transformation[0].name

  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = [aws_sns_topic.alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  alarm_name        = "${local.name}-lambda-errors"
  alarm_description = "Pelo menos 1 erro da Lambda de cotacoes em 1 hora"

  namespace   = "AWS/Lambda"
  metric_name = "Errors"
  dimensions = {
    FunctionName = aws_lambda_function.collector.function_name
  }

  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = [aws_sns_topic.alarms.arn]
}
