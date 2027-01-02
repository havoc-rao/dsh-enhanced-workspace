/**
 * Narrow, runtime-probed faces of the Host workspace/session services used
 * by the organizer tools. Kept structural (no value imports from the
 * packages) so the host bundle does not gain new runtime dependencies.
 *
 * @module dsh-enhanced-workspace/host/workspace-data
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PersistedEnvelope } from './storage.ts'
import { workspacePathOf } from './file-browser.ts'

export interface WorkspaceLike {
  readonly id: string
  readonly title: string
  readonly defaultEnvironmentId: string
  readonly sessionIds: readonly string[]
  readonly getSessionHeaders?: () => readonly SessionHeaderLike[]
  attachSession(sessionId: string): Promise<void>
  detachSession(sessionId: string): Promise<void>
  insertSessionBefore(sessionId: string, beforeSessionId?: string): Promise<void>
}

export interface SessionHeaderLike {
  readonly id: string
  readonly cwd?: string
  readonly origin?: string
  readonly parentSession?: string
  readonly createdAt: number
}

export interface SessionRecordLike {
  readonly header: SessionHeaderLike
  readonly live: boolean
  readonly persisted: boolean
}

export interface SessionTitleLike {
  readonly title?: string
  readonly updatedAt?: number
}

export interface SessionTitleResultLike {
  readonly sessionId: string
  readonly status: 'fulfilled' | 'rejected'
  readonly value?: { readonly title?: SessionTitleLike }
}

export interface WorkspaceRegistryLike {
  list(): readonly WorkspaceLike[]
  get(id: string): WorkspaceLike | undefined
  create(path: string, title?: string): Promise<WorkspaceLike>
  delete(id: string): Promise<boolean>
  resolveBySession(sessionId: string): WorkspaceLike | undefined
  resolveByPath(path: string): Promise<WorkspaceLike | undefined>
  readonly archivedSessionIds?: readonly string[]
  readonly pinnedSessionIds?: readonly string[]
  readonly environments?: {
    mainDirectory(id: string): string
    unavailable?(resources: readonly { kind: 'dir'; path: string }[]): Promise<readonly { kind: 'dir'; path: string }[]>
  }
}

export interface SessionQueryLike {
  listSessions(signal?: AbortSignal): Promise<readonly SessionRecordLike[]>
  readTitleSnapshots(ids: readonly string[], signal?: AbortSignal): Promise<readonly SessionTitleResultLike[]>
  readSurface(sessionId: string): Promise<{
    readonly session: SessionHeaderLike
    readonly events: readonly { readonly type: string; readonly data: unknown }[]
  }>
}

/** Runtime-probed service lookup; callers turn undefined into a capability error. */
export function workspaceRegistryOf(ctx: Context): WorkspaceRegistryLike | undefined {
  return ctx.get('workspaceRegistry' as never) as unknown as WorkspaceRegistryLike | undefined
}

export function sessionQueryOf(ctx: Context): SessionQueryLike | undefined {
  return ctx.get('sessionQuery' as never) as unknown as SessionQueryLike | undefined
}

export function workspaceDirectory(
  registry: WorkspaceRegistryLike | undefined,
  workspace: WorkspaceLike | undefined,
): string | undefined {
  return workspacePathOf(registry, workspace)
}

/** Workspace order + main directories, the only view tools need. */
export function workspaceSummary(registry: WorkspaceRegistryLike, envelope: PersistedEnvelope): Array<{
  id: string
  title: string
  directory: string
  archived: boolean
  sessionIds: readonly string[]
}> {
  const archived = new Set(envelope.archivedWorkspaceIds ?? [])
  return registry.list().map(workspace => ({
    id: workspace.id,
    title: workspace.title,
    directory: workspaceDirectory(registry, workspace) ?? '',
    archived: archived.has(workspace.id),
    sessionIds: workspace.sessionIds,
  }))
}

/** Read latest titles for a bounded id list. */
export async function readTitles(
  query: SessionQueryLike,
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, { title: string; updatedAt?: number }>> {
  const titles = new Map<string, { title: string; updatedAt?: number }>()
  if (ids.length === 0) return titles
  const results = await query.readTitleSnapshots(ids, signal)
  for (const result of results) {
    if (result.status !== 'fulfilled' || result.value?.title?.title === undefined) continue
    titles.set(result.sessionId, {
      title: result.value.title.title,
      ...(result.value.title.updatedAt === undefined ? {} : { updatedAt: result.value.title.updatedAt }),
    })
  }
  return titles
}

/** All top-level logical sessions, newest header first. */
export function topLevelSessions(records: readonly SessionRecordLike[]): SessionRecordLike[] {
  return records.filter(record => record.header.origin === undefined)
}

const WORK_SESSION_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const WORK_SESSION_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/

function workSessionLocationOf(path: string, root: string | undefined): { date: string; sessionId: string } | undefined {
  if (root === undefined || root === '') return undefined
  const rootClean = root.replace(/[\\/]+$/, '')
  if (rootClean === '') return undefined
  const prefix = `${rootClean}${path.includes('\\') ? '\\' : '/'}`
  if (!path.startsWith(prefix)) return undefined
  const relative = path.slice(prefix.length)
  const segments = relative.split(/[\\/]+/)
  if (segments.length !== 2) return undefined
  const [date, sessionId] = segments
  if (date === undefined || sessionId === undefined) return undefined
  if (!WORK_SESSION_DATE_PATTERN.test(date) || !WORK_SESSION_SEGMENT_PATTERN.test(sessionId)
    || sessionId === '.' || sessionId === '..') return undefined
  return { date, sessionId }
}

function isDefaultWorkRootPath(path: string, root: string | undefined): boolean {
  if (root === undefined || root === '') return false
  return path.replace(/[\\/]+$/, '') === root.replace(/[\\/]+$/, '')
}

/**
 * The host-side mirror of the browser's `deriveChatScope`: sessions in the
 * automatic/shared chat workspace and in date/session work directories.
 */
export function chatScopeSessionIds(
  registry: WorkspaceRegistryLike,
  envelope: PersistedEnvelope,
): Set<string> {
  const items = workspaceSummary(registry, envelope).map(item => ({ ...item, workspaceId: item.id, path: item.directory }))
  const root = envelope.workRoot
  const automatic = items.find(item => item.title === 'default-workspace')
  const shared = items.find(item => isDefaultWorkRootPath(item.path, root)) ?? automatic
  const ids = new Set<string>()
  for (const item of items) {
    const location = workSessionLocationOf(item.path, root ?? automatic?.path)
    const work = location !== undefined && (location.sessionId.startsWith('session-')
      || item.sessionIds.some(id => id === location.sessionId))
    if (!work && item !== shared && item !== automatic) continue
    for (const id of item.sessionIds) ids.add(id)
  }
  return ids
}
