output "security_group_id" {
  description = "ID of the ALB security group."
  value       = aws_security_group.this.id
}

output "server_target_group_arn" {
  description = "ARN of the target group for the Prism server (port 3001)."
  value       = aws_lb_target_group.server.arn
}

output "web_target_group_arn" {
  description = "ARN of the target group for the Prism web application (port 3000)."
  value       = aws_lb_target_group.web.arn
}

output "dns_name" {
  description = "DNS name of the Application Load Balancer."
  value       = aws_lb.this.dns_name
}
