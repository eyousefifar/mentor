#!/usr/bin/env bash
# One-shot check that Droid can call glm-5.3-flash. Writes droid-loop/.preflight-ok.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
mkdir -p runs
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="runs/preflight-$STAMP"
mkdir -p "$OUT"

MODEL="${DROID_MODEL:-custom:glm-5.3-flash}"
try() {
  local effort="$1"
  local args=(-m "$MODEL" -o json "Reply with the single word pong")
  if [[ -n "$effort" ]]; then
    args=(-m "$MODEL" -r "$effort" -o json "Reply with the single word pong")
  fi
  if droid exec "${args[@]}" >"$OUT/pong.json" 2>"$OUT/pong.err"; then
    if jq -e '.is_error == false or .is_error == null' "$OUT/pong.json" >/dev/null 2>&1; then
      if jq -r '.result // empty' "$OUT/pong.json" | grep -qi pong; then
        printf '%s\n' "$effort" > droid-loop/.preflight-ok
        echo "PREFLIGHT_OK effort=${effort:-default}"
        return 0
      fi
    fi
  fi
  return 1
}

if try high; then
  :
elif try ""; then
  echo "PREFLIGHT_OK without reasoning flag" | tee -a "$OUT/note"
else
  echo "PREFLIGHT_FAIL" >&2
  tail -n 40 "$OUT/pong.err" >&2 || true
  exit 1
fi

droid exec -m "$MODEL" --list-tools > droid-loop/.tools.txt 2>>"$OUT/pong.err" || true
echo "PREFLIGHT_TOOLS_WRITTEN"
