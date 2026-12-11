variable "project_name" {
  description = "Project name prefix used in the WAF resource names."
  type        = string
}

variable "environment" {
  description = "Deployment environment used in the WAF resource names."
  type        = string
}

variable "alb_arn" {
  description = "ARN of the regional ALB protected by this WAF."
  type        = string
}

variable "rate_limit" {
  description = "Maximum requests per five minutes per source IP."
  type        = number

  validation {
    condition     = var.rate_limit >= 100
    error_message = "rate_limit must be at least 100 requests per five minutes."
  }
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention for WAF request logs. Null keeps 30 days in dev/staging and 90 in prod; set it to override per environment."
  type        = number
  default     = null
  nullable    = true

  validation {
    # `contains()` rejects a null argument on Terraform 1.9, so guard the call
    # with try(): null means "use the environment default" and is valid.
    condition = try(
      contains([1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653], var.log_retention_days),
      true
    )
    error_message = "log_retention_days must be null or one of the CloudWatch Logs retention values (1, 3, 5, 7, 14, 30, 60, 90, ...)."
  }
}
