#!/usr/bin/env bash
#
# THE SECRETS CHECK. Run from anywhere, before every commit: bash scripts/check-secrets.sh
#
# Looks at every file of this step that git has or would add (not at the ignored
# ones), and fails when it finds a secrets file, or text that looks like a real
# key or a database address with a password. It prints the file and the line
# number, never the secret itself. It can't know a secret that looks like
# ordinary text, so still read the diff in GitHub Desktop.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

files=$(git ls-files --cached --others --exclude-standard) || { echo "FAIL  git can't list the files"; exit 2; }
[ -n "$files" ] || { echo "FAIL  no files found: nothing was checked"; exit 2; }
failed=0

bad=$(printf '%s\n' "$files" | grep -E '(^|/)(\.env|\.dev\.vars|hyperdrive\.json)' | grep -vE '\.example$')
if [ -n "$bad" ]; then echo "FAIL  these files hold secrets and must stay out of git:"; printf '      %s\n' $bad; failed=1; fi

# Neon password, Neon API key, Anthropic key, Stripe keys, private key, and a
# Neon address that carries a password.
pattern='npg_[A-Za-z0-9]{10,}|napi_[a-z0-9]{40,}|sk-ant-[A-Za-z0-9_-]{20,}|[sr]k_(live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{32}|-----BEGIN [A-Z ]*PRIVATE KEY-----|postgres(ql)?://[^:@/ ]+:[^@/ $]+@ep-'
# The check must find its own example, or it can't be trusted.
printf 'postgresql://user:pass@%s\n' "ep-example" | grep -qE -e "$pattern" || { echo "FAIL  the search is broken"; exit 2; }
hits=$(printf '%s\n' "$files" | tr '\n' '\0' | xargs -0 grep -nIE -e "$pattern" -- /dev/null 2>/dev/null | cut -d: -f1,2)
if [ -n "$hits" ]; then echo "FAIL  this looks like a real secret (file:line):"; printf '      %s\n' $hits; failed=1; fi

[ "$failed" = 0 ] && echo "No secrets found in $(printf '%s\n' "$files" | wc -l | tr -d ' ') files."
exit "$failed"
