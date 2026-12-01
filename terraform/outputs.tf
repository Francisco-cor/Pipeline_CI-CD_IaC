# -----------------------------------------------------------------------------
# outputs.tf — Root-level outputs
#
# These values are exposed so that other tooling (CI/CD scripts, developers)
# can retrieve infrastructure details without reading state files directly.
# Run: terraform output -json  to get all values in machine-readable format.
# -----------------------------------------------------------------------------

output "vpc_id" {
  description = "ID of the VPC that hosts all project resources."
  value       = module.networking.vpc_id
}

output "public_subnet_ids" {
  description = "List of public subnet IDs (one per AZ), used by the public ALB and by ECS/RDS only in the explicit FinOps mode."
  value       = module.networking.public_subnet_ids
}

output "private_subnet_ids" {
  description = "List of private subnet IDs used by production ECS tasks and RDS when NAT is enabled."
  value       = module.networking.private_subnet_ids
}

output "rds_endpoint" {
  description = "Hostname of the RDS PostgreSQL instance. Use the full connection string from SSM (/erp-pipeline/dev/db-url) in application code — never this raw endpoint."
  value       = module.database.rds_endpoint
}

output "rds_instance_identifier" {
  description = "RDS DBInstanceIdentifier. Used by restore drills and runbooks (docs/runbooks/restore.md) to target the instance without guessing the name."
  value       = module.database.rds_identifier
}

output "rds_instance_arn" {
  description = "ARN of the RDS instance, used by the restore drill to tag and verify the scratch copy."
  value       = module.database.rds_arn
}

output "rds_log_group_names" {
  description = "CloudWatch Logs groups RDS creates for the exported postgresql and upgrade logs."
  value       = module.database.rds_log_group_names
}

output "ecs_cluster_name" {
  description = "Name of the ECS cluster. Used by CI/CD to trigger rolling deployments (aws ecs update-service)."
  value       = module.compute.ecs_cluster_name
}

output "ecs_service_name" {
  description = "ECS service name for deploy commands."
  value       = module.compute.ecs_service_name
}

output "ecr_repositories" {
  description = "Map of service → ECR repository URL. Used by deploy.sh: docker push <ecr_repositories[service]>:<tag>"
  value       = module.compute.ecr_repositories
}

output "log_group_name" {
  description = "CloudWatch log group for ECS container logs. View with: aws logs tail <name> --follow"
  value       = module.compute.log_group_name
}

output "alb_dns_name" {
  description = "Fase 10.4 — ALB DNS when enable_alb=true"
  value       = module.compute.alb_dns_name
}

output "alb_arn_suffix" {
  description = "ALB ARN suffix used as the LoadBalancer CloudWatch dimension. Empty when enable_alb=false."
  value       = module.compute.alb_arn_suffix
}

output "alb_access_logs_bucket" {
  description = "S3 bucket receiving ALB access logs. Empty when enable_alb=false or enable_access_logs=false."
  value       = module.compute.alb_access_logs_bucket
}

output "waf_web_acl_arn" {
  description = "WAFv2 web ACL ARN when enable_waf=true."
  value       = var.enable_waf ? module.waf[0].web_acl_arn : ""
}

output "waf_log_group_name" {
  description = "CloudWatch Logs group receiving WAF request logs when enable_waf=true. Empty otherwise."
  value       = var.enable_waf ? module.waf[0].log_group_name : ""
}

output "customer_managed_kms_key_arn" {
  description = "Customer-managed KMS key ARN used by SSM and Performance Insights when configured."
  value       = local.customer_managed_kms_key_id
}

output "sqs_queue_url" {
  description = "Fase 10.6 — SQS queue URL when enable_sqs=true"
  value       = try(aws_sqs_queue.ordenes[0].url, "")
}

output "redis_endpoint" {
  description = "Fase 10.5 — Redis endpoint when enable_redis=true"
  value       = try(aws_elasticache_replication_group.redis[0].primary_endpoint_address, "")
}
