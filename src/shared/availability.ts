/**
 * Wire names and payload guard of the Workspace availability probe: the host
 * half stats each canonical Workspace path and answers which ones are gone, so
 * the browser can archive them instead of every consumer failing on its own.
 * Shared by both halves so one spelling keeps the endpoint from drifting.
 * @module dsh-enhanced-workspace/shared/availability
 */

/** Channel-relative endpoint answering which Workspace directories are missing. */
export const AVAILABILITY_ENDPOINT = 'workspace/availability'

/** Upper bound on paths one probe may carry (this plugin's own browser is the only caller). */
export const AVAILABILITY_MAX_PATHS = 512

/** Probe request: canonical Workspace paths. */
export interface AvailabilityRequest {
  readonly paths: readonly string[]
}

/** Probe result: the subset of the requested paths that is not a usable directory. */
export interface AvailabilityResult {
  readonly missing: readonly string[]
}

/**
 * Whether `value` is a structurally sound probe result.
 * @param value - candidate RPC value.
 * @returns whether it carries a string array of missing paths.
 */
export function isAvailabilityResult(value: unknown): value is AvailabilityResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const missing = (value as { missing?: unknown }).missing
  return Array.isArray(missing) && missing.every(item => typeof item === 'string')
}
