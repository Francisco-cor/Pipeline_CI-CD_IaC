# -----------------------------------------------------------------------------
# modules/compute/variables.tf
# -----------------------------------------------------------------------------

variable "project_name" {
  description = "Project name prefix used in all resource names."
  type        = string
}

variable "environment" {
  description = "Deployment environment (dev | staging | prod)."
  type        = string
}

variable "task_execution_role_arn" {
  description = "ARN of the IAM role that ECS assumes to pull images, write logs, and fetch secrets. Provided by the secrets module."
  type        = string
}

variable "task_role_arn" {
  description = "ARN of the IAM role assumed by the running application container. Provided by the secrets module."
  type        = string
}

variable "db_secret_arn" {
  description = "ARN of the SSM Parameter containing the DATABASE_URL. Referenced in the task definition so ECS injects it as an environment variable at container start."
  type        = string
}

variable "jwt_secret_arn" {
  description = "ARN of the SSM Parameter containing the JWT signing secret. Injected as JWT_SECRET via ECS secrets."
  type        = string
  default     = ""
}

variable "app_port" {
  description = "TCP port the Node.js application listens on inside the container."
  type        = number
  default     = 3000
}

variable "subnet_ids" {
  description = "List of subnet IDs where ECS tasks will run. Production passes private subnets; dev/staging may use public subnets."
  type        = list(string)
}

variable "sg_app_id" {
  description = "ID of the security group to attach to ECS tasks. Public ingress is limited to FinOps mode; production receives port 80 from the ALB SG."
  type        = string
}

variable "assign_public_ip" {
  description = "Whether ECS tasks receive public IPs. False when tasks run in private subnets behind NAT/ALB."
  type        = bool
  default     = true
}

variable "vpc_id" {
  description = "VPC ID used by the optional ALB and its security group."
  type        = string
  default     = null
}

variable "ecr_image_retention_count" {
  description = "Fase 7.5 — cuántas imágenes tagged mantener en ECR para rollback. Antes 1 era peligroso; 5 es default prod."
  type        = number
  default     = 5
}

variable "cors_origin" {
  description = "Comma-separated CORS allowlist injected into every service. Empty keeps the production fail-closed policy."
  type        = string
  default     = ""
}

variable "enable_alb" {
  description = "Fase 10.4 — crea ALB + TG + listener (cost ~$16/mo). False mantiene FinOps $0."
  type        = bool
  default     = false
}

variable "acm_certificate_arn" {
  description = "Fase 10.4 — ARN ACM para HTTPS 443 listener. Vacio = solo HTTP."
  type        = string
  default     = ""
}

variable "enable_access_logs" {
  description = "Write one ALB access log record per request to a dedicated S3 bucket. Requires enable_alb=true; the bucket, policy and lifecycle only exist while both toggles are true."
  type        = bool
  default     = false
}

variable "access_logs_retention_days" {
  description = "Days before the ALB access log lifecycle rule expires an object. 90 days covers a quarter of incident review."
  type        = number
  default     = 90

  validation {
    condition     = var.access_logs_retention_days >= 1 && var.access_logs_retention_days <= 3653
    error_message = "access_logs_retention_days must be between 1 and 3653 days."
  }
}

variable "enable_autoscaling" {
  description = "Fase 10.3 — habilita App Auto Scaling target tracking CPU 70%."
  type        = bool
  default     = false
}

variable "autoscaling_min_capacity" {
  type    = number
  default = 1
}

variable "autoscaling_max_capacity" {
  type    = number
  default = 4
}

variable "sqs_queue_url" {
  description = "Fase 10.6 — URL SQS ordenes (vacio si enable_sqs=false)."
  type        = string
  default     = ""
}

variable "sqs_queue_arn" {
  type    = string
  default = ""
}

variable "redis_url" {
  description = "Fase 10.5 — REDIS_URL para productos cache (vacio si enable_redis=false). Solo se usa como fallback sin cifrado; el valor normal llega por SSM."
  type        = string
  default     = ""
}

variable "enable_redis" {
  description = "Set CACHE_ENABLED=true in the task definition. Only safe when the shared ElastiCache instance exists (root enable_redis=true); false keeps every service reading PostgreSQL."
  type        = bool
  default     = false
}

variable "redis_secret_arn" {
  description = "SSM parameter ARN with the rediss:// URL + AUTH token. Empty when Redis is disabled; injected via ECS secrets instead of plaintext environment."
  type        = string
  default     = ""
}

variable "public_subnet_ids" {
  description = "Fase 10.4 — public subnets para ALB (requiere 2 AZ)."
  type        = list(string)
  default     = []
}
