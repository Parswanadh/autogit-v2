import { Model } from "@opencode/schema/model"

// Model policy (docs/autogit/PRD.md §12, §13 `policy`). The ordered profile lists live in the resolved
// pipeline config; this module decides which entries of a profile can run right now, hides priced
// models globally when `freeOnly` is on, and explains the choice when nothing is left. P1-07 owns the
// executor chain around it and adopts these functions unchanged.

export interface PolicyConfig {
  readonly freeOnly: boolean
  readonly denyModels: readonly string[]
}

/** The part of `host.availableModels()` the policy reads: identity plus cost. */
export interface AvailableModel {
  readonly providerID: string
  readonly id: string
  readonly cost: ReadonlyArray<{ readonly input: number }>
}

/** The `ctx.model.transform` editor narrowed to the operations this policy needs. */
export interface FreeOnlyEditor {
  list(): readonly AvailableModel[]
  remove(providerID: string, modelID: string): void
}

/**
 * Free means "not priced": every catalog tier costs nothing on input. An empty `cost` record —
 * `Model.Info.default()`, or a provider that reports no pricing at all — counts as free, because it is
 * not known to be priced and dropping it would silently remove every unpriced model.
 */
export function isFreeModel(model: { readonly cost: ReadonlyArray<{ readonly input: number }> }): boolean {
  return model.cost.every((cost) => cost.input === 0)
}

function parse(entry: string): Model.Ref | undefined {
  try {
    return Model.Ref.parse(entry)
  } catch {
    return undefined
  }
}

/** The deny entry that covers `ref`, if any. */
function deniedBy(ref: Model.Ref, policy: PolicyConfig): string | undefined {
  return policy.denyModels.find((entry) => {
    const denied = parse(entry)
    if (denied === undefined) return false
    if (denied.providerID !== ref.providerID || denied.id !== ref.id) return false
    // A deny entry without a variant denies the model in every variant; with one, only that variant.
    return denied.variant === undefined || denied.variant === ref.variant
  })
}

/**
 * The ordered chain a profile can still run. A profile entry may carry a `#variant`, but the catalog
 * row is the model, so availability matches on provider and model identity alone. An empty result is
 * the caller's signal to fail fast with `freeOnlyError`.
 */
export function resolveProfile(
  profile: readonly string[],
  available: readonly AvailableModel[],
  policy: PolicyConfig,
): string[] {
  return profile.filter((entry) => {
    const ref = parse(entry)
    if (ref === undefined) return false
    const model = available.find((item) => item.providerID === ref.providerID && item.id === ref.id)
    if (model === undefined) return false
    if (deniedBy(ref, policy) !== undefined) return false
    return !policy.freeOnly || isFreeModel(model)
  })
}

/** The fail-fast message for a profile whose whole chain was filtered away. */
export function freeOnlyError(profileName: string, policy: PolicyConfig): string {
  return (
    `No model available for profile ${profileName} (freeOnly=${policy.freeOnly}, ` +
    `denyModels=[${policy.denyModels.join(", ")}]); add a free model to models.${profileName} or relax ` +
    `policy.freeOnly / policy.denyModels in the pipeline config (PRD §12)`
  )
}

/**
 * Applies `policy.freeOnly` to the model catalog for every session, including manual ones (PRD §12).
 * `remove` is the operation that actually hides a model from resolution: `host.availableModels()`
 * reads the enabled models, and the editor's `list()` deliberately still reports models disabled by
 * earlier transforms, so a disabled-priced model would stay visible to later transforms.
 */
export function applyFreeOnlyTransform(editor: FreeOnlyEditor, policy: PolicyConfig): void {
  if (!policy.freeOnly) return
  // `list()` snapshots the catalog, so removing while walking it is safe.
  editor
    .list()
    .filter((model) => !isFreeModel(model))
    .forEach((model) => editor.remove(model.providerID, model.id))
}
