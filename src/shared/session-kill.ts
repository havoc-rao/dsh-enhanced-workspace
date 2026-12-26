/**
 * Wire contract of the plugin's forced session termination: the browser asks
 * the Host to stop every activity family and release live Agents that block a
 * workspace relocation. Only the session identities the Host itself named in a
 * `workspace/relocation-active` refusal should be sent.
 * @module dsh-enhanced-workspace/shared/session-kill
 */

/** Channel-relative endpoint terminating the sessions blocking a relocation. */
export const SESSION_KILL_ENDPOINT = 'workspace/kill-sessions'

/** Upper bound on one termination request (a relocation refusal names far fewer). */
export const MAX_SESSION_KILL_IDS = 200

/** Request of the forced session termination endpoint. */
export interface SessionKillRequest {
  /** Session identities reported by the Host's relocation refusal. */
  readonly sessionIds: readonly string[]
}

/** One session that could not be released. */
export interface SessionKillRemaining {
  /** Session identity still live or still reporting running work. */
  readonly sessionId: string
  /** Stable diagnostic reason (for example `live`, `activity`, or `switch-failed`). */
  readonly reason: string
}

/** Result of one termination request. */
export interface SessionKillValue {
  /** Sessions that are now neither live nor reporting running work. */
  readonly killed: readonly string[]
  /** Sessions that remain; the caller should keep its confirmation open. */
  readonly remaining: readonly SessionKillRemaining[]
}

/**
 * Validate a termination request payload.
 * @param value - decoded request payload.
 * @returns whether it carries a bounded list of non-empty session ids.
 */
export function isSessionKillRequest(value: unknown): value is SessionKillRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const sessionIds = (value as { sessionIds?: unknown }).sessionIds
  if (!Array.isArray(sessionIds) || sessionIds.length > MAX_SESSION_KILL_IDS) return false
  return sessionIds.every(sessionId => typeof sessionId === 'string' && sessionId.length > 0)
}

/**
 * Validate the Host's termination reply before the browser trusts it.
 * @param value - RPC value (unknown JSON).
 * @returns whether it has the complete outcome shape.
 */
export function isSessionKillValue(value: unknown): value is SessionKillValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as { killed?: unknown; remaining?: unknown }
  if (!Array.isArray(candidate.killed) || !candidate.killed.every(item => typeof item === 'string')) return false
  if (!Array.isArray(candidate.remaining)) return false
  return candidate.remaining.every((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const remaining = item as { sessionId?: unknown; reason?: unknown }
    return typeof remaining.sessionId === 'string' && remaining.sessionId.length > 0
      && typeof remaining.reason === 'string'
  })
}
