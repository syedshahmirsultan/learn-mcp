#!/usr/bin/env bash
#
# THE ARCHITECTURE CHECK. Run from anywhere: bash scripts/check-architecture.sh
#
# It searches the source for each rule in ARCHITECTURE.md that a search can
# check, and fails with the rule, the file and the line when it finds the thing
# outside the files the rule allows. It also fails when it can't do its job: a
# folder or an allowed file is missing, a search breaks, or a pattern no longer
# finds its own example. A check that can't look must never say "all good".
#
# WHAT IT CANNOT CATCH. It reads text, one line at a time. It doesn't run or
# understand the code. So it misses:
#   - A name put together or hidden: env["CONFIRMATION_" + "SECRET"], a renamed
#     copy of env, SQL built from pieces, an import path held in a variable.
#   - A detour: a tool may not import the database client, but the check
#     doesn't follow a tool that imports a helper which does.
#   - Whether an allowed file does the right thing. src/db/tenant.ts may set the
#     tenant; that it sets the RIGHT one is for the tenancy tests.
#   - A query without its own org_id filter (test/query-check.test.ts does that).
#   - A Postgres driver, KV method or secret with a name not listed below.
#   - Input fields hidden behind another name, such as "owner". The names in the
#     real tool list are checked by test/architecture.test.ts.
#   - scripts/ and db/: they run on your computer, not in the Worker.
# Lines that start with // or *, or are nothing but /* a comment */, are skipped.
#
# The rules are the owner's. Never change a rule here and the code it governs in
# the same commit.

set -uo pipefail
export LC_ALL=C
cd "$(dirname "${BASH_SOURCE[0]}")/.." || { echo "FAIL  can't open the step's folder"; exit 1; }

failures=0
rules=0
# What the model or the host reaches directly.
FRONT="src/tools src/resources src/prompts src/skills src/widgets"
Q="[\"'\`]"

broken() { echo "FAIL  $1"; echo "      the check itself can't run: $2"; failures=$((failures + 1)); }

# rule NAME FOLDERS PATTERN EXAMPLE [ALLOWED_FILES] [FINE]
#   PATTERN   what must not be there (grep -E)
#   EXAMPLE   a line that breaks the rule, to prove that PATTERN still works
#   ALLOWED   files where it may be
#   FINE      a piece of text (sed -E) that is allowed anywhere. Only that piece
#             is ignored, so the rest of its line is still searched.
rule() {
  local name=$1 folders=$2 pattern=$3 example=$4 allowed=${5:-} fine=${6:-} path found status line file rest hits=""
  rules=$((rules + 1))

  for path in $folders; do
    [ -d "$path" ] || { broken "$name" "the folder $path is missing"; return; }
    [ -n "$(find "$path" -name '*.ts' -o -name '*.tsx')" ] || { broken "$name" "the folder $path has no TypeScript files"; return; }
  done
  for path in $allowed; do
    [ -f "$path" ] || { broken "$name" "the allowed file $path is missing"; return; }
  done
  grep -qE -- "$pattern" <<<"$example" || { broken "$name" "its pattern doesn't find its own example"; return; }

  # grep says 0 for found, 1 for nothing found, and 2 or more when it broke.
  # shellcheck disable=SC2086
  found=$(grep -rnE --include='*.ts' --include='*.tsx' -- "$pattern" $folders)
  status=$?
  [ "$status" -le 1 ] || { broken "$name" "the search failed (grep exit $status)"; return; }

  while IFS= read -r line; do
    [ -n "$line" ] || continue
    file=${line%%:*}
    rest=${line#*:*:}
    case " $allowed " in *" $file "*) continue ;; esac
    grep -qE '^ *(//|\*|/\*\*?[^*]*\*/ *$)' <<<"${rest//$'\t'/ }" && continue
    if [ -n "$fine" ]; then
      rest=$(sed -E "s~$fine~~g" <<<"$rest") || { broken "$name" "removing the allowed text failed"; return; }
      grep -qE -- "$pattern" <<<"$rest" || continue
    fi
    hits+="      ${line:0:200}"$'\n'
  done <<<"$found"

  if [ -n "$hits" ]; then
    echo "FAIL  $name"
    printf '%s' "$hits"
    [ -z "$allowed" ] || echo "      allowed only in: $allowed"
    failures=$((failures + 1))
  else
    echo "ok    $name"
  fi
}

DRIVER="\b(from|import|require) *\(? *$Q(pg|pg-[a-z-]+|postgres|@neondatabase/[a-z-]+)(/[^\"'\`]*)?$Q"
TYPES_ONLY="^ *import type \{[^}]*\} from \"pg\";?|: import\(\"pg\"\)\.Client"
SQL="BEGIN|COMMIT|ROLLBACK|START TRANSACTION|SAVEPOINT"

echo "Architecture check (ARCHITECTURE.md)"

# --- Rule 1: transactions and the tenant ---
rule "1a only src/db/client.ts imports the Postgres driver as code" \
  "src" "$DRIVER" 'import { Client } from "pg";' \
  "src/db/client.ts" "$TYPES_ONLY"
rule "1b only src/db/tenant.ts opens a transaction, sets the tenant or changes the role" \
  "src" "set_config|$Q *($SQL)\b|query\($Q *(begin|commit|rollback|start transaction|savepoint)\b|^ *($SQL) *[;$Q]|SET +(LOCAL|SESSION|ROLE)\b|RESET +ROLE" 'await db.query("BEGIN");' \
  "src/db/tenant.ts src/evals/run-retrieval.ts"
rule "1c no server code imports src/evals" \
  "src" "$Q\.\.?/([^\"'\`]*/)?evals/" 'import { x } from "../evals/run-retrieval";'

# --- Rule 2: names of KV keys and Durable Objects ---
rule "2a only src/tenant/context.ts writes a name that starts with org:" \
  "src" "${Q}org:" 'const key = `org:${orgId}:settings`;' \
  "src/tenant/context.ts"
rule "2b only src/state/index.ts opens a Durable Object" \
  "src" "\b(getByName|idFromName|idFromString|newUniqueId)\b" 'env.USER_STATE.getByName(name)' \
  "src/state/index.ts"
rule "2c Durable Object names come from the tenant helpers" \
  "src/state" "\b(getByName|idFromName|idFromString|newUniqueId)\(" 'objects.getByName(name)' \
  "" "getByName\((tenantObjectName\(ctx\)|tenantKey\(ctx, \"[a-z]+\"\))\)"
rule "2d only src/company/settings.ts uses the KV cache" \
  "src" "\bSETTINGS_CACHE\b|\bKVNamespace\b" 'await env.SETTINGS_CACHE.get("x")' \
  "src/company/settings.ts"
rule "2e KV keys come from the tenant helpers" \
  "src/company" "SETTINGS_CACHE|\bkey = " 'await env.SETTINGS_CACHE.get("x")' \
  "" "SETTINGS_CACHE\.(get|put|delete)\((key\b|tenantKey\(ctx, )|\bkey = tenantKey\(ctx, "

# --- Rule 3: secrets ---
rule "3a each secret is read only where it is used" \
  "src" "\b[A-Z][A-Z0-9_]*_(SECRET|SECRET_KEY|PASSWORD|TOKEN|API_KEY)\b" 'const key = env.STRIPE_SECRET_KEY;' \
  "src/auth/index.ts src/confirm/seal.ts src/billing/stripe.ts"
rule "3b only src/db/router.ts and src/db/tenant.ts read a connection string" \
  "src" "\.connectionString\b|\bHYPERDRIVE" 'env.HYPERDRIVE.connectionString' \
  "src/db/router.ts src/db/tenant.ts"
rule "3c tools, resources, prompts, skills and widgets never read env" \
  "$FRONT" "\benv\b|cloudflare:workers" 'import { env } from "cloudflare:workers";'

# --- Rule 4: which folder may import which ---
rule "4a tools, resources, prompts, skills and widgets reach data only through src/db/tenant" \
  "$FRONT" "$DRIVER|$Q\.\.?/([^\"'\`]*/)?db(/|$Q)" 'import { withDb } from "../db/client";' \
  "" "$Q\.\./db/tenant$Q"
rule "4b src/sales imports neither src/db nor src/tools" \
  "src/sales" "$Q\.\.?/([^\"'\`]*/)?(db|tools)(/|$Q)" 'import { forTenant } from "../db/tenant";'
rule "4c src/db and src/tenant import no feature" \
  "src/db src/tenant" "$Q\.\.?/([^\"'\`]*/)?(tools|resources|prompts|skills|widgets|sales)(/|$Q)" 'import { x } from "../sales/orders";'
rule "4d the browser's widgets import nothing from src" \
  "widgets" "$Q\.\.?/([^\"'\`]*/)?src/" 'import { x } from "../../src/redact";'
rule "4e only src/server.ts imports a tool; others may import src/tools/errors" \
  "src" "$Q\.\.?/([^\"'\`]*/)?tools(/|$Q)" 'import { x } from "../tools/whoami";' \
  "src/server.ts" "$Q\.\./tools/errors$Q"

# --- Rule 5: no company or user ID as input ---
rule "5  no tool, resource or prompt declares a company or user ID field" \
  "src/tools src/resources src/prompts" "\b(org|user|company|tenant|organi[sz]ation)(_id|Id|ID)s?$Q?\??: *(z\b|[A-Z])" 'orgId: z.string(),' \
  "src/tools/whoami.ts"

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures of $rules checks FAILED. Fix the code, or ask the owner whether the rule is wrong."
  exit 1
fi
echo "All $rules checks passed."
