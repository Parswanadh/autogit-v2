#!/usr/bin/env bash
# bench/datasets/t0/validate.sh — t0 scaffold gate (AC1 + AC6).
#
# Stages (stable names — P3-17.2/.3 extend this script with the AC2–AC5
# hidden/reference/review checks; keep the stage() function pattern and the
# one-line-per-stage output shape):
#   manifest  T0ManifestHasSixTasks    manifest.yaml lists AGB-T0-001..006 with contracts
#   lock      T0LockScaffolded         lock.json has the t0 scaffold shape
#   privacy   T0GitignoreCoversPrivate bench/.gitignore hides hidden/ + reference/
#
# Usage: validate.sh [--json]        (paths resolve from the repo root; any CWD)
# Exit:  0 = all stages pass, 1 = at least one stage failed.
# Tools: bash, git, python3 (json), ruby (psych YAML). No network, no LLM.

set -u

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
manifest="$root/bench/datasets/t0/manifest.yaml"
lock="$root/bench/datasets/t0/lock.json"

for tool in git python3 ruby; do
  command -v "$tool" >/dev/null 2>&1 || { echo "validate.sh: missing required tool: $tool" >&2; exit 1; }
done

json=0
if [ "${1:-}" = "--json" ]; then json=1; fi

results="$(mktemp)"
trap 'rm -f "$results"' EXIT

failures=0

record() {
  # record <name> <test> <ok:0|1> <detail> — one TSV line per stage
  printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "${4//$'\t'/ }" >> "$results"
}

stage() {
  # stage <name> <test> — runs check_<name>, prints one stable output line
  local name="$1" test="$2" out rc
  out="$(check_"$name" 2>&1)"
  rc=$?
  out="${out//$'\n'/; }"
  out="${out//$'\t'/ }"
  if [ "$rc" -eq 0 ]; then
    printf '[ok]   %-8s %s — %s\n' "$name" "$test" "$out"
    record "$name" "$test" 0 "$out"
  else
    printf '[fail] %-8s %s — %s\n' "$name" "$test" "$out"
    record "$name" "$test" 1 "$out"
    failures=$((failures + 1))
  fi
}

check_manifest() {
ruby - "$manifest" <<'RUBY'
require "yaml"

path = ARGV[0]
unless File.file?(path)
  puts "manifest.yaml: no such file (expected at bench/datasets/t0/manifest.yaml)"
  exit 1
end

begin
  doc = YAML.safe_load(File.read(path))
rescue Psych::SyntaxError => e
  puts "manifest.yaml: YAML parse error: #{e.message}"
  exit 1
end

unless doc.is_a?(Array)
  puts "manifest.yaml: top level is #{doc.class}, expected a list of tasks"
  exit 1
end

expected = {
  "AGB-T0-001" => "ttl_cache",
  "AGB-T0-002" => "rate_limiter",
  "AGB-T0-003" => "graph_paths",
  "AGB-T0-004" => "md_table",
  "AGB-T0-005" => "todo_store",
  "AGB-T0-006" => "expr_eval",
}

problems = []
ids = doc.map { |e| e.is_a?(Hash) ? e["id"] : nil }
problems << "task ids #{ids.inspect} != expected #{expected.keys.inspect}" if ids != expected.keys

doc.each_with_index do |entry, i|
  next unless entry.is_a?(Hash)
  label = entry["id"] || "entry[#{i}]"
  problems << "#{label}: suite must be 't0'" unless entry["suite"] == "t0"
  problems << "#{label}: mode must be 'idea'" unless entry["mode"] == "idea"
  problems << "#{label}: idea-mode entries must not carry an 'arxiv' key" if entry.key?("arxiv")
  prompt = entry["prompt"]
  problems << "#{label}: prompt must be a non-empty string" unless prompt.is_a?(String) && !prompt.strip.empty?

  contract = entry["contract"]
  unless contract.is_a?(Hash)
    problems << "#{label}: contract must be a mapping"
    next
  end
  want_module = expected[entry["id"]]
  problems << "#{label}: contract.module must be '#{want_module}'" unless contract["module"] == want_module
  symbols = contract["symbols"]
  bad_symbols = !symbols.is_a?(Array) || symbols.empty? || symbols.any? { |s| !s.is_a?(String) || s.strip.empty? }
  problems << "#{label}: contract.symbols must be a non-empty list of strings" if bad_symbols
  problems << "#{label}: contract.allowedDeps must be [] (stdlib-only)" unless contract["allowedDeps"] == []

  hidden = entry["hidden"]
  unless hidden.is_a?(Hash)
    problems << "#{label}: hidden must be a mapping"
    next
  end
  problems << "#{label}: hidden.tests must be bench/hidden/#{entry['id']}/test_hidden.py" unless hidden["tests"] == "bench/hidden/#{entry['id']}/test_hidden.py"
  timeout = hidden["timeoutSec"]
  problems << "#{label}: hidden.timeoutSec must be a positive number" unless timeout.is_a?(Numeric) && timeout > 0
  problems << "#{label}: hidden.passThreshold must be 1.0" unless hidden["passThreshold"] == 1.0

  judge = entry["judge"]
  rubric = judge.is_a?(Hash) ? judge["rubric"] : nil
  problems << "#{label}: judge.rubric must be a non-empty string" unless rubric.is_a?(String) && !rubric.strip.empty?

  budget = entry["budget"]
  unless budget.is_a?(Hash)
    problems << "#{label}: budget must be a mapping"
    next
  end
  clock = budget["maxWallClockMin"]
  problems << "#{label}: budget.maxWallClockMin must be a positive number" unless clock.is_a?(Numeric) && clock > 0
  cost = budget["maxCostUSD"]
  problems << "#{label}: budget.maxCostUSD must be a positive number" unless cost.is_a?(Numeric) && cost > 0

  tags = entry["tags"]
  bad_tags = !tags.is_a?(Array) || tags.empty? || tags.any? { |t| !t.is_a?(String) || t.strip.empty? }
  problems << "#{label}: tags must be a non-empty list of strings" if bad_tags
end

if problems.empty?
  puts "#{doc.size}/#{expected.size} tasks AGB-T0-001..006 with contracts, hidden refs, budgets, tags"
  exit 0
end
puts problems.join("; ")
exit 1
RUBY
}

check_lock() {
python3 - "$lock" <<'PY'
import json, sys

path = sys.argv[1]
try:
    with open(path) as f:
        doc = json.load(f)
except FileNotFoundError:
    print(f"lock.json: no such file (expected at bench/datasets/t0/lock.json)")
    sys.exit(1)
except json.JSONDecodeError as e:
    print(f"lock.json: JSON parse error: {e}")
    sys.exit(1)

problems = []
if doc.get("suite") != "t0":
    problems.append(f"suite must be 't0', got {doc.get('suite')!r}")
if doc.get("tasks") != []:
    problems.append(f"tasks must be [] (t0 has nothing to fetch), got {doc.get('tasks')!r}")
if problems:
    print("; ".join(problems))
    sys.exit(1)
print('{"suite":"t0","tasks":[]} scaffold shape')
PY
}

check_privacy() {
  if [ ! -f "$root/bench/.gitignore" ]; then
    printf 'bench/.gitignore: no such file'
    return 1
  fi
ruby - "$manifest" "$root" <<'RUBY'
require "yaml"

manifest_path, root = ARGV
ids = []
modules = {}
begin
  doc = YAML.safe_load(File.read(manifest_path))
  if doc.is_a?(Array)
    doc.each do |entry|
      next unless entry.is_a?(Hash) && entry["id"].is_a?(String) && entry["contract"].is_a?(Hash)
      ids << entry["id"]
      mod = entry["contract"]["module"]
      modules[entry["id"]] = mod if mod.is_a?(String) && !mod.empty?
    end
  end
rescue StandardError
  # unreadable manifest: fall back to the canonical id list below; the
  # manifest stage reports the parse error itself
end

expected = %w[AGB-T0-001 AGB-T0-002 AGB-T0-003 AGB-T0-004 AGB-T0-005 AGB-T0-006]
default_modules = {
  "AGB-T0-001" => "ttl_cache",
  "AGB-T0-002" => "rate_limiter",
  "AGB-T0-003" => "graph_paths",
  "AGB-T0-004" => "md_table",
  "AGB-T0-005" => "todo_store",
  "AGB-T0-006" => "expr_eval",
}
ids = expected if ids.empty?
paths = ids.flat_map do |id|
  mod = modules[id] || default_modules[id]
  ["bench/hidden/#{id}/test_hidden.py", "bench/reference/#{id}/#{mod}.py"]
end

missed = paths.reject { |p| system("git", "-C", root, "check-ignore", "-q", p) }
if missed.empty?
  puts "#{paths.size}/#{paths.size} private paths ignored (hidden/ + reference/)"
  exit 0
end
puts "not ignored by bench/.gitignore: #{missed.join(', ')}"
exit 1
RUBY
}

stage manifest T0ManifestHasSixTasks
stage lock T0LockScaffolded
stage privacy T0GitignoreCoversPrivate

total=3
passed=$((total - failures))
if [ "$json" -eq 1 ]; then
  python3 - "$results" "$passed" "$total" <<'PY'
import json, sys

results, passed, total = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
stages = []
for line in open(results):
    parts = (line.rstrip("\n") + "\t\t\t").split("\t")
    name, test, ok, detail = parts[0], parts[1], parts[2], parts[3]
    stages.append({"name": name, "test": test, "ok": ok == "0", "detail": detail})
print(json.dumps({"suite": "t0", "ok": passed == total, "stages": stages}, indent=2))
PY
fi

printf 't0 validate: %d/%d stages ok\n' "$passed" "$total"
[ "$failures" -eq 0 ]
