# Runbook — Rollback (Fase 7.7 + ADR-001 + 3B)

> Cómo volver a una revisión estable cuando un deploy falla (manual o automático).

## Rollback automático (preferido)

ECS lo hace solo:

- `deployment_circuit_breaker { enable=true rollback=true }` en `terraform/modules/compute/main.tf`
- Si la nueva task falla `healthCheck` (`wget -qO- http://localhost:300x/health`) dentro de `health_check_grace_period_seconds=120`, ECS marca deployment `FAILED` y restaura `taskDefinition` previo.
- `scripts/deploy.sh` (paso "Verifying deployment (rollback detection)") lo detecta: compara `CURRENT_REVISION != NEW_REVISION` + eventos con `rollback`.

**No requiere acción.** Verifica:

```bash
aws ecs describe-services --cluster erp-pipeline-dev-cluster --services erp-pipeline-dev-service --query 'services[0].deployments'
aws ecs describe-services --cluster erp-pipeline-dev-cluster --services erp-pipeline-dev-service --query 'services[0].events[0:5].message'
```

Si ves `"service ... has reverted to task definition ... due to circuit breaker"`, el rollback ya ocurrió.

## Rollback manual — a revisión conocida

Si necesitas volver a un `sha` anterior (ej. `sha-a1b2c3d`):

```bash
export ENVIRONMENT=dev PROJECT_NAME=erp-pipeline AWS_REGION=us-east-2
# Opción A: re-deploy via deploy.sh con tag previo (imágenes aún en ECR si ecr_image_retention_count=5)
IMAGE_TAG=sha-a1b2c3d bash scripts/deploy.sh

# Opción B: rollback directo via AWS CLI (sin re-registrar)
PREV_TD=$(aws ecs describe-services --cluster erp-pipeline-dev-cluster --services erp-pipeline-dev-service --query 'services[0].deployments[1].taskDefinition' --output text)
# Si no hay deployments[1], lista revisiones:
aws ecs list-task-definitions --family-prefix erp-pipeline-dev-app --sort DESC --max-items 5
# Usa una revisión ARNs conocida:
ROLLBACK_TD="arn:aws:ecs:us-east-2:123456789012:task-definition/erp-pipeline-dev-app:41"
aws ecs update-service --cluster erp-pipeline-dev-cluster --service erp-pipeline-dev-service --task-definition $ROLLBACK_TD
aws ecs wait services-stable --cluster erp-pipeline-dev-cluster --services erp-pipeline-dev-service
```

### Verificación post-rollback

```bash
# Task def actual debe ser el rollback target
aws ecs describe-services --cluster erp-pipeline-dev-cluster --services erp-pipeline-dev-service --query 'services[0].taskDefinition'

# Health
IP=$(aws ec2 describe-network-interfaces --network-interface-ids $(aws ecs describe-tasks --cluster erp-pipeline-dev-cluster --tasks $(aws ecs list-tasks --cluster erp-pipeline-dev-cluster --query 'taskArns[0]' --output text) --query 'tasks[0].attachments[0].details[?name==`networkInterfaceId`].value' --output text) --query 'NetworkInterfaces[0].Association.PublicIp' --output text)
curl -sf http://$IP/health && curl -sf http://$IP/api/v1/productos/health
```

## Rollback de imagen ≠ rollback de esquema

El rollback (automático o manual) solo cambia la **imagen** del task definition.
Las migraciones son _forward-only_: `schema_migrations` ya registró el archivo y
su checksum, y `deploy.sh` no ejecuta SQL.

- Si la migración nueva ya corrió, el código viejo debe poder leer el esquema
  nuevo. Por eso las migraciones se escriben **expand/contract**: primero agregar
  columnas/tablas/índices compatibles y backfill; recién en un release posterior
  cambiar los reads y, más tarde, borrar lo viejo. Nunca un `DROP`/rename
  destructivo en el mismo deploy que cambia el código.
- **No edites un `.sql` ya aplicado**: `migrations/run.js` compara checksums y
  falla con `migration X changed after being applied`, bloqueando todos los
  deploys siguientes. Para corregir, agregá una migración nueva.
- Si la migración rompió datos o el esquema, el rollback de imagen no alcanza:
  restaurá con `docs/runbooks/restore.md` (PITR/snapshot) y aceptá la ventana de
  RPO documentada. El restore no se hace desde este runbook.
- Diagnóstico:

  ```sql
  SELECT version, checksum, applied_at
  FROM schema_migrations
  ORDER BY version;
  ```

## Rollback via Terraform (solo si el estado drift)

```bash
cd terraform
terraform init -backend-config=environments/backend-dev.hcl
terraform plan -var-file=environments/dev.tfvars
# Si el servicio fue movido por deploy.sh, Terraform muestra ignore_changes:
#   # aws_ecs_service.app will be updated in-place
#   ~ task_definition = "arn:...:42" -> "arn:...:41" (ignore_changes)
# No hagas terraform apply para revertir el servicio — usa aws ecs update-service arriba.
# Terraform solo gestiona infra, no la versión de la imagen (lifecycle ignore_changes).
```

## Retención ECR y ventana de rollback

- `ecr_image_retention_count=5` en `terraform/environments/dev.tfvars` (Fase 7.5) + lifecycle `countNumber = var.ecr_image_retention_count` en `terraform/modules/compute/main.tf`
- Mantiene las últimas 5 imágenes `sha-*` (no hay `:latest`). Con 5 podés volver hasta 4 deploys atrás sin rebuild.
- Cada tag `sha-*` es inmutable y `deploy.sh` fija el digest `image@sha256:...` en la task definition; el rollback por tag vuelve a resolver ese mismo digest. Si el tag ya fue purgado por la lifecycle, usá una revisión previa de task definition (Opción B): no hay digest que desplegar desde ECR.
- Si `countNumber=1`, la ventana de rollback es solo la revisión inmediatamente anterior; subilo si necesitás más historia.

## Cuándo hacer rollback manual vs esperar auto

| Escenario                                                       | Acción                                                                                                                           |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Nueva imagen falla `health` inmediatamente                      | Espera 2-3m, `circuit_breaker` hará rollback solo — verifica con `deploy.sh`                                                     |
| Imagen pasa `health` pero bug funcional (500 en `/api/ordenes`) | Rollback manual a `sha` previo con `IMAGE_TAG=sha-prev bash scripts/deploy.sh`                                                   |
| Migración falló (`migrations` exit 1)                           | Task no arranca, `circuit breaker` dispara — corrige con una migración nueva, rebuild `migrations`; no edites el `.sql` aplicado |
| Prod con `deletion_protection=true`                             | `terraform destroy` bloqueado — rollback solo via `update-service`, nunca destroy                                                |

## Post-mortem checklist

- [ ] `aws logs tail /ecs/erp-pipeline-dev --log-stream-name-prefix productos` → causa 5xx
- [ ] `SELECT * FROM schema_migrations` → migración aplicada?
- [ ] `trivy-image` SARIF en GH Actions → vuln crítica en la imagen?
- [ ] `checkov/tflint` verde en PR? Si drift infra, ver `docs/runbooks/drift.md`

## Referencias

- `terraform/modules/compute/main.tf` ECS service `deployment_circuit_breaker` + `lifecycle ignore_changes`
- `scripts/deploy.sh` verify + rollback detection
- `docs/runbooks/deploy.md:1` deploy normal + promoción dev→staging→prod
- `docs/runbooks/restore.md:1` restore/PITR cuando el problema es de datos o esquema
- `migrations/run.js:1` checksums + idempotencia (expand/contract)
