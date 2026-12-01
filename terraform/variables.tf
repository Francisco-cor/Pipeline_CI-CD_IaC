# -----------------------------------------------------------------------------
# variables.tf — Root-level input variables
#
# Sensitive values (passwords, secrets) are NEVER defined here. They are
# generated at apply time (random_password) or injected via CI/CD pipeline.
# -----------------------------------------------------------------------------

variable "project_name" {
  description = "Short name for the project; used as a prefix for all AWS resource names to ensure uniqueness across environments."
  type        = string
  default     = "erp-pipeline"
}

variable "environment" {
  description = "Deployment environment (dev | staging | prod). Controls naming conventions and enables environment-specific safety guards (e.g., deletion protection in prod)."
  type        = string
  default     = "dev"

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be one of: dev, staging, prod."
  }
}

variable "aws_region" {
  description = "AWS region where all resources will be deployed."
  type        = string
  default     = "us-east-2"
}

variable "db_name" {
  description = "Name of the PostgreSQL database to create inside the RDS instance."
  type        = string
  default     = "erpdb"
}

variable "db_username" {
  description = "Master username for the RDS PostgreSQL instance. The password is generated automatically by the database module (random_password) and stored in SSM Parameter Store — it is never set as a plain Terraform variable."
  type        = string
  default     = "erpadmin"
}

variable "app_port" {
  description = "TCP port the Node.js application listens on inside the container."
  type        = number
  default     = 3000
}

variable "owner" {
  description = "Team or person accountable for the environment's resources. Applied as the Owner tag so cost reports and incident routing have an accountable owner."
  type        = string
  default     = "platform-team"
}

variable "cost_center" {
  description = "Cost center charged for the environment's AWS spend. Applied as the CostCenter tag and used to reconcile Budgets against finance reports."
  type        = string
  default     = "engineering"
}

variable "monthly_budget_usd" {
  description = "Monthly AWS budget in USD for this environment. Drives the aws_budgets_budget notifications at 50/80/100% of actual spend."
  type        = number
  default     = 50

  validation {
    condition     = var.monthly_budget_usd > 0
    error_message = "monthly_budget_usd must be greater than zero."
  }
}

variable "cors_origin" {
  description = "Comma-separated allowed browser origins for the API (CORS_ORIGIN). Empty keeps the fail-closed production policy."
  type        = string
  default     = ""
}

variable "alert_email" {
  description = "Email address for CloudWatch alarm SNS notifications. Leave empty to create the SNS topic without a subscription (you can add one manually later). AWS sends a confirmation email that must be clicked before alerts are delivered."
  type        = string
  default     = ""
}

variable "alert_webhook_url" {
  description = "Optional HTTPS endpoint (PagerDuty Events API v2, Opsgenie, or an SNS-to-Slack relay) subscribed to the alert topic. Must be https:// and capable of auto-confirming the SNS subscription; otherwise AWS leaves it pending and no notifications are delivered. Empty disables the subscription."
  type        = string
  default     = ""

  validation {
    condition     = var.alert_webhook_url == "" || can(regex("^https://[^\\s]+$", var.alert_webhook_url))
    error_message = "alert_webhook_url must be empty or start with https:// and contain no whitespace."
  }
}

# -----------------------------------------------------------------------------
# Fase 7 — Prod guards & FinOps toggles
# -----------------------------------------------------------------------------

variable "enable_nat_gateway" {
  description = "Create private subnets and one NAT Gateway/EIP per AZ for production isolation. False is the explicit dev/staging FinOps mode (public subnets, ADR-001)."
  type        = bool
  default     = false
}

variable "enable_deletion_protection" {
  description = "Override deletion_protection for RDS. Null = auto (true en prod, false en dev/staging). True impide terraform destroy sin desactivar primero."
  type        = bool
  default     = null
}

variable "ecr_image_retention_count" {
  description = "Number of tagged ECR images to keep for rollback (Fase 7.5). Antes 1 era peligroso; 5 permite rollback a 4 versiones previas."
  type        = number
  default     = 5

  validation {
    condition     = var.ecr_image_retention_count >= 1 && var.ecr_image_retention_count <= 20
    error_message = "ecr_image_retention_count must be 1..20."
  }
}

# -----------------------------------------------------------------------------
# Fase 10 — Scale & Resilience toggles (FinOps $0 by default, prod toggle)
# -----------------------------------------------------------------------------
variable "enable_alb" {
  description = "Fase 10.4 — Create ALB + target group + listener (cost ~$16/mo). False = nginx sidecar FinOps, true = ALB front. Requiere enable_nat_gateway=true para ECS private subnets recomendado."
  type        = bool
  default     = false
}

variable "acm_certificate_arn" {
  description = "ACM certificate ARN for the HTTPS listener. Empty allows an HTTP-only ALB in non-production; production guards require a real certificate."
  type        = string
  default     = ""

  validation {
    condition = (
      var.acm_certificate_arn == "" ||
      can(regex("^arn:aws:acm:[a-z0-9-]+:[0-9]{12}:certificate/[A-Za-z0-9-]+$", var.acm_certificate_arn))
    )
    error_message = "acm_certificate_arn must be empty or a valid ACM certificate ARN in the deployment region."
  }
}

variable "enable_access_logs" {
  description = "Write ALB access logs to a dedicated S3 bucket. Null = auto (true in prod, false in dev/staging); requires enable_alb=true. Override with an explicit true/false only."
  type        = bool
  default     = null
  nullable    = true
}

variable "enable_autoscaling" {
  description = "Fase 10.3 — Habilita App Auto Scaling target tracking CPU 70% (y opcional ALB request count). False mantiene desired_count=1 FinOps; true escala 1-4."
  type        = bool
  default     = false
}

variable "autoscaling_min_capacity" {
  description = "Fase 10.3 — min tasks cuando autoscaling habilitado."
  type        = number
  default     = 1
}

variable "autoscaling_max_capacity" {
  description = "Fase 10.3 — max tasks cuando autoscaling habilitado."
  type        = number
  default     = 4
}

variable "enable_redis" {
  description = "Fase 10.5 — Crea ElastiCache Redis (cache.t3.micro) en private subnets para productos list cache. False = memory fallback local (docker-compose redis). True coste ~$12/mo."
  type        = bool
  default     = false
}

variable "enable_sqs" {
  description = "Fase 10.6 — Crea SQS queue para ordenes→stock async (orden.creada). False = log noop, true crea queue + DLQ. Coste $0.40/millón."
  type        = bool
  default     = false
}

variable "enable_waf" {
  description = "Create an AWS WAFv2 web ACL for the public ALB. Keep false for the public-subnet FinOps mode."
  type        = bool
  default     = false
}

variable "waf_rate_limit" {
  description = "Maximum requests per five minutes per IP enforced by the ALB WAF rate rule."
  type        = number
  default     = 1000

  validation {
    condition     = var.waf_rate_limit >= 100
    error_message = "waf_rate_limit must be at least 100 requests per five minutes."
  }
}

variable "enable_customer_managed_kms" {
  description = "Create a rotated customer-managed KMS key for SSM SecureString and RDS Performance Insights."
  type        = bool
  default     = false
}

variable "customer_managed_kms_key_arn" {
  description = "Optional existing customer-managed KMS key ARN. When set, Terraform does not create a new key."
  type        = string
  default     = null
  nullable    = true
}

variable "performance_insights_retention_days" {
  description = "RDS Performance Insights retention. 7 days is the free/default tier; long-term retention requires an explicitly configured customer-managed KMS key."
  type        = number
  default     = 7

  validation {
    condition     = contains([7, 31, 93, 186, 279, 372, 465, 558, 651, 731], var.performance_insights_retention_days)
    error_message = "performance_insights_retention_days must be one of AWS's supported values: 7, 31, 93, 186, 279, 372, 465, 558, 651, or 731."
  }
}

variable "performance_insights_kms_key_id" {
  description = "Customer-managed KMS key ID/ARN for long-term RDS Performance Insights retention. Required when retention is greater than 7 days."
  type        = string
  default     = null
  nullable    = true
}
