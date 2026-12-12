# -----------------------------------------------------------------------------
# modules/database/main.tf
#
# Creates:
#   1. random_password     — secure RDS master password (never in tfvars)
#   2. aws_db_subnet_group — RDS subnet group spanning both selected subnets
#   3. aws_db_instance     — RDS PostgreSQL 15.4 (db.t3.micro, free tier)
#   4. IAM role + attachment for RDS Enhanced Monitoring (optional, on by default)
#
# Cost decisions:
#   - multi_az = false          → avoids standby instance cost (~$15/month extra)
#   - skip_final_snapshot = true → avoids snapshot storage cost (dev only)
#   - deletion_protection = false → allows terraform destroy in dev
#
# Security note:
#   RDS uses private subnets in production and may use public subnets only in
#   the explicit FinOps dev/staging mode. sg_db always blocks public ingress.
# -----------------------------------------------------------------------------

# -----------------------------------------------------------------------------
# Random password for RDS master user
#
# WHY: Storing passwords in tfvars (even gitignored) is risky. Using
# random_password means the secret is generated on first apply, stored in
# Terraform state (encrypted at rest in S3), and then copied to Secrets
# Manager by the secrets module. No human ever sets or sees this value.
# -----------------------------------------------------------------------------
resource "random_password" "db_password" {
  length  = 32
  special = true

  # Remove @, :, /, #, and quotes that break the connection string
  override_special = "!$%^&*()-_=+[]{}|;.,<>"
}

# -----------------------------------------------------------------------------
# DB Subnet Group
#
# RDS requires a subnet group even for single-AZ deployments. We provide both
# selected subnets so that a future upgrade to multi_az = true works without
# infrastructure changes.
# -----------------------------------------------------------------------------
resource "aws_db_subnet_group" "main" {
  name        = "${var.project_name}-${var.environment}-db-subnet-group"
  description = "RDS subnet group for ${var.project_name} ${var.environment}. Internet access blocked by sg_db."
  subnet_ids  = var.subnet_ids

  tags = {
    Name = "${var.project_name}-${var.environment}-db-subnet-group"
  }
}

# -----------------------------------------------------------------------------
# RDS PostgreSQL 15.4
# -----------------------------------------------------------------------------
resource "aws_db_parameter_group" "postgres" {
  name_prefix = "${var.project_name}-${var.environment}-pg15-"
  family      = "postgres15"
  description = "ERP ${var.environment} — tuned for Fargate (log, slow query, pg_trgm)"

  parameter {
    name  = "log_min_duration_statement"
    value = "1000" # ms — log queries >1s for slow query analysis
  }

  parameter {
    name  = "shared_preload_libraries"
    value = "pg_stat_statements"
  }

  # Enforce TLS for every client connection. The application already connects
  # with SSL in production; this makes a plaintext connection fail instead of
  # silently downgrading. See docs/security/rotation.md.
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  lifecycle {
    create_before_destroy = true
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-pg-param"
  }
}

# -----------------------------------------------------------------------------
# Enhanced Monitoring IAM role
#
# RDS assumes this role to publish OS-level metrics (CPU, memory, disk, network)
# to the RDSOSMetrics log group. The role only exists when enhanced monitoring
# is enabled; disabling the feature removes the role and stops the stream.
# -----------------------------------------------------------------------------
resource "aws_iam_role" "enhanced_monitoring" {
  count = var.enable_enhanced_monitoring ? 1 : 0

  name        = "${var.project_name}-${var.environment}-rds-monitoring"
  description = "Allows RDS Enhanced Monitoring to publish OS metrics for ${var.project_name} ${var.environment}."

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "monitoring.rds.amazonaws.com"
        }
        Action = "sts:AssumeRole"
      }
    ]
  })

  tags = {
    Name = "${var.project_name}-${var.environment}-rds-monitoring"
  }
}

resource "aws_iam_role_policy_attachment" "enhanced_monitoring" {
  count = var.enable_enhanced_monitoring ? 1 : 0

  role       = aws_iam_role.enhanced_monitoring[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonRDSEnhancedMonitoringRole"
}

resource "aws_db_instance" "postgres" {
  # checkov:skip=CKV_AWS_157:Multi-AZ is on in prod (environment == "prod"); dev and staging run single-AZ to halve the instance cost.
  identifier = "${var.project_name}-${var.environment}-postgres"

  # Engine
  engine               = "postgres"
  engine_version       = "15"
  parameter_group_name = aws_db_parameter_group.postgres.name

  # Export slow queries/errors (postgresql) and engine upgrade events to
  # CloudWatch Logs. RDS creates the log groups on the first event; their
  # retention is managed out of band (docs/observability.md).
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]

  # Instance sizing — db.t3.micro is covered by AWS Free Tier
  instance_class    = "db.t3.micro"
  allocated_storage = 20
  storage_type      = "gp3" # gp3 cheaper + better baseline than gp2 (Fase 5.8)
  storage_encrypted = true

  # Credentials
  db_name  = var.db_name
  username = var.db_username
  password = random_password.db_password.result

  # Networking
  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [var.sg_db_id]
  publicly_accessible    = false

  # IAM database authentication (CKV_AWS_161). It only adds a way to log in
  # with IAM tokens; the password in Secrets/SSM keeps working unchanged.
  iam_database_authentication_enabled = true

  # High availability — disabled for cost (no standby replica) — enable for prod
  multi_az = var.environment == "prod" ? true : false

  # Backups — Fase 5.8: prod 7d, dev/stg 1d (before 0 disabled, ahora mínimo 1 para poder restablecer)
  backup_retention_period = var.environment == "prod" ? 7 : 1
  backup_window           = "03:00-04:00"
  copy_tags_to_snapshot   = true

  # Maintenance
  maintenance_window         = "Mon:04:00-Mon:05:00"
  auto_minor_version_upgrade = true

  # Prod guards — Fase 5.8 + 7.2 (var override coalesce en root)
  skip_final_snapshot       = var.enable_deletion_protection ? false : true
  deletion_protection       = var.enable_deletion_protection
  final_snapshot_identifier = var.enable_deletion_protection ? "${var.project_name}-${var.environment}-final" : null

  # Performance Insights — 7d by default. Long-term retention is opt-in and
  # guarded at the root module so it cannot be configured without a CMK.
  performance_insights_enabled          = true
  performance_insights_retention_period = var.performance_insights_retention_days
  performance_insights_kms_key_id       = var.performance_insights_kms_key_id

  # Enhanced Monitoring: 60s by default. 0 disables the metric stream.
  monitoring_interval = var.enable_enhanced_monitoring ? var.monitoring_interval : 0
  monitoring_role_arn = var.enable_enhanced_monitoring ? aws_iam_role.enhanced_monitoring[0].arn : null

  # The instance must not try to assume the role before the managed policy is
  # attached; without this the first apply can fail with "Unable to assume role".
  depends_on = [aws_iam_role_policy_attachment.enhanced_monitoring]

  tags = {
    Name = "${var.project_name}-${var.environment}-postgres"
  }
}
