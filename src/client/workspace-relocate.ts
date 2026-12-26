/**
 * Client-side helpers for the Host's project relocation verb (newer DSH
 * `workspaceController.relocate`): derive the workspace name from a target
 * path, call the optional client service method, and signal a Host that
 * predates the capability.
 * @module dsh-enhanced-workspace/client/workspace-relocate
 */

import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** The connected DSH client workspace service has no `relocate` verb. */
export class WorkspaceRelocateUnavailableError extends Error {
  constructor() {
    super('workspace relocation is not supported by this DSH version')
    this.name = 'WorkspaceRelocateUnavailableError'
  }
}

/** Structural face of the newer workspace service's relocate verb. */
export interface RelocatableWorkspaceService {
  relocate?: (
    workspaceId: WorkspaceId,
    path: string,
    options?: { readonly title?: string },
  ) => Promise<unknown>
}

/** One running-work family reported by the Host's relocation refusal. */
export interface RelocationActivity {
  /** Stable activity family (`turn`, `subagent`, `job`, `schedule`, or a future kind). */
  readonly kind: string
}

/** One session the Host named as blocking a relocation. */
export interface RelocationActiveSession {
  readonly sessionId: SessionId
  /** Whether the Host still has a live Agent for the session. */
  readonly live: boolean
  /** Running-work families reported for the session. */
  readonly activity: readonly RelocationActivity[]
}

/**
 * Extract the blocking sessions from a `workspace/relocation-active` refusal.
 * Older Hosts or other failures carry no usable details and yield an empty
 * list, so callers fall back to the plain error copy.
 * @param error - rejection from the injected relocate action.
 * @returns blocking session descriptors in Host order.
 */
export function relocationActiveSessions(error: unknown): readonly RelocationActiveSession[] {
  const rpcError = (error as {
    readonly rpcError?: { readonly code?: unknown; readonly details?: unknown }
  } | null)?.rpcError
  if (rpcError?.code !== 'workspace/relocation-active') return []
  const details = rpcError.details
  if (typeof details !== 'object' || details === null) return []
  const rawSessions = (details as { readonly sessions?: unknown }).sessions
  if (!Array.isArray(rawSessions)) return []
  const sessions: RelocationActiveSession[] = []
  for (const raw of rawSessions) {
    if (typeof raw !== 'object' || raw === null) continue
    const sessionId = (raw as { readonly sessionId?: unknown }).sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) continue
    const live = (raw as { readonly live?: unknown }).live === true
    const rawActivity = (raw as { readonly activity?: unknown }).activity
    const activity: RelocationActivity[] = []
    if (Array.isArray(rawActivity)) {
      for (const item of rawActivity) {
        if (typeof item !== 'object' || item === null) continue
        const kind = (item as { readonly kind?: unknown }).kind
        if (typeof kind === 'string' && kind.length > 0) activity.push({ kind })
      }
    }
    sessions.push({ sessionId: sessionId as SessionId, live, activity })
  }
  return sessions
}

/**
 * Derive the workspace display name from a fully qualified target path: the
 * last path segment, with trailing separators ignored. Returns undefined for
 * an empty, relative, or root-only path.
 * @param path - draft target path.
 * @returns the final segment, or undefined when the path is not usable.
 */
export function workspaceNameFromPath(path: string): string | undefined {
  const trimmed = path.trim()
  if (trimmed === '') return undefined
  const posixAbsolute = trimmed.startsWith('/')
  const windowsAbsolute = /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')
  if (!posixAbsolute && !windowsAbsolute) return undefined
  const withoutTrailing = trimmed.replace(/[\\/]+$/, '')
  if (withoutTrailing === '' || /^[A-Za-z]:$/.test(withoutTrailing)) return undefined
  const sep = Math.max(withoutTrailing.lastIndexOf('/'), withoutTrailing.lastIndexOf('\\'))
  const name = withoutTrailing.slice(sep + 1)
  if (name === '' || name === '.' || name === '..') return undefined
  return name
}

/**
 * Call the optional Host relocation verb. Throws
 * {@link WorkspaceRelocateUnavailableError} when the client service predates
 * the capability (an older DSH build).
 * @param service - the client workspace service (`ctx.workspaces`).
 * @param workspaceId - target workspace.
 * @param path - fully qualified target directory path.
 * @param title - replacement display title (the derived path segment).
 * @returns resolution after the Host commits the relocation.
 */
export async function relocateWorkspaceThroughService(
  service: unknown,
  workspaceId: WorkspaceId,
  path: string,
  title?: string,
): Promise<void> {
  const candidate = service as RelocatableWorkspaceService | null | undefined
  if (candidate === null || candidate === undefined || typeof candidate.relocate !== 'function') {
    throw new WorkspaceRelocateUnavailableError()
  }
  await candidate.relocate(workspaceId, path, title === undefined ? undefined : { title })
}
