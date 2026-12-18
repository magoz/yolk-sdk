#!/usr/bin/env bash
# One trusted checkout per run. Each lane reports independently; wait for every exit code.
set -euo pipefail
export pnpm_config_verify_deps_before_run=false
export GOMAXPROCS=${GOMAXPROCS:-4}
export RAYON_NUM_THREADS=${RAYON_NUM_THREADS:-4}

case ${1:-} in
  push)
    lanes=(check:root check:source models:check test:unit:since)
    ;;
  box)
    # A private slot supplies the per-clone pnpm store, Docker and a stable checkout path.
    : "${CI_RUNNER_CACHE:?Run inside a trusted private CI slot}"
    key=$(git ls-files -s -- pnpm-lock.yaml pnpm-workspace.yaml '*/package.json' package.json \
      '*tsconfig*.json' '*vitest*.ts' patches | git hash-object --stdin)
    cache="$CI_RUNNER_CACHE/yolk/$(node -v)/$key"
    mkdir -p "$cache"
    CI=true pnpm install --frozen-lockfile --prefer-offline
    export NODE_COMPILE_CACHE="$cache/node"
    # The lint corpus briefly writes invalid files under real source roots. Finish it
    # before any compiler, package boundary check or other source scan starts.
    pnpm test:anti-slop
    lanes=(check:root check:packages check:source test:scripts models:check test:unit test:db workflow)
    ;;
  *) exit 2 ;;
esac

# Docs type generation replaces .source while type-aware lint reads it.
pnpm docs:check

run() {
  case $1 in
    test:unit) pnpm test:unit --maxWorkers=6 --fsModuleCachePath="$cache/unit" ;;
    test:db) pnpm test:db --maxWorkers=3 --fsModuleCachePath="$cache/db" ;;
    workflow) pnpm --filter @yolk-sdk/vercel-workflows test:workflow ;;
    test:unit:since) pnpm test:unit:since --maxWorkers=4 ;;
    *) pnpm "$1" ;;
  esac
}

pids=()
for lane in "${lanes[@]}"; do
  run "$lane" &
  pids+=("$!")
done
failed=0
for i in "${!pids[@]}"; do
  if ! wait "${pids[i]}"; then
    echo "${lanes[i]} failed" >&2
    failed=1
  fi
done
if ((failed)); then exit 1; fi
