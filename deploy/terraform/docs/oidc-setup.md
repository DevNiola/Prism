# OIDC Authentication Setup for Terraform Workflows

Terraform plan/apply and drift-detection workflows authenticate to AWS via
GitHub's OIDC provider.  No long-lived static credentials (`AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`) are stored in repository or organisation secrets.

## How it works

1. GitHub Actions requests a short-lived OIDC token from
   `token.actions.githubusercontent.com`.
2. The workflow exchanges that token for temporary AWS credentials by assuming
   an IAM role.  The role's trust policy restricts assumption to this specific
   repository and workflow.
3. The temporary credentials expire when the job ends (max 1 h).

## One-time AWS setup

### 1. Add GitHub as an OIDC identity provider

```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com \
  --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1
```

The thumbprint is stable for GitHub Actions and does not need manual rotation.

### 2. Create a least-privilege IAM role

Create a role with the following trust policy (replace `ORG/REPO`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:DevNiola/Prism:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

Attach a permissions policy that grants only what plan/apply needs:

| Service | Actions |
|---------|---------|
| EC2/VPC | Describe*, Create*, Delete*, Modify* |
| ECS | * (task definitions, services, clusters) |
| ElastiCache | * |
| IAM | PassRole, CreateRole, AttachRolePolicy (scoped) |
| ACM | Describe*, List*, Request*, Delete* |
| Route53 | ChangeResourceRecordSets, List*, Get* |
| CloudWatch Logs | CreateLogGroup, PutRetentionPolicy |
| S3 | GetObject, PutObject (state bucket only) |
| DynamoDB | GetItem, PutItem, DeleteItem (lock table only) |

### 3. Store the role ARN as a secret

```bash
gh secret set AWS_OIDC_ROLE_ARN \
  --body "arn:aws:iam::<ACCOUNT_ID>:role/prism-github-actions-terraform"
```

The old `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` secrets should now be
deleted from the repository and organisation settings.

## Rotation-free operation

OIDC tokens are issued per-job and expire automatically.  There is nothing to
rotate.  The IAM role itself can be audited in AWS IAM and its trust policy
updated at any time without touching the workflow YAML.

## Verifying the setup

Trigger `terraform-drift.yml` via `workflow_dispatch`.  The "Configure AWS
credentials via OIDC" step should report:

```
Assuming role with OIDC: arn:aws:iam::<ACCOUNT>:role/prism-github-actions-terraform
```

If it fails with `AccessDenied`, check that the role's trust policy `sub`
condition matches the branch/tag that triggered the workflow.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `Not authorized to perform sts:AssumeRoleWithWebIdentity` | Trust policy `sub` does not match; verify repo slug and ref |
| `Error: Credentials could not be loaded` | Confirm `id-token: write` is in the workflow `permissions:` block |
| Unexpected token expiry | Increase `role-duration-seconds` (max 12 h if role max session allows) |
