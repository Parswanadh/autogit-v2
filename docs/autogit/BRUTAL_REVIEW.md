# Brutal review of AutoGIT (as of commit e8692ad, 2026-10-04)

Scope: the Python LangGraph pipeline (`src/`) and the Next.js BYOK studio (`website/`). Every claim below was checked against code or by running something today. Ratings are out of 10.

## Overall: **2.5 / 10** — a strong idea wrapped in a prototype whose real outputs mostly do not run

AutoGIT has a genuinely good product thesis and a lot of effort behind it. But when its most recent recorded outputs are executed, **1 of 10 runs cleanly**; the code that decides "success" is largely unmeasured or self-graded; and the documentation claims far more than the code delivers.

## Measured today: do AutoGIT's outputs run?

Source: `github.com/Parswanadh/auto-git-pipeline-runs` ("raw, unedited outputs" of 27 runs, Feb 22–26 2026; its own README calls the pipeline "production-grade" and lists pass 27 as "Crashes (SQL mismatch)"). Each of the 10 latest passes was run in a fresh Python 3.12 venv with its own `requirements.txt`, `python main.py`, 60 s timeout, network off at run time.

| Pass | Project | Result |
|---|---|---|
| 18 | aspect-sentiment LSTM/transformer | crash: `ModuleNotFoundError: tqdm` (missing from requirements) |
| 19 | todo CLI with palette selector | `--help` works; `add` and `list` crash: `'CliApp' object has no attribute 'add_task'` |
| 20 | cli_todo_app | published folder is **empty** |
| 21 | PBKDF2 key-rotation vault | crash: `'Vault' object has no attribute '_metadata'` |
| 22 | local password manager | **runs** (exit 0, 34 lines of demo output) |
| 23 | AEAD vault | crash: `EOFError` (demo calls `input()`, which the prompts forbid) |
| 24 | websocket terminal layer | crash: `'Database' object has no attribute 'connect'` |
| 25 | multi-room chat | crash: same `Database.connect` API mismatch |
| 26 | JWT/E2EE websocket framework | crash: local `jwt.py` shadows the library → circular import (requirements also list the wrong `jwt` package) |
| 27 | connection pooling | crash: `RuntimeError: Database error while loading rooms` |

**1 / 10 working.** The failure classes are exactly the ones the pipeline has dedicated detectors and fix loops for (API mismatch, shadow files, interactive input, missing deps), which means those defences were not effective in practice — and the pipeline still published.

Earlier output (Dec 29 2025): repos such as `auto-git-moe-4gb-vram-20251230-021045`, `auto-git-linear-transformer-state-…`, `auto-git-hybrid-cnn-transformer-…` were published **publicly** with `model.py` and `train.py` at **0 bytes**. Consider making these private or deleting them; they are visible on your profile.

The Python code has changed since February (fixes labelled S20–S26), so current behaviour may be better — but nothing in the repository measures it, which is the core problem.

## Scorecard

| Dimension | Score | Verdict |
|---|---|---|
| Product idea | **8** | Research → debate → code → verify → publish is differentiated and useful; paper-to-code is an active research area. This is the asset worth keeping. |
| Architecture | **3** | One 11,047-line `nodes.py`; a ~100-key untyped shared dict; routing by string `current_stage`; LangGraph used as a while-loop around guards stacked on guards. |
| Reliability | **2** | Research tiers 1–2 import modules that do not exist; perspectives are always the static 3 (missing `dynamic_spawner`); problem framing ignores research; debate rounds are stored twice; loop guards end by publishing. |
| Honesty of verification (Python) | **4** | It does run generated code (real venv, pytest, smoke run) — the best part of the system. But a `main.py` timeout counts as a pass, feature tests are LLM-written after the code, and LLM self-scores gate publishing. |
| Honesty of verification (website) | **1** | Nothing is executed. "Feature verification" counts a requirement as met whenever the code defines *any* symbol (`if (matched \|\| allSymbols.length > 0)`, `website/lib/workflow/engine.ts`), so it reports ~100 % for any non-empty output. The "smoke test" only checks for a `__main__` guard; the "strategy reasoner" stage logs a line and does nothing; the health index uses a default docstring coverage of 85. |
| Tests | **3** | 682 website tests and 193 Python tests pass (run today, < 20 s total). They test utilities and a simulated engine. Coverage of the pipeline core measured today: `nodes.py` **8 %**, `workflow_enhanced.py` **8 %**. "654/654 E2E tests" badges describe tests of a browser simulation, not of generated code working. |
| Measured output quality | **1** | 1 of the 10 latest recorded outputs runs (table above). In-repo evidence is thinner still: `logs/` holds two traces with only a `pipeline_start` event; `PROGRESS.md:791` admits no proof of real end-to-end regression runs; "document success rate" is unchecked in `BUILD_STATUS_TODO.md`. |
| Maintainability | **2** | Docstrings contradict code (self-eval threshold 6 vs 7, goal-eval loops 2 vs 5, review rounds 2 vs 3); dozens of `S22 FIX`/`V14 FIX` patches; two divergent implementations of the same pipeline (Python and TypeScript); unrelated prototypes at the repo root (`saas_platform_ox_alpha.py`, `ecommerce_core.py`, `collab_editor/`). |
| Documentation | **3** | Plenty of it (≈30 Markdown reports) but it reads as status theatre: "~92 % complete", "100 % E2E pass", patent strategy and competitive analyses for a system without a measured success rate. |
| Multi-agent debate | **4** | Real parallel proposals and cross-critiques, but static personas, a simplistic consensus mean, selection by name substring (an empty name selects proposal #1), and duplicated rounds. |
| Cost/latency engineering | **3** | Repeated venv installs, 300–1500 s timeouts, 6–12 model fallback cascades; most effort went into surviving free-tier rate limits instead of measuring output quality. |

## The five root causes

1. **No ground truth.** Nothing in the repo measures whether generated repositories work against an independent oracle, so every improvement was judged by the system's own (LLM or heuristic) graders. That is why scores went up while reliability did not.
2. **Self-grading everywhere.** Tests written after code by the same model, LLM judges scoring their own pipeline's output, and the website's heuristics all reward looking finished over being correct.
3. **Defensive fallbacks instead of failures.** Missing modules, unparseable JSON, timeouts, and loop limits all degrade silently into "continue" or "publish". Bugs became invisible rather than fixed.
4. **Home-built infrastructure.** State management, retries, model routing, checkpointing, loop detection, TUI, and SSE bridges absorbed the effort that should have gone into the product loop. Each layer added new failure modes (dropped state keys, cache reuse of failures).
5. **Agent churn without a gatekeeper.** The history shows many AI-authored sessions adding features, reports, and patches without a fixed acceptance bar. Volume replaced verification.

## What is genuinely good and must survive

- The product loop and its stage breakdown (AS_IS §5 behaviour contract).
- Real execution of generated code in a venv with timeouts (Python side).
- The domain knowledge encoded in prompts and detectors: flat layout and absolute imports, stdlib-shadowing filenames, circular imports, stub detection, "main must print visible output", no interactive `input()`, requirements sanitisation. These rules came from real failures.
- Pinned requirements for goal evaluation (S20) — the right instinct.
- The failure-signature, stagnation, and strategy-dedup ideas.

## What this means for the rebuild

The opencode v2 port fixes most of the *infrastructure* problems by deleting them. It will not fix the root causes unless these rules hold:

1. The benchmark with hidden tests (BENCHMARK_SPEC) exists **before** the pipeline is tuned, and every change is judged by it.
2. Acceptance tests are written before code against frozen interfaces, and the code writer cannot edit them.
3. Failures are failures: no silent fallbacks, no timeout-as-pass, budget exhaustion never publishes.
4. One implementation of the pipeline. The website studio is retired or rebuilt later as a client of the same engine.

## Rating of the replacement plan (honest self-assessment)

**7 / 10.** Strong on isolation, determinism, resumability, and measurement. Weak points: it is large for a solo developer (70 tasks); opencode v2 is pre-release (Effect 4 release candidate) and will move under us; several v2 API shapes (default plugin loading, typed RPC from the CLI, error text for failed child sessions) are unconfirmed until the P0-08/P1-14 spikes. Mitigations are in the PRD (pinned upstream SHA, host adapter, spikes before dependent work), but expect the first two phases to surface surprises.
