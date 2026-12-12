# -----------------------------------------------------------------------------
# cicd.tf — GitHub Actions OIDC integration (bootstrap stack)
#
# This lives in its own Terraform root on purpose. The nightly teardown runs
# `terraform destroy` against ../, and when this file lived there the destroy
# removed the IAM role that every workflow needs to authenticate: after the
# first destroy, teardown, deploy and the trusted plan could never assume the
# role again. Keeping the identity here means app infra can be destroyed
# without losing CI credentials.
#
# Instead of storing AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY in GitHub
# secrets (long-lived, hard to rotate, risky if leaked), we configure an
# OpenID Connect trust relationship. GitHub mints a short-lived JWT for each
# workflow run; AWS verifies it and issues a temporary role session.
#
# Result: zero credentials stored anywhere. See ADR-002 for the full rationale.
#
# Usage (one-time, per AWS account):
#   cd terraform/bootstrap
#   terraform init -backend-config=../environments/backend-bootstrap-dev.hcl
#   terraform apply
#   terraform output github_actions_role_arn
#   terraform output terraform_role_arn
# Store the deploy ARN as AWS_ROLE_ARN (repository secret, optionally overridden
# per GitHub Environment) and the Terraform ARN as AWS_TERRAFORM_ROLE_ARN.
# Both trust policies pin the workflow file and ref, so a branch cannot assume
# them even when it declares a matching `environment:`.
# -----------------------------------------------------------------------------

# Fetch GitHub's OIDC certificate to get the thumbprint AWS requires.
# This is a data source, not a resource — it makes no AWS API calls.
data "tls_certificate" "github_actions" {
  url = "https://token.actions.githubusercontent.com/.well-known/openid-configuration"
}

# Register GitHub as a trusted OIDC identity provider in this AWS account.
# Only needs to exist once per account; idempotent if re-applied.
resource "aws_iam_openid_connect_provider" "github_actions" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = [data.tls_certificate.github_actions.certificates[0].sha1_fingerprint]

  # This provider is shared by every workflow. Replacing it would break all
  # GitHub Actions authentication until the role trust is recreated.
  lifecycle {
    prevent_destroy = true
  }
}

# Trust policy: restrict which GitHub repos and ref patterns can assume this role.
# The sub claim format is: repo:<owner>/<repo>:ref:refs/heads/<branch>
# Using a wildcard (*) allows any branch/tag/PR — tighten to :ref:refs/heads/main
# in production for strict branch protection.
data "aws_iam_policy_document" "github_actions_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github_actions.arn]
    }

    # aud must be sts.amazonaws.com (set automatically by aws-actions/configure-aws-credentials)
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Scope to this specific GitHub repository's protected main branch.
    # Pull requests, including those opened from forks, never receive AWS
    # credentials. Terraform PR checks therefore run without backend access.
    #
    # Jobs that declare `environment:` do NOT get a `ref:refs/heads/main`
    # subject; GitHub mints `repo:<owner>/<repo>:environment:<name>` instead.
    # Those environment subjects are not branch-scoped, so the
    # job_workflow_ref condition below is what keeps them on main.
    # var.github_repo format: "owner/repo-name"
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:${var.github_repo}:ref:refs/heads/main",
        # Deploy jobs declare environment: dev | staging | prod, which changes
        # the subject from ref:refs/heads/main to environment:<name>.
        "repo:${var.github_repo}:environment:dev",
        "repo:${var.github_repo}:environment:staging",
        "repo:${var.github_repo}:environment:prod",
        "repo:${var.github_repo}:environment:terraform-dev",
        "repo:${var.github_repo}:environment:terraform-staging",
        "repo:${var.github_repo}:environment:terraform-prod",
        "repo:${var.github_repo}:environment:destroy",
      ]
    }

    # Pin the token to the pipeline workflow running from main. Without this,
    # any branch could declare `environment: dev` and receive an environment
    # subject. No repo/ref wildcards: the value must match exactly.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:job_workflow_ref"
      values   = ["${var.github_repo}/.github/workflows/pipeline.yml@refs/heads/main"]
    }
  }
}

resource "aws_iam_role" "github_actions" {
  name               = "${var.project_name}-${var.environment}-github-actions"
  assume_role_policy = data.aws_iam_policy_document.github_actions_assume.json
  description        = "Assumed by GitHub Actions via OIDC for CI/CD - no long-lived keys"

  # Losing this role locks every workflow out of AWS (the failure that
  # motivated splitting bootstrap from the app stack). Require an explicit
  # manual step to remove it.
  lifecycle {
    prevent_destroy = true
  }
}

# Minimal permissions for the CI/CD pipeline:
#   ECR: authenticate + push images
#   ECS: describe + register task definitions + update service
#   IAM PassRole: required to register task defs that reference IAM roles
#
# Terraform backend access (S3 state objects, DynamoDB lock and refresh
# read-only APIs) is deliberately absent: build/trivy/deploy do not read or
# write remote state. The separate Terraform role below owns it.
data "aws_iam_policy_document" "github_actions_permissions" {
  # GetAuthorizationToken is not resource-scoped — must use wildcard
  statement {
    sid       = "ECRAuth"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  # Restrict image push to this project's repositories only
  statement {
    sid = "ECRPush"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchGetImage",
      "ecr:PutImage",
      "ecr:InitiateLayerUpload",
      "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
    ]
    resources = [
      "arn:aws:ecr:${var.aws_region}:*:repository/${var.project_name}-*",
    ]
  }

  # RegisterTaskDefinition and DescribeTaskDefinition do not support resource-level
  # permissions in AWS IAM — they must remain on "*".
  statement {
    sid = "ECSTaskDef"
    actions = [
      "ecs:RegisterTaskDefinition",
      "ecs:DescribeTaskDefinition",
    ]
    resources = ["*"]
  }

  # Service and cluster actions support resource-level permissions — scope to
  # this project's cluster and service only so the role cannot touch other ECS
  # workloads in the same account.
  statement {
    sid = "ECSServiceDeploy"
    actions = [
      "ecs:DescribeServices",
      "ecs:UpdateService",
    ]
    resources = [
      "arn:aws:ecs:${var.aws_region}:*:service/${var.project_name}-${var.environment}-cluster/${var.project_name}-${var.environment}-service",
    ]
  }

  # ListTasks is scoped to the cluster (correct resource type for this action).
  statement {
    sid     = "ECSListTasks"
    actions = ["ecs:ListTasks"]
    resources = [
      "arn:aws:ecs:${var.aws_region}:*:cluster/${var.project_name}-${var.environment}-cluster",
    ]
  }

  # DescribeTasks requires a task ARN, not a cluster ARN.
  # Previously both actions shared the cluster ARN resource, which caused
  # AccessDenied for DescribeTasks at runtime.
  statement {
    sid     = "ECSDescribeTasks"
    actions = ["ecs:DescribeTasks"]
    resources = [
      "arn:aws:ecs:${var.aws_region}:*:task/${var.project_name}-${var.environment}-cluster/*",
    ]
  }

  # PassRole is required when registering a task definition that references IAM roles.
  # Scoped to roles in this project to prevent privilege escalation.
  statement {
    sid       = "PassRole"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::*:role/${var.project_name}-${var.environment}-*"]
  }
}

resource "aws_iam_role_policy" "github_actions" {
  name   = "github-actions-cicd"
  role   = aws_iam_role.github_actions.id
  policy = data.aws_iam_policy_document.github_actions_permissions.json

  lifecycle {
    prevent_destroy = true
  }
}

output "github_actions_role_arn" {
  description = "Add this value as the AWS_ROLE_ARN secret in GitHub repository settings."
  value       = aws_iam_role.github_actions.arn
}

# -----------------------------------------------------------------------------
# Terraform plan/apply role — separate from the deploy role.
#
# The plan and teardown workflows assume this role through the terraform-* and
# destroy GitHub Environments. It reads the state bucket and refreshes
# resources, but it cannot mutate infrastructure unless an operator attaches a
# customer-managed policy through terraform_mutation_policy_arn. That keeps a
# compromised plan workflow from deleting the stack while still making destroy
# possible without granting admin to the deploy role.
# -----------------------------------------------------------------------------
data "aws_iam_policy_document" "terraform_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github_actions.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:${var.github_repo}:environment:terraform-dev",
        "repo:${var.github_repo}:environment:terraform-staging",
        "repo:${var.github_repo}:environment:terraform-prod",
        "repo:${var.github_repo}:environment:destroy",
      ]
    }

    # Only the trusted plan and the teardown may assume this role, and only
    # from main. The environment subjects above are shared by both workflows,
    # so job_workflow_ref is what binds each one to its file and ref.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:job_workflow_ref"
      values = [
        "${var.github_repo}/.github/workflows/terraform-plan.yml@refs/heads/main",
        "${var.github_repo}/.github/workflows/teardown.yml@refs/heads/main",
      ]
    }
  }
}

resource "aws_iam_role" "terraform" {
  name               = "${var.project_name}-${var.environment}-terraform"
  description        = "Trusted Terraform plan/apply/destroy via GitHub OIDC - separate from deploy"
  assume_role_policy = data.aws_iam_policy_document.terraform_assume.json

  lifecycle {
    prevent_destroy = true
  }
}

data "aws_iam_policy_document" "terraform_backend" {
  statement {
    sid = "StateBucket"
    actions = [
      "s3:GetBucketVersioning",
      "s3:GetEncryptionConfiguration",
      "s3:ListBucket",
    ]
    resources = ["arn:aws:s3:::${var.project_name}-tfstate-*"]
  }

  statement {
    sid = "StateObjects"
    actions = [
      "s3:DeleteObject",
      "s3:GetObject",
      "s3:GetObjectVersion",
      "s3:PutObject",
    ]
    resources = ["arn:aws:s3:::${var.project_name}-tfstate-*/*"]
  }

  statement {
    sid = "StateLock"
    actions = [
      "dynamodb:DeleteItem",
      "dynamodb:DescribeTable",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
    ]
    resources = ["arn:aws:dynamodb:${var.aws_region}:*:table/${var.project_name}-tfstate-lock"]
  }
}

resource "aws_iam_role_policy" "terraform_backend" {
  name   = "terraform-backend"
  role   = aws_iam_role.terraform.id
  policy = data.aws_iam_policy_document.terraform_backend.json

  lifecycle {
    prevent_destroy = true
  }
}

# Read-only APIs used by `terraform plan` to refresh state. Mutating actions are
# deliberately absent: attach the customer-managed mutation policy for apply.
data "aws_iam_policy_document" "terraform_read" {
  # checkov:skip=CKV_AWS_356:Plan has to refresh every resource the stack manages (KMS keys, RDS, ElastiCache, WAF, Cloud Map...), many named by generated IDs. The list holds only Describe/Get/List actions; scoping each to ARNs is a separate change that needs a real plan run to verify.
  statement {
    sid = "PlanReadOnly"
    actions = [
      "acm:DescribeCertificate",
      "acm:ListCertificates",
      "autoscaling:Describe*",
      "cloudformation:DescribeStacks",
      "cloudwatch:Describe*",
      "cloudwatch:ListTagsForResource",
      "dynamodb:DescribeTable",
      "dynamodb:ListTagsOfResource",
      "ecr:DescribeRepositories",
      "ecr:GetRepositoryPolicy",
      "ecr:ListTagsForResource",
      "ec2:Describe*",
      "ecs:Describe*",
      "ecs:List*",
      "elasticache:Describe*",
      "elasticache:ListTagsForResource",
      "elasticloadbalancing:Describe*",
      "iam:GetOpenIDConnectProvider",
      "iam:GetPolicy",
      "iam:GetPolicyVersion",
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:ListRolePolicies",
      "iam:ListRoleTags",
      "kms:DescribeKey",
      "kms:GetKeyPolicy",
      "kms:ListAliases",
      "kms:ListResourceTags",
      "logs:Describe*",
      "logs:ListTagsForResource",
      "rds:Describe*",
      "rds:ListTagsForResource",
      "route53:ListHostedZonesByName",
      "secretsmanager:DescribeSecret",
      "secretsmanager:ListTagsForResource",
      "sns:GetTopicAttributes",
      "sns:ListSubscriptionsByTopic",
      "sns:ListTagsForResource",
      "sqs:GetQueueAttributes",
      "sqs:GetQueueUrl",
      "sqs:ListQueueTags",
      "ssm:DescribeParameters",
      "servicediscovery:Get*",
      "servicediscovery:List*",
      "wafv2:Get*",
      "wafv2:List*",
    ]
    resources = ["*"]
  }

  # Parameter values can be secrets (DATABASE_URL, JWT secret), so reading
  # them is limited to this project's path instead of the whole account
  # (CKV_AWS_108).
  statement {
    sid       = "PlanReadProjectParameters"
    actions   = ["ssm:GetParametersByPath"]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter/${var.project_name}/*"]
  }
}

resource "aws_iam_role_policy" "terraform_read" {
  name   = "terraform-plan-readonly"
  role   = aws_iam_role.terraform.id
  policy = data.aws_iam_policy_document.terraform_read.json

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_iam_role_policy_attachment" "terraform_mutation" {
  count      = var.terraform_mutation_policy_arn == "" ? 0 : 1
  role       = aws_iam_role.terraform.name
  policy_arn = var.terraform_mutation_policy_arn
}

output "terraform_role_arn" {
  description = "Add this value as AWS_TERRAFORM_ROLE_ARN for the trusted plan and teardown workflows."
  value       = aws_iam_role.terraform.arn
}
