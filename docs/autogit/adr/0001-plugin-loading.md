# ADR-0001: Load the AutoGIT plugin as a core built-in

Date: 2026-10-04 · Status: accepted · Task: P0-08

## Context
The AutoGIT pipeline must be available in every host without user configuration: the CLI's server, the TUI, and embedded `@opencode/sdk` hosts used by the benchmark. Options examined in upstream v2 (`0d536d2d7d`):

1. **Core internal plugin list** (`packages/core/src/plugin/internal.ts`, `post` list). Upstream already loads `@opencode/plugin-browser` this way (`internal.ts:89, 253`; `packages/core/package.json` depends on it).
2. **Host-registered SDK plugin** (`SdkPlugins.register`, `packages/core/src/plugin/sdk.ts`). Available to embedded SDK hosts; the CLI server's `start()` (`packages/server/src/process.ts:46`) has no plugin option, so server mode would need a new parameter threaded from the CLI.
3. **Config `plugins` entry.** Needs a config file and a resolvable path; breaks for built binaries.

## Decision
Option 1: `@autogit/pipeline` (`packages/autogit`) is imported by core and added to the `post` internal plugin list. The package depends only on `@opencode/plugin`, `@opencode/schema`, and `effect` (never `@opencode/core`), so core → autogit has no cycle and the plugin uses only the public plugin context, as PRD §6.6 prefers.

## Consequences
- Two-line upstream edit (`internal.ts` import + list entry) and one dependency line in `packages/core/package.json`; recorded in `UPSTREAM_DIFF.md`.
- Every host (CLI server, TUI, SDK) loads the plugin; verified by `packages/autogit/test/plugin.test.ts` ("an embedded host loads the plugin by default": plugin state `active`, command `autogit-ping` listed).
- Plugins activate asynchronously per Location and `post` plugins after `pre` ones; tests and callers must wait for activation rather than assume it.
- If the engine later needs a core service the plugin context lacks, that use must go behind the host adapter with its own ADR; importing `@opencode/core` from `packages/autogit` would create a cycle and is not allowed.

## Open questions (moved)
Spike questions about driving sessions from the plugin (caller-ID idempotency, `session.wait`/`session.get` outcome) move to P1-05; calling plugin RPC from the CLI moves to P1-14.
