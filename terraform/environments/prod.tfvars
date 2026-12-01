# SPDX-License-Identifier: MIT
# environments/prod.tfvars — producción, protecciones activadas
# Uso: terraform plan -var-file=environments/prod.tfvars
# ATENCIÓN: deletion_protection=true impide terraform destroy sin -target

project_name = "erp-pipeline"
environment  = "prod"
aws_region   = "us-east-2"

db_name     = "erpdb"
db_username = "erpadmin"
app_port    = 3000

# REQUIRED for prod: the on-call mailbox is not committed. Export it locally:
#   export TF_VAR_alert_email="oncall@your-domain"
# In CI, set the ALERT_EMAIL variable on the terraform-prod GitHub Environment;
# terraform-plan.yml exports it as TF_VAR_alert_email. The configuration guard
# rejects empty values and example.com/org/net. SNS sends a subscription
# confirmation email that must be clicked before alarm notifications arrive.
# Optional HTTPS paging/chat relay. Set after the on-call rotation has a
# PagerDuty/Opsgenie (or SNS-to-Slack relay) endpoint that auto-confirms.
alert_webhook_url = ""

# FinOps — monthly budget and chargeback tags
monthly_budget_usd = 300
owner              = "platform-team"
cost_center        = "engineering-prod"

# Prod: seguridad y alta disponibilidad (ver ADR-001)
enable_nat_gateway         = true # production boundary: ECS/RDS private + NAT per AZ
enable_deletion_protection = true

ecr_image_retention_count = 5

# Production edge and scaling path. The approved ACM certificate ARN is
# required for the HTTPS listener but is not committed either:
#   export TF_VAR_acm_certificate_arn="arn:aws:acm:..."
# or set the ACM_CERTIFICATE_ARN variable on the terraform-prod GitHub
# Environment (terraform-plan.yml exports it as TF_VAR_acm_certificate_arn).
enable_alb               = true # required to reach private ECS tasks
enable_waf               = true # managed OWASP rules + per-IP rate limiting at the ALB
enable_autoscaling       = true # CPU 70% / memory 80%, min 2 for HA
autoscaling_min_capacity = 2    # prod min 2 para HA cuando autoscaling true
autoscaling_max_capacity = 4
enable_redis             = false # toggle true → ElastiCache t3.micro ~$12/mes (requiere enable_nat_gateway)
enable_sqs               = false # toggle true → SQS ordenes + DLQ $0.40/millón

# Performance Insights: keep the free 7-day tier until a customer-managed KMS
# key is provisioned; values >7 require performance_insights_kms_key_id.
performance_insights_retention_days = 7
enable_customer_managed_kms         = true # rotated CMK for SSM and optional long PI retention
