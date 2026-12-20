#!/usr/bin/env bash
# apply-required-checks.sh
# Syncs .github/required-status-checks.json to the branch protection rule
# for the repository's default branch via the GitHub API.
#
# Usage:
#   GITHUB_TOKEN=<token> ./scripts/apply-required-checks.sh [owner/repo] [branch]
#
# Defaults: repo from git remote, branch = main

set -euo pipefail

REPO="${1:-$(git remote get-url origin | sed 's|.*github.com[:/]\(.*\)\.git|\1|;s|.*github.com[:/]\(.*\)|\1|')}"
BRANCH="${2:-main}"
JSON_FILE="$(dirname "$0")/../.github/required-status-checks.json"

if [[ -z "${GITHUB_TOKEN:-}" ]]; then
  echo "Error: GITHUB_TOKEN is not set." >&2
  exit 1
fi

if [[ ! -f "$JSON_FILE" ]]; then
  echo "Error: $JSON_FILE not found." >&2
  exit 1
fi

CHECKS=$(jq -r '[.required_status_checks[] | {context: .}]' "$JSON_FILE")

echo "Applying required status checks to $REPO/$BRANCH..."

CURRENT=$(curl -sf -H "Authorization: token $GITHUB_TOKEN" \
  "https://api.github.com/repos/$REPO/branches/$BRANCH/protection" 2>/dev/null || echo "{}")

ENFORCE_ADMINS=$(echo "$CURRENT" | jq -r '.enforce_admins.enabled // false')
DISMISS_STALE=$(echo "$CURRENT" | jq -r '.required_pull_request_reviews.dismiss_stale_reviews // false')
REQUIRE_REVIEW=$(echo "$CURRENT" | jq -r '.required_pull_request_reviews.required_approving_review_count // 1')

curl -sf -X PUT \
  -H "Authorization: token $GITHUB_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/$REPO/branches/$BRANCH/protection" \
  -d "$(jq -n \
    --argjson checks "$CHECKS" \
    --argjson enforce "$ENFORCE_ADMINS" \
    --argjson dismiss "$DISMISS_STALE" \
    --argjson count "$REQUIRE_REVIEW" \
    '{
      required_status_checks: { strict: true, checks: $checks },
      enforce_admins: $enforce,
      required_pull_request_reviews: {
        dismiss_stale_reviews: $dismiss,
        required_approving_review_count: $count
      },
      restrictions: null
    }')" \
  && echo "Done." \
  || { echo "Error: Failed to update branch protection." >&2; exit 1; }
