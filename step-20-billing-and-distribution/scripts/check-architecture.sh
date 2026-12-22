#!/usr/bin/env bash
# Checks the rules in ARCHITECTURE.md that a text search can check. CI runs it on every push.
# Run it with: npm run check:architecture   (or: bash scripts/check-architecture.sh)
#
# It prints every break as "RULE <n> (<name>): <file>:<line>: <text>" and exits 1 if there is any.
# It exits 2 (also a failure) if a folder it checks is missing or a search itself fails, so a broken
# check can never pass by accident.
#
# What it CANNOT catch (so the tests and code review still matter):
#   * code that does the forbidden thing indirectly (a helper in an allowed file that a tool misuses,
#     a dynamic import, a string built from pieces, an alias such as `const s = "set_" + "config"`);
#   * a tool input field for a company or user ID: field names also appear in outputs, so that rule is
#     checked by test/tenancy/cross-tenant.test.ts ("no tool accepts a company or user ID as input");
#   * whether a query filters by org_id: that is test/query-check.test.ts;
#   * anything outside src/ and widgets/ (scripts/ and test/ may use the driver and set the company).
set -uo pipefail
cd "$(dirname "$0")/.."

for folder in src widgets; do
  if [ ! -d "$folder" ]; then echo "CHECK BROKEN: folder $folder is missing"; exit 2; fi
done

broken=0

# Usage: rule <number> <name> <regex> <allowed files, space separated> <folder>
rule() {
  local number="$1" name="$2" pattern="$3" allowed="$4" folder="$5"
  local found status
  found=$(grep -rnE --include='*.ts' --include='*.tsx' --exclude='*.generated.ts' -- "$pattern" "$folder")
  status=$?
  # grep: 0 = found something, 1 = found nothing, anything else = the search failed.
  if [ "$status" -gt 1 ]; then echo "CHECK BROKEN: the search for rule $number failed"; exit 2; fi
  [ -z "$found" ] && return 0
  while IFS= read -r line; do
    local file="${line%%:*}"
    local ok=0
    for allowed_file in $allowed; do [ "$file" = "$allowed_file" ] && ok=1; done
    if [ "$ok" -eq 0 ]; then echo "RULE $number ($name): ${line:0:200}"; broken=1; fi
  done <<< "$found"
}

# 1. Only the tenant router (src/db.ts) imports the database driver at run time. (Type-only imports are fine.)
rule 1 "only db.ts imports the database driver" '^import +(\{[^}]*\}|[A-Za-z_]+|\* as [A-Za-z_]+) +from +"pg"' "src/db.ts" src
# 2. Only the tenant router opens a transaction ...
rule 2 "only db.ts opens a transaction" '"(BEGIN|COMMIT|ROLLBACK)"' "src/db.ts" src
# 3. ... and sets the company for row-level security.
rule 3 "only db.ts sets app.tenant_id" "set_config\(" "src/db.ts" src
# 4. KV keys and Durable Object names that start with the company are built only by the tenant helpers.
rule 4 "only tenant.ts builds org: keys" '[`"'"'"']org:' "src/tenant.ts" src
# 5. Durable Objects are reached only by a tenant-built name.
rule 5 "Durable Object names come from tenant helpers" 'getByName\(' "src/draft.ts src/events.ts src/billing.ts" src
# 6. Secrets are read from env only where they are used.
rule 6 "BETTER_AUTH_SECRET only in auth.ts" 'env\.BETTER_AUTH_SECRET' "src/auth.ts" src
rule 6b "REQUEST_STATE_KEY only in confirm.ts" 'env\.REQUEST_STATE_KEY' "src/confirm.ts" src
# 7. Widgets run in the browser: they never import server code.
rule 7 "widgets never import from src" "from +['\"]\.\./src" "" widgets
# 8. Logs are structured: console.log only in the observability module.
rule 8 "console.log only in observe.ts" 'console\.log\(' "src/observe.ts" src

if [ "$broken" -ne 0 ]; then echo "The architecture check FAILED. See ARCHITECTURE.md."; exit 1; fi
echo "The architecture check passed: every rule holds."
