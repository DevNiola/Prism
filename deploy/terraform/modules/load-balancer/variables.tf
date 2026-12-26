variable "name" {
  description = "Name prefix for all resources created by this module."
  type        = string
}

variable "vpc_id" {
  description = "ID of the VPC in which to create the ALB and its security group."
  type        = string
}

variable "public_subnet_ids" {
  description = "List of public subnet IDs to attach to the Application Load Balancer."
  type        = list(string)
}

variable "domain_name" {
  description = "Fully qualified domain name used for the ACM certificate and Route53 record."
  type        = string
}

variable "route53_zone_id" {
  description = "ID of the Route53 hosted zone in which to create DNS validation and application records."
  type        = string
}
