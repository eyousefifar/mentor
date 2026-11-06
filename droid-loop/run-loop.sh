#!/usr/bin/env bash
# Run cycles until phase 8 is done, or a cycle fails three fix rounds.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
mkdir -p runs
bash "$ROOT/droid-loop/preflight.sh"
while true; do
  set +e
  bash "$ROOT/droid-loop/run-cycle.sh"
  code=$?
  set -e
  if [[ "$code" -eq 2 ]]; then
    echo "LOOP_DONE" | tee -a runs/loop.log
    exit 0
  fi
  if [[ "$code" -ne 0 ]]; then
    echo "LOOP_STOP code=$code" | tee -a runs/loop.log
    exit "$code"
  fi
done
