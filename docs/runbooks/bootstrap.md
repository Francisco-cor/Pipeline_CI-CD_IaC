# Runbook — Bootstrap de la identidad OIDC (GitHub Actions → AWS)

> El provider OIDC y los roles `*-github-actions` (deploy) y `*-terraform`
> (plan/teardown) viven en `terraform/bootstrap/`, separados del stack de
> aplicación. Así el `terraform destroy` nocturno de `terraform/` ya no puede
> borrar las credenciales que usan todos los workflows.

## Por qué

Hasta este cambio, `terraform/cicd.tf` estaba dentro del stack de aplicación.
El teardown (`teardown.yml`) destruía todo, incluido el rol IAM. Desde la
primera destrucción, todos los workflows fallaban con:

```
Could not assume role with OIDC: The web identity token provided could not be validated.
```

El schedule quedó apagado por defecto (`vars.AUTO_CLEANUP_ENABLED != 'true'`)
para cortar los runs fallidos diarios hasta reparar la identidad.

## Setup inicial (cuenta nueva)

```bash
# 1) Bucket de state + tabla de lock (una vez por entorno)
./scripts/bootstrap-backend.sh erp-pipeline dev us-east-2

# 2) Aplicar la identidad
#    backend-bootstrap-<env>.hcl ya fija key = "bootstrap.tfstate".
cd terraform/bootstrap
terraform init -backend-config=../environments/backend-bootstrap-dev.hcl
terraform plan
terraform apply
terraform output github_actions_role_arn
terraform output terraform_role_arn

# 3) Guardar los ARN como secretos por environment (nunca claves de acceso).
#    El rol de deploy se llama <project>-<environment>-github-actions y sus
#    permisos ECS/PassRole están acotados a ese entorno: cada environment
#    necesita SU propio ARN.
gh secret set AWS_ROLE_ARN --env dev --body "<arn de ...-dev-github-actions>"
gh secret set AWS_ROLE_ARN --env staging --body "<arn de ...-staging-github-actions>"
gh secret set AWS_ROLE_ARN --env prod --body "<arn de ...-prod-github-actions>"

#    Terraform: solo los environments que lo usan. Si se define a nivel repo,
#    cualquier job con el workflow pinneado puede resolverlo; a nivel
#    environment queda además limitado al entorno del job.
for env in terraform-dev terraform-staging terraform-prod destroy; do
  gh secret set AWS_TERRAFORM_ROLE_ARN --env "$env" --body "<arn de terraform_role_arn>"
done
```

El secreto de repositorio `AWS_ROLE_ARN` (si existe) solo es un fallback para
dev; no alcanza para staging/prod porque el rol de dev no tiene permisos sobre
esos clusters.

`AWS_ROLE_ARN` es el rol de deploy (ECR/ECS). `AWS_TERRAFORM_ROLE_ARN` es el
rol separado de plan/teardown, que solo puede leer el state y refrescar
recursos. `terraform-plan.yml` y `teardown.yml` usan **solo** el rol de
Terraform: si el secreto falta, un step previo falla con un mensaje explícito
antes de asumir el rol (ya no hay fallback al rol de deploy).

El trust del rol de deploy exige un `sub` de `ref:refs/heads/main` (build,
trivy) o de `environment:dev|staging|prod` (jobs de deploy) **y** un
`job_workflow_ref` igual a
`<owner>/<repo>/.github/workflows/pipeline.yml@refs/heads/main`. El trust del
rol de Terraform exige `environment:terraform-{dev,staging,prod}` o
`environment:destroy` **y** un `job_workflow_ref` igual a
`<owner>/<repo>/.github/workflows/terraform-plan.yml@refs/heads/main` o
`<owner>/<repo>/.github/workflows/teardown.yml@refs/heads/main`.

`sub` por environment no está atado a la rama (GitHub lo emite cuando el job
declara `environment:`); `job_workflow_ref` es el que ata el token al archivo y
a `main`. No hay wildcards de repo/ref: un dispatch desde otra rama no puede
asumir ninguno de los dos roles, y `terraform-plan.yml`/`teardown.yml` además
lo comprueban con `github.ref`.

### Permisos de mutación para apply/destroy

El rol de Terraform **no** puede mutar infraestructura por defecto: solo lee el
state y refresca. Para habilitar destroy (o un apply manual) hay que crear una
policy customer-managed acotada al proyecto y pasar su ARN:

```hcl
# terraform/bootstrap/terraform.tfvars — solo si necesitás apply/destroy
terraform_mutation_policy_arn = "arn:aws:iam::<account>:policy/erp-pipeline-terraform-mutation"
```

No adjuntes `AdministratorAccess`: el objetivo es que el rol de deploy no pueda
borrar el stack y que el de Terraform tenga únicamente los permisos de los
recursos de `terraform/`. Sin policy adjunta, `terraform plan` funciona y
`terraform destroy` falla cerrado.

## Bootstrap por entorno (promoción real)

`terraform/bootstrap/variables.tf` tiene `environment` (default `dev`) y nombra
los roles `<project>-<environment>-github-actions` / `-terraform`. Para que
staging/prod tengan credenciales propias hay que aplicar el stack una vez por
entorno, con su propio bucket de state:

```bash
export GITHUB_REPO="<owner/repo>"
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
for env in staging prod; do
  ./scripts/bootstrap-backend.sh erp-pipeline "$env" us-east-2
  (
    cd terraform/bootstrap
    terraform init -reconfigure -backend-config="../environments/backend-bootstrap-${env}.hcl"
    # El provider OIDC es único por cuenta. Si ya existe (normal cuando dev ya
    # se aplicó), importalo en este state para no intentar crearlo de nuevo.
    terraform import aws_iam_openid_connect_provider.github_actions \
      "arn:aws:iam::${ACCOUNT_ID}:oidc-provider/token.actions.githubusercontent.com"
    terraform apply -var "environment=${env}" -var "github_repo=${GITHUB_REPO}"
    echo "${env} deploy role: $(terraform output -raw github_actions_role_arn)"
    echo "${env} terraform role: $(terraform output -raw terraform_role_arn)"
  )
done
```

Guardá cada salida como `AWS_ROLE_ARN` del GitHub Environment con el mismo
nombre (`staging`, `prod`, ...) y el rol de Terraform como
`AWS_TERRAFORM_ROLE_ARN` en `terraform-<env>` y `destroy`. Repetí también para
dev si querés que dev use su propio environment; el secreto de repo sigue
sirviendo como fallback para dev.

Con los roles creados, el pipeline puede asumir staging/prod. El otro requisito
es una URL estable: staging necesita ALB + ACM (+ NAT, que el root module exige
para habilitar el ALB). Con `staging.tfvars` actual (`enable_alb=false`) no hay
endpoint estable; en ese estado `ENABLE_PROMOTION` debe quedar en `false` (ver
`docs/runbooks/deploy.md`).

## Migración desde el layout viejo (el rol ya existe en AWS)

El stack de aplicación tiene bloques `removed { lifecycle { destroy = false } }`
en `terraform/removed.tf`: al aplicar, Terraform **olvida** los recursos sin
borrarlos de AWS. Después se importan al stack de bootstrap.

Los backends de bootstrap viven en
`terraform/environments/backend-bootstrap-<env>.hcl` y ya incluyen
`key = "bootstrap.tfstate"`. Si un checkout viejo inicializó el backend con
`backend-<env>.hcl` + `-backend-config="key=bootstrap.tfstate"` manual, la
configuración resultante es la misma; para dejar de pasar la key a mano
ejecutá `terraform init -reconfigure -backend-config=../environments/backend-bootstrap-<env>.hcl`.
Si además cambiás de bucket, usá `-migrate-state` en lugar de `-reconfigure`.

```bash
# 1) Olvidar la identidad en el stack de aplicación (no la destruye)
cd terraform
terraform init -backend-config=environments/backend-dev.hcl
terraform apply        # removed.tf => destroy=false, no toca AWS

# 2) Importar en bootstrap
cd bootstrap
terraform init -backend-config=../environments/backend-bootstrap-dev.hcl

ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)

# Si el provider ya existe en la cuenta:
terraform import aws_iam_openid_connect_provider.github_actions \
  "arn:aws:iam::${ACCOUNT_ID}:oidc-provider/token.actions.githubusercontent.com"

# Si el rol ya existe:
terraform import aws_iam_role.github_actions "erp-pipeline-dev-github-actions"

# Policy inline del rol:
terraform import aws_iam_role_policy.github_actions \
  "erp-pipeline-dev-github-actions:github-actions-cicd"

terraform plan   # esperado: No changes
```

Si los recursos no existen (cuenta limpia o destroy previo), saltear los
`import` y ejecutar `terraform apply`.

## Verificación

```bash
cd terraform/bootstrap
terraform state list
# aws_iam_openid_connect_provider.github_actions
# aws_iam_role.github_actions
# aws_iam_role_policy.github_actions
# aws_iam_role.terraform
# aws_iam_role_policy.terraform_backend
# aws_iam_role_policy.terraform_read

terraform output github_actions_role_arn
terraform output terraform_role_arn
```

Y desde GitHub:

```bash
gh secret list --env dev            # AWS_ROLE_ARN (rol dev)
gh secret list --env staging        # AWS_ROLE_ARN (rol staging)
gh secret list --env prod           # AWS_ROLE_ARN (rol prod)
gh secret list --env destroy        # AWS_TERRAFORM_ROLE_ARN
gh secret list --env terraform-dev  # idem

# Prueba de asunción de rol sin destruir nada (workflow manual, main only):
gh workflow run terraform-plan.yml -f environment=dev
gh run watch
```

### Teardown manual

El dispatch solo corre desde `main` y usa dos inputs `choice`:

```bash
gh workflow run teardown.yml --ref main -f environment=dev -f confirm=destroy
```

- `environment`: `dev` o `staging`; prod no se ofrece y el job lo rechaza.
- `confirm`: `no` (default) o `destroy`. Con `no` el job se saltea; no sirve
  como prueba de credenciales.
- Cualquier dispatch desde otra rama falla el guard `github.ref` del job (y
  además el trust OIDC no lo aceptaría).

El job valida el entorno con `^(dev|staging)$` antes de construir
`environments/backend-*.hcl` y `*.tfvars`; los inputs llegan al shell por
`env:` y nunca se interpolan dentro de `run:`.

## Reactivar el destroy nocturno

Solo cuando el rol esté reparado y el secreto actualizado:

```bash
gh variable set AUTO_CLEANUP_ENABLED --body "true"
```

Para apagarlo de nuevo:

```bash
gh variable delete AUTO_CLEANUP_ENABLED
```

## Notas

- El stack de bootstrap se aplica **una vez por entorno** (dev/staging/prod)
  sobre una misma cuenta AWS. El repo usa dos ARN (no credenciales):
  `AWS_ROLE_ARN` para deploy (secreto de cada environment) y
  `AWS_TERRAFORM_ROLE_ARN` para plan/teardown (secreto de `terraform-<env>` y
  `destroy`).
- No agregar el provider/rol de vuelta a `terraform/cicd.tf`: volvería a
  quedar dentro del destroy.
- El provider, el rol y su policy tienen `lifecycle { prevent_destroy = true }`
  en `terraform/bootstrap/cicd.tf`; borrarlos requiere quitarlo a mano primero.
- El rol de deploy no tiene permisos de backend: no lista el bucket, ni lee,
  escribe o borra objetos del state, ni toca el lock de DynamoDB. Esos permisos
  viven solo en el rol de Terraform; un build/deploy comprometido no puede
  reescribir el state.
- El trust de deploy exige `ref:refs/heads/main` o
  `environment:dev|staging|prod` **y** `job_workflow_ref` de `pipeline.yml` en
  `main`. El de Terraform exige `environment:terraform-{dev,staging,prod}` /
  `environment:destroy` **y** `job_workflow_ref` de `terraform-plan.yml` o
  `teardown.yml` en `main`. Un job con `environment:` no recibe el subject
  `ref:refs/heads/main`; el pin de workflow/ref es lo que impide que una rama
  con el mismo environment asuma el rol. Omitir los subjects de environment
  producía el error "web identity token could not be validated".
- El job `Terraform checks` valida `terraform/bootstrap` en cada PR sin
  backend ni credenciales.
