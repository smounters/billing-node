#!/usr/bin/env bash
# Generates src/gen from smounters-apps proto (public API only) and copies the reference vectors.
set -euo pipefail
cd "$(dirname "$0")/.."
src="${1:-../smounters-apps}"
BUF="${BUF:-buf}"
rm -rf src/gen
"$BUF" generate "$src" --template buf.gen.yaml \
  --type rpc.v1.billing.CustomerService \
  --type rpc.v1.billing.BillingAdminService.ListPlans \
  --type rpc.v1.billing.BillingAdminService.ListServices \
  --type rpc.v1.billing.BillingAdminService.ListTopUpOffers
# Non-ASCII text comes from proto comments; escaping keeps the tree ASCII (valid in comments and literals).
find src/gen -name '*.ts' -exec env LC_ALL=C.UTF-8 perl -CSD -pi -e \
  's/([^\x00-\x7F])/ord($1) > 0xFFFF ? sprintf("\\u{%X}", ord($1)) : sprintf("\\u%04X", ord($1))/ge' {} +
cp "$src/apps/docs-billing/sdk/vectors.json" test/vectors.json
