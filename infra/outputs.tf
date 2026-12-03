output "lambda_function_name" {
  description = "Nome da Lambda coletora."
  value       = aws_lambda_function.collector.function_name
}

output "schedule_arn" {
  description = "ARN do schedule do EventBridge Scheduler."
  value       = aws_scheduler_schedule.collector.arn
}
