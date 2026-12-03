terraform {
  required_version = ">= 1.9"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.0"
    }
  }

  # Sem bloco backend: o state fica local e está no .gitignore.
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project = "market-quotes"
      Owner   = "gustavo"
    }
  }
}
