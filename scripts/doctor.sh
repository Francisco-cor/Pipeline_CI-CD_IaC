#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Preflight for local development. Fails on missing hard requirements; warns
# about optional tools and busy ports (the stack may already be running).
set -uo pipefail

failures=0
warnings=0

ok() { printf '  ok    %s\n' "$*"; }
warn() {
  printf '  warn  %s\n' "$*"
  warnings=$((warnings + 1))
}
fail() {
  printf '  FAIL  %s\n' "$*"
  failures=$((failures + 1))
}
section() { printf '\n%s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

section "Toolchain"
if have node; then
  node_version="$(node -p 'process.versions.node')"
  if node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 15) ? 0 : 1)'; then
    ok "node ${node_version}"
  else
    fail "node ${node_version} is older than the required 24.15"
  fi
else
  fail "node is not installed (see .nvmrc)"
fi

if have npm; then
  ok "npm $(npm --version 2>/dev/null)"
else
  fail "npm is not installed"
fi

if have make; then
  ok "make"
else
  warn "make is not installed; use the documented script commands instead"
fi

if have openssl; then
  ok "openssl $(openssl version 2>/dev/null | awk '{print $2}')"
else
  warn "openssl is not installed; scripts/check-rds-ca.sh cannot parse the CA bundle"
fi

if have terraform; then
  ok "terraform $(terraform version 2>/dev/null | head -n 1 | awk '{print $2}')"
else
  warn "terraform is not installed; only needed when changing terraform/"
fi

section "Docker"
if ! have docker; then
  fail "docker is not installed (Docker Engine + Compose v2 are required)"
else
  ok "docker $(docker --version 2>/dev/null | awk '{print $3}' | tr -d ',')"
  if docker info >/dev/null 2>&1; then
    ok "docker daemon reachable"
  else
    fail "docker daemon is not reachable; start Docker or add your user to the docker group"
  fi
  if docker compose version >/dev/null 2>&1; then
    ok "docker compose $(docker compose version --short 2>/dev/null)"
  else
    fail "docker compose v2 is not available"
  fi
fi

section "Environment"
if [ -f .env ]; then
  ok ".env exists"
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a

  for variable in POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD; do
    if [ -n "${!variable:-}" ]; then
      ok "${variable} is set"
    else
      fail "${variable} is empty in .env (start from .env.example)"
    fi
  done

  if [ "${AUTH_ENABLED:-false}" = "true" ] && [ -z "${JWT_SECRET:-}" ] && [ -z "${JWT_PUBLIC_KEY:-}" ]; then
    fail "AUTH_ENABLED=true needs JWT_SECRET or JWT_PUBLIC_KEY; the services will refuse to boot"
  else
    ok "auth configuration is coherent with AUTH_ENABLED=${AUTH_ENABLED:-false}"
  fi
else
  warn ".env is missing; run 'cp .env.example .env' (make setup also does it)"
fi

section "RDS CA bundle"
if bash scripts/check-rds-ca.sh >/dev/null 2>&1; then
  ok "certs/rds-ca-bundle.pem is a valid AWS bundle"
else
  fail "certs/rds-ca-bundle.pem is missing, empty or a placeholder (run scripts/check-rds-ca.sh)"
fi

section "Ports"
if have ss; then
  listening="$(ss -ltnH 2>/dev/null || true)"
elif have netstat; then
  listening="$(netstat -ltn 2>/dev/null || true)"
else
  listening=""
  warn "neither ss nor netstat is available; skipping the port inventory"
fi
if [ -n "${listening}" ]; then
  for port in 80 3001 3002 3003 3004 5432 6379 8080; do
    if grep -qE "[:.]${port}[[:space:]]" <<<"${listening}"; then
      warn "port ${port} is already in use (the stack may already be running)"
    fi
  done
  ok "port inventory checked (80, 3001-3004, 5432, 6379, 8080)"
fi

section "Disk"
available_kb="$(df -Pk . 2>/dev/null | awk 'NR == 2 {print $4}')"
if [ -n "${available_kb}" ]; then
  if [ "${available_kb}" -lt 1048576 ]; then
    fail "less than 1 GiB free in the workspace; Docker builds will fail"
  elif [ "${available_kb}" -lt 5242880 ]; then
    warn "less than 5 GiB free in the workspace; prune images before a rebuild"
  else
    ok "$((available_kb / 1024 / 1024)) GiB free in the workspace"
  fi
fi
if have docker && docker info >/dev/null 2>&1; then
  docker_root="$(docker info 2>/dev/null | awk -F': ' '/Docker Root Dir/ {print $2}')"
  if [ -n "${docker_root}" ] && [ -d "${docker_root}" ]; then
    docker_kb="$(df -Pk "${docker_root}" 2>/dev/null | awk 'NR == 2 {print $4}')"
    if [ -n "${docker_kb}" ]; then
      if [ "${docker_kb}" -lt 1048576 ]; then
        fail "less than 1 GiB free on the Docker root (${docker_root})"
      elif [ "${docker_kb}" -lt 5242880 ]; then
        warn "less than 5 GiB free on the Docker root (${docker_root})"
      else
        ok "$((docker_kb / 1024 / 1024)) GiB free on the Docker root"
      fi
    fi
  fi
fi

printf '\n%s\n' "Summary: ${failures} failure(s), ${warnings} warning(s)"
if [ "${failures}" -gt 0 ]; then
  exit 1
fi
printf '%s\n' "doctor: ok — run 'make setup' and then 'make dev'"
