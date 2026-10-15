import { Schema } from "effect"

export interface ArxivId extends Schema.Schema.Type<typeof ArxivId> {}
export const ArxivId = Schema.Struct({
  id: Schema.NonEmptyString,
  version: Schema.String.check(Schema.isPattern(/^v[0-9]+$/)),
}).annotate({ identifier: "Autogit.ArxivId" })

const ACCEPTED = "Accepted forms: 2106.09685, 2106.09685v2, arXiv:2106.09685v3, https://arxiv.org/abs/2106.09685v2, hep-th/9910001 (optional vN)."

function stripToCandidate(raw: string): string {
  const trimmed = raw.trim()
  const arxivPath = trimmed.match(/arxiv\.org\/(?:abs|pdf)\/(.+)$/i)?.[1]
  const hostPath = trimmed.match(/^https?:\/\/[^/]+\/(.+)$/i)?.[1]
  const candidate = arxivPath ?? hostPath?.split("/").pop() ?? trimmed
  return candidate.split(/[?#]/)[0].replace(/\/+$/, "").replace(/\.pdf$/i, "").replace(/^arXiv:\s*/i, "")
}

export function parseArxivId(input: string): ArxivId {
  const candidate = stripToCandidate(input)
  const match =
    candidate.match(/^(?<core>\d{4}\.\d{4,5})(?:v(?<ver>\d+))?$/i) ??
    candidate.match(/^(?<core>[A-Za-z][\w.\-]*\/\d{7})(?:v(?<ver>\d+))?$/i)
  if (match === null || match.groups?.core === undefined) {
    throw new Error(`Unrecognized arXiv ID "${input}". ${ACCEPTED}`)
  }
  const versionNumber = match.groups.ver === undefined ? 1 : Number.parseInt(match.groups.ver, 10)
  return { id: match.groups.core, version: `v${versionNumber}` }
}
