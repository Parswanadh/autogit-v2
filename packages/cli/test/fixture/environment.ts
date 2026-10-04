import path from "node:path"

export function isolatedEnv(root: string, overrides: Record<string, string | undefined> = {}) {
  return {
    ...process.env,
    HOME: root,
    AUTOGIT_CLI_CONFIG_CONTENT: undefined,
    AUTOGIT_CONFIG_CONTENT: "{}",
    AUTOGIT_CONFIG_DIR: path.join(root, "config"),
    AUTOGIT_DB: path.join(root, "opencode.db"),
    AUTOGIT_DISABLE_FILEWATCHER: "true",
    AUTOGIT_DISABLE_MODELS_FETCH: "true",
    AUTOGIT_TEST_HOME: root,
    XDG_CACHE_HOME: path.join(root, "cache"),
    XDG_CONFIG_HOME: path.join(root, "xdg-config"),
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"),
    ...overrides,
  }
}
