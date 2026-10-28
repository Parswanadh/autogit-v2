#!/usr/bin/env bash
# Manual live smoke for the AutoGIT debate slice (P2-09).
# Usage: AUTOGIT_LIVE=1 script/live-smoke.sh "<idea text>" [--arxiv <id>]
# Refuses to run unless AUTOGIT_LIVE=1. Never runs in CI.
set -euo pipefail

if [ "${AUTOGIT_LIVE:-}" != "1" ]; then
  echo "live smoke disabled: set AUTOGIT_LIVE=1" >&2
  exit 2
fi

if [ $# -lt 1 ]; then
  echo "usage: $0 \"<idea text>\" [--arxiv <id>]" >&2
  exit 2
fi

IDEA="$1"
shift || true
ARXIV=""
while [ $# -gt 0 ]; do
  case "$1" in
    --arxiv) ARXIV="${2:-}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

echo "live smoke: idea='${IDEA}' arxiv='${ARXIV}'"
echo "running pipeline through 'select' (requires a configured model + credentials)"

# Delegate to the fork's real CLI pipeline surface. Capture stdout so we can read
# the run id, then print the selected proposalId + approach name from the run store.
RUN_OUTPUT="$(bun run --cwd packages/cli src/index.ts pipeline run "${IDEA}" ${ARXIV:+--arxiv "${ARXIV}"})"
printf '%s\n' "${RUN_OUTPUT}"

RUN_ID="$(printf '%s\n' "${RUN_OUTPUT}" | sed -n 's/^Run started: \([^ ]*\) .*/\1/p' | head -n 1)"
if [ -z "${RUN_ID}" ]; then
  echo "live smoke: could not determine run id from CLI output" >&2
  exit 1
fi

DATA_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}"
SELECT_DIR="${DATA_HOME}/autogit/runs/${RUN_ID}/artifacts/select"
SELECT_FILE="$(find "${SELECT_DIR}" -name '*.json' 2>/dev/null | head -n 1)"
if [ -z "${SELECT_FILE}" ]; then
  echo "live smoke: no selection artifact found for run ${RUN_ID}" >&2
  exit 1
fi

python3 - "${SELECT_FILE}" "${DATA_HOME}/autogit/runs/${RUN_ID}" <<'PY'
import json, sys, glob, os
select_path, run_dir = sys.argv[1], sys.argv[2]
sel = json.load(open(select_path))
proposal_id = sel["proposalId"]
approach_name = None
for path in glob.glob(os.path.join(run_dir, "artifacts", "propose", "*.json")):
    try:
        p = json.load(open(path))
    except Exception:
        continue
    if p.get("id") == proposal_id:
        approach_name = p.get("approachName")
        break
print(f"selected proposalId={proposal_id} approachName={approach_name}")
PY