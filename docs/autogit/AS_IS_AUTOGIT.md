# AutoGIT — As-Is System Analysis (end to end)

Status: reference document for the opencode-v2 port. Describes what the current AutoGIT repository actually does, verified against source at commit `e8692ad` (2026-10-04). Line references are `path:line` in this repo.

Sources: direct reading of `src/langraph_pipeline/{workflow_enhanced,nodes,state}.py`, `config.yaml`, project docs, plus two delegated deep reads (Gemini 3.8 Flash via `agy`, Muse Spark 1.3 via `opencode`), each spot-checked against source. Claims marked **(verified)** were re-read by hand.

---

## 1. What AutoGIT is

One sentence: **turn an idea, topic, or arXiv paper into a runnable, tested repository and publish it to GitHub**, using research, a multi-perspective debate, code generation, and a test → diagnose → fix loop.

There are two implementations in this repo:

| Surface | Location | Status | Notes |
|---|---|---|---|
| **Python LangGraph pipeline** (canonical behaviour) | `src/` (56k LOC; `nodes.py` alone is 11,047 lines) | Most complete; source of truth for this port | Entry `src/langraph_pipeline/workflow_enhanced.py::run_auto_git_pipeline` (`:2474`); CLIs `auto_git_cli.py`, `auto_git_interactive.py`, `autogit_integrated_cli.py` |
| **Next.js BYOK web studio** | `website/` | Browser-only port of a simplified 19-stage flow | OpenRouter `:free` models only (regex-enforced, localhost blocked), WebCrypto key store, **heuristic static checks only — generated code is never executed** (`website/lib/workflow/astValidator.ts`), GitHub Git Data API publisher (single atomic commit), JSZip export. See `PROJECT.md` |

Other directories (`collab_editor/`, `ecommerce_core.py`, `saas_platform_ox_alpha.py`) are side prototypes unrelated to the pipeline.

---

## 2. End-to-end flow (Python pipeline)

Graph defined in `build_workflow()` (`workflow_enhanced.py:2254-2416`) **(verified)**. Every node is wrapped by `_with_execution_policy` (`:1723`).

```
requirements_extraction → research → generate_perspectives → problem_extraction
      → solution_generation → critique → consensus_check ─┬─ continue → solution_generation   (debate loop)
                                                          └─ select   → solution_selection
solution_selection → architect_spec → code_generation → code_review_agent → code_testing → feature_verification
feature_verification ─┬─ fix     → strategy_reasoner → code_fixing
                      └─ publish → smoke_test
code_fixing ─┬─ review     → code_review_agent   (first fix cycle, if fix_review_required)
             ├─ retest     → code_testing
             ├─ smoke      → smoke_test          (no_errors_to_fix | fixing_failed | fixing_error)
             └─ regenerate → code_generation     (fix_stagnated)
smoke_test ─┬─ fix  → strategy_reasoner   (failed and budget left)
            └─ eval → pipeline_self_eval
pipeline_self_eval ─┬─ fix     → strategy_reasoner
                    └─ publish → goal_achievement_eval
goal_achievement_eval ─┬─ fix     → strategy_reasoner
                       └─ publish → git_publishing → END
```

Routing is driven by **string `current_stage` values** written by nodes plus a few booleans (`tests_passed`, `correctness_passed`, `_loop_detection_state`). Router functions: `should_continue_debate` (`:347`), `should_fix_code` (`:410`), `_after_fixing` (`:2322`), `_after_smoke_test` (`:2352`), `should_regen_or_publish` (`:380`), `_goal_eval_route` (`:2387`).

Global escape hatch: when the loop detector sets `_loop_detection_state == "hard_limit"`, **every router forces the "publish/select" branch** (`:350, :383, :413, :2389`).

---

## 3. Node-by-node behaviour

Model "profiles" (`fast`, `balanced`, `powerful`, `reasoning`, `research`) are defined in `src/utils/model_manager.py:552` (`CLOUD_CONFIGS`, ordered candidate lists per profile); `get_fallback_llm(profile)` (`:989`) wraps the fallback chain. `config.yaml:53-157` holds the older local-Ollama model and persona settings.

| # | Node (`nodes.py` line) | What it does | LLM calls (profile) | Output written | Stage values |
|---|---|---|---|---|---|
| 1 | `requirements_extraction` (878) | Decompose idea → structured requirements JSON (`project_type, complexity, core_components[], key_features[], data_flow, external_deps[], test_scenarios[{name,input,expected}], success_criteria, risk_areas[]`) + `detected_language` | 1 (`fast`) | `requirements`, `complexity_override` | `requirements_extracted`, `requirements_skipped`, `requirements_extraction_failed` |
| 2 | `research` (1040) | 5-tier fallback: SOTAResearcher → Perplexica → Groq compound-beta → SearXNG ExtensiveResearcher → arXiv+DuckDuckGo. Optional HEAD-check of top-5 arXiv citations | 0–2 (`research`) | `research_context{papers,web_results,implementations}`, `related_work_summary` | `research_complete`, `research_failed`, `research_skipped` |
| 3 | `generate_perspectives` (1612) | Intended: dynamic 2–7 expert roles. Actual: falls back to 3 static experts (ML Researcher, Systems Engineer, Applied Scientist) | 0 in practice | `perspectives`, `dynamic_perspective_configs` | `perspectives_default` (always), `perspectives_generated` (dead) |
| 4 | `problem_extraction` (1739) | Intended: extract 3–5 novel problems from research and pick one. Actual: short-circuits to `"Build {idea}"` whenever `requirements` exists | 0 in practice (2 `fast` in dead branch) | `problems`, `selected_problem` | `problems_extracted`, `problem_extraction_failed` |
| 5 | `solution_generation` (1965) | Each perspective proposes a solution in parallel (`approach_name, key_innovation, architecture_design, implementation_plan[], expected_advantages[], potential_challenges[], novelty_score, feasibility_score`) | P parallel (`balanced`) | appends `DebateRound`, `current_round+1` | `solutions_generated`, `solution_generation_failed` |
| 6 | `critique` (2183) | Each perspective critiques every other proposal (`overall_assessment, strengths, weaknesses, concerns, suggestions, feasibility_score, recommendation: accept/revise/reject`), 180 s cap per call | P×(P−1) parallel (`reasoning`) | appends the critiqued round | `critiques_complete`, `critique_failed`, `no_debate_rounds` |
| 7 | `consensus_check` (2460) | `score = mean(accept=1, revise=0.5, reject=0)`; stop if `score ≥ min_consensus_score` (default 0.7) or `current_round ≥ max_debate_rounds` **(verified)**. Default rounds differ by entry point: 2 in `create_initial_state` (`state.py:289`), 5 in `run_auto_git_pipeline` (`workflow_enhanced.py:2479`); the port pins 2 | 0 | — | `consensus_reached`, `max_rounds_reached`, `continue_debate`, `no_debate_rounds` |
| 8 | `solution_selection` (2516) | LLM judge picks best proposal by name; fallback `argmax(novelty+feasibility)` | 1 (`reasoning`) | `final_solution`, `selection_reasoning` | `solution_selected`, `selection_failed` |
| 9 | `architect_spec` (3049) | File-by-file blueprint (`files[{name,purpose,key_classes,key_functions,imports_from_project,external_deps}], data_flow, key_algorithms[{pseudocode}], entry_point_behavior, expected_output, test_scenarios`). Hard rules: flat layout, absolute imports, no stdlib-shadowing filenames, main.py must print visible output, no external services. 600 s, then 300 s retry, then deterministic 4-file fallback spec | 1–2 (`balanced`→`fast`) | `architecture_spec`, `_architecture_spec_text`, `repo_map` | `architect_spec_complete` (always) |
| 10 | `code_generation` (3331) | Optional planner + API-contract call, then **one LLM call per file** (non-py parallel, `.py` in topological order), with README/stub/truncation regeneration, then ~10 deterministic repair passes (shadow files, relative→absolute imports, requirements rebuild from AST, cross-file import repair, circular-import detection, fuzzy name fixes) and test_main.py generation | 2 + N files + retries (`powerful`), test gen (`balanced`) | `generated_code{files}` | `code_generated`, `code_generation_failed` |
| 11 | `code_review_agent` (5394) | Up to 3 review→fix iterations; 20-item checklist (TRUNCATED, MISSING_ENTRY_POINT, STUB_BODY, CIRCULAR_IMPORT, SHAPE_MISMATCH, …) returning JSON issues; fixer rewrites affected files in parallel | ≤3 review (`powerful`) + ≤3N fix (`balanced`) | updated `generated_code` | `code_reviewed`, `code_review_failed` |
| 12 | `code_testing` (5863) | Temp dir + cached venv (`data/test_env_cache`) + pip install + EnhancedValidator per file (mypy/bandit/ruff → quality score) + full test suite (300 s) + 13 static detectors (A–M: API_MISMATCH, SELF_METHOD_MISSING, UNINITIALIZED_ATTR, SIGNATURE_MISMATCH, SHADOW_FILE, …) + optional Docker run + optional LLM output judge. `passed = env ∧ deps ∧ syntax ∧ imports ∧ avg_quality≥65 ∧ no execution errors` | 0–1 (`fast` judge) | `test_results{execution_errors, verification_state, …}`, `tests_passed` | `testing_complete`, `testing_skipped`, `testing_failed` |
| 13 | `feature_verification` (7497) | `FeatureVerifier` generates `feature_tests.py` from `requirements.key_features`, runs it in venv (90 s), parses PASS/FAIL/ERROR JSON; critical fail or pass_rate<50% → `tests_passed=False` | 1 delegated | `test_results.feature_verification`, adds `feature_tests.py` to the deliverable | `feature_verification_complete/_skipped/_failed` |
| 14 | `strategy_reasoner` (7711) | Root-cause analysis → `fix_strategy{root_cause_analysis, failure_category, overall_strategy, confidence, file_instructions{file:{action,reason,specific_instructions}}}`. Circuit breaker suppresses an error seen ≥3 times; strategy hash dedup escalates repeats to "regenerate targeted"; optional web search for API errors | 1 (`reasoning`) | `test_results.fix_strategy`, strategy history | `strategy_ready`, `strategy_pass_through`, `strategy_fallback` |
| 15 | `code_fixing` (8129) | 12+ deterministic pre-fixers (requirements sanitization, stdlib-shadow deletion, missing stdlib imports, emoji/encoding, relative imports, missing main guard, …), error-pattern DB, then parallel per-file LLM patches (semaphore 4, 300 s × 3 retries), compile-gate with rollback; oscillation fingerprints | 0..#files (`powerful` or `fast` by category) | `generated_code`, `fix_attempts+1` | `code_fixed`, `fixes_applied`, `no_errors_to_fix`, `fixing_failed`, `fixing_error` |
| 16 | `smoke_test` (10661) | Fresh project dir, venv, pip install, `python main.py` (30 s) and `pytest test_main.py` (60 s); output heuristics downgrade "exit 0 but printed Traceback". **A timeout of main.py counts as a pass** ("likely a server") **(verified `:10617`)** | 0 | `smoke_test{passed, steps[]}`, `tests_passed` | `smoke_test_passed/_failed/_skipped/_error` |
| 17 | `pipeline_self_eval` (9710) | LLM-as-judge: 0–10 on completeness, correctness, alignment, code_quality; `needs_work` if overall < 7 **(verified `:9923`)**, max 5 evals; smoke failure forces score ≤ 5 | 1 (`powerful`) | `self_eval_score`, `test_results.self_eval_fixes` | `self_eval_approved`, `self_eval_needs_regen` |
| 18 | `goal_achievement_eval` (10003) | Per-requirement `implemented/partial/missing` against a pinned requirement list; approve if ≥ 80 % implemented; capped at 60 % if runtime failed; `MAX_GOAL_EVAL = 5` **(verified)**; writes `GOAL_REPORT.md` into the deliverable | 1 (`powerful`) | `goal_eval_report` | `goal_eval_approved`, `goal_eval_needs_work` |
| 19 | `git_publishing` (10776) | If gates pass and `auto_publish`: PyGithub `create_repo(public)` then **one `create_file` commit per file** **(verified `:10973-11006`)**, repo name `autogit-<approach>-<YYYYMMDD>`; otherwise save to `output/<approach>/<timestamp>/`. Token from `GITHUB_TOKEN` | 0 | `github_url` or `output_path` | `published`, `saved_locally`, `saved_locally_tests_failed`, `saved_locally_after_error`, `publishing_failed`, `no_files`, `save_failed` |

### 3.1 Execution wrapper (`_with_execution_policy`, `workflow_enhanced.py:1723-2251`)

For every node, in order:

1. Fan-out caps (≤ 6 perspectives/proposals/critiques).
2. Artifact fingerprint; **result cache**: if the generated files are unchanged, reuse the node's previous result (even a failure).
3. Trust/HITL policy: high-risk nodes (`git_publishing, code_testing, smoke_test, code_fixing, code_generation`) blocked in `constrained/untrusted` mode unless approved.
4. Resource gate (CPU 98 %, RAM 95 %, free RAM 0.5–1.5 GB) — effectively advisory.
5. Hard timeout per node (`_NODE_EXECUTION_POLICY`, `:461-658`): e.g. code_generation 480 s soft / 1500 s hard, code_testing 360/900, research 120/300.
6. Budget report, AVO lineage/supervisor hooks.
7. Loop detection (`:962`): per-node visit caps (`code_fixing` 14, `smoke_test` 10, evals 8, debate 8–10) and oscillation detection → one-way `hard_limit`.
8. Pipeline todo ledger (`:1384`): 9 gates (GATE-REQUIREMENTS … GATE-PUBLISH) plus per-requirement todos.
9. State compaction/offload when failure signatures repeat.
10. Fix stagnation: two `code_fixing` passes with unchanged runtime artifact → `fix_stagnated` → regenerate.

Correctness gate (`_derive_correctness_snapshot`, `:834`): `hard_failures = test_results.execution_errors`; `correctness_passed = tests_passed ∧ no hard failures`. Publish eligibility (`_apply_quality_contract`, `:897`): `correctness_passed ∧ ¬self_eval_unverified ∧ ¬goal_eval_unverified`.

### 3.2 State

`AutoGITState` is a `TypedDict` with ~100 keys (`state.py:88-232`) spanning input, research, debate, code, tests, strategy history, loop telemetry, todos, publish, ops policy. Several append-only lists use `operator.add` reducers. Nodes also write ≥9 keys that are **not declared** (`_last_failure_signature`, `_fix_stagnation_streak`, `_node_result_cache`, `strategy_reasoner_hint`, `quality_gate`, `final_success`, …); `state.py:208-209` itself notes LangGraph silently drops undeclared keys, which previously caused `fix_review` to never run.

### 3.3 Supporting subsystems

| Subsystem | Where | What it does |
|---|---|---|
| LLM routing | `src/utils/model_manager.py`, `src/llm/{hybrid_router,multi_backend_manager,semantic_cache,free_tier_optimizer,consensus_selector}.py` | Ollama/OpenRouter/Groq/OpenAI profiles, VRAM-aware model caching, fallback chains, semantic response cache, free-tier gating, 429 handling |
| Research | `src/research/{extensive_researcher,searxng_client}.py`, `src/utils/web_search.py`, `src/scraper/*` | arXiv API, DuckDuckGo, SearXNG, Tavily quota, rate limits + circuit breakers, scraper cache (`data/scraper_cache.db`) |
| Validation / sandbox | `src/utils/{code_executor,docker_executor,code_validator,enhanced_validator,feature_verifier,incremental_compiler,traceback_parser,error_pattern_db}.py`, `src/utils/validation/*` | venv creation and caching, pip install, mypy/ruff/bandit, Docker sandbox, traceback parsing, 12 regex auto-fix patterns |
| Memory / learning | `src/agents/memory/hierarchical_memory.py`, `src/knowledge_graph/*`, `data/memory/codegen_errors.jsonl`, `data/lineage.db` | Error lessons injected into codegen/review prompts; lineage store; knowledge-graph pattern learner (largely unused by the main path) |
| Checkpointing | `src/langraph_pipeline/local_checkpointer.py`, `src/state_management/*` (Redis client, event stream) | SQLite/JSON checkpoints, time-travel (added in commit `39fc61b`) |
| Observability | `src/utils/{structured_logging,pipeline_tracer,metrics}.py`, `src/analytics/*`, `src/tui/*`, `website/app/api/events` | Rich console, JSON traces, TUI monitor, SSE bridge to the website |

---

## 4. Verified defects and structural pain points

Ranked by impact on the port's design. Each one is a reason to change architecture, not just a bug to re-fix.

| # | Problem | Evidence | Port decision |
|---|---|---|---|
| P1 | **Stringly-typed routing on a 100-key shared dict.** Undeclared keys silently dropped; stage strings drift (`final_success` requires exactly `"saved_locally"` while publishing emits `saved_locally_tests_failed` etc. → always `needs_attention`) | `state.py:208-209`; `workflow_enhanced.py:919-920` | Typed per-node artifacts validated by schema; routers are pure functions over typed results |
| P2 | **Ghost modules / dead branches hide behaviour.** Research tiers 1–2 import modules that are not in the repo (`src/research/sota_researcher.py`, `perplexica_client.py`); `generate_perspectives` imports missing `src/agents/dynamic_spawner.py`, so perspectives are always the static 3 | `nodes.py:1083-1086, 1125-1128, 1643`; `git ls-files src/research` lists only 2 files **(verified)** | One implementation per capability, no silent `try/except ImportError` fallbacks; missing capability = startup error |
| P3 | **Research does not influence the problem.** `problem_extraction` returns `"Build {idea}"` whenever `requirements` exists (always), so research context and open problems never reach the debate's problem statement | `nodes.py:1748-1768` **(verified)** | Problem framing explicitly consumes the research dossier; tested |
| P4 | **Debate rounds stored twice.** `critique` returns `[updated_round]` into an `operator.add` reducer, so each round appears once without and once with critiques; selection sees duplicate proposals | `state.py:108`, `nodes.py:2445-2451` **(verified)** | Debate state is an explicit list of rounds keyed by round number |
| P5 | **Fragile JSON-from-text parsing everywhere** (strip fences, `<think>`, trailing commas, regex brace extraction, fallback defaults). Fallback defaults silently change behaviour (e.g. selection picks proposal #1 on empty-name substring match) | `nodes.py:2593-2597`, `:5475-5516`, `:7929-7962` | Agents return results through a schema-validated `submit_*` tool; invalid input is rejected back to the model |
| P6 | **One-LLM-call-per-file codegen with regex fence extraction** plus ~10 deterministic "repair" passes that rewrite imports and append stubs (`raise NotImplementedError`, `class X: pass`), which then trigger skeleton detectors downstream | `nodes.py:4071-4078`, `:4797-4886`, `:8818-8866` | Coding agent edits a real workspace with file tools and runs tests itself; deterministic fixers limited to a small, tested set |
| P7 | **Slow back half**: repeated venv creation and pip installs, 300–1500 s timeouts, review/test/fix loops of up to 14 visits per node | `PIPELINE_DELAY_ROOT_CAUSE_REPORT.md`; `_LOOP_NODE_HARD_LIMITS` `:661-674` | `uv`-based cached environments keyed by lockfile hash; budgets in tokens, cost and wall clock; bounded fix loop with stagnation escalation |
| P8 | **Loop guard publishes unverified code.** On `hard_limit` every router takes the publish path; result cache reuses a previous failure without re-running | `workflow_enhanced.py:350, 383, 413, 2389, 1832-1855` | Budget exhaustion ends the run as `needs_attention`, never as publish; publish has its own independent gate |
| P9 | **Weak test signal.** Main-process timeout counts as smoke pass; feature tests are LLM-written after the code; tests_passed is overwritten by several nodes | `nodes.py:10617-10620`, `:7591-7598`, `:10721-10725` | Acceptance tests written **before** code from pinned requirements and frozen (coder cannot edit them); timeouts are failures unless the spec declares a server |
| P10 | **Deliverable pollution**: `GOAL_REPORT.md`, `feature_tests.py`, `RESEARCH_REPORT.md` injected into the published repo | `nodes.py:10311-10331`, `:7684`, `:4569-4577` | Pipeline artifacts live in the run directory; repo contents are explicitly packaged |
| P11 | **Publishing**: public repo by default, N commits (one per file), no README/LICENSE/.gitignore guarantees, name diverges from local dir | `nodes.py:10973-11006` | Workspace is a git repo from the start; publish = `git push` of a reviewed commit; private by default; HITL approval |
| P12 | **Platform fragility**: Python 3.14 WMI import hang, Windows-only encoding branches, VRAM thrashing with local models | `CRITICAL_BUG_REPORT.md`, `claude.md` | Host runtime is Bun/TypeScript; Python only inside the generated project's sandbox |
| P13 | **Custom infrastructure that a harness already provides**: model routing, retries, checkpoints, compaction, event streaming, TUI, permissions, subagent spawning | `src/llm/*`, `src/state_management/*`, `src/tui/*`, `local_checkpointer.py` | Use opencode v2 primitives (see PRD §5) |

---

## 5. Behaviour contract to preserve in the port

These are the product behaviours the port **must** reproduce (or deliberately improve). Everything else in the current code is implementation detail.

1. Inputs: free-text idea, topic, or arXiv ID/URL; optional extra requirements; options for debate rounds, consensus threshold, web research on/off, publish mode.
2. Requirements decomposition into structured fields with a **pinned, ID'd requirement list** used later by goal evaluation.
3. Research with citations from arXiv (verified IDs), code search, and web; a summary that downstream stages actually use.
4. Multiple expert perspectives (default 3, dynamic up to 6) proposing solutions in parallel; cross-critique; consensus score `mean(accept=1, revise=.5, reject=0)`; threshold 0.7; max 2 rounds by default (the old CLI entry used 5).
5. Judge selection with deterministic fallback.
6. Architecture spec with file manifest, interfaces, algorithms (pseudocode), entry-point behaviour, expected output, and test scenarios; enforced rules: no stdlib/package-shadowing filenames, no circular imports, runnable `main` with visible output, no external services for the demo, no interactive `input()`.
7. Code generation → review → verification (install, static checks, run entry point, run tests, per-requirement checks) → diagnose → fix loop with strategy dedup/escalation, stagnation detection, and a bounded budget.
8. Two evaluations before publish: holistic quality score (0–10, threshold 7) and per-requirement goal coverage (≥ 80 %), both capped when runtime checks fail.
9. Publish gate: runtime correctness ∧ both evaluations verified; otherwise save locally with a report.
10. Human-in-the-loop option for high-risk actions (publish, code execution).
11. Free-tier-only model policy as an option (from the website studio).
12. Full run telemetry: per-stage timing, model, tokens/cost, attempts, outcome; resumable runs.
