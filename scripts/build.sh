#!/usr/bin/env bash
# =============================================================================
# scripts/build.sh — Build and push all Docker images to ECR
#
# Usage:
#   ./scripts/build.sh [git_sha]
#
# What it does:
#   1. Authenticates with ECR
#   2. Builds and pushes a :sha-<git_sha> tag for all 6 images
#      (no :latest; ECR is immutable and deploy.sh pins the digest)
#
# Called by:
#   - GitHub Actions "build" job (GIT_SHA set by the runner)
#   - Locally before deploy.sh for a manual full deploy
#
# Prerequisites:
#   - AWS CLI configured with ECR push permissions (or GitHub Actions OIDC role)
#   - Docker running; builds target linux/amd64 by default because Fargate
#     tasks run x86_64. Override only for local experiments:
#     DOCKER_PLATFORM=linux/arm64 ./scripts/build.sh
#   - chmod +x scripts/build.sh
# =============================================================================

set -euo pipefail

AWS_REGION="${AWS_REGION:-us-east-2}"
PROJECT_NAME="${PROJECT_NAME:-erp-pipeline}"
GIT_SHA="${1:-$(git rev-parse --short HEAD)}"
IMAGE_TAG="sha-${GIT_SHA}"
# Fargate defaults to linux/x86_64; an arm64 image pushed from an Apple Silicon
# host fails at task start with "exec format error".
PLATFORM="${DOCKER_PLATFORM:-linux/amd64}"

SERVICES=("productos" "ordenes" "stock" "gateway" "nginx" "migrations")

# Build context per service. Bash 3.2 (macOS /bin/bash) has no associative
# arrays, so both maps are plain functions with a case.
build_context() {
  case "$1" in
    nginx) echo "nginx" ;;
    *) echo "." ;;
  esac
}

dockerfile_for() {
  case "$1" in
    productos) echo "services/productos/Dockerfile" ;;
    ordenes) echo "services/ordenes/Dockerfile" ;;
    stock) echo "services/stock/Dockerfile" ;;
    gateway) echo "services/gateway/Dockerfile" ;;
    nginx) echo "nginx/Dockerfile" ;;
    migrations) echo "migrations/Dockerfile" ;;
    *)
      echo "ERROR: unknown service '$1'" >&2
      return 1
      ;;
  esac
}

echo "=== Build: ${PROJECT_NAME} @ ${IMAGE_TAG} ==="
echo "Platform: ${PLATFORM}"
echo ""

AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
ECR_BASE="${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

echo "ECR: ${ECR_BASE}"
echo ""

# Step 1: Authenticate with ECR
echo "[1/2] Authenticating with ECR..."
aws ecr get-login-password --region "${AWS_REGION}" \
  | docker login --username AWS --password-stdin "${ECR_BASE}"

# Step 2: Build and push each image
echo ""
echo "[2/2] Building and pushing images..."

for service in "${SERVICES[@]}"; do
  context="$(build_context "${service}")"
  dockerfile="$(dockerfile_for "${service}")"
  image_base="${ECR_BASE}/${PROJECT_NAME}-${service}"

  echo ""
  echo "  Building ${service} from ${context} (dockerfile ${dockerfile})..."
  docker build \
    --platform "${PLATFORM}" \
    --tag "${image_base}:${IMAGE_TAG}" \
    --build-arg BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --build-arg GIT_SHA="${GIT_SHA}" \
    --file "${dockerfile}" \
    "${context}"

  echo "  Pushing ${service}:${IMAGE_TAG}..."
  docker push "${image_base}:${IMAGE_TAG}"
done

echo ""
echo "=== Build complete: ${IMAGE_TAG} ==="
echo ""
echo "Next: IMAGE_TAG=${IMAGE_TAG} bash scripts/deploy.sh"
