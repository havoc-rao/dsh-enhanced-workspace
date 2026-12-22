/**
 * Wire contract of the plugin's work-session directory preparation: the Host
 * owns the default work root's calendar date/time and creates the per-session
 * directory under `<root>/<YYYY-MM-DD>/<sessionId>/`. The browser only sends
 * the root and the pre-generated session id; it never derives a Host-local
 * date or filesystem path itself.
 * @module dsh-enhanced-workspace/shared/work-session
 */

/** Channel-relative endpoint preparing one work-session directory. */
export const WORK_SESSION_ENDPOINT = 'work-session/prepare'

/** Request of the work-session directory endpoint. */
export interface WorkSessionPrepareRequest {
  /** Absolute work root (the default workspace path or a picked fallback root). */
  readonly root: string
  /** Pre-generated session identity; the directory's leaf name. */
  readonly sessionId: string
}

/** Prepared directory and the Host-local display facts derived from its creation. */
export interface WorkSessionPrepareValue {
  /** Canonical work root (symlinks resolved). */
  readonly root: string
  /** Canonical directory path passed to `workspaces.create`. */
  readonly path: string
  /** Host-local calendar date used as the date-folder name. */
  readonly date: string
  /** Host-local `HH:mm` placeholder title until the session has a real title. */
  readonly title: string
}

/** Characters safe in one directory segment (DSH session ids use `session-<uuid>`). */
const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]+$/

/**
 * Whether a string can be used as one work-session directory segment.
 * @param value - candidate session id.
 * @returns whether it is non-empty, safe as one path segment, and not a dot segment.
 */
export function isWorkSessionSessionId(value: string): boolean {
  return value.length > 0 && value.length <= 128
    && value !== '.' && value !== '..' && SESSION_ID_PATTERN.test(value)
}

/**
 * Validate the Host's reply before the browser trusts it.
 * @param value - RPC value (unknown JSON).
 * @returns whether it has the complete prepared-directory shape.
 */
export function isWorkSessionPrepareValue(value: unknown): value is WorkSessionPrepareValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.root === 'string' && candidate.root.length > 0
    && typeof candidate.path === 'string' && candidate.path.length > 0
    && typeof candidate.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(candidate.date)
    && typeof candidate.title === 'string' && /^\d{2}:\d{2}$/.test(candidate.title)
}
