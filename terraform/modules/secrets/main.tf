# -----------------------------------------------------------------------------
# modules/secrets/main.tf
#
# Creates:
#   1. SSM SecureString parameter for DATABASE_URL (built from RDS outputs)
#   2. ECS Task Execution IAM Role (pulls images, reads secrets, writes logs)
#   3. ECS Task IAM Role (the app itself — no permissions by default)
#
# IAM principle of least privilege:
#   The task execution role's inline policy grants secretsmanager:GetSecretValue
#   ONLY on the specific secret ARNs created here — NOT on "*". This means a
#   compromise of the ECS task execution role cannot read other secrets in the
#   account.
# -----------------------------------------------------------------------------

# -----------------------------------------------------------------------------
# Parameter Store: /erp/db-url
#
# Stores the full PostgreSQL connection string in the format expected by most
# Node.js ORMs (Prisma, TypeORM, Sequelize, pg):
#   postgresql://username:password@host:port/dbname
# -----------------------------------------------------------------------------
resource "aws_ssm_parameter" "db_url" {
  name        = "/${var.project_name}/${var.environment}/db-url"
  description = "Full PostgreSQL DATABASE_URL connection string for the ${var.project_name} ${var.environment} environment. Injected into ECS containers as the DATABASE_URL environment variable."
  type        = "SecureString" # Standard tier is free
  key_id      = var.ssm_kms_key_id
  # rds_password is generated with special characters (`%`, `[`, `]`, ...);
  # interpolating it raw produces an unparseable URI for part of the key space.
  # Percent-encode each userinfo/path component; the RDS password itself stays
  # the raw value.
  value = "postgresql://${urlencode(var.rds_username)}:${urlencode(var.rds_password)}@${var.rds_endpoint}:${var.rds_port}/${urlencode(var.rds_db_name)}"

  tags = {
    Name = "${var.project_name}-${var.environment}-db-url"
  }
}

resource "aws_ssm_parameter" "jwt_secret" {
  name        = "/${var.project_name}/${var.environment}/jwt-secret"
  description = "HS256 JWT signing secret for ${var.project_name} ${var.environment}. Injected into ECS containers as JWT_SECRET."
  type        = "SecureString"
  key_id      = var.ssm_kms_key_id
  value       = var.jwt_secret

  tags = {
    Name = "${var.project_name}-${var.environment}-jwt-secret"
  }
}

# -----------------------------------------------------------------------------
# IAM Role: ECS Task Execution Role
#
# ECS (the control plane) assumes this role to:
#   1. Pull the container image from ECR
#   2. Create CloudWatch log streams and push log events
#   3. Fetch the SSM parameter at container startup
#
# It does NOT run inside the container — that is the task role below.
# -----------------------------------------------------------------------------
data "aws_iam_policy_document" "ecs_task_execution_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ecs_task_execution" {
  name               = "${var.project_name}-${var.environment}-ecs-task-execution-role"
  description        = "Allows ECS to pull images from ECR, write logs to CloudWatch, and fetch SSM parameters for ${var.project_name} ${var.environment}."
  assume_role_policy = data.aws_iam_policy_document.ecs_task_execution_trust.json

  tags = {
    Name = "${var.project_name}-${var.environment}-ecs-task-execution-role"
  }
}

# AWS managed policy: covers ECR pull and CloudWatch Logs write permissions
resource "aws_iam_role_policy_attachment" "ecs_task_execution_managed" {
  role       = aws_iam_role.ecs_task_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Inline policy: restrict SSM access to ONLY the specific parameter above.
# Fase 8.1 — fix: añade GetParameter singular (Fase 8 checkov) + kms:Decrypt para SecureString CMK
data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "ecs_task_execution_secrets" {
  statement {
    sid    = "AllowGetSpecificParameters"
    effect = "Allow"

    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
    ]

    resources = [
      aws_ssm_parameter.db_url.arn,
      aws_ssm_parameter.jwt_secret.arn,
      # Also allow the ARN without leading slash variant used by some SDKs
      "arn:aws:ssm:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:parameter/${var.project_name}/${var.environment}/db-url",
    ]
  }

  dynamic "statement" {
    for_each = var.redis_secret_arn != "" ? [1] : []
    content {
      sid       = "AllowGetRedisUrl"
      effect    = "Allow"
      actions   = ["ssm:GetParameter", "ssm:GetParameters"]
      resources = [var.redis_secret_arn]
    }
  }

  # Decrypt is required only for a customer-managed key. When the AWS-managed
  # aws/ssm key is in use, SSM performs the operation on the caller's behalf and
  # this role does not need a wildcard grant over every key in the account.
  dynamic "statement" {
    for_each = var.ssm_kms_key_id != null && var.ssm_kms_key_id != "" ? [1] : []

    content {
      sid    = "AllowKMSDecryptForSecureString"
      effect = "Allow"

      actions   = ["kms:Decrypt"]
      resources = [var.ssm_kms_key_id]

      condition {
        test     = "StringEquals"
        variable = "kms:ViaService"
        values   = ["ssm.${data.aws_region.current.region}.amazonaws.com"]
      }
    }
  }
}

resource "aws_iam_role_policy" "ecs_task_execution_secrets" {
  name   = "allow-get-specific-secrets"
  role   = aws_iam_role.ecs_task_execution.id
  policy = data.aws_iam_policy_document.ecs_task_execution_secrets.json
}

# -----------------------------------------------------------------------------
# IAM Role: ECS Task Role
#
# The running application container assumes this role. It is the identity used
# for any AWS SDK calls made from inside the app (e.g., S3, SES, SQS in the
# future). Starting with zero permissions enforces the principle of least
# privilege — add only what the app actually needs in future weeks.
# -----------------------------------------------------------------------------
data "aws_iam_policy_document" "ecs_task_trust" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ecs_task" {
  name               = "${var.project_name}-${var.environment}-ecs-task-role"
  description        = "Runtime identity for ${var.project_name} ${var.environment} application containers. No permissions by default - extend as needed."
  assume_role_policy = data.aws_iam_policy_document.ecs_task_trust.json

  tags = {
    Name = "${var.project_name}-${var.environment}-ecs-task-role"
  }
}

data "aws_iam_policy_document" "ecs_task_sqs" {
  count = var.sqs_queue_arn != "" ? 1 : 0

  statement {
    sid    = "ApplicationQueueAccess"
    effect = "Allow"
    actions = [
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes",
      "sqs:ReceiveMessage",
      "sqs:SendMessage",
    ]
    resources = [var.sqs_queue_arn]
  }
}

resource "aws_iam_role_policy" "ecs_task_sqs" {
  count  = var.sqs_queue_arn != "" ? 1 : 0
  name   = "allow-application-queue"
  role   = aws_iam_role.ecs_task.id
  policy = data.aws_iam_policy_document.ecs_task_sqs[0].json
}
