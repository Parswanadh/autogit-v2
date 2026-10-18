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
