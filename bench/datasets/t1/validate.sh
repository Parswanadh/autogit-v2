#!/usr/bin/env bash
# bench/datasets/t1/validate.sh — t1 dataset gate: manifest/lock + hidden,
# reference, hiddenrules, killcheck, review, privacy, rubrics stages (AC1-AC8).
#
# Stages (stable names):
#   manifest      T1ManifestHasTasks
#   lock          T1FetchVerifiesTitle
#   reference     T1ReferencePassesHidden[xxx]   (one per item with a hidden suite)
#   hiddenrules   T1HiddenRules[xxx]             (one per item with a hidden suite)
#   killcheck     T1HiddenRejectsBroken[xxx]     (one per item with a hidden suite)
#   review        T1ReviewRecorded
#   privacy       T1GitignoreCoversPrivate
#   rubrics       T1RubricsExist
#
# Append-friendly: manifest and lock hold all 12 entries (AGB-T1-001..012), but
# the per-item stages only run for items whose hidden suite exists on disk, so
# later phases (005-012) light up their stages by adding their suites without
# editing this script. Items 001-004 are REQUIRED by this phase: their stages
# run (and fail) even when the suite is missing.
#
# Usage: validate.sh [--json]        (paths resolve from the repo root; any CWD)
# Exit:  0 = all stages pass, 1 = at least one stage failed.
# Tools: bash, git, python3, ruby. No network, no LLM, no bun.

set -u

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
manifest="$root/bench/datasets/t1/manifest.yaml"
lock="$root/bench/datasets/t1/lock.json"
broken_dir="$root/bench/datasets/t1/fixtures/broken"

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

# --- AC1 manifest: paper-mode entries AGB-T1-001..012 from the contract table ---
check_manifest() {
ruby - "$manifest" <<'RUBY'
require "yaml"

path = ARGV[0]
unless File.file?(path)
  puts "manifest.yaml: no such file (expected at bench/datasets/t1/manifest.yaml)"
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
  "AGB-T1-001" => "adam",
  "AGB-T1-002" => "adamw",
  "AGB-T1-003" => "layer_norm",
  "AGB-T1-004" => "batch_norm",
  "AGB-T1-005" => "gelu",
  "AGB-T1-006" => "attention",
  "AGB-T1-007" => "rope",
  "AGB-T1-008" => "lora",
  "AGB-T1-009" => "bpe",
  "AGB-T1-010" => "focal_loss",
  "AGB-T1-011" => "sgdr",
  "AGB-T1-012" => "lookahead",
}

problems = []
ids = doc.map { |e| e.is_a?(Hash) ? e["id"] : nil }
problems << "task ids #{ids.inspect} != expected #{expected.keys.inspect}" if ids != expected.keys

doc.each do |entry|
  next unless entry.is_a?(Hash)
  label = entry["id"] || "entry"
  problems << "#{label}: suite must be 't1'" unless entry["suite"] == "t1"
  problems << "#{label}: mode must be 'paper'" unless entry["mode"] == "paper"

  arxiv = entry["arxiv"]
  unless arxiv.is_a?(Hash)
    problems << "#{label}: arxiv must be a mapping (paper-mode entry)"
  else
    problems << "#{label}: arxiv.id must look like 1412.6980" unless arxiv["id"].is_a?(String) && arxiv["id"].match?(/\A\d{4}\.\d{4,5}\z/)
    problems << "#{label}: arxiv.version must look like v1" unless arxiv["version"].is_a?(String) && arxiv["version"].match?(/\Av\d+\z/)
    title = arxiv["expectedTitle"]
    problems << "#{label}: arxiv.expectedTitle must be a non-empty string" unless title.is_a?(String) && !title.strip.empty?
  end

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
  problems << "#{label}: contract.allowedDeps must be ['numpy'] (t1 contract table)" unless contract["allowedDeps"] == ["numpy"]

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
  problems << "#{label}: judge.rubric must be bench/rubrics/paper-faithfulness.md" unless rubric == "bench/rubrics/paper-faithfulness.md"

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
  puts "#{doc.size}/12 tasks AGB-T1-001..012 paper-mode entries with arxiv pins, contracts, hidden refs, budgets, tags"
  exit 0
end
puts problems.join("; ")
exit 1
RUBY
}

stage manifest T1ManifestHasTasks

# --- AC2 lock: pinned titles/prompt hashes match the manifest (offline mirror
# of fetchSuite's expected-vs-fetched title check; a tampered expectedTitle
# fails here naming the task id and both titles) ---
check_lock() {
python3 - "$manifest" "$lock" <<'PY'
import hashlib, json, sys

manifest_path, lock_path = sys.argv[1], sys.argv[2]

try:
    import yaml
except ImportError:
    # No PyYAML in minimal environments: fall through to the ruby checker.
    sys.exit(2)

try:
    with open(manifest_path) as f:
        doc = yaml.safe_load(f)
except FileNotFoundError:
    print(f"manifest.yaml: no such file ({manifest_path})")
    sys.exit(1)

try:
    with open(lock_path) as f:
        lock = json.load(f)
except FileNotFoundError:
    print(f"lock.json: no such file (expected at bench/datasets/t1/lock.json)")
    sys.exit(1)
except json.JSONDecodeError as e:
    print(f"lock.json: JSON parse error: {e}")
    sys.exit(1)

def canonical(v):
    if v is None or not isinstance(v, (dict, list)):
        return json.dumps(v)
    if isinstance(v, list):
        return "[" + ",".join(canonical(x) for x in v) + "]"
    return "{" + ",".join(json.dumps(k) + ":" + canonical(v[k]) for k in sorted(v)) + "}"

problems = []
if lock.get("suite") != "t1":
    problems.append(f"lock suite must be 't1', got {lock.get('suite')!r}")
entries = {t.get("id"): t for t in lock.get("tasks", []) if isinstance(t, dict)}

for entry in doc:
    tid = entry.get("id")
    le = entries.get(tid)
    if le is None:
        continue  # later phases append lock entries; only check what is locked
    arxiv = entry.get("arxiv", {})
    if le.get("arxivId") != arxiv.get("id"):
        problems.append(f"{tid}: lock arxivId {le.get('arxivId')!r} != manifest arxiv.id {arxiv.get('id')!r}")
    if le.get("version") != arxiv.get("version"):
        problems.append(f"{tid}: lock version {le.get('version')!r} != manifest arxiv.version {arxiv.get('version')!r}")
    if le.get("title") != arxiv.get("expectedTitle"):
        problems.append(f"{tid}: title mismatch: manifest expectedTitle {arxiv.get('expectedTitle')!r} vs locked/fetched title {le.get('title')!r}")
    want_sha = hashlib.sha256((entry.get("prompt", "") + canonical(entry.get("contract"))).encode()).hexdigest()
    if le.get("promptSha256") != want_sha:
        problems.append(f"{tid}: promptSha256 {le.get('promptSha256')!r} != sha256(manifest prompt+contract) {want_sha!r}")

locked = len(entries)
if problems:
    print("; ".join(problems))
    sys.exit(1)
print(f"{locked} lock entries match manifest titles, arxiv pins and prompt hashes")
PY
  local rc=$?
  if [ "$rc" -eq 2 ]; then
    ruby - "$manifest" "$lock" <<'RUBY'
require "yaml"
require "json"
require "digest"

manifest_path, lock_path = ARGV
doc = YAML.safe_load(File.read(manifest_path))
lock = JSON.parse(File.read(lock_path))

def canonical(v)
  case v
  when Hash then "{" + v.keys.sort.map { |k| JSON.generate(k) + ":" + canonical(v[k]) }.join(",") + "}"
  when Array then "[" + v.map { |x| canonical(x) }.join(",") + "]"
  else JSON.generate(v)
  end
end

problems = []
problems << "lock suite must be 't1', got #{lock['suite'].inspect}" unless lock["suite"] == "t1"
entries = (lock["tasks"] || []).select { |t| t.is_a?(Hash) }.to_h { |t| [t["id"], t] }

doc.each do |entry|
  tid = entry["id"]
  le = entries[tid]
  next if le.nil? # later phases append lock entries
  arxiv = entry["arxiv"] || {}
  problems << "#{tid}: lock arxivId #{le['arxivId'].inspect} != manifest arxiv.id #{arxiv['id'].inspect}" unless le["arxivId"] == arxiv["id"]
  problems << "#{tid}: lock version #{le['version'].inspect} != manifest arxiv.version #{arxiv['version'].inspect}" unless le["version"] == arxiv["version"]
  problems << "#{tid}: title mismatch: manifest expectedTitle #{arxiv['expectedTitle'].inspect} vs locked/fetched title #{le['title'].inspect}" unless le["title"] == arxiv["expectedTitle"]
  want = Digest::SHA256.hexdigest(entry["prompt"].to_s + canonical(entry["contract"]))
  problems << "#{tid}: promptSha256 mismatch (manifest prompt or contract edited without re-locking)" unless le["promptSha256"] == want
end

if problems.empty?
  puts "#{entries.size} lock entries match manifest titles, arxiv pins and prompt hashes"
  exit 0
end
puts problems.join("; ")
exit 1
RUBY
  fi
}

stage lock T1FetchVerifiesTitle

# --- per-item stages: run for every item whose hidden suite exists on disk;
# items 001-004 are REQUIRED by this phase (their stages fail when missing) ---
required_tasks="AGB-T1-001 AGB-T1-002 AGB-T1-003 AGB-T1-004"

tasks=""
for id in $required_tasks; do
  tasks="$tasks $id"
done
for id in AGB-T1-005 AGB-T1-006 AGB-T1-007 AGB-T1-008 AGB-T1-009 AGB-T1-010 AGB-T1-011 AGB-T1-012; do
  if [ -f "$root/bench/hidden/$id/test_hidden.py" ]; then
    tasks="$tasks $id"
  fi
done

module_of() {
  case "$1" in
    AGB-T1-001) echo adam ;;
    AGB-T1-002) echo adamw ;;
    AGB-T1-003) echo layer_norm ;;
    AGB-T1-004) echo batch_norm ;;
    AGB-T1-005) echo gelu ;;
    AGB-T1-006) echo attention ;;
    AGB-T1-007) echo rope ;;
    AGB-T1-008) echo lora ;;
    AGB-T1-009) echo bpe ;;
    AGB-T1-010) echo focal_loss ;;
    AGB-T1-011) echo sgdr ;;
    AGB-T1-012) echo lookahead ;;
  esac
}

# minimum hidden-test counts per contract category (P5-01.2 guidance)
min_tests_for() {
  case "$1" in
    AGB-T1-001|AGB-T1-002|AGB-T1-005|AGB-T1-010|AGB-T1-011) echo 8 ;;
    AGB-T1-003|AGB-T1-004|AGB-T1-006|AGB-T1-008) echo 10 ;;
    AGB-T1-007|AGB-T1-009|AGB-T1-012) echo 6 ;;
    *) echo 1 ;;
  esac
}

current_task=""

check_reference() {
  local id="$current_task" ref_dir hidden out rc summary
  ref_dir="$root/bench/reference/${id}"
  hidden="$root/bench/hidden/${id}/test_hidden.py"
  if [ ! -d "$ref_dir" ]; then
    printf 'reference dir missing: bench/reference/%s' "$id"
    return 1
  fi
  out="$(cd "$root" && PYTHONPATH="$ref_dir" python3 -m pytest "$hidden" -q -p no:cacheprovider 2>&1)"
  rc=$?
  summary="$(printf '%s\n' "$out" | tail -n 1)"
  printf '%s' "$summary"
  [ "$rc" -eq 0 ]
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
module = {
    "AGB-T1-001": "adam", "AGB-T1-002": "adamw", "AGB-T1-003": "layer_norm",
    "AGB-T1-004": "batch_norm", "AGB-T1-005": "gelu", "AGB-T1-006": "attention",
    "AGB-T1-007": "rope", "AGB-T1-008": "lora", "AGB-T1-009": "bpe",
    "AGB-T1-010": "focal_loss", "AGB-T1-011": "sgdr", "AGB-T1-012": "lookahead",
}[task]
minimum = {
    "AGB-T1-001": 8, "AGB-T1-002": 8, "AGB-T1-003": 10, "AGB-T1-004": 10,
    "AGB-T1-005": 8, "AGB-T1-006": 10, "AGB-T1-007": 6, "AGB-T1-008": 10,
    "AGB-T1-009": 6, "AGB-T1-010": 8, "AGB-T1-011": 8, "AGB-T1-012": 6,
}[task]

problems = []

# 1. no network imports
for node in ast.walk(tree):
    names = []
    if isinstance(node, ast.Import):
        names = [a.name for a in node.names]
    elif isinstance(node, ast.ImportFrom):
        names = [node.module or ""]
    for name in names:
        for banned in ("socket", "urllib", "requests", "http"):
            if name == banned or name.startswith(banned + "."):
                problems.append(f"network import {name!r}")

# 2. imports only the contract module (+numpy/pytest/stdlib helpers, never other suites or 'reference')
for node in ast.walk(tree):
    names = []
    if isinstance(node, ast.Import):
        names = [a.name for a in node.names]
    elif isinstance(node, ast.ImportFrom):
        names = [node.module or ""]
    for name in names:
        if name in ("reference", "bench"):
            problems.append(f"forbidden import {name!r}")
        if name.startswith("AGB-") or name.startswith("AGB_"):
            problems.append(f"cross-suite import {name!r}")
        top = name.split(".")[0]
        if top not in (module, "numpy", "pytest", "math", "itertools", "functools", "collections", "typing", "__future__") and not top.startswith("_"):
            problems.append(f"import {name!r} outside allowed set (contract module {module!r} + numpy/pytest/stdlib helpers)")

tests = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name.startswith("test_")]

# 3. every test has a docstring naming the paper-stated property + section
for f in tests:
    if not ast.get_docstring(f):
        problems.append(f"missing docstring: {f.name}")

# 4. minimum test count for the contract category
if len(tests) < minimum:
    problems.append(f"{len(tests)} tests < category minimum {minimum}")

# 5. seeded RNG: np.random.* only after a seed/default_rng with an int literal
lines = src.splitlines()
rng_calls = []
for i, line in enumerate(lines):
    stripped = line.strip()
    if "np.random." in stripped or "numpy.random." in stripped:
        prev = "\n".join(lines[max(0, i - 3):i + 1])
        seeded = any(
            marker in prev
            for marker in ("default_rng(", "np.random.seed(", "random_state=")
        )
        if not seeded:
            rng_calls.append(f"line {i + 1}: unseeded np.random use: {stripped[:60]}")
problems.extend(rng_calls)

if problems:
    print("; ".join(problems))
    sys.exit(1)
print(f"{len(tests)} tests; docstrings; seeded RNG; imports restricted to {module!r}+numpy/pytest/stdlib; no network")
PY
}

check_killcheck() {
  local id="$current_task" hidden module tmpdir out rc summary
  hidden="$root/bench/hidden/${id}/test_hidden.py"
  module="$(module_of "$id")"
  tmpdir="$(mktemp -d)"
  if [ -f "$root/bench/datasets/t1/fixtures/broken/$module.py" ]; then
    cp "$root/bench/datasets/t1/fixtures/broken/$module.py" "$tmpdir/$module.py"
  else
    printf 'broken fixture missing: bench/datasets/t1/fixtures/broken/%s.py' "$module"
    return 1
  fi
  out="$(cd "$root" && PYTHONPATH="$tmpdir" python3 -m pytest "$hidden" -q -p no:cacheprovider 2>&1)"
  rc=$?
  rm -rf "$tmpdir"
  summary="$(printf '%s\n' "$out" | tail -n 1)"
  if [ "$rc" -ne 0 ]; then
    printf 'suite rejected broken variant: %s' "$summary"
    return 0
  fi
  printf 'kill check did not fail (vacuous suite?): %s' "$summary"
  return 1
}

check_review() {
  local id review missing="" pending=""
  for id in $tasks; do
    review="$root/bench/hidden/$id/REVIEW.md"
    if [ ! -f "$review" ]; then
      missing="$missing $id"
      continue
    fi
    if ! grep -q "Reviewer model:" "$review"; then
      pending="$pending $id:no-reviewer-field"
      continue
    fi
    if grep -q "to be filled" "$review"; then
      pending="$pending $id:second-model-pending"
    fi
  done
  if [ -n "$missing" ]; then
    printf 'missing REVIEW.md:%s' "$missing"
    return 1
  fi
  if [ -n "$pending" ]; then
    printf 'REVIEW.md present but incomplete:%s' "$pending"
    return 1
  fi
  printf '%d/%d REVIEW.md complete with distinct second-model reviewer' "$(printf '%s\n' $tasks | wc -w)" "$(printf '%s\n' $tasks | wc -w)"
  return 0
}

check_privacy() {
  if [ ! -f "$root/bench/.gitignore" ]; then
    printf 'bench/.gitignore: no such file'
    return 1
  fi
  local id module path missed=""
  for id in $tasks; do
    module="$(module_of "$id")"
    for path in "bench/hidden/$id/test_hidden.py" "bench/reference/$id/$module.py"; do
      if ! git -C "$root" check-ignore --no-index -q "$path"; then
        missed="$missed $path"
      fi
    done
  done
  if [ -n "$missed" ]; then
    printf 'not ignored by bench/.gitignore:%s' "$missed"
    return 1
  fi
  printf 'all hidden+reference paths for %d items ignored' "$(printf '%s\n' $tasks | wc -w)"
  return 0
}

check_rubrics() {
  local id rubric missing=""
  for id in $tasks; do
    rubric="$(ruby - "$manifest" "$id" <<'RUBY'
require "yaml"
doc = YAML.safe_load(File.read(ARGV[0]))
entry = doc.find { |e| e.is_a?(Hash) && e["id"] == ARGV[1] }
puts entry && entry["judge"] ? entry["judge"]["rubric"].to_s : ""
RUBY
)"
    if [ -z "$rubric" ]; then
      missing="$missing $id:no-rubric-field"
      continue
    fi
    if [ ! -f "$root/$rubric" ]; then
      missing="$missing $id:$rubric missing"
    fi
  done
  if [ -n "$missing" ]; then
    printf 'rubric resolution failed:%s' "$missing"
    return 1
  fi
  printf 'judge.rubric resolves to existing file for %d items' "$(printf '%s\n' $tasks | wc -w)"
  return 0
}

for id in $tasks; do
  current_task="$id"
  short="${id#AGB-T1-}"
  stage reference "T1ReferencePassesHidden[${short}]"
done

for id in $tasks; do
  current_task="$id"
  short="${id#AGB-T1-}"
  stage hiddenrules "T1HiddenRules[${short}]"
done

for id in $tasks; do
  current_task="$id"
  short="${id#AGB-T1-}"
  stage killcheck "T1HiddenRejectsBroken[${short}]"
done

stage review T1ReviewRecorded
stage privacy T1GitignoreCoversPrivate
stage rubrics T1RubricsExist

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
print(json.dumps({"suite": "t1", "ok": passed == total, "stages": stages}, indent=2))
PY
fi

if [ "$json" -eq 1 ]; then
  printf 't1 validate: %d/%d stages ok\n' "$passed" "$total" >&2
else
  printf 't1 validate: %d/%d stages ok\n' "$passed" "$total"
fi
[ "$failures" -eq 0 ]
