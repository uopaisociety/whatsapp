#!/usr/bin/env bash
set -euo pipefail

# Print paths only. Keep potential secrets out of public CI logs.
private=$(git ls-files --cached --ignored --exclude-from=.gitignore)
if [[ -n "$private" ]]; then
  printf 'Private or generated files are tracked:\n%s\n' "$private" >&2
  exit 1
fi
pattern='chat\.whatsapp\.com/(invite/)?[a-z0-9_-]{16,}|#invite=[a-f0-9]{64}|script\.google\.com/(macros/s|a/macros/[a-z0-9.-]+/s)/[a-z0-9_-]{30,}|docs\.google\.com/(document|spreadsheets)/d/[a-z0-9_-]{20,}|discord(app)?\.com/api/webhooks/[0-9]+/[a-z0-9_-]{16,}'
if git grep --cached -IilE "$pattern" -- .; then
  echo 'Remove the embedded invite or private service link before publishing.' >&2
  exit 1
else
  status=$?
  [[ $status == 1 ]] || exit "$status"
fi
