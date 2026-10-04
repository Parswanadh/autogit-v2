process.env.OPENCODE_DB = ":memory:"
process.env.NPM_CONFIG_AUDIT = "false"
// AutoGIT keeps .claude/.agents discovery opt-in; upstream tests exercise it, so enable it here.
// The AutoGIT isolation tests switch it off explicitly.
process.env.AUTOGIT_COMPAT_CLAUDE = "1"
process.env.AUTOGIT_COMPAT_AGENTS = "1"
