# -----------------------------------------------------------------------------
# modules/database/variables.tf
# -----------------------------------------------------------------------------

variable "project_name" {
  description = "Project name prefix used in all resource names."
  type        = string
}

variable "environment" {
  description = "Deployment environment (dev | staging | prod)."
  type        = string
}

variable "db_name" {
  description = "Name of the PostgreSQL database to create inside the RDS instance."
  type        = string
}

variable "db_username" {
  description = "Master username for the RDS PostgreSQL instance."
  type        = string
}

variable "sg_db_id" {
  description = "ID of the security group to attach to the RDS instance. Should only allow inbound from sg_app."
  type        = string
}

variable "subnet_ids" {
  description = "List of subnet IDs for the RDS and ElastiCache subnet groups. Must span at least two AZs (AWS requirement for DB subnet groups)."
  type        = list(string)
}

variable "enable_deletion_protection" {
  description = "Fase 7.2 — prod guard. True impide destroy; false permite destroy en dev. Root computa coalesce(var.enable_deletion_protection, is_prod)."
  type        = bool
  default     = false
}

variable "performance_insights_retention_days" {
  description = "RDS Performance Insights retention period in days."
  type        = number
  default     = 7
}

variable "performance_insights_kms_key_id" {
  description = "Customer-managed KMS key ID/ARN for RDS Performance Insights long-term retention."
  type        = string
  default     = null
  nullable    = true
}

variable "enable_enhanced_monitoring" {
  description = "Publish RDS OS metrics (CPU, memory, disk, network) to CloudWatch every monitoring_interval seconds. Creates the IAM role RDS assumes; no extra RDS charge, only CloudWatch Logs storage."
  type        = bool
  default     = true
}

variable "monitoring_interval" {
  description = "Enhanced Monitoring interval in seconds: 0 (disabled), 1, 5, 10, 15, 30 or 60. Ignored when enable_enhanced_monitoring = false."
  type        = number
  default     = 60

  validation {
    condition     = contains([0, 1, 5, 10, 15, 30, 60], var.monitoring_interval)
    error_message = "monitoring_interval must be one of 0, 1, 5, 10, 15, 30 or 60 seconds."
  }
}
