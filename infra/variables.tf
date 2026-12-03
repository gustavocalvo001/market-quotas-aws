variable "region" {
  description = "Região AWS. Precisa ser uma região liberada para a conta."
  type        = string
  default     = "us-east-2"
}

variable "alarm_email" {
  description = "E-mail que recebe o alarme de erros da Lambda."
  type        = string

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.alarm_email))
    error_message = "Informe um e-mail válido."
  }
}
