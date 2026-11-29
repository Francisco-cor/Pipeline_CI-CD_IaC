# Stack de microservicios cloud-native — referencia

> Traducción mantenida del [README en inglés](README.md). El inglés es el idioma
> principal de la documentación; las guías operativas y los ADR se conservan en
> español cuando aportan detalle histórico.

Este repositorio es una referencia pequeña y completa para ejecutar
microservicios HTTP con un kernel compartido, borde NGINX, PostgreSQL, caché y
cola opcionales, y entrega automatizada. El dominio incluido —**productos,
órdenes y stock**— es un ejemplo; la plataforma (kernel, edge, CI/CD y
Terraform) es lo reutilizable.

## Arquitectura

- `packages/shared`: auth/RBAC, errores, validación, paginación, pool de DB, TLS,
  caché, circuit breaker, idempotencia, outbox/inbox, logger, tracing, health,
  métricas y lifecycle.
- `services/productos`, `services/ordenes`, `services/stock`: servicios Express.
  Una orden reserva stock en la misma transacción; el stock expone movimientos
  manuales; productos mantiene el catálogo y la caché.
- `services/gateway`: BFF que agrega orden + producto.
- `nginx/`: sidecar de producción (`nginx.conf`) y configuración de compose
  (`nginx.local.conf`).
- `migrations/`: migraciones SQL con checksum y advisory lock.
- `terraform/`: módulos para red, RDS, secretos, ECS, WAF, Redis, SQS,
  presupuestos y observabilidad. Dev es barato a propósito; producción exige
  subredes privadas, NAT, ALB, ACM y WAF.

## Inicio rápido (sin AWS)

Requisitos: Node.js 24.15+, Docker con Compose v2 y `make`.

```bash
git clone <url-de-tu-fork> microservices-stack
cd microservices-stack
cp .env.example .env
make setup        # npm ci + postgres healthy + migraciones
make dev          # compose con hot reload
curl -s http://localhost:80/health
curl -s "http://localhost:80/api/v1/productos?limit=2" | jq
bash scripts/e2e.sh
```

Dashboard opcional:

```bash
docker compose --profile frontend up --build
# http://localhost:8080
```

En local `AUTH_ENABLED=false` y `ENABLE_DIAGNOSTICS=true`. Para probar auth:

```bash
export JWT_SECRET=dev-only-secret AUTH_ENABLED=true
TOKEN=$(node scripts/issue-token.js --sub alice --role operator --tenant acme)
curl -H "Authorization: Bearer $TOKEN" http://localhost:80/api/v1/productos
```

## Tests

```bash
make test          # requiere postgres + migraciones
make test-unit     # shared (sin idempotency DB) + gateway
make verify        # lint + formato + compose + terraform + CA de RDS
make verify-full   # verify + docs links + tests con postgres + ledger de stock
```

Cada workspace tiene un ratchet de cobertura. Las migraciones verifican que
`productos.stock` coincida con `movimientos_stock`.

## Configuración

Variables principales en [`.env.example`](.env.example):

- `DATABASE_URL`, `DB_SSL_MODE` (`disable`/`require`/`verify-full`).
- `AUTH_ENABLED`, `JWT_SECRET` o `JWT_PUBLIC_KEY`, `JWT_ISSUER`,
  `JWT_AUDIENCE`.
- `CORS_ORIGIN`, `TRUST_PROXY`, `ENABLE_DIAGNOSTICS`.
- `REDIS_URL`, `SQS_QUEUE_URL`, `OUTBOX_MAX_ATTEMPTS`.
- `IDEMPOTENCY_TTL_HOURS`, `IDEMPOTENCY_CLEANUP_INTERVAL_MS`.

Los secretos reales viven en SSM `SecureString` y se inyectan por ECS; GitHub
Actions usa OIDC, sin claves de larga vida.

## Despliegue (AWS, opcional)

```bash
./scripts/bootstrap-backend.sh my-project dev us-east-2
terraform -chdir=terraform init -backend-config=environments/backend-dev.hcl
terraform -chdir=terraform plan  -var-file=environments/dev.tfvars
terraform -chdir=terraform apply -var-file=environments/dev.tfvars
```

Antes del primer apply: `project_name`, `owner`, `cost_center`, `alert_email` y
el `environment` correcto. En producción, además, `acm_certificate_arn` y un
email real. El stack de bootstrap exige `github_repo` (tu `owner/repo`) para que
el rol OIDC no confíe en el repositorio de otra persona.

Runbooks: [deploy](docs/runbooks/deploy.md),
[rollback](docs/runbooks/rollback.md), [restore](docs/runbooks/restore.md),
[drift](docs/runbooks/drift.md), [alertas](docs/runbooks/alert.md).

## Seguridad

- JWT + roles `reader`/`operator`/`admin`, fail closed sin clave.
- Audit log de mutaciones; secretos en SSM; TLS a RDS con CA validada.
- Rate limiting, helmet, CORS estricto y diagnósticos apagados en producción.
- Gitleaks, Trivy, npm audit, imágenes inmutables y SBOM/provenance.
- Reporte privado en [SECURITY.md](SECURITY.md).

## Documentación

Índice: [docs/README.md](docs/README.md). Arquitectura, API/OpenAPI, modelo de
datos, observabilidad, ADRs, runbooks y FAQ de diseño están enlazados desde ahí.

## Licencia

MIT. Ver [LICENSE](LICENSE) y [NOTICE](NOTICE).
