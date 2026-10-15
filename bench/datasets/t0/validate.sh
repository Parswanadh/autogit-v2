#!/usr/bin/env bash
# bench/datasets/t0/validate.sh — t0 scaffold + hidden/reference/review gate (AC1-AC6).
#
# Stages (stable names):
#   manifest      T0ManifestHasSixTasks
#   lock          T0LockScaffolded
#   reference     T0ReferencePassesHidden[xxx]   (6 stages)
#   hiddenrules   T0HiddenRules[xxx]             (6 stages)
#   killcheck     T0HiddenRejectsBroken[xxx]      (6 stages)
#   review        T0ReviewRecorded
#   privacy       T0GitignoreCoversPrivate
#
# Usage: validate.sh [--json]        (paths resolve from the repo root; any CWD)
# Exit:  0 = all stages pass, 1 = at least one stage failed.
# Tools: bash, git, python3, ruby. No network, no LLM.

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
total=0

record() {
  printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "${4//$'\t'/ }" >> "$results"
}

stage() {
  local name="$1" test="$2" out rc
  out="$(check_"$name" 2>&1)"
  rc=$?
  out="${out//$'\n'/; }"
  out="${out//$'\t'/ }"
  total=$((total + 1))
  if [ "$rc" -eq 0 ]; then
    if [ "$json" -eq 1 ]; then
      printf '[ok]   %-8s %s — %s\n' "$name" "$test" "$out" >&2
    else
      printf '[ok]   %-8s %s — %s\n' "$name" "$test" "$out"
    fi
    record "$name" "$test" 0 "$out"
  else
    if [ "$json" -eq 1 ]; then
      printf '[fail] %-8s %s — %s\n' "$name" "$test" "$out" >&2
    else
      printf '[fail] %-8s %s — %s\n' "$name" "$test" "$out"
    fi
    record "$name" "$test" 1 "$out"
    failures=$((failures + 1))
  fi
}

# --- AC1 manifest (unchanged from P3-17.1) ---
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

# --- AC6 lock (unchanged) ---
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

current_task="AGB-T0-001"

check_reference() {
  local id="$current_task" ref_dir hidden out rc summary
  ref_dir="$root/bench/reference/${id}"
  hidden="$root/bench/hidden/${id}/test_hidden.py"
  out="$(cd "$root" && PYTHONPATH="$ref_dir" python3 -m pytest "$hidden" -q -p no:cacheprovider 2>&1)"
  rc=$?
  summary="$(printf '%s\n' "$out" | tail -n 1)"
  if [ "$rc" -eq 0 ]; then
    printf '%s' "$summary"
    return 0
  fi
  printf '%s' "$summary"
  return 1
}

check_hiddenrules() {
python3 - "$root" "$current_task" <<'PY'
import ast, sys
root, task = sys.argv[1], sys.argv[2]
path = f"{root}/bench/hidden/{task}/test_hidden.py"
try:
    src = open(path).read()
except FileNotFoundError:
    print(f"{path}: not found")
    sys.exit(1)
tree = ast.parse(src)
tests = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name.startswith("test_")]
problems = []
for f in tests:
    if not ast.get_docstring(f):
        problems.append(f"missing docstring: {f.name}")
for token in ("socket", "urllib", "requests", "http.client", "random", "numpy"):
    if token in src:
        problems.append(f"forbidden token {token!r}")
if problems:
    print("; ".join(problems))
    sys.exit(1)
print(f"{len(tests)} tests; docstrings present; no forbidden imports")
PY
}

check_killcheck() {
  local id="$current_task" hidden module tmpdir out rc summary code
  hidden="$root/bench/hidden/${id}/test_hidden.py"
  case "$id" in
    AGB-T0-001) module="ttl_cache" ;;
    AGB-T0-002) module="rate_limiter" ;;
    AGB-T0-003) module="graph_paths" ;;
    AGB-T0-004) module="md_table" ;;
    AGB-T0-005) module="todo_store" ;;
    AGB-T0-006) module="expr_eval" ;;
  esac
  tmpdir="$(mktemp -d)"
  case "$id" in
    AGB-T0-001)
      cat > "$tmpdir/$module.py" <<'PY'
import time
class TTLCache:
    def __init__(self, capacity, ttl_seconds, clock=time.monotonic):
        self.capacity = capacity
        self.ttl_seconds = ttl_seconds
        self.clock = clock
        self.data = {}
    def get(self, key):
        return None
    def put(self, key, value):
        self.data[key] = value
    def __len__(self):
        return len(self.data)
PY
      ;;
    AGB-T0-002)
      cat > "$tmpdir/$module.py" <<'PY'
import time
class TokenBucket:
    def __init__(self, rate, capacity, clock=time.monotonic):
        self.rate = rate
        self.capacity = capacity
        self.clock = clock
    def allow(self, n=1):
        return False
PY
      ;;
    AGB-T0-003)
      cat > "$tmpdir/$module.py" <<'PY'
def shortest_path(edges_csv, src, dst):
    return (0.0, [src, dst])
PY
      ;;
    AGB-T0-004)
      cat > "$tmpdir/$module.py" <<'PY'
def format_table(rows, columns=None, align=None):
    return ""
PY
      ;;
    AGB-T0-005)
      cat > "$tmpdir/$module.py" <<'PY'
import json, os
class TodoStore:
    def __init__(self, path):
        self.path = path
        self.todos = []
        if os.path.exists(path):
            with open(path) as f:
                self.todos = list(json.load(f))
    def add(self, text):
        return 0
    def complete(self, id):
        return False
    def list(self):
        return self.todos
PY
      cat > "$tmpdir/main.py" <<'PY'
import sys
def main(argv):
    print("usage: python main.py add <text> | list | complete <id>", file=sys.stderr)
    return 2
if __name__ == "__main__":
    sys.exit(main(sys.argv))
PY
      ;;
    AGB-T0-006)
      cat > "$tmpdir/$module.py" <<'PY'
def evaluate(expr, variables=None):
    return 0.0
PY
      ;;
  esac
  out="$(cd "$root" && PYTHONPATH="$tmpdir" python3 -m pytest "$hidden" -q -p no:cacheprovider 2>&1)"
  rc=$?
  rm -rf "$tmpdir"
  summary="$(printf '%s\n' "$out" | tail -n 1)"
  if [ "$rc" -ne 0 ]; then
    printf '%s' "$summary"
    return 0
  fi
  printf 'kill check did not fail: %s' "$summary"
  return 1
}

check_review() {
  local missing=""
  for id in AGB-T0-001 AGB-T0-002 AGB-T0-003 AGB-T0-004 AGB-T0-005 AGB-T0-006; do
    if [ ! -f "$root/bench/hidden/$id/REVIEW.md" ]; then
      missing="$missing $id"
    fi
  done
  if [ -n "$missing" ]; then
    printf 'missing REVIEW.md:%s' "$missing"
    return 1
  fi
  printf '6/6 REVIEW.md present'
  return 0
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

missed = paths.reject { |p| system("git", "-C", root, "check-ignore", "--no-index", "-q", p) }
if missed.empty?
  puts "#{paths.size}/#{paths.size} private paths ignored (hidden/ + reference/)"
  exit 0
end
puts "not ignored by bench/.gitignore: #{missed.join(', ')}"
exit 1
RUBY
}

# --- run all stages ---
stage manifest T0ManifestHasSixTasks
stage lock T0LockScaffolded

for id in AGB-T0-001 AGB-T0-002 AGB-T0-003 AGB-T0-004 AGB-T0-005 AGB-T0-006; do
  current_task="$id"
  short="${id#AGB-T0-}"
  stage reference "T0ReferencePassesHidden[${short}]"
done

for id in AGB-T0-001 AGB-T0-002 AGB-T0-003 AGB-T0-004 AGB-T0-005 AGB-T0-006; do
  current_task="$id"
  short="${id#AGB-T0-}"
  stage hiddenrules "T0HiddenRules[${short}]"
done

for id in AGB-T0-001 AGB-T0-002 AGB-T0-003 AGB-T0-004 AGB-T0-005 AGB-T0-006; do
  current_task="$id"
  short="${id#AGB-T0-}"
  stage killcheck "T0HiddenRejectsBroken[${short}]"
done

stage review T0ReviewRecorded
stage privacy T0GitignoreCoversPrivate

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

if [ "$json" -eq 1 ]; then
  printf 't0 validate: %d/%d stages ok\n' "$passed" "$total" >&2
else
  printf 't0 validate: %d/%d stages ok\n' "$passed" "$total"
fi
[ "$failures" -eq 0 ]
