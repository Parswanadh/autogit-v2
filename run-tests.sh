#!/usr/bin/env bash
repo=/home/parshu/projects/autogit-v2/.worktrees/p3-09-test-author
root="$repo/.sandbox"
tmp_base="/tmp/autogit-sandbox-$(id -u)"
mkdir -p "$root"/{home,config,data,cache,state,tmp,bun-cache} "$tmp_base/$(printf '%s' "$repo" | sha1sum | cut -c1-12)"
export HOME="$root/home" XDG_CONFIG_HOME="$root/config" XDG_DATA_HOME="$root/data" XDG_CACHE_HOME="$root/cache" XDG_STATE_HOME="$root/state" TMPDIR="$tmp_base/$(printf '%s' "$repo" | sha1sum | cut -c1-12)" AUTOGIT_SANDBOX=1 OPENCODE_DISABLE_AUTOUPDATE=1 AUTOGIT_DISABLE_AUTOUPDATE=1 BUN_INSTALL_CACHE_DIR="$repo/.sandbox/bun-cache" PATH="/home/parshu/.local/bin:$PATH"
cd "$repo/packages/autogit"
exec bun "$@"