# AutoGIT

AutoGIT aims to turn an idea or an arXiv paper into a small Python project with working tests. Several AI agents research the problem, debate how to solve it, write the tests first, and then write the code.

It is a TypeScript rebuild of my earlier [Python version](https://github.com/Parswanadh/AutoGIT), built on top of [opencode](https://github.com/anomalyco/opencode).

> **Status: in progress.** The stages are built and tested one by one, but only the first one is connected to the live engine. `autogit pipeline run` starts a run and then stops, so it cannot build a project from start to finish yet.

## How it is designed to work

```mermaid
flowchart LR
  A[Idea or paper] --> B[Requirements]
  B --> C[Research]
  C --> D[Agents propose<br/>and critique]
  D --> E[Pick a design]
  E --> F[Write tests]
  F --> G[Write code]
  G --> H[Run in a sandbox]
  H -- fails --> I[Diagnose and fix]
  I --> H
  H -- passes --> J[Judge quality]
  J --> K[Package]
```

- **Tests come first.** One agent writes the tests and another writes the code. The code agent is not allowed to edit the acceptance tests.
- **Plain code decides what happens next.** Models fill in structured results, and ordinary functions choose the next stage. This makes the routing easy to test.
- **Runs can be resumed.** Every step is saved to a log, so a stopped run can continue from the last finished stage.

## What works today

| Part | State |
|---|---|
| Engine: routing, budgets, resume, run history | Working, tested with scripted model replies |
| Stages from intake to evaluation | Built and tested one by one. Only intake is connected to the live engine |
| Sandbox with no network access | Built and tested with [bubblewrap](https://github.com/containers/bubblewrap), not connected yet |
| Packaging | First version built, still being finished |
| Publishing to GitHub | Secret scan built, publishing not started |
| Benchmark | 30 tasks listed, no results yet |

## Try it

You need [Bun](https://bun.sh), Git and Python 3.11 or newer.

```bash
git clone --depth 1 https://github.com/Parswanadh/autogit-v2.git
cd autogit-v2
bun install
bun run dev doctor                   # check your setup
bun run dev pipeline --help          # see the commands
bun run dev pipeline config --print  # see every setting
```

It keeps its own settings, database and ports, so it does not touch an opencode install on the same computer.

## Run the tests

```bash
cd packages/autogit
bun test
```

The tests use scripted model replies, so they need no API key.

## Where to look

| Folder | What is in it |
|---|---|
| [`packages/autogit`](packages/autogit) | The pipeline: engine, stages, agents, sandbox |
| [`packages/autogit-bench`](packages/autogit-bench) | The benchmark runner |
| [`bench`](bench) | Benchmark tasks and hidden tests |
| [`docs/autogit`](docs/autogit) | Design, task list and decisions |

Most other folders come from opencode. The changes made to them are listed in [`UPSTREAM_DIFF.md`](docs/autogit/UPSTREAM_DIFF.md).

Coding agents write most of the code, one task at a time, from the specs in `docs/autogit`.

## Credits

AutoGIT is built on [opencode](https://github.com/anomalyco/opencode) and keeps its full history and [MIT license](LICENSE). It is not made by the opencode team and is not affiliated with them.
