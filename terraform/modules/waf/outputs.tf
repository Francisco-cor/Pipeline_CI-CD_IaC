output "web_acl_arn" {
  description = "ARN of the WAF web ACL associated with the ALB."
  value       = aws_wafv2_web_acl.main.arn
}

output "web_acl_name" {
  description = "Name of the WAF web ACL. Used as the WebACL dimension for AWS/WAFV2 CloudWatch metrics."
  value       = aws_wafv2_web_acl.main.name
}

output "log_group_name" {
  description = "CloudWatch Logs group that receives WAF request logs. The aws-waf-logs- prefix is required by WAFv2."
  value       = aws_cloudwatch_log_group.waf.name
}

output "log_group_arn" {
  description = "ARN of the CloudWatch Logs group used as the WAF logging destination."
  value       = aws_cloudwatch_log_group.waf.arn
}
