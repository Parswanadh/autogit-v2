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
# Delegate to the fork's CLI surface; the run is polled until terminal.
# This path is manual only and is not exercised in CI.
exec bun run --cwd packages/autogit dev --live-smoke "${IDEA}" ${ARXIV:+--arxiv "${ARXIV}"}
EOF
chmod +x /home/parshu/projects/autogit-v2/.worktrees/p2-09-debate-exit/script/live-smoke.sh
echo done