# -----------------------------------------------------------------------------
# main.tf — Root module: composes all child modules
#
# Architecture overview (Week 1 — base infrastructure):
#
#   networking  →  VPC, subnets, IGW, route tables, security groups
#   database    →  RDS PostgreSQL (+ random password)
#   secrets     →  SSM Parameter Store + IAM roles for ECS
#   compute     →  ECR repository + ECS cluster + placeholder task definition
#
# Data flow between modules:
#   networking outputs → database, secrets, compute (subnet IDs, SG IDs)
#   database outputs   → secrets (endpoints, credentials)
#   secrets outputs    → compute (IAM role ARNs, secret ARNs)
# -----------------------------------------------------------------------------

terraform {
  # `removed` blocks (removed.tf) require 1.7+.
  required_version = ">= 1.7.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74"
    }
    random = {
      # Used by the database module to generate a secure RDS password
      source  = "hashicorp/random"
      version = "~> 3.5"
    }
  }
}

provider "aws" {
  region = var.aws_region

  # All resources get these tags automatically via default_tags.
  # This ensures cost allocation, ownership, and environment are always
  # traceable without having to add tags to every resource block.
  default_tags {
    tags = {
      Project     = var.project_name
      Environment = var.environment
      ManagedBy   = "Terraform"
      Owner       = var.owner
      CostCenter  = var.cost_center
    }
  }
}

# Fase 7 — locals para prod guards (7.2) cuando var es null
# Fase 10 — sqs url local (si enable_sqs, usa output del recurso root)
locals {
  is_prod                       = var.environment == "prod"
  effective_deletion_protection = var.enable_deletion_protection != null ? var.enable_deletion_protection : local.is_prod
  # Access logs are opt-in per environment: prod gets per-request evidence,
  # dev/staging keep the free path unless someone overrides the variable.
  effective_access_logs = var.enable_access_logs != null ? var.enable_access_logs : local.is_prod
  sqs_queue_url         = var.enable_sqs ? try(aws_sqs_queue.ordenes[0].url, "") : ""
  sqs_queue_arn         = var.enable_sqs ? try(aws_sqs_queue.ordenes[0].arn, "") : ""
  # Never render the AUTH token into an environment variable: when Redis is
  # enabled the rediss:// URL is injected from SSM (redis_secret_arn). Keeping
  # this empty also avoids leaking the token in plan output.
  redis_url        = ""
  redis_secret_arn = var.enable_redis ? try(aws_ssm_parameter.redis_url[0].arn, "") : ""
}

# JWT signing secret for the platform-issued tokens. Generated once and stored
# as a SecureString; replace with the real identity provider secret when the
# issuer is external. Never place this value in tfvars or task-definition
# environment variables.
resource "random_password" "jwt_secret" {
  length  = 64
  special = false
}

# Fail early on combinations that would create a public ALB while placing the
# ECS tasks in subnets without a supported private egress path.
resource "terraform_data" "configuration_guard" {
  input = {
    environment = var.environment
    alb         = var.enable_alb
    nat         = var.enable_nat_gateway
    access_logs = local.effective_access_logs
  }

  lifecycle {
    precondition {
      condition     = !var.enable_alb || var.enable_nat_gateway
      error_message = "enable_alb=true requires enable_nat_gateway=true so ECS tasks run in private subnets behind the ALB."
    }

    precondition {
      condition     = !local.is_prod || var.enable_nat_gateway
      error_message = "production requires enable_nat_gateway=true so ECS and RDS run in private subnets."
    }

    precondition {
      condition     = !local.is_prod || var.enable_alb
      error_message = "production requires enable_alb=true when ECS tasks are private."
    }

    precondition {
      condition     = !local.is_prod || var.acm_certificate_arn != ""
      error_message = "production requires acm_certificate_arn for the HTTPS ALB listener."
    }

    precondition {
      condition     = !var.enable_waf || var.enable_alb
      error_message = "enable_waf=true requires enable_alb=true."
    }

    precondition {
      condition     = !local.is_prod || var.enable_waf
      error_message = "production requires enable_waf=true when the public ALB is enabled."
    }

    precondition {
      condition     = !local.effective_access_logs || var.enable_alb
      error_message = "enable_access_logs=true requires enable_alb=true so there is an ALB to log."
    }

    precondition {
      condition     = var.autoscaling_min_capacity >= 1 && var.autoscaling_max_capacity >= var.autoscaling_min_capacity
      error_message = "autoscaling capacities must satisfy 1 <= min_capacity <= max_capacity."
    }

    precondition {
      condition     = var.performance_insights_retention_days <= 7 || local.effective_performance_insights_kms_key_id != null
      error_message = "RDS Performance Insights retention over 7 days requires performance_insights_kms_key_id (a customer-managed KMS key)."
    }

    precondition {
      condition = !local.is_prod || (
        var.alert_email != "" &&
        can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.alert_email)) &&
        !can(regex("(?i)@example\\.(com|org|net)$", var.alert_email))
      )
      error_message = "production requires a real alert_email (non-empty, valid address, not example.com/org/net) so CloudWatch alarms reach an operator."
    }
  }
}

# -----------------------------------------------------------------------------
# Module: networking (Fase 7.3 private subnets + NAT toggle)
# Creates the VPC, subnets, IGW, route tables, and security groups.
# All other modules depend on its outputs.
# -----------------------------------------------------------------------------
module "networking" {
  source = "./modules/networking"

  project_name       = var.project_name
  environment        = var.environment
  vpc_cidr           = "10.0.0.0/16"
  availability_zones = ["${var.aws_region}a", "${var.aws_region}b"]

  enable_nat_gateway = var.enable_nat_gateway
}

# -----------------------------------------------------------------------------
# Module: database (Fase 7.2 prod guards)
# Creates RDS PostgreSQL.
# Uses networking outputs to place resources in the correct subnets/SGs.
# -----------------------------------------------------------------------------
module "database" {
  source = "./modules/database"

  project_name = var.project_name
  environment  = var.environment
  db_name      = var.db_name
  db_username  = var.db_username

  # Security group from networking module controls inbound access
  sg_db_id = module.networking.sg_db_id

  # RDS follows the production isolation boundary: private subnets when NAT
  # is enabled, public subnets only for the explicit FinOps dev/staging mode.
  subnet_ids                          = var.enable_nat_gateway ? module.networking.private_subnet_ids : module.networking.public_subnet_ids
  enable_deletion_protection          = local.effective_deletion_protection
  performance_insights_retention_days = var.performance_insights_retention_days
  performance_insights_kms_key_id     = local.effective_performance_insights_kms_key_id
}

# -----------------------------------------------------------------------------
# Module: secrets
# Creates SSM parameters and the IAM roles used by ECS.
# Depends on database for actual endpoint/credential values to store.
# -----------------------------------------------------------------------------
module "secrets" {
  source = "./modules/secrets"

  project_name = var.project_name
  environment  = var.environment

  # Database connection details — used to build the full connection strings
  # stored in SSM so the app only needs one parameter ARN.
  rds_endpoint     = module.database.rds_endpoint
  rds_port         = module.database.rds_port
  rds_db_name      = module.database.rds_db_name
  rds_username     = module.database.rds_username
  rds_password     = module.database.rds_password
  sqs_queue_arn    = local.sqs_queue_arn
  redis_secret_arn = local.redis_secret_arn
  jwt_secret       = random_password.jwt_secret.result
  ssm_kms_key_id   = local.customer_managed_kms_key_id
}

# -----------------------------------------------------------------------------
# Module: compute (Fase 7.4 taskdef template + ECR x6 + 7.6 service discovery)
# Creates the ECR repository, ECS cluster, and a placeholder task definition.
# Week 2 will replace the placeholder with the real application image via CI/CD.
# Fase 10: ALB + autoscaling + SQS/Redis toggles
# -----------------------------------------------------------------------------
module "compute" {
  source = "./modules/compute"

  project_name = var.project_name
  environment  = var.environment
  app_port     = var.app_port

  # IAM roles from secrets module — ECS needs these to pull images and read secrets
  task_execution_role_arn = module.secrets.task_execution_role_arn
  task_role_arn           = module.secrets.task_role_arn

  # Secret ARN — referenced in the task definition so ECS injects DATABASE_URL
  # as environment variable at container startup (no secrets in task def JSON)
  db_secret_arn  = module.secrets.db_secret_arn
  jwt_secret_arn = module.secrets.jwt_secret_arn

  # Networking — dev/staging may use public subnets for FinOps; production
  # guards require private subnets behind an ALB with no public task IP.
  subnet_ids       = var.enable_nat_gateway ? module.networking.private_subnet_ids : module.networking.public_subnet_ids
  sg_app_id        = module.networking.sg_app_id
  cors_origin      = var.cors_origin
  vpc_id           = module.networking.vpc_id
  assign_public_ip = !var.enable_nat_gateway

  ecr_image_retention_count = var.ecr_image_retention_count

  # Fase 10 toggles
  enable_alb               = var.enable_alb
  acm_certificate_arn      = var.acm_certificate_arn
  enable_access_logs       = local.effective_access_logs
  enable_autoscaling       = var.enable_autoscaling
  autoscaling_min_capacity = var.autoscaling_min_capacity
  autoscaling_max_capacity = var.autoscaling_max_capacity
  sqs_queue_url            = local.sqs_queue_url
  sqs_queue_arn            = local.sqs_queue_arn
  redis_url                = local.redis_url
  redis_secret_arn         = local.redis_secret_arn
  enable_redis             = var.enable_redis
  public_subnet_ids        = module.networking.public_subnet_ids
}

module "waf" {
  count  = var.enable_waf ? 1 : 0
  source = "./modules/waf"

  project_name = var.project_name
  environment  = var.environment
  alb_arn      = module.compute.alb_arn
  rate_limit   = var.waf_rate_limit
}
