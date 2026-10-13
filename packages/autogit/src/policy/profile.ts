import { Model } from "@opencode/schema/model"

// Model policy (docs/autogit/PRD.md §12, §13 `policy`). The ordered profile lists themselves live
// in the resolved pipeline config; this module only decides which entries of a profile can run
// right now, and explains the choice when nothing is left.

export interface PolicyConfig {
  readonly freeOnly: boolean
  readonly denyModels: readonly string[]
}

/** The part of `host.availableModels()` the policy reads: identity plus cost. */
export interface AvailableModel {
  readonly id: string
  readonly providerID: string
  readonly cost: ReadonlyArray<{ readonly input: number }>
}

/** A profile entry that cannot run right now, and the filter that dropped it. */
export interface ProfileDrop {
  readonly entry: string
  readonly reason: string
}

/** One filtering pass over a profile: the ordered chain that can run plus what was dropped. */
export interface ProfileResolution {
  readonly chain: string[]
  readonly drops: readonly ProfileDrop[]
}

function parse(entry: string): Model.Ref | undefined {
  try {
    return Model.Ref.parse(entry)
  } catch {
    return undefined
  }
}

function findModel(ref: Model.Ref, available: readonly AvailableModel[]): AvailableModel | undefined {
  return available.find((model) => model.providerID === ref.providerID && model.id === ref.id)
}

// freeOnly means "proven free": every catalog tier costs nothing on input. A model without a cost
// record is not known to be free, so it is dropped too.
function isFree(model: AvailableModel): boolean {
  return model.cost.length > 0 && model.cost.every((cost) => cost.input === 0)
}

function denyEntry(ref: Model.Ref, policy: PolicyConfig): string | undefined {
  return policy.denyModels.find((entry) => {
    const denied = parse(entry)
    return (
      denied !== undefined &&
      denied.providerID === ref.providerID &&
      denied.id === ref.id &&
      (denied.variant === undefined || denied.variant === ref.variant)
    )
  })
}

/**
 * The single filtering pass over a profile. A malformed entry can never match a catalog model, so
 * it is dropped rather than thrown: callers report the whole chain and every reason at once.
 */
export function filterProfile(
  profile: readonly string[],
  available: readonly AvailableModel[],
  policy: PolicyConfig,
): ProfileResolution {
  const drops: ProfileDrop[] = []
  const chain = profile.flatMap((entry) => {
    const drop = (reason: string) => {
      drops.push({ entry, reason })
      return []
    }
    const ref = parse(entry)
    if (ref === undefined) return drop('not a "providerID/modelID[#variant]" reference')
    const model = findModel(ref, available)
    if (model === undefined) return drop("not offered by a configured provider (host.availableModels())")
    const denied = denyEntry(ref, policy)
    if (denied !== undefined) return drop(`denied by policy.denyModels entry "${denied}"`)
    if (policy.freeOnly && !isFree(model)) return drop("policy.freeOnly is on and the catalog cost is not free")
    return [entry]
  })
  return { chain, drops }
}

/** Ordered attempt chain for a profile: attempt n runs `chain[n - 1]`. Empty means fail fast. */
export function resolveProfile(
  profile: readonly string[],
  available: readonly AvailableModel[],
  policy: PolicyConfig,
): string[] {
  return filterProfile(profile, available, policy).chain
}

export function emptyProfileMessage(input: {
  readonly name: string
  readonly profile: readonly string[]
  readonly available: readonly AvailableModel[]
  readonly policy: PolicyConfig
  /** The one pass the caller already made, so the message never filters the profile again. */
  readonly resolution: ProfileResolution
}): string {
  const filters = [
    `availability: ${input.available.length} model(s) in host.availableModels()`,
    `denyModels: [${input.policy.denyModels.join(", ")}]`,
    `freeOnly: ${input.policy.freeOnly}`,
  ]
  const { drops } = input.resolution
  const dropped = drops.length === 0 ? "  (nothing left to drop)" : drops.map((drop) => `  - "${drop.entry}": ${drop.reason}`).join("\n")
  return [
    `No model available for profile ${input.name} (${input.profile.length} configured, 0 usable).`,
    `Applied filters: ${filters.join("; ")}.`,
    "Dropped entries:",
    dropped,
    `Fix it with models.${input.name} in the pipeline config (PRD §12), or relax policy.freeOnly / policy.denyModels.`,
  ].join("\n")
}
