variable "name" {
  description = "Name prefix for all resources created by this module."
  type        = string
}

variable "availability_zones" {
  description = "List of AWS availability zone names in which to create subnets. At least two are required."
  type        = list(string)

  validation {
    condition     = length(var.availability_zones) >= 2
    error_message = "At least two availability zones are required."
  }
}
