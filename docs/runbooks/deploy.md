# Runbook — Deploy & Promotion (Fase 7.7 + 3B)

> Cómo se despliega una imagen y cómo se promueve dev → staging → prod con
> `deploy.sh`, GitHub Environments y smoke post-deploy.

## Prerrequisitos

- `IMAGE_TAG` existe en ECR (`scripts/build.sh` previo o pipeline `build` verde)
- AWS CLI con `sts:AssumeRoleWithWebIdentity` o perfil con `ecs:*` + `ecr:DescribeImages`
- `ENVIRONMENT` correcto (`dev` / `staging` / `prod` — prod activa `enable_deletion_protection=true` en `terraform/environments/prod.tfvars`)

## Flujo de promoción

```text
push a main
   │
   ├─ build ── trivy-image ── deploy (dev, automático)
   │                              │
   │                              ▼
   │                        deploy-staging  (si ENABLE_PROMOTION == 'true')
   │                              │  environment: staging + reviewers
   │                              │  deploy.sh ENVIRONMENT=staging
   │                              │  scripts/smoke.sh $STAGING_URL
   │                              ▼
   └──────────────────────── deploy-prod     (needs: deploy-staging)
                                  environment: prod + reviewers
                                  deploy.sh ENVIRONMENT=prod
                                  scripts/smoke.sh $PROD_URL
```

| Etapa   | Job              | Gate                                                               | Verificación                     |
| ------- | ---------------- | ------------------------------------------------------------------ | -------------------------------- |
| dev     | `deploy`         | `vars.ENABLE_AWS_DEPLOY == 'true'` + push a `main`                 | `deploy.sh` (digest + rollback)  |
| staging | `deploy-staging` | `ENABLE_AWS_DEPLOY` + `ENABLE_PROMOTION` + aprobación              | `deploy.sh` + `scripts/smoke.sh` |
| prod    | `deploy-prod`    | staging OK + `ENABLE_AWS_DEPLOY` + `ENABLE_PROMOTION` + aprobación | `deploy.sh` + `scripts/smoke.sh` |

Decisiones de gating:

- El despliegue AWS está **apagado por defecto**. Sin
  `vars.ENABLE_AWS_DEPLOY=true` (se activa después del bootstrap), `build`,
  `trivy-image`, `deploy`, `deploy-staging` y `deploy-prod` quedan `skipped`
  con un summary y `ci-required` los acepta. Esto mantiene el pipeline verde en
  forks, clones locales y repositorios sin AWS; lint, tests, e2e, audit,
  gitleaks y Trivy FS siguen ejecutándose.
- La promoción está **apagada por defecto**. Sin `ENABLE_PROMOTION=true`,
  `deploy-staging`/`deploy-prod` quedan `skipped` y `ci-required` los acepta
  (un push normal sigue desplegando solo dev). Con la variable en `true`, un
  fallo de staging o de su smoke marca el pipeline en rojo y **prod no corre**
  porque `deploy-prod` tiene `needs: [build, deploy-staging]`.
- `deploy-staging` también espera a `deploy` (dev): no se promueve una imagen
  que dev no pudo levantar.
- `STAGING_URL`/`PROD_URL` son obligatorias cuando la promoción está activa. El
  job falla **antes** de asumir el rol AWS si están vacías; nunca se hace un
  deploy ciego sin smoke.
- `concurrency: deploy-staging` / `deploy-prod` evita promociones solapadas.

## GitHub Environments y aprobaciones

Crear en **Settings → Environments**:

| Environment | Uso               | Configuración recomendada                                                                         |
| ----------- | ----------------- | ------------------------------------------------------------------------------------------------- |
| `dev`       | deploy automático | sin reviewers; `AWS_ROLE_ARN` del repo (rol dev) o secreto propio                                 |
| `staging`   | promoción 1       | **Required reviewers** (1+), wait timer opcional, `AWS_ROLE_ARN` = rol de staging                 |
| `prod`      | promoción 2       | **Required reviewers** (2 o el equipo on-call), wait timer opcional, `AWS_ROLE_ARN` = rol de prod |

`secrets.AWS_ROLE_ARN` se resuelve primero en el environment y cae al secreto
del repositorio si no existe. Ese fallback solo es correcto para dev: el rol de
deploy se llama `<project>-<environment>-github-actions` y sus permisos de
ECS/`iam:PassRole` están acotados a ese entorno (`terraform/bootstrap/cicd.tf`).
Un secreto de repo con el rol de dev hace que staging/prod fallen con
`AccessDenied`.

Para habilitar promoción real, aplicá el bootstrap **una vez por entorno** y
guardá el ARN resultante como secreto de su GitHub Environment:

```bash
export GITHUB_REPO="<owner/repo>"
./scripts/bootstrap-backend.sh erp-pipeline staging us-east-2
cd terraform/bootstrap
terraform init -reconfigure -backend-config=../environments/backend-bootstrap-staging.hcl
terraform apply -var environment=staging -var "github_repo=${GITHUB_REPO}"
terraform output -raw github_actions_role_arn
gh secret set AWS_ROLE_ARN --env staging --body "<github_actions_role_arn>"
```

Repetí el mismo procedimiento para `prod`. El rol de plan/teardown es otro
(`<project>-<environment>-terraform`): guardá su ARN como
`AWS_TERRAFORM_ROLE_ARN` en `terraform-<env>` y `destroy`, no en el repo
(detalle en `docs/runbooks/bootstrap.md`). Mientras staging/prod no tengan su
rol y su URL, `ENABLE_PROMOTION` debe quedar en `false`.

### `STAGING_URL` necesita un endpoint estable

`STAGING_URL` debe apuntar a un ALB (DNS name o alias Route53), no a la IP
pública de una task: esa IP cambia en cada deploy. Para tener ALB hace falta
`enable_nat_gateway=true` (el root module lo exige para `enable_alb=true`),
`enable_alb=true` y un `acm_certificate_arn` real para el listener HTTPS.
`terraform/environments/staging.tfvars` trae hoy `enable_alb=false` y
`acm_certificate_arn=""`, así que staging **no** tiene una URL estable: en ese
estado la promoción no es ejecutable y `ENABLE_PROMOTION` debe quedar en
`false`.

Variables (**Settings → Secrets and variables → Actions → Variables**), por repo
o por environment:

| Variable           | Obligatoria | Efecto                                                        |
| ------------------ | ----------- | ------------------------------------------------------------- |
| `ENABLE_PROMOTION` | sí (`true`) | habilita `deploy-staging` y `deploy-prod`                     |
| `STAGING_URL`      | sí          | base URL del smoke de staging (`https://staging.example.com`) |
| `PROD_URL`         | sí          | base URL del smoke de prod (`https://app.example.com`)        |
| `DEV_URL`          | no          | link mostrado en el historial de deployments de dev           |
| `CANARY_URL`       | no          | base URL del workflow externo `canary.yml` (ver más abajo)    |
| `SMOKE_TOKEN`      | no (secret) | Bearer token para los reads protegidos del smoke              |

`deploy-prod` no puede saltar staging: si `deploy-staging` falla, se cancela o
queda rechazado por reviewers, prod no arranca.

## Smoke post-deploy

`scripts/smoke.sh <base_url>` es **read-only** (no crea productos ni órdenes) y
se ejecuta al final de staging y prod:

- `/health` (nginx) con reintentos (por defecto 6 intentos cada 5 s)
- `/api/v1/productos/health`, `/api/v1/ordenes/health`, `/api/v1/stock/health`
- Con `SMOKE_TOKEN` (secret opcional): `GET /api/v1/{productos,ordenes,stock}?limit=1`
  con body JSON válido y `GET /api/v1/bff/ordenes/<id>?include=producto` si ya
  existe una orden. Sin token esos reads se saltean con warning porque staging
  y prod tienen `AUTH_ENABLED=true` y devuelven 401.

Variables: `SMOKE_RETRIES`, `SMOKE_DELAY_SECONDS`, `SMOKE_TIMEOUT_SECONDS`.
Cualquier timeout, non-2xx o JSON inválido hace fallar el job y bloquea prod.

```bash
bash scripts/smoke.sh https://staging.example.com
SMOKE_RETRIES=10 bash scripts/smoke.sh "$PROD_URL"
```

El canary usa solo endpoints públicos de health (los reads requieren JWT). El
chequeo externo periódico vive en `.github/workflows/canary.yml`: cada 30
minutos hace `curl` a `vars.CANARY_URL` (`/health` + lecturas). Sin
`CANARY_URL`, el run programado skipea la sonda y deja el motivo en el summary
(verde, sin falsos rojos cada 30 minutos); un `workflow_dispatch` manual falla
a propósito para que una sonda manual nunca dé cobertura falsa. Es barato y no
reemplaza CloudWatch Synthetics.

## Deploy via CI/CD (recomendado)

1. Push a `main` → pipeline `build` (`docker/build-push-action@v6`
   `cache-from/to: type=gha`) solo si `dorny/paths-filter` detecta cambios
   (`pipeline.yml` job `changes`)
2. Cada imagen se publica **solo** con `:sha-<short>` y attestations
   **SBOM + provenance** (`sbom: true`, `provenance: true`). No hay `:latest`
   ni tags nuevas.
3. `trivy-image` escanea `CRITICAL,HIGH` y bloquea vulnerabilidades conocidas
4. `deploy` (dev) ejecuta `scripts/deploy.sh`; si `ENABLE_PROMOTION=true`,
   `deploy-staging` repite el mismo `IMAGE_TAG` y `DEPLOY_SERVICES` contra
   staging, corre el smoke, y `deploy-prod` hace lo propio tras la aprobación.

`deploy.sh` usa el mismo tag en los tres entornos; los digests se resuelven
contra ECR dentro del job, así que staging/prod despliegan exactamente las
mismas imágenes que dev.

## Deploy manual (hotfix)

```bash
export AWS_REGION=us-east-2 PROJECT_NAME=erp-pipeline ENVIRONMENT=dev
# 1. Build y push (si no viene de CI). build.sh compila linux/amd64 por
#    defecto (Fargate x86_64); DOCKER_PLATFORM solo para pruebas locales.
GIT_SHA=$(git rev-parse --short HEAD) bash scripts/build.sh

# 2. Deploy con lock + verify + digest
IMAGE_TAG=sha-$GIT_SHA bash scripts/deploy.sh
bash scripts/smoke.sh http://<PUBLIC_IP>   # opcional en local

# Salida esperada:
#   [0/3] Verifying images ... OK digest sha256:abc...
#   [1/3] Registered: arn:aws:ecs:...:task-definition/erp-pipeline-dev-app:42
#   [2/3] Updating ECS service...
#   services-stable: OK
#   [3/3] Verifying deployment ... no rollback detected
```

Para staging/prod manual: `ENVIRONMENT=staging|prod IMAGE_TAG=sha-...` (requiere
credenciales con permiso sobre el cluster correspondiente). Preferir el pipeline
para que quede historial y aprobación.

## Qué verifica `deploy.sh`

| Paso            | Check                                                                                                                                               | Fail → acción                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Lock            | `flock /tmp/erp-deploy-<env>.lock` o `mkdir`                                                                                                        | `ERROR another deploy holds lock` → espera o `rm` lock stale                                  |
| Tag format      | regex `sha-[0-9a-f]{4,40}`                                                                                                                          | WARN pero continúa                                                                            |
| ECR verify      | `aws ecr describe-images --image-ids imageTag=$TAG` por cada servicio cambiado (`productos/ordenes/stock/gateway/nginx/migrations`) + `imageDigest` | `MISSING` → aborta, `build.sh` primero                                                        |
| Register        | `describe-task-definition` → python swap `image` → `register-task-definition`                                                                       | si JSON inválido → `ROLLBACK`                                                                 |
| Digest verify   | `describe-task-definition $NEW_REVISION` → grep `$TAG`                                                                                              | mismatch → aborta                                                                             |
| Update          | `update-service --task-definition $NEW_REVISION`                                                                                                    | si `AccessDenied` → revisa `ECSServiceDeploy` en `terraform/bootstrap/cicd.tf`                |
| Wait            | `aws ecs wait services-stable` (10m timeout)                                                                                                        | timeout o error → `ERROR` + `exit 1` (job rojo); el circuit breaker pudo haber revertido o no |
| Rollback detect | `describe-services` `taskDefinition` vs `NEW_REVISION` + `events` grep `rollback\|circuit breaker`                                                  | mismatch → `ERROR rollback likely` + exit 1                                                   |

## Rollback

Ver `docs/runbooks/rollback.md`. Resumen:

1. El **circuit breaker** de ECS revierte solo si la task no pasa health.
2. Rollback manual de imagen: `IMAGE_TAG=sha-<previo> bash scripts/deploy.sh`
   (las últimas `ecr_image_retention_count=5` imágenes siguen en ECR).
3. **Las migraciones no se revierten con la imagen.** El esquema sigue
   adelante; si el bug está en una migración, restaurar/forward-fix según
   `docs/runbooks/rollback.md` + `docs/runbooks/restore.md`.

## Troubleshooting

| Síntoma                          | Causa                                    | Fix                                                                                              |
| -------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `MISSING` image                  | `build.sh` no pusheó ese tag             | `bash scripts/build.sh` + verifica `aws ecr describe-images`                                     |
| `STAGING_URL is not configured`  | variable ausente con promoción activa    | cargar `vars.STAGING_URL`/`PROD_URL` antes de `ENABLE_PROMOTION=true`                            |
| smoke falla en prod              | health/DB/latencia                       | revisar ECS events + `aws logs tail`; rollback de imagen si es regresión                         |
| `another deploy holds lock`      | deploy concurrent (CI + manual)          | `pgrep -af deploy.sh` + `rm /tmp/erp-deploy-<env>.lock` si stale                                 |
| `wait services-stable timed out` | health check falla o `startPeriod` corto | job rojo (`exit 1`); revisar `describe-services` events y el circuit breaker antes de reintentar |
| `rollback likely`                | circuito disparado                       | `aws ecs describe-services` + `aws logs tail` + revisar `migrations` exit code                   |

## Supply chain

- `docker/build-push-action` publica **SBOM (SPDX)** y **provenance (SLSA)** como
  attestations del índice OCI; no cambian tags ni el flujo de dev.
- ECR es `IMMUTABLE` (`terraform/modules/compute/main.tf`): el pipeline solo
  publica `:sha-<short>` y un tag existente no se puede reescribir. `deploy.sh`
  resuelve y fija el digest `image@sha256:...` en el task definition, que es lo
  que realmente se despliega. No hay `:latest` que se pueda mover.
- Próximo paso (no implementado): firmar con cosign keyless
  (`sigstore/cosign-installer` pinneado por SHA + `cosign sign --yes <digest>`)
  y verificar en `deploy.sh` con
  `cosign verify --certificate-identity-regexp ... --certificate-oidc-issuer https://token.actions.githubusercontent.com`.
  Requiere una action extra pinneada por SHA; queda documentado, no en el
  pipeline actual.

## Finanzas

- `enable_nat_gateway=false` (default en `terraform/environments/dev.tfvars`) mantiene $0 NAT
- staging/prod con `enable_nat_gateway=true`, `enable_alb=true`, `enable_waf=true` cuestan NAT ~$32/mes + EIP, ALB, WAF y RDS extra. Validar staging antes del apply productivo.

## Referencias

- `terraform/modules/compute/main.tf` task def + `templates/taskdef.json.tftpl`
- `scripts/deploy.sh` hardened flow
- `scripts/smoke.sh:1` smoke read-only
- `docs/runbooks/rollback.md:1` rollback de imagen vs migraciones
- `docs/runbooks/restore.md:1` restore de base
- `docs/data-model.md:1` triggers `updated_at` + stock invariant
