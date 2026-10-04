// Environment isolation for the AutoGIT fork (docs/autogit/ISOLATION_SPEC.md §3).
//
// Must be the first import of every entry point. On the outermost process it removes every inherited
// OPENCODE* variable (so an exported OPENCODE_CONFIG_DIR, OPENCODE_DB, ... can never point the fork at the
// owner's opencode installation), maps AUTOGIT_X onto OPENCODE_X (the names the upstream runtime reads),
// and marks the environment as scrubbed. Child processes the fork spawns inherit the marker, so variables
// the fork sets for them on purpose (for example the standalone server's OPENCODE_PASSWORD lease or
// OPENCODE_PTY_HANDOFF) are kept.
if (process.env.AUTOGIT_ENV_SCRUBBED !== "1") {
  Object.keys(process.env)
    .filter((key) => key === "OPENCODE" || key.startsWith("OPENCODE_"))
    .forEach((key) => delete process.env[key])
  Object.entries(process.env)
    .filter((entry): entry is [string, string] => entry[0].startsWith("AUTOGIT_") && entry[1] !== undefined)
    .forEach(([key, value]) => {
      process.env["OPENCODE_" + key.slice("AUTOGIT_".length)] = value
    })
  process.env.AUTOGIT_ENV_SCRUBBED = "1"
}

export {}
