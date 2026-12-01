# Runbook — Drift Detection & Remediation (Fase 7)

> Cómo detectar y corregir diferencias entre el estado deseado (Terraform) y el real (AWS).

## Qué es drift

Ejemplos:

- Alguien cambia `desired_count` manualmente en consola ECS
- `aws ecs update-service --task-definition` vía `deploy.sh` (esperado, `lifecycle ignore_changes`)
- Cambio manual de `sg_app` ingress o `rds backup_retention` en consola

## Detección

### 1. Local

```bash
cd terraform
terraform init -backend-config=environments/backend-dev.hcl
terraform plan -var-file=environments/dev.tfvars -no-color | tee plan.txt
# Busca "will be updated in-place" o "will be replaced"
grep -i "drift\|will be\|forces replacement" plan.txt
```

Para prod sin tocar dev:

```bash
export TF_VAR_alert_email="<on-call>"
export TF_VAR_acm_certificate_arn="arn:aws:acm:..."
terraform plan -var-file=environments/prod.tfvars -no-color | grep -E "Plan:|No changes"
# Esperado en dev después de Fase 7.1: "No changes" si no hay drift
terraform plan -var-file=environments/dev.tfvars -no-color
terraform plan -var-file=environments/prod.tfvars -no-color -detailed-exitcode; echo $?
# 0 = no changes, 2 = changes pending, 1 = error
```

### 2. CI — validación de PR y plan confiable

- `pipeline.yml` (job `terraform`) corre `fmt -check` → `validate` →
  `tflint --minimum-failure-severity=error` → `checkov` en cada PR, sin backend
  ni credenciales AWS.
- `.github/workflows/terraform-plan.yml` ejecuta el plan remoto manualmente desde
  `main`, con OIDC y un GitHub Environment protegido por entorno.
- Revisa el artefacto/summary del plan: si hay `~ aws_ecs_service.app` con
  `taskDefinition` es normal (`ignore_changes`); si hay `aws_db_instance` con
  `deletion_protection` es drift real.

### 3. `ignore_changes` esperados (no son drift)

- `lifecycle { ignore_changes = [task_definition, desired_count] }` en el `aws_ecs_service` de `terraform/modules/compute/main.tf`
  - `task_definition` cambia vía `deploy.sh` / GH Actions, no via `terraform apply` — **ignorado a propósito**
  - `desired_count` permite escalar manualmente sin Terraform — **ignorado**
- Por eso `terraform plan` en `dev` después de un deploy muestra `No changes` aunque la imagen haya cambiado.

## Remediación

### Drift legítimo (infra debe volver al código)

```bash
cd terraform
terraform init -backend-config=environments/backend-dev.hcl
terraform plan -var-file=environments/dev.tfvars -out=tfplan
terraform apply tfplan
# O con backend per env. prod necesita los inputs que no están en el tfvars:
terraform init -reconfigure -backend-config=environments/backend-prod.hcl
export TF_VAR_alert_email="<on-call>"
export TF_VAR_acm_certificate_arn="arn:aws:acm:..."
# -target acepta la dirección completa del módulo (no `aws_security_group.sg_app`).
terraform apply -var-file=environments/prod.tfvars \
  -target=module.networking.aws_security_group.sg_app
```

`-target` es solo para revertir el recurso puntual que drifteó; después corré
un `terraform plan` completo para confirmar que no queda nada más.

### Drift esperado (deploy de imagen)

- No hacer `terraform apply` para `task_definition` — el `lifecycle ignore_changes` ya lo maneja
- Si `terraform plan` muestra diff solo en `task_definition`, ignóralo; el despliegue se gestiona por `deploy.sh`

### Drift en RDS con `deletion_protection=true` (prod)

```bash
# En prod, destroy está bloqueado (Fase 7.2 + 7.8)
# Si necesitas cambiar backup_retention o instancia:
terraform plan -var-file=environments/prod.tfvars
# Revisa si requiere replacement (forces replacement) — en prod eso es riesgoso
# Para cambios que requieren reemplazo, hacer snapshot manual primero:
aws rds create-db-snapshot --db-instance-identifier erp-pipeline-prod-postgres --db-snapshot-identifier pre-change-$(date +%Y%m%d)
```

## Prevención

- No editar infra manualmente en consola — todo via `terraform` + PR
- PRs requieren el check agregado `ci-required` verde (`tflint` + `checkov`
  incluidos); el plan remoto se ejecuta con aprobación desde `main`.
- `teardown.yml` tiene prod guard (`if: environment != 'prod'`) — nunca destruye prod automáticamente. El schedule requiere `vars.AUTO_CLEANUP_ENABLED == 'true'`; la identidad OIDC vive en `terraform/bootstrap/` (`docs/runbooks/bootstrap.md`).
- `enable_deletion_protection=true` en `terraform/environments/prod.tfvars` + el bloque `deletion_protection` de `terraform/modules/database/main.tf` impide `terraform destroy` accidental

## Verificación multi-env (Fase 7.1 métrica)

```bash
# Dev no debe tener diff cuando prod tiene cambios y viceversa
terraform init -backend-config=environments/backend-dev.hcl -reconfigure
terraform plan -var-file=environments/dev.tfvars -no-color | grep "No changes" && echo "dev clean"

terraform init -backend-config=environments/backend-prod.hcl -reconfigure
terraform plan -var-file=environments/prod.tfvars -no-color | grep "No changes" && echo "prod clean"

# O en una línea (Fase 7 métrica):
terraform -chdir=terraform plan -var-file=environments/prod.tfvars -no-color | head -n 20
terraform -chdir=terraform validate && tflint --chdir=terraform --recursive --format compact --minimum-failure-severity=error && echo "tflint 0 errors"
```

## Troubleshooting

| Síntoma                                                     | Causa                                                           | Fix                                                                                         |
| ----------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `Error: bucket not found` al `init`                         | `-backend-config` incorrecto                                    | `terraform init -reconfigure -backend-config=environments/backend-dev.hcl` (Fase 7.1)       |
| `plan` muestra `aws_db_instance` `deletion_protection` diff | `enable_deletion_protection` var desalineada con `environment`  | Revisá `enable_deletion_protection` en `terraform/environments/dev.tfvars` vs `prod.tfvars` |
| `tflint` warning `terraform_unused_declarations`            | variable declarada pero no usada en módulo                      | Revisa `terraform/modules/compute/variables.tf:1` y `main.tf`                               |
| `checkov` HIGH fail                                         | SG abierto `0.0.0.0/0` en `sg_app` 80/443 es esperado (ADR-001) | Añade `checkov:skip=CKV_AWS_260` si es falso positivo, o documenta en ADR                   |

## Referencias

- `terraform/environments/*.tfvars` + `backend-*.hcl` (Fase 7.1)
- `terraform/variables.tf` toggles `enable_nat_gateway`/`enable_deletion_protection`
- `terraform/modules/networking/main.tf` NAT toggle vía `for_each`
- `terraform/modules/compute/main.tf` `lifecycle ignore_changes` del `aws_ecs_service`
- `docs/ARCHITECTURE.md:1` mapa de módulos
