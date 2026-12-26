variable "name" {
  description = "Name prefix for all resources created by this module."
  type        = string
}

variable "subnet_ids" {
  description = "List of subnet IDs for the ElastiCache subnet group."
  type        = list(string)
}

variable "vpc_id" {
  description = "ID of the VPC in which to place the Redis security group."
  type        = string
}

variable "client_security_id" {
  description = "Security group ID of the client (server tasks) permitted to reach Redis."
  type        = string
}

variable "auth_token" {
  description = "Redis AUTH token used for in-transit authentication."
  type        = string
  sensitive   = true
}
