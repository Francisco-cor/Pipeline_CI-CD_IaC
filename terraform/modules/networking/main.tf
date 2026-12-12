# -----------------------------------------------------------------------------
# modules/networking/main.tf
#
# Creates the foundational network layer:
#   - VPC
#   - Public subnets (one per AZ)
#   - Internet Gateway + route table
#   - Security groups for app and database
#
# Design decision — public subnets without NAT Gateway:
#   See docs/adr/ADR-001-public-subnets-no-nat-gateway.md for the full
#   rationale. TL;DR: NAT Gateway costs ~$32/month; for a dev/portfolio
#   environment we use public subnets with security groups as the security
#   perimeter instead.
#
# VPC Endpoints (NOT created here):
#   Interface endpoints for ecr.api, ecr.dkr, and secretsmanager would allow
#   private ECR pulls and SSM Parameter Store calls without internet traffic.
#   However, each interface endpoint costs ~$7.30/month (730 hrs × $0.01/hr).
#   For this free-tier project we skip them and rely on the public internet
#   path (ECS tasks get public IPs). In production, add VPC endpoints or use
#   a NAT Gateway.
# -----------------------------------------------------------------------------

# -----------------------------------------------------------------------------
# VPC
# -----------------------------------------------------------------------------
resource "aws_vpc" "main" {
  # checkov:skip=CKV2_AWS_11:VPC flow logs bill per GB ingested into CloudWatch Logs; left off until there is a reason to pay for them.
  cidr_block = var.vpc_cidr

  # enable_dns_hostnames is required for RDS to resolve its own hostname and
  # for ECS tasks to resolve ECR/AWS API endpoints via public DNS.
  enable_dns_hostnames = true
  enable_dns_support   = true

  tags = {
    Name = "${var.project_name}-${var.environment}-vpc"
  }
}

# The VPC's default security group allows all traffic between its members and
# all egress. Nothing in this stack uses it (every resource names its own SG),
# so it is managed here with no rules at all (CKV2_AWS_12).
resource "aws_default_security_group" "default" {
  vpc_id = aws_vpc.main.id

  tags = {
    Name = "${var.project_name}-${var.environment}-default-sg-locked"
  }
}

# -----------------------------------------------------------------------------
# Public subnets — one per AZ
#
# We create subnets dynamically from the availability_zones variable so that
# adding a third AZ in the future is a one-line tfvars change.
# CIDR blocks: 10.0.1.0/24, 10.0.2.0/24, ... (index + 1 to avoid 10.0.0.0/24)
# -----------------------------------------------------------------------------
resource "aws_subnet" "public" {
  # One subnet per AZ supplied in var.availability_zones
  for_each = { for idx, az in var.availability_zones : az => idx }

  vpc_id            = aws_vpc.main.id
  availability_zone = each.key

  # Offset by 1 so the first subnet is 10.0.1.0/24, not 10.0.0.0/24.
  # 10.0.0.0/24 is reserved as a potential future management/bastion subnet.
  cidr_block = cidrsubnet(var.vpc_cidr, 8, each.value + 1)

  # Without a NAT Gateway, ECS tasks still need a public IP to reach ECR and
  # the SSM Parameter Store API. Fargate does not use this subnet default: the
  # ECS service sets assign_public_ip = !enable_nat_gateway explicitly, so the
  # subnet does not hand out public IPs to anything else (CKV_AWS_130).
  map_public_ip_on_launch = false

  tags = {
    Name = "${var.project_name}-${var.environment}-public-${each.key}"
    Tier = "public"
  }
}

# -----------------------------------------------------------------------------
# Internet Gateway — provides the VPC's path to the internet
# -----------------------------------------------------------------------------
resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id

  tags = {
    Name = "${var.project_name}-${var.environment}-igw"
  }
}

# -----------------------------------------------------------------------------
# Route table — default route to the Internet Gateway
# -----------------------------------------------------------------------------
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-public-rt"
  }
}

# Associate every public subnet with the shared route table
resource "aws_route_table_association" "public" {
  for_each = aws_subnet.public

  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

# -----------------------------------------------------------------------------
# Private subnets + NAT Gateway (Fase 7.3 — optional, FinOps $0 by default)
#
# When enable_nat_gateway=false (default dev/staging): no private subnets, no NAT,
# no extra cost. VPC sigue siendo 100% public con SG como perímetro (ADR-001).
# When true: crea private subnets (10.0.10.0/24, 10.0.11.0/24) + EIP + NAT GW
# en la primera AZ + route table privada 0.0.0.0/0 → NAT. Preparación para
# Fase 10 (ALB + private ECS). Coste NAT ~$32/mes + 730h × $0.045/GB.
# -----------------------------------------------------------------------------
resource "aws_subnet" "private" {
  for_each = var.enable_nat_gateway ? { for idx, az in var.availability_zones : az => idx } : {}

  vpc_id            = aws_vpc.main.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, each.value + 10)

  # No public IP en private
  map_public_ip_on_launch = false

  tags = {
    Name = "${var.project_name}-${var.environment}-private-${each.key}"
    Tier = "private"
  }
}

resource "aws_eip" "nat" {
  for_each = var.enable_nat_gateway ? { for az in var.availability_zones : az => az } : {}
  domain   = "vpc"

  tags = {
    Name = "${var.project_name}-${var.environment}-${each.key}-nat-eip"
  }

  depends_on = [aws_internet_gateway.main]
}

resource "aws_nat_gateway" "main" {
  for_each      = var.enable_nat_gateway ? { for az in var.availability_zones : az => az } : {}
  allocation_id = aws_eip.nat[each.key].id
  subnet_id     = aws_subnet.public[each.key].id

  tags = {
    Name = "${var.project_name}-${var.environment}-${each.key}-nat"
  }

  depends_on = [aws_internet_gateway.main]
}

resource "aws_route_table" "private" {
  for_each = var.enable_nat_gateway ? { for az in var.availability_zones : az => az } : {}
  vpc_id   = aws_vpc.main.id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main[each.key].id
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-${each.key}-private-rt"
  }
}

resource "aws_route_table_association" "private" {
  for_each = var.enable_nat_gateway ? aws_subnet.private : {}

  subnet_id      = each.value.id
  route_table_id = aws_route_table.private[each.key].id
}

# -----------------------------------------------------------------------------
# Security Group: sg_app
#
# Attached to ECS Fargate tasks.
# Inbound: HTTP (80) and HTTPS (443) from anywhere — the nginx sidecar handles
#          TLS termination and proxies to the Node.js app on port 3000.
# Outbound: all traffic — needed to pull images from ECR, call SSM Parameter Store,
#           write logs to CloudWatch, and connect to RDS/Redis within the VPC.
# -----------------------------------------------------------------------------
resource "aws_security_group" "sg_app" {
  # checkov:skip=CKV_AWS_382:Without VPC endpoints, ECR, SSM and CloudWatch Logs are reached on public IPs that change; limiting egress would need endpoints or prefix lists, which cost or change networking.
  # checkov:skip=CKV2_AWS_5:Attached across modules: ECS service and Redis SG in the root and compute module use the sg_app_id output.
  name        = "${var.project_name}-${var.environment}-sg-app"
  description = "App tier: allows HTTP/HTTPS inbound; all outbound for AWS API calls and ECR pulls."
  vpc_id      = aws_vpc.main.id

  # Public ingress is only used by the explicit FinOps public-subnet mode.
  # With NAT/private subnets, compute adds the ALB security-group rule.
  dynamic "ingress" {
    for_each = var.enable_nat_gateway ? [] : [1]
    content {
      description = "HTTP from internet"
      from_port   = 80
      to_port     = 80
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }

  dynamic "ingress" {
    for_each = var.enable_nat_gateway ? [] : [1]
    content {
      description = "HTTPS from internet"
      from_port   = 443
      to_port     = 443
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }

  # Allow all outbound traffic so ECS can reach:
  #   - ECR (image pulls)
  #   - SSM Parameter Store (secret fetching at startup)
  #   - CloudWatch Logs (log shipping)
  #   - RDS (within the VPC)
  egress {
    description = "Allow all outbound"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${var.project_name}-${var.environment}-sg-app"
  }
}

# -----------------------------------------------------------------------------
# Security Group: sg_db
#
# Attached to the RDS PostgreSQL instance.
# Inbound: PostgreSQL (5432) ONLY from sg_app — never from the internet.
# Outbound: none (RDS does not initiate connections).
#
# Even though the RDS instance is in a public subnet (see ADR-001), this SG
# ensures it is not reachable from the public internet.
# -----------------------------------------------------------------------------
resource "aws_security_group" "sg_db" {
  # checkov:skip=CKV2_AWS_5:Attached across modules: modules/database passes sg_db_id to the RDS instance.
  name        = "${var.project_name}-${var.environment}-sg-db"
  description = "DB tier: PostgreSQL access restricted to sg_app only. No internet access."
  vpc_id      = aws_vpc.main.id

  ingress {
    description     = "PostgreSQL from app tier only"
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.sg_app.id]
  }

  # No egress rule = implicit deny all outbound (RDS never initiates connections)

  tags = {
    Name = "${var.project_name}-${var.environment}-sg-db"
  }
}
