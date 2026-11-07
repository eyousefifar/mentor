#!/usr/bin/env bash
# One TODO item: implement (Droid) -> grade (shell) -> review (Droid) -> at most 3 fixes.
# Exit 0 when the item is marked done. Exit 2 when the build queue is finished.
# Exit 1 when the item fails three fix rounds.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

if [[ ! -f droid-loop/.preflight-ok ]]; then
  echo "CYCLE_FAIL preflight missing; run droid-loop/preflight.sh" >&2
  exit 1
fi

MODEL="${DROID_MODEL:-custom:glm-5.3-flash}"
EFFORT=$(tr -d '[:space:]' < droid-loop/.preflight-ok || true)
mkdir -p runs
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
RUN="$ROOT/runs/$STAMP"
mkdir -p "$RUN/shots"
LOOP_LOG="$ROOT/runs/loop.log"
log() { echo "$@" | tee -a "$LOOP_LOG"; }

export MOCK_PROVIDERS=1

pick_task() {
  python3 - <<'PY'
import re
from pathlib import Path
text = Path("droid-loop/TODO.md").read_text()
# Numbered items only, before the improvement backlog.
head = text.split("## Improvement backlog", 1)[0]
for m in re.finditer(r"^(\d+)\. \[(pending|in_progress|done)\] (.+)$", head, re.M):
    num, state, title = m.group(1), m.group(2), m.group(3).strip()
    if "Continuous improvement" in title:
        continue
    if state in ("pending", "in_progress"):
        print(f"{num}\t{state}\t{title}")
        break
PY
}

TASK_ROW=$(pick_task || true)
if [[ -z "${TASK_ROW}" ]]; then
  log "QUEUE_EMPTY"
  exit 2
fi
ITEM_NUM=$(printf '%s' "$TASK_ROW" | cut -f1)
ITEM_STATE=$(printf '%s' "$TASK_ROW" | cut -f2)
ITEM_TITLE=$(printf '%s' "$TASK_ROW" | cut -f3-)
log "CYCLE_START $STAMP item=$ITEM_NUM $ITEM_TITLE"

python3 - "$ITEM_NUM" <<'PY'
import re, sys
from pathlib import Path
num = sys.argv[1]
path = Path("droid-loop/TODO.md")
text = path.read_text()
head, sep, tail = text.partition("## Improvement backlog")
pattern = re.compile(rf"^{num}\. \[(pending|in_progress)\]", re.M)
head2, n = pattern.subn(f"{num}. [in_progress]", head, count=1)
if n != 1:
    raise SystemExit(f"could not mark item {num} in progress")
path.write_text(head2 + sep + tail)
PY

git add droid-loop/TODO.md
if ! git diff --cached --quiet; then
  git commit -m "chore: start TODO item ${ITEM_NUM}" >/dev/null
fi
START_SHA=$(git rev-parse HEAD)

fill_prompt() {
  local template="$1" dest="$2"
  python3 - "$template" "$dest" "$ITEM_NUM" "$ITEM_TITLE" "$RUN" <<'PY'
import sys
from pathlib import Path
template, dest, num, title, run = sys.argv[1:]
text = Path(template).read_text()
task = f"TODO item {num}: {title}"
text = text.replace("{{TASK}}", task).replace("{{RUN_DIR}}", run)
Path(dest).write_text(text)
PY
}

droid_exec() {
  local prompt_file="$1" out="$2" session="${3:-}"
  local -a args=(-m "$MODEL" --cwd "$ROOT" --append-system-prompt-file "$ROOT/droid-loop/ANCHOR.md" -f "$prompt_file" -o json)
  if [[ -n "$EFFORT" ]]; then
    args+=(-r "$EFFORT")
  fi
  if [[ -n "$session" ]]; then
    args+=(-s "$session" --auto medium)
  else
    args+=(--auto medium)
  fi
  # First arg of this function is unused for the reviewer path; caller passes auto via env.
  if [[ "${DROID_AUTO:-medium}" == "none" ]]; then
    args=(-m "$MODEL" --cwd "$ROOT" --append-system-prompt-file "$ROOT/droid-loop/ANCHOR.md" -f "$prompt_file" -o json)
    if [[ -n "$EFFORT" ]]; then
      args+=(-r "$EFFORT")
    fi
    if [[ -n "$session" ]]; then
      args+=(-s "$session")
    fi
  fi
  set +e
  droid exec "${args[@]}" >"$out" 2>"${out}.err"
  local code=$?
  set -e
  echo "$code" >"${out}.exit"
  return 0
}

run_implement() {
  local session="${1:-}"
  fill_prompt droid-loop/prompts/implement.md "$RUN/implement-prompt.md"
  DROID_AUTO=medium droid_exec "$RUN/implement-prompt.md" "$RUN/implement.json" "$session"
  IMPL_EXIT=$(cat "$RUN/implement.json.exit")
  SESSION_ID=$(jq -r '.session_id // empty' "$RUN/implement.json" 2>/dev/null || true)
  log "CYCLE_IMPLEMENT_DONE exit=$IMPL_EXIT session=${SESSION_ID:-none}"
}

grade() {
  local name="$1"; shift
  set +e
  "$@" >"$RUN/${name}.log" 2>&1
  local code=$?
  set -e
  echo "$code" >"$RUN/${name}.exit"
  echo "=== $name exit $code ===" >>"$RUN/grader.log"
  tail -n 40 "$RUN/${name}.log" >>"$RUN/grader.log" || true
}

run_grade() {
  : >"$RUN/grader.log"
  grade check bun check
  grade test bun test
  grade e2e bun run e2e
  # Carry the journey screenshots into this cycle's artifact dir so
  # runs/<ts>/shots/ is self-contained (docs/10 runs/<ts>/; reviewer lesson:
  # the spec writes runs/journey-<ts>/, the shell owns the cycle dir). Never
  # affects the grade.
  local latest_journey
  latest_journey=$(ls -td "$ROOT"/runs/journey-* 2>/dev/null | head -1 || true)
  if [[ -n "$latest_journey" && -d "$latest_journey" ]]; then
    cp -R "$latest_journey"/. "$RUN/shots/" 2>/dev/null || true
  fi
  local c t e
  c=$(cat "$RUN/check.exit"); t=$(cat "$RUN/test.exit"); e=$(cat "$RUN/e2e.exit")
  python3 - "$c" "$t" "$e" <<'PY' >"$RUN/verdict.json"
import json, sys
c, t, e = (int(x) for x in sys.argv[1:])
json.dump({"check": c, "test": t, "e2e": e, "ok": c == 0 and t == 0 and e == 0}, sys.stdout)
PY
  log "CYCLE_GRADE check=$c test=$t e2e=$e"
}

run_review() {
  fill_prompt droid-loop/prompts/review.md "$RUN/review-prompt.md"
  DROID_AUTO=none droid_exec "$RUN/review-prompt.md" "$RUN/review.json" ""
  python3 - "$RUN" <<'PY'
import json, re
from pathlib import Path
import os, sys
run = Path(sys.argv[1])
raw = json.loads(run.joinpath("review.json").read_text() or "{}")
text = raw.get("result") or ""
match = re.search(r"\{.*\}", text, re.S)
verdict = {"ok": False, "bugs": [{"file": "review", "spec": "reviewer output", "evidence": "no JSON object"}], "lessons": []}
if match:
    try:
        verdict = json.loads(match.group(0))
    except json.JSONDecodeError as exc:
        verdict["bugs"][0]["evidence"] = str(exc)
run.joinpath("review-verdict.json").write_text(json.dumps(verdict, indent=2))
print("REVIEW_OK" if verdict.get("ok") and not verdict.get("bugs") else "REVIEW_BUGS")
PY
  log "CYCLE_REVIEW $(jq -r '.ok' "$RUN/review-verdict.json" 2>/dev/null || echo false)"
}

protected_restore() {
  git checkout "$START_SHA" -- droid-loop/TODO.md droid-loop/ANCHOR.md droid-loop/LESSONS.md
}

mark_done() {
  protected_restore
  python3 - "$ITEM_NUM" "$RUN/review-verdict.json" <<'PY'
import json, re, sys
from pathlib import Path
num, review_path = sys.argv[1], sys.argv[2]
path = Path("droid-loop/TODO.md")
text = path.read_text()
head, sep, tail = text.partition("## Improvement backlog")
head2, n = re.subn(rf"^{num}\. \[in_progress\]", f"{num}. [done]", head, count=1, flags=re.M)
if n != 1:
    raise SystemExit("could not mark done")
path.write_text(head2 + sep + tail)
review = json.loads(Path(review_path).read_text() or "{}")
lessons = review.get("lessons") or []
if lessons:
    lesson_path = Path("droid-loop/LESSONS.md")
    block = ["", f"### {__import__('datetime').date.today().isoformat()} - cycle {num}"]
    for lesson in lessons:
        block.append(f"- SYMPTOM: {lesson.get('symptom','')}")
        block.append(f"- ROOT CAUSE: {lesson.get('cause','')}")
        block.append(f"- RULE: {lesson.get('rule','')}")
        block.append("- PREVENTION: queued by the shell when the same rule appears twice")
    lesson_path.write_text(lesson_path.read_text().rstrip() + "\n" + "\n".join(block) + "\n")
state = Path("droid-loop/STATE.md")
snap = state.read_text()
snap2 = re.sub(r"- Current task:.*", f"- Current task: done item {num}", snap, count=1)
state.write_text(snap2)
PY
  git add droid-loop/TODO.md droid-loop/ANCHOR.md droid-loop/LESSONS.md droid-loop/STATE.md
  if ! git diff --cached --quiet; then
    git commit -m "chore: mark TODO item ${ITEM_NUM} done" >/dev/null
  fi
}

commit_stray_work() {
  if [[ -n "$(git status --porcelain --untracked-files=all)" ]]; then
    git add -A
    git restore --staged .env droid-loop/TODO.md droid-loop/ANCHOR.md droid-loop/LESSONS.md 2>/dev/null || true
    if ! git diff --cached --quiet; then
      git commit -m "feat: TODO item ${ITEM_NUM}" >/dev/null || true
    fi
  fi
}

fail_context() {
  python3 - "$RUN" "$ITEM_NUM" "$ITEM_TITLE" <<'PY'
from pathlib import Path
import sys
run = Path(sys.argv[1])
num, title = sys.argv[2], sys.argv[3]
parts = [
    f"TODO item {num}: {title}",
    "The grader or the reviewer rejected the last attempt. Fix the product code and tests.",
    "Do not mark TODO done. Do not edit ANCHOR or LESSONS rules.",
    "",
]
g = run / "grader.log"
if g.exists():
    lines = g.read_text(errors="replace").splitlines()
    parts.append("Grader tail:")
    parts.extend(lines[-80:])
rv = run / "review-verdict.json"
if rv.exists():
    parts.append("")
    parts.append("Reviewer verdict:")
    parts.append(rv.read_text())
text = "\n".join(parts)
(run / "fix-prompt.md").write_text(text)
PY
}

SESSION_ID=""
run_implement ""
commit_stray_work

ok=0
for round in 0 1 2 3; do
  run_grade
  run_review
  grade_ok=$(jq -r '.ok' "$RUN/verdict.json")
  review_ok=$(jq -r '.ok' "$RUN/review-verdict.json" 2>/dev/null || echo false)
  if [[ "$grade_ok" == "true" && "$review_ok" == "true" ]]; then
    mark_done
    log "CYCLE_OK item=$ITEM_NUM"
    exit 0
  fi
  if [[ "$round" -eq 3 ]]; then
    break
  fi
  fail_context
  log "CYCLE_FIX round=$((round + 1)) item=$ITEM_NUM"
  DROID_AUTO=medium droid_exec "$RUN/fix-prompt.md" "$RUN/fix-$round.json" "$SESSION_ID"
  if jq -e '.session_id' "$RUN/fix-$round.json" >/dev/null 2>&1; then
    SESSION_ID=$(jq -r '.session_id' "$RUN/fix-$round.json")
  fi
  commit_stray_work
done

log "CYCLE_FAIL item=$ITEM_NUM after 3 fixes"
exit 1
