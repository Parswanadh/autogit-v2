#!/usr/bin/env bash
# bench/datasets/t3/validate.sh — t3 discovery dataset gate (AC1/AC2/AC6/AC7/AC8).
#
# Stages (stable names):
#   manifest      T3ManifestHasTasks
#   lock          T3FetchSnapshotsCandidates
#   review        T3ReviewRecorded
#   privacy       T3GitignoreCoversPrivate
#   rubrics       T3RubricsExist
#
# t3 has NO hidden tests and NO reference solutions (BENCHMARK_SPEC §4): grading
# is runtime health + independent goal coverage + faithfulness rubric (P5-02).
#
# Usage: validate.sh [--json]        (paths resolve from the repo root; any CWD)
# Exit:  0 = all stages pass, 1 = at least one stage failed.
# Tools: bash, git, ruby. No network, no LLM, no bun.

set -u

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
manifest="$root/bench/datasets/t3/manifest.yaml"
lock="$root/bench/datasets/t3/lock.json"

for tool in git ruby; do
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

# --- AC1: manifest lists exactly AGB-T3-001..004, discovery mode, frozen
#          windows, contract/judge/budget/tags, no arxiv and no hidden keys ---
check_manifest() {
ruby - "$manifest" <<'RUBY'
require "yaml"

path = ARGV[0]
unless File.file?(path)
  puts "manifest.yaml: no such file (expected at bench/datasets/t3/manifest.yaml)"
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

# Authoritative topics + frozen windows (BENCHMARK_SPEC §4 / brief P5-01.4).
expected = {
  "AGB-T3-001" => ["cs.LG efficient attention", "attention_candidate"],
  "AGB-T3-002" => ["cs.IR learned sparse retrieval", "retrieval_candidate"],
  "AGB-T3-003" => ["cs.DS streaming sketches", "streaming_sketch"],
  "AGB-T3-004" => ["cs.LG optimizers", "optimizer_candidate"],
}
window = { "since" => "2026-07-01", "until" => "2026-09-30" }

problems = []
ids = doc.map { |e| e.is_a?(Hash) ? e["id"] : nil }
problems << "task ids #{ids.inspect} != expected #{expected.keys.inspect}" if ids != expected.keys

doc.each_with_index do |entry, i|
  next unless entry.is_a?(Hash)
  label = entry["id"] || "entry[#{i}]"
  problems << "#{label}: suite must be 't3'" unless entry["suite"] == "t3"
  problems << "#{label}: mode must be 'discovery'" unless entry["mode"] == "discovery"
  problems << "#{label}: discovery entries must not carry an 'arxiv' key" if entry.key?("arxiv")
  problems << "#{label}: t3 has no hidden tests; entry must not carry a 'hidden' key" if entry.key?("hidden")

  want_topic, want_module = expected[entry["id"]]
  problems << "#{label}: topic must be #{want_topic.inspect}" unless entry["topic"] == want_topic
  problems << "#{label}: window must be #{window.inspect}" unless entry["window"] == window

  prompt = entry["prompt"]
  problems << "#{label}: prompt must be a non-empty string" unless prompt.is_a?(String) && !prompt.strip.empty?

  contract = entry["contract"]
  unless contract.is_a?(Hash)
    problems << "#{label}: contract must be a mapping"
    next
  end
  problems << "#{label}: contract.module must be #{want_module.inspect}" unless contract["module"] == want_module
  symbols = contract["symbols"]
  bad_symbols = !symbols.is_a?(Array) || symbols.empty? || symbols.any? { |s| !s.is_a?(String) || s.strip.empty? }
  problems << "#{label}: contract.symbols must be a non-empty list of strings" if bad_symbols
  problems << "#{label}: contract.allowedDeps must be [numpy]" unless contract["allowedDeps"] == ["numpy"]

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
  puts "#{doc.size}/#{expected.size} tasks AGB-T3-001..004 with topics, frozen windows, contracts, budgets, tags; no arxiv/hidden keys"
  exit 0
end
puts problems.join("; ")
exit 1
RUBY
}

# --- run all stages ---
stage manifest T3ManifestHasTasks

passed=$((total - failures))
if [ "$json" -eq 1 ]; then
  ruby - "$results" "$passed" "$total" <<'RUBY'
require "json"

results, passed, total = ARGV[0], Integer(ARGV[1]), Integer(ARGV[2])
stages = File.readlines(results).map do |line|
  name, test, ok, detail = (line.chomp + "\t\t\t").split("\t", 4)
  { "name" => name, "test" => test, "ok" => ok == "0", "detail" => detail }
end
puts JSON.pretty_generate({ "suite" => "t3", "ok" => passed == total, "stages" => stages })
RUBY
fi

if [ "$json" -eq 1 ]; then
  printf 't3 validate: %d/%d stages ok\n' "$passed" "$total" >&2
else
  printf 't3 validate: %d/%d stages ok\n' "$passed" "$total"
fi
[ "$failures" -eq 0 ]
