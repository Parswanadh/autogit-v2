export * as Identity from "./identity.js"

// Product identity of the AutoGIT fork. Every global path, file name, port, and environment prefix that
// could collide with an installed opencode derives from these values (docs/autogit/ISOLATION_SPEC.md).
export const APP_NAME = "autogit"
export const APP_DIR = `.${APP_NAME}`
export const ENV_PREFIX = "AUTOGIT_"
export const CONFIG_FILE = `${APP_NAME}.json`
export const CONFIG_FILE_JSONC = `${APP_NAME}.jsonc`

// Background service ports, deliberately different from upstream opencode (49374 release, 49375 local).
export const SERVICE_PORT = 0xa617
export const LOCAL_SERVICE_PORT = 0xa618
