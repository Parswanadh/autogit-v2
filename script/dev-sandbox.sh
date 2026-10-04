#!/usr/bin/env bash
# Run any command against this fork with the owner's opencode installation made unreachable.
#
#   script/dev-sandbox.sh bun install
#   script/dev-sandbox.sh bun run dev
#   script/dev-sandbox.sh bash -c 'cd packages/util && bun test'
#
# Layers (see docs/autogit/ISOLATION_SPEC.md §7):
#   1. HOME, XDG_* and TMPDIR point into .sandbox/ (gitignored).
#   2. Every inherited OPENCODE* variable is removed.
#   3. With bubblewrap available, the real opencode directories are hidden behind empty
#      in-memory mounts and shell rc files are mounted read-only, so even code that
#      hardcodes the real paths cannot read or modify them.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Task worktrees (.worktrees/<branch>) share the main checkout's private bun and install cache.
common="$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || echo "$repo/.git")"
main="$(dirname "$common")"
root="$repo/.sandbox"
real_home="${AUTOGIT_REAL_HOME:-$HOME}"
nested="${AUTOGIT_SANDBOX:-}"
tmp_base="/tmp/autogit-sandbox-$(id -u)"

# Machine-wide cap on concurrent sandboxed commands, so many parallel agents queue here instead of
# exhausting memory. AUTOGIT_SANDBOX_SLOTS=0 disables the cap; nested calls never wait.
slots="${AUTOGIT_SANDBOX_SLOTS:-4}"
acquire_slot() {
  local i fd
  for i in $(seq 1 "$slots"); do
    exec {fd}>"$tmp_base/slots/$i"
    flock -n "$fd" && return 0
    exec {fd}>&-
  done
  return 1
}
if [ "$nested" != "1" ] && [ "$slots" -gt 0 ] && command -v flock >/dev/null 2>&1; then
  mkdir -p "$tmp_base/slots"
  waiting=0
  until acquire_slot; do
    [ "$waiting" = 1 ] || echo "dev-sandbox: all $slots slots busy, waiting" >&2
    waiting=1
    sleep 2
  done
fi
mkdir -p "$root"/{home,config,data,cache,state,tmp,bun-cache}

while IFS='=' read -r name _; do
  case "$name" in OPENCODE|OPENCODE_*) unset "$name" ;; esac
done < <(env)

export HOME="$root/home"
export XDG_CONFIG_HOME="$root/config" XDG_DATA_HOME="$root/data" XDG_CACHE_HOME="$root/cache" XDG_STATE_HOME="$root/state"
# Temp lives outside the home directory so upward config walks from temp dirs never reach real home dotfiles,
# and is separate per checkout so parallel worktrees never share temp files.
export TMPDIR="$tmp_base/$(printf '%s' "$repo" | sha1sum | cut -c1-12)"
mkdir -p "$TMPDIR"
export OPENCODE_TEST_HOME="$HOME" AUTOGIT_TEST_HOME="$HOME"
export OPENCODE_DISABLE_AUTOUPDATE=1 AUTOGIT_DISABLE_AUTOUPDATE=1
export BUN_INSTALL_CACHE_DIR="$main/.sandbox/bun-cache"
export AUTOGIT_SANDBOX=1
[ -d "$main/.sandbox/bun/bin" ] && export PATH="$main/.sandbox/bun/bin:$PATH"
[ -f "$real_home/.gitconfig" ] && export GIT_CONFIG_GLOBAL="$real_home/.gitconfig"

if ! command -v bwrap >/dev/null 2>&1; then
  echo "dev-sandbox: bubblewrap not found; running with env isolation only" >&2
  exec "$@"
fi

mounts=(--dev-bind / /)
# opencode state, plus Claude Code / agents dotfiles that upstream config discovery can read.
for dir in .config/opencode .local/share/opencode .cache/opencode .local/state/opencode .opencode .claude .agents; do
  [ -d "$real_home/$dir" ] && mounts+=(--tmpfs "$real_home/$dir")
done
for rc in .bashrc .profile .zshrc .bash_profile .config/fish/config.fish; do
  [ -f "$real_home/$rc" ] && mounts+=(--ro-bind "$real_home/$rc" "$real_home/$rc")
done

exec bwrap "${mounts[@]}" --die-with-parent -- "$@"
