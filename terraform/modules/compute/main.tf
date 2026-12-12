# modules/compute/main.tf
#
# Week 2: Multi-container task definition + ECS Service
#
# Containers in the task:
#   1. migrations — init container (essential: false). Runs SQL migrations and exits.
#      All other containers wait for this to exit 0 (dependsOn: SUCCESS condition).
#   2. nginx      — reverse proxy on port 80. Routes /api/X → svc-X:3001/2/3.
#   3. productos  — Node.js service on port 3001
#   4. ordenes    — Node.js service on port 3002
#   5. stock      — Node.js service on port 3003
#   6. gateway    — BFF aggregation service on port 3004
#
# Task sizing: 1024 CPU (1 vCPU) / 2048 MB (2 GB)
#   Six containers share the task network namespace; per-container
#   memoryReservation values prevent one service from taking the whole task.
#
# ECS Service: desired_count = 1, auto-scaling disabled, deployment_circuit_breaker enabled.
# If the new task fails health checks within the grace period, ECS automatically
# rolls back to the previous task definition revision. This is the rollback mechanism.

# --- ECR Repositories (one per service) ---

# ECR repos: one per service + gateway + nginx + migrations
# Each service gets its own repository for independent image lifecycle management.
# ECR free tier: 500 MB/month. Our images are ~150 MB total so we stay in free tier.

locals {
  services = ["productos", "ordenes", "stock", "gateway", "nginx", "migrations"]
}

resource "aws_ecr_repository" "services" {
  # checkov:skip=CKV_AWS_136:Images are encrypted at rest with AES256 (ECR default). The encryption setting cannot change in place: switching to KMS replaces every repository and deletes its images.
  for_each = toset(local.services)

  name                 = "${var.project_name}-${each.key}"
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  tags = {
    Name = "${var.project_name}-${each.key}"
  }
}

resource "aws_ecr_lifecycle_policy" "services" {
  for_each   = aws_ecr_repository.services
  repository = each.value.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Remove untagged images after 1 day"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 1
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Keep last ${var.ecr_image_retention_count} tagged images for rollback (Fase 7.5)"
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["sha-", "v"]
          countType     = "imageCountMoreThan"
          countNumber   = var.ecr_image_retention_count
        }
        action = { type = "expire" }
      }
    ]
  })
}

# --- ECS Cluster ---

resource "aws_ecs_cluster" "main" {
  name = "${var.project_name}-${var.environment}-cluster"

  setting {
    # Container Insights publishes per-task CPU, memory, network, and storage
    # metrics to CloudWatch. Costs ~$0.50/cluster/month for the metrics — worth
    # it for operational visibility even in dev.
    name  = "containerInsights"
    value = "enabled"
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-cluster"
  }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name = aws_ecs_cluster.main.name

  capacity_providers = ["FARGATE", "FARGATE_SPOT"]

  default_capacity_provider_strategy {
    base              = 1
    weight            = 1
    capacity_provider = "FARGATE"
  }
}

# --- CloudWatch Log Group (Fase 9.2 — retention per env) ---

resource "aws_cloudwatch_log_group" "ecs" {
  # checkov:skip=CKV_AWS_158:Logs are encrypted by CloudWatch by default. A KMS key needs the optional customer-managed key plus a key policy for the logs service, and adds KMS cost.
  # checkov:skip=CKV_AWS_338:Retention is set per environment on purpose (prod 90, staging 14, dev 7 days); one year multiplies storage cost.
  name              = "/ecs/${var.project_name}-${var.environment}"
  retention_in_days = var.environment == "prod" ? 90 : var.environment == "staging" ? 14 : 7

  tags = {
    Name = "/ecs/${var.project_name}-${var.environment}"
  }
}


# --- Multi-container Task Definition ---

locals {
  # ECR base URL used in container image references.
  # deploy.sh pushes images with :sha-<git_sha> tags.
  # The Terraform task definition uses :latest as a placeholder.
  # CI/CD registers new task definition revisions with :sha-<git_sha> — never mutating
  # the Terraform-managed task definition.
  ecr_base = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${data.aws_region.current.name}.amazonaws.com"

  # Common log configuration for all containers
  log_config = {
    logDriver = "awslogs"
    options = {
      "awslogs-group"         = aws_cloudwatch_log_group.ecs.name
      "awslogs-region"        = data.aws_region.current.name
      "awslogs-stream-prefix" = "ecs"
    }
  }
}

data "aws_region" "current" {}
data "aws_caller_identity" "current" {}
data "aws_elb_service_account" "main" {}

resource "aws_ecs_task_definition" "app" {
  family                   = "${var.project_name}-${var.environment}-app"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"

  # DB pool sizing: DB_POOL_MAX=5 in each of the four Node services, so the
  # prod baseline of 2 tasks holds 40 connections. Even at the autoscaling max
  # of 4 tasks it reaches 80, below the ~85 max_connections of db.t3.micro,
  # but with little headroom: raise the instance class before raising the pool.
  #
  # 1 vCPU / 2 GB: five Node processes plus nginx and the migrations task.
  # Per-container memoryReservation values in the template prevent one leaking
  # service from OOM-killing the whole task.
  cpu    = 1024
  memory = 2048

  execution_role_arn = var.task_execution_role_arn
  task_role_arn      = var.task_role_arn

  container_definitions = templatefile("${path.module}/templates/taskdef.json.tftpl", {
    ecr_base       = local.ecr_base
    project_name   = var.project_name
    environment    = var.environment
    db_secret_arn  = var.db_secret_arn
    jwt_secret_arn = var.jwt_secret_arn
    # Never ship a reachable environment with authentication disabled, even
    # the public-IP FinOps dev mode. Local compose keeps AUTH_ENABLED=false.
    auth_enabled = "true"
    cors_origin  = var.cors_origin
    log_group    = aws_cloudwatch_log_group.ecs.name
    region       = data.aws_region.current.name
    # Fase 10 envs
    redis_url        = var.redis_url
    redis_secret_arn = var.redis_secret_arn
    sqs_queue_url    = var.sqs_queue_url
    # Without a shared Redis every task would cache in its own process, and a
    # write on task A could not invalidate task B. Disable reads instead: with
    # enable_redis=false (the default) productos always hits PostgreSQL.
    cache_enabled = var.enable_redis ? "true" : "false"
    # All six containers share the task network namespace (awsvpc + sidecars),
    # so loopback is the only URL that resolves at runtime. Split services and
    # add service discovery before advertising a *.local name here.
    productos_url  = "http://127.0.0.1:3001"
    ordenes_url    = "http://127.0.0.1:3002"
    cache_ttl      = "30"
    enable_tracing = "false"
  })

  tags = {
    Name = "${var.project_name}-${var.environment}-task-def"
  }
}

# --- ECS Service ---
#
# desired_count = 1: single task for free tier.
# To scale: change desired_count and enable the auto-scaling block below.
#
# deployment_circuit_breaker: ECS tracks the rolling deployment.
# If the new task fails health checks after health_check_grace_period_seconds,
# ECS marks the task as unhealthy. After `failure_threshold` consecutive failures,
# the circuit breaker fires and ECS rolls back to the PREVIOUS task definition
# revision automatically. No script needed — this IS the rollback mechanism.
#
# lifecycle ignore_changes: Terraform manages the service configuration but NOT
# which task definition revision is running. CI/CD (deploy.sh / GitHub Actions)
# registers new revisions and updates the service. Without this, `terraform apply`
# would revert the service back to the Terraform-managed revision on every run.

resource "aws_ecs_service" "app" {
  name            = "${var.project_name}-${var.environment}-service"
  cluster         = aws_ecs_cluster.main.arn
  task_definition = aws_ecs_task_definition.app.arn

  # Free tier: 1 task running. Fase 10: cuando enable_autoscaling=true, min=var.autoscaling_min_capacity, max=4, escalado por CPU 70%.
  desired_count = var.enable_autoscaling ? var.autoscaling_min_capacity : 1

  # Use regular FARGATE (not SPOT) for the single task — SPOT can be interrupted,
  # which is unacceptable when desired_count = 1 (no redundancy).
  # Fase 10: si enable_autoscaling y spot disponible, podría usar FARGATE_SPOT weight bajo.
  capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
    base              = 1
  }

  network_configuration {
    subnets         = var.subnet_ids
    security_groups = [var.sg_app_id]
    # FinOps: true para public subnets. Prod con NAT+private documentado en ADR-004 (false allí).
    assign_public_ip = var.assign_public_ip
  }

  # Fase 10.4 — ALB attachment (opcional). NGINX sigue siendo target (port 80).
  dynamic "load_balancer" {
    for_each = var.enable_alb ? [1] : []
    content {
      target_group_arn = aws_lb_target_group.app[0].arn
      container_name   = "nginx"
      container_port   = 80
    }
  }

  # The rollback mechanism.
  # If the new task doesn't pass health checks within health_check_grace_period_seconds,
  # ECS marks the deployment as failed and reverts to the previous task definition.
  deployment_circuit_breaker {
    enable   = true
    rollback = true # This is the automatic rollback — no script, ECS handles it
  }

  deployment_controller {
    type = "ECS" # Rolling deployment. Blue/green would use CODE_DEPLOY.
  }

  # Grace period: time ECS waits before starting health check evaluation.
  # 120s covers: container startup + migrations + DB connection pool warmup,
  # with margin for cold RDS starts that previously caused false rollbacks at 60s.
  # Fase 10 con ALB: TG health check también necesita grace.
  health_check_grace_period_seconds = 120

  lifecycle {
    # CI/CD updates task_definition — don't let terraform apply revert it.
    # Also ignore desired_count when autoscaling disabled; con autoscaling, ignore es manejado por autoscaling target.
    ignore_changes = [task_definition, desired_count]
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-service"
  }

  depends_on = [aws_ecs_cluster.main]
}

# --- Auto-scaling (Fase 10.3 — toggle var.enable_autoscaling) ---
# FinOps false: sin auto-scaling (desired 1). Prod true: target tracking CPU 70% + memoria 80% + ALB 1000 req
resource "aws_appautoscaling_target" "ecs" {
  count              = var.enable_autoscaling ? 1 : 0
  max_capacity       = var.autoscaling_max_capacity
  min_capacity       = var.autoscaling_min_capacity
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.app.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"
}

resource "aws_appautoscaling_policy" "cpu" {
  count              = var.enable_autoscaling ? 1 : 0
  name               = "${var.project_name}-${var.environment}-cpu-scaling"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.ecs[0].resource_id
  scalable_dimension = aws_appautoscaling_target.ecs[0].scalable_dimension
  service_namespace  = aws_appautoscaling_target.ecs[0].service_namespace

  target_tracking_scaling_policy_configuration {
    target_value = 70.0
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
    scale_in_cooldown  = 60
    scale_out_cooldown = 60
  }
}

resource "aws_appautoscaling_policy" "memory" {
  count              = var.enable_autoscaling ? 1 : 0
  name               = "${var.project_name}-${var.environment}-mem-scaling"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.ecs[0].resource_id
  scalable_dimension = aws_appautoscaling_target.ecs[0].scalable_dimension
  service_namespace  = aws_appautoscaling_target.ecs[0].service_namespace

  target_tracking_scaling_policy_configuration {
    target_value = 80.0
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageMemoryUtilization"
    }
    scale_in_cooldown  = 60
    scale_out_cooldown = 60
  }
}

# --- ALB (Fase 10.4 — toggle var.enable_alb, cost ~$16/mo) ---
# Cuando false (default dev FinOps), no se crea nada — solo nginx sidecar.
# Cuando true (prod), crea ALB público en public subnets + TG -> nginx:80 + listeners.
resource "aws_security_group" "alb" {
  # checkov:skip=CKV_AWS_260:Internet-facing ALB: port 80 must stay open so HTTP requests reach the listener that redirects them to HTTPS.
  count       = var.enable_alb ? 1 : 0
  name        = "${var.project_name}-${var.environment}-sg-alb"
  description = "ALB SG — 80/443 from internet, egress to app SG 80"
  vpc_id      = var.vpc_id

  ingress {
    description = "HTTP from internet"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "HTTPS from internet"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    description     = "to app SG 80"
    from_port       = 80
    to_port         = 80
    protocol        = "tcp"
    security_groups = [var.sg_app_id]
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-sg-alb"
  }
}

# Regla SG app: permite tráfico desde ALB SG a nginx 80 (solo cuando ALB habilitado)
resource "aws_security_group_rule" "app_from_alb" {
  count                    = var.enable_alb ? 1 : 0
  type                     = "ingress"
  from_port                = 80
  to_port                  = 80
  protocol                 = "tcp"
  security_group_id        = var.sg_app_id
  source_security_group_id = aws_security_group.alb[0].id
  description              = "Fase 10.4 - ALB to app nginx 80"
}

# --- ALB access logs (Fase 5B — opt-in, prod only by default) ---
# One record per request is the only per-request evidence available when the
# aggregated ALB metrics cannot explain a 5xx, a timeout or a WAF false
# positive. The bucket is private, encrypted with SSE-S3 and expires objects
# through a lifecycle rule, so the cost is bounded by retention.
resource "aws_s3_bucket" "alb_logs" {
  count = var.enable_alb && var.enable_access_logs ? 1 : 0

  bucket        = "${var.project_name}-${var.environment}-alb-logs-${data.aws_caller_identity.current.account_id}-${data.aws_region.current.name}"
  force_destroy = var.environment != "prod"

  tags = {
    Name = "${var.project_name}-${var.environment}-alb-logs"
  }

  # checkov:skip=CKV_AWS_145:ALB access logs can only be delivered to buckets encrypted with SSE-S3; SSE-KMS breaks log delivery.
  # checkov:skip=CKV_AWS_144:Cross-region replication would double storage for logs that already expire through the lifecycle rule.
  # checkov:skip=CKV_AWS_18:Access logging for a log bucket needs yet another bucket; only the ELB account can write here (PutObject on one prefix).
  # checkov:skip=CKV_AWS_21:Objects are written once by the ELB account and never overwritten, which can only PutObject; versioning would keep expired logs as noncurrent versions.
  # checkov:skip=CKV2_AWS_62:Nothing consumes events from this bucket; notifications would have no destination.
}

resource "aws_s3_bucket_public_access_block" "alb_logs" {
  count = var.enable_alb && var.enable_access_logs ? 1 : 0

  bucket = aws_s3_bucket.alb_logs[0].id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "alb_logs" {
  count = var.enable_alb && var.enable_access_logs ? 1 : 0

  bucket = aws_s3_bucket.alb_logs[0].id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "alb_logs" {
  count = var.enable_alb && var.enable_access_logs ? 1 : 0

  bucket = aws_s3_bucket.alb_logs[0].id

  rule {
    id     = "expire-alb-access-logs"
    status = "Enabled"

    filter {}

    expiration {
      days = var.access_logs_retention_days
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

# Official ALB access log policy: the regional ELB account may only put objects
# under the prefix the load balancer writes to. No ACLs are involved.
data "aws_iam_policy_document" "alb_logs" {
  count = var.enable_alb && var.enable_access_logs ? 1 : 0

  statement {
    sid    = "AllowALBAccessLogs"
    effect = "Allow"

    principals {
      type        = "AWS"
      identifiers = [data.aws_elb_service_account.main.arn]
    }

    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.alb_logs[0].arn}/alb/AWSLogs/${data.aws_caller_identity.current.account_id}/*"]
  }
}

resource "aws_s3_bucket_policy" "alb_logs" {
  count = var.enable_alb && var.enable_access_logs ? 1 : 0

  bucket = aws_s3_bucket.alb_logs[0].id
  policy = data.aws_iam_policy_document.alb_logs[0].json

  depends_on = [aws_s3_bucket_public_access_block.alb_logs]
}

resource "aws_lb" "main" {
  count              = var.enable_alb ? 1 : 0
  name               = "${var.project_name}-${var.environment}-alb"
  internal           = false
  load_balancer_type = "application"
  security_groups    = [aws_security_group.alb[0].id]
  subnets            = var.public_subnet_ids

  # checkov:skip=CKV_AWS_150:Deletion protection is on in prod (environment == "prod"); dev and staging stay destroyable on purpose.
  # checkov:skip=CKV2_AWS_28:A WAF web ACL is attached by modules/waf when enable_waf = true; it is opt-in because WAF has a monthly cost.
  # checkov:skip=CKV2_AWS_20:The HTTP listener redirects to HTTPS whenever acm_certificate_arn is set; without a certificate there is no HTTPS listener to redirect to.
  enable_deletion_protection = var.environment == "prod"

  # Requests whose header names are not valid HTTP tokens are dropped at the
  # ALB instead of being forwarded to nginx (CKV_AWS_131).
  drop_invalid_header_fields = true

  dynamic "access_logs" {
    for_each = var.enable_alb && var.enable_access_logs ? [1] : []

    content {
      bucket  = aws_s3_bucket.alb_logs[0].bucket
      prefix  = "alb"
      enabled = true
    }
  }

  # The bucket policy must exist before the ALB starts writing, otherwise the
  # first apply fails with "Access Denied for bucket".
  depends_on = [aws_s3_bucket_policy.alb_logs]

  tags = {
    Name = "${var.project_name}-${var.environment}-alb"
  }
}

resource "aws_lb_target_group" "app" {
  # checkov:skip=CKV_AWS_378:TLS terminates at the ALB; traffic to nginx stays inside the VPC and the containers carry no certificates.
  count       = var.enable_alb ? 1 : 0
  name        = "${var.project_name}-${var.environment}-tg"
  port        = 80
  protocol    = "HTTP"
  vpc_id      = var.vpc_id
  target_type = "ip"

  health_check {
    # Readiness, not liveness. nginx proxies /health/ready to svc-productos,
    # which runs SELECT 1 and returns 503 when PostgreSQL (or the pool) is
    # unavailable, so the ALB removes the task from rotation during a DB
    # outage. The nginx container healthcheck stays on its static /health and
    # the Node containers stay on /health/live: ECS keeps the task alive and
    # does not restart-storm it while the dependency recovers.
    path                = "/health/ready"
    healthy_threshold   = 2
    unhealthy_threshold = 2
    timeout             = 5
    interval            = 30
    matcher             = "200"
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-tg"
  }
}

resource "aws_lb_listener" "http" {
  # checkov:skip=CKV_AWS_103:This is the plain HTTP listener; it redirects to the HTTPS listener (TLS 1.2+ policy) whenever acm_certificate_arn is set.
  count             = var.enable_alb ? 1 : 0
  load_balancer_arn = aws_lb.main[0].arn
  port              = 80
  protocol          = "HTTP"

  dynamic "default_action" {
    for_each = var.acm_certificate_arn != "" ? [1] : []
    content {
      type = "redirect"

      redirect {
        port        = "443"
        protocol    = "HTTPS"
        status_code = "HTTP_301"
      }
    }
  }

  dynamic "default_action" {
    for_each = var.acm_certificate_arn == "" ? [1] : []
    content {
      type             = "forward"
      target_group_arn = aws_lb_target_group.app[0].arn
    }
  }
}

resource "aws_lb_listener" "https" {
  count             = var.enable_alb && var.acm_certificate_arn != "" ? 1 : 0
  load_balancer_arn = aws_lb.main[0].arn
  port              = 443
  protocol          = "HTTPS"
  certificate_arn   = var.acm_certificate_arn
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app[0].arn
  }
}
