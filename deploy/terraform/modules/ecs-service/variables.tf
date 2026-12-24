variable "name" {
  description = "Name prefix for all resources created by this module."
  type        = string
}

variable "cluster_arn" {
  description = "ARN of the ECS cluster to deploy the service into."
  type        = string
}

variable "image" {
  description = "Container image URI to run in the ECS task."
  type        = string
}

variable "container_port" {
  description = "Port the container listens on."
  type        = number
}

variable "cpu" {
  description = "CPU units allocated to the Fargate task."
  type        = number
}

variable "memory" {
  description = "Memory in MiB allocated to the Fargate task."
  type        = number
}

variable "subnet_ids" {
  description = "List of subnet IDs in which to place the ECS service tasks."
  type        = list(string)
}

variable "security_group_ids" {
  description = "List of security group IDs to attach to the ECS service tasks."
  type        = list(string)
}

variable "target_group_arn" {
  description = "ARN of the ALB target group to register service tasks with."
  type        = string
}

variable "environment_variables" {
  description = "Map of environment variable names to values injected into the container."
  type        = map(string)
  sensitive   = true
}
