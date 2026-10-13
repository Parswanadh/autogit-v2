import { Schema } from "effect"
import { PipelineConfig } from "./schema"

// Generates packages/autogit/schema/pipeline.schema.json. The checked-in file
// is enforced by test/config/schema.test.ts::config-json-schema-is-current,
// so CI catches drift without touching .github/workflows/** (not owned).
export function generatePipelineSchemaJson(): string {
  const document = Schema.toJsonSchemaDocument(PipelineConfig)
  return (
    JSON.stringify(
      {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        ...document.schema,
        ...(Object.keys(document.definitions).length ? { $defs: document.definitions } : {}),
      },
      null,
      2,
    ) + "\n"
  )
}

async function main() {
  const target = new URL("../../schema/pipeline.schema.json", import.meta.url)
  const content = generatePipelineSchemaJson()
  if (process.argv.includes("--check")) {
    if ((await Bun.file(target).text()) !== content) {
      console.error("Generated pipeline schema is stale. Run `bun run ./src/config/generate-json-schema.ts` from packages/autogit.")
      process.exit(1)
    }
    process.exit(0)
  }
  await Bun.write(target, content)
}

if (import.meta.main) await main()
