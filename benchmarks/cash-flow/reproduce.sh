#!/bin/sh
set -eu
bench=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo=${REPO:-$(git rev-parse --show-toplevel)}
export DEPS=${DEPS:-"$repo/node_modules"}
export NODE_PATH="$DEPS"
export PLAYWRIGHT=${PLAYWRIGHT:-"$bench/driver/node_modules/playwright-core"}
export NEXT_TELEMETRY_DISABLED=1
scratch=$(mktemp -d "${TMPDIR:-/tmp}/cash-flow-delivery.XXXXXXXX")
cd "$repo"
python3 "$bench/build.py" "$scratch"
(cd "$scratch" && node node_modules/next/dist/bin/next build --webpack)
runner=run.cjs
if [ -n "${MEMORY:-}" ]; then runner=memory.cjs; fi
node "$bench/$runner" "$scratch" "${OUTPUT:-$scratch/measurements.json}"
printf 'Results and isolated build in %s\n' "$scratch"
