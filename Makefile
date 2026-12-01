# SPDX-License-Identifier: MIT
# Makefile — DX local para ERP Pipeline
# Fase 2: agrega atajos para compose, lint, test, format
# Uso: make help

.PHONY: help doctor setup hooks dev dev-detached prod down logs ps test test-unit test-e2e-ui tracing lint lint-fix format format-check docs-links commitlint retention-dry-run retention nuke clean verify verify-full tf-fmt tf-validate tf-lint tf-checkov tf-plan-dev tf-plan-prod sec-scan

# Por defecto muestra ayuda
help:
	@echo "ERP Pipeline — targets:"
	@echo "  make doctor         - preflight: node, docker, .env, RDS CA, ports and disk"
	@echo "  make setup          - npm ci + .env + postgres healthy + migrations (bootstrap local)"
	@echo "  make hooks          - activa .githooks (pre-commit: prettier/eslint/terraform fmt)"
	@echo "  make dev            - docker compose up --build (con hot-reload via override)"
	@echo "  make prod           - docker compose -f docker-compose.yml up --build (sin override)"
	@echo "  make down           - docker compose down"
	@echo "  make logs           - docker compose logs -f"
	@echo "  make ps             - docker compose ps"
	@echo "  make test           - npm test en workspaces (requiere postgres — usa compose)"
	@echo "  make test-unit      - tests sin DB (shared, salvo idempotency, + gateway)"
	@echo "  make test-e2e-ui    - Playwright + axe contra el dashboard (compose --profile frontend)"
	@echo "  make tracing        - stack + Jaeger (perfil tracing), UI en :16686"
	@echo "  make lint           - eslint --cache en todos los workspaces (Fase 6.5)"
	@echo "  make lint-fix       - eslint --fix"
	@echo "  make format         - prettier --write"
	@echo "  make format-check   - prettier --check (Fase 6.5)"
	@echo "  make docs-links     - valida links relativos en .md tracked (sin red)"
	@echo "  make commitlint     - valida conventional commits (RANGE=main..HEAD opcional)"
	@echo "  make retention-dry-run - reporta filas a borrar sin tocar datos (default)"
	@echo "  make retention      - borra en lotes (--apply; sin archivo salvo RETENTION_ARGS)"
	@echo "  make tf-validate    - terraform init -backend=false && validate (Fase 6.4)"
	@echo "  make tf-lint        - tflint --init && --recursive (Fase 6.4)"
	@echo "  make tf-checkov     - checkov -d terraform --quiet (Fase 6.4)"
	@echo "  make tf-plan-dev    - terraform plan -var-file=environments/dev.tfvars (Fase 7.1)"
	@echo "  make tf-plan-prod   - terraform plan -var-file=environments/prod.tfvars (Fase 7.1)"
	@echo "  make sec-scan       - gitleaks + trivy fs (bloqueante; SEC_SCAN_SOFT=1 solo informa)"
	@echo "  make nuke           - down -v --remove-orphans (borra pgdata del proyecto)"
	@echo "  make verify         - lint + format-check + migration/workflow lint + compose + tf fmt/validate (Fase 7)"
	@echo "  make verify-full    - verify + docs-links + tests + ledger + data-model con postgres real"
	@echo ""
	@echo "Node 24.15+ (nvm use / asdf install). Ver CONTRIBUTING.md."

# ---------------------------------------------------------------------------
# Bootstrap (una vez por clone)
# ---------------------------------------------------------------------------
doctor:
	bash scripts/doctor.sh

setup:
	@test -f .env || (cp .env.example .env && echo "setup: created .env from .env.example")
	npm ci
	docker compose up -d --wait postgres
	docker compose run --rm migrations
	@echo "setup: ok — run 'make dev' (hot-reload) or 'make test-unit'"

hooks:
	chmod +x .githooks/pre-commit
	git config core.hooksPath .githooks
	@echo "hooks: core.hooksPath -> .githooks (pre-commit activo)"

# ---------------------------------------------------------------------------
# Compose
# ---------------------------------------------------------------------------
dev:
	docker compose up --build

dev-detached:
	docker compose up --build -d

prod:
	docker compose -f docker-compose.yml up --build -d

down:
	docker compose down --remove-orphans

logs:
	docker compose logs -f

ps:
	docker compose ps

# down -v only removes this compose project's volumes; a global
# `docker volume prune` would delete other projects' data too.
nuke:
	docker compose down -v --remove-orphans

# ---------------------------------------------------------------------------
# Calidad
# ---------------------------------------------------------------------------
lint:
	npm run lint --workspaces --if-present -- --cache --cache-location .eslintcache
	npm run lint -- --cache --cache-location .eslintcache

lint-fix:
	npm run lint:fix --workspaces --if-present
	npm run lint:fix

format:
	npx prettier --write "services/*/src/**/*.js" "packages/*/src/**/*.js" "migrations/**/*.js" "scripts/**/*.js" "frontend/**/*.js" "*.js" "*.json" "*.md"

format-check:
	npx prettier --check "services/*/src/**/*.js" "packages/*/src/**/*.js" "migrations/**/*.js" "scripts/**/*.js" "frontend/**/*.js" "*.js" "*.json" "*.md"

test:
	npm run test --workspaces --if-present

test-unit:
	# idempotency.test.js needs a real postgres; it runs in `make test` / CI.
	npm test --workspace @erp/shared -- --passWithNoTests --forceExit --testPathIgnorePatterns=idempotency
	npm test --workspace svc-gateway

test-e2e-ui:
	# Requires the dashboard image and browsers: npx playwright install chromium
	docker compose -f docker-compose.yml --profile frontend up -d --build --wait
	npx playwright test

tracing:
	OTEL_ENABLED=true TRACE_SAMPLE_RATIO=1 docker compose -f docker-compose.yml --profile tracing up -d --build --wait
	@echo "Jaeger UI: http://localhost:16686 (send traffic to :80, then pick a service)"

docs-links:
	bash scripts/check-docs-links.sh

commitlint:
	node scripts/commitlint.js "$${RANGE:-HEAD}"

# ---------------------------------------------------------------------------
# Retención (dry-run por defecto; `retention` muta datos y NO está en verify)
# Ventanas en RETENTION_* (.env.example). Flags extra: RETENTION_ARGS, p. ej.
#   make retention RETENTION_ARGS="--archive-dir /var/lib/erp-retention"
# ---------------------------------------------------------------------------
retention-dry-run:
	node scripts/retention.js --dry-run $(RETENTION_ARGS)

retention:
	node scripts/retention.js --apply $(RETENTION_ARGS)

# ---------------------------------------------------------------------------
# Infra (Fase 6.4 + 7.1)
# ---------------------------------------------------------------------------
tf-fmt:
	terraform -chdir=terraform fmt -recursive

tf-validate:
	terraform -chdir=terraform init -backend=false && terraform -chdir=terraform validate

tf-lint:
	tflint --init --chdir=terraform && tflint --recursive --chdir=terraform --format compact

tf-checkov:
	checkov -d terraform --quiet --framework terraform --soft-fail

tf-plan-dev:
	terraform -chdir=terraform init -backend=false -input=false >/dev/null && terraform -chdir=terraform validate >/dev/null && terraform -chdir=terraform plan -var-file=environments/dev.tfvars -no-color | head -n 50

tf-plan-prod:
	terraform -chdir=terraform init -backend=false -input=false >/dev/null && terraform -chdir=terraform validate >/dev/null && terraform -chdir=terraform plan -var-file=environments/prod.tfvars -no-color | head -n 50

# ---------------------------------------------------------------------------
# Sec (Fase 6.3)
# ---------------------------------------------------------------------------
# Bloqueante como el gate de CI. SEC_SCAN_SOFT=1 conserva el modo informativo
# histórico (reporta hallazgos, pero no falla el target).
sec-scan:
	@set -e; \
	if [ "$${SEC_SCAN_SOFT:-0}" = "1" ]; then \
		echo "sec-scan: soft mode (SEC_SCAN_SOFT=1) — findings do not fail the target"; \
		gitleaks detect --source . --verbose || true; \
		trivy fs --severity HIGH,CRITICAL --ignore-unfixed . || true; \
	else \
		gitleaks detect --source . --verbose; \
		trivy fs --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 .; \
	fi

# ---------------------------------------------------------------------------
# Verify (lo que debe estar verde antes de push) — Fase 7
# ---------------------------------------------------------------------------
verify: lint format-check
	bash scripts/check-rds-ca.sh
	node scripts/check-migrations.js
	node scripts/check-workflows.js
	node --test scripts/__tests__/*.test.js
	docker compose config -q && echo "compose config: ok"
	terraform -chdir=terraform fmt -check -recursive && echo "terraform fmt: ok" || (echo "terraform fmt: run 'make tf-fmt'" && exit 1)
	terraform -chdir=terraform init -backend=false -input=false >/dev/null && terraform -chdir=terraform validate -no-color && echo "terraform validate: ok"
	@echo "verify: ok — lint + format + workflow/migration lint + compose + terraform + RDS CA; for the full env check run make verify-full"

# Verify completo: lo anterior + links de docs + tests contra postgres real.
# Levanta postgres (solo ese servicio), aplica migraciones y corre la suite con
# DATABASE_URL apuntando al puerto publicado en localhost.
verify-full: verify docs-links
	docker compose up -d --wait postgres
	docker compose run --rm migrations
	@set -a; [ -f .env ] && . ./.env; set +a; \
	  DATABASE_URL="postgresql://$${POSTGRES_USER:-erpadmin}:$${POSTGRES_PASSWORD:-test_password}@localhost:$${POSTGRES_PORT:-5432}/$${POSTGRES_DB:-erpdb}" \
	  NODE_ENV=test npm test
	@set -a; [ -f .env ] && . ./.env; set +a; \
	  DATABASE_URL="postgresql://$${POSTGRES_USER:-erpadmin}:$${POSTGRES_PASSWORD:-test_password}@localhost:$${POSTGRES_PORT:-5432}/$${POSTGRES_DB:-erpdb}" \
	  node scripts/check-stock-ledger.js
	@set -a; [ -f .env ] && . ./.env; set +a; \
	  DATABASE_URL="postgresql://$${POSTGRES_USER:-erpadmin}:$${POSTGRES_PASSWORD:-test_password}@localhost:$${POSTGRES_PORT:-5432}/$${POSTGRES_DB:-erpdb}" \
	  node scripts/check-data-model.js
	@echo "verify-full: ok — lint + format + compose + tf + docs-links + tests + ledger + data-model"
