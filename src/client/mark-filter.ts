import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { FolderRowNode, ForestResult } from './model.ts'

/** Global workspace membership filter; independent from search and ordering. */
export type MarkFilter = 'all' | 'todo' | 'favorite' | 'archived'

/** Only the workspace membership account is needed, not its presentation. */
export type WorkspaceSummary = Pick<WorkspaceView, 'workspaceId' | 'sessionIds'>

/** Durable marks may be absent in envelopes written before either feature. */
export interface SessionMarkState {
  readonly todoSessionIds?: readonly string[]
  readonly favoriteSessionIds?: readonly string[]
}

/**
 * Match workspaces through their actual membership, including collapsed ones.
 * Missing summaries, archived sessions, subagents and ALL blank placeholders
 * (even the current one) cannot make a workspace match. Marks are never pruned.
 * `undefined` represents the unfiltered/all mode.
 */
export function deriveMarkedWorkspaceIds(
  filter: MarkFilter,
  workspaces: readonly WorkspaceSummary[],
  sessions: SessionListState,
  archived: readonly SessionId[],
  state: SessionMarkState,
): ReadonlySet<string> | undefined {
  if (filter === 'all' || filter === 'archived') return undefined
  const marked = new Set(filter === 'todo' ? state.todoSessionIds : state.favoriteSessionIds)
  const archivedIds = new Set(archived)
  const matches = new Set<string>()
  for (const workspace of workspaces) {
    for (const id of workspace.sessionIds) {
      if (!marked.has(id) || archivedIds.has(id)) continue
      const session = sessions.byId[id]
      if (session === undefined || session.blank || session.origin === 'subagent') continue
      matches.add(workspace.workspaceId)
      break
    }
  }
  return matches
}

/**
 * Keep matched workspace rows and their ancestor folders in existing order.
 * Expansion and row presentation remain untouched; filtering never reveals
 * collapsed children. Ungrouped sessions are not workspaces and are excluded.
 */
export function filterForestByWorkspaceIds(
  forest: ForestResult,
  ids: ReadonlySet<string> | undefined,
): ForestResult {
  if (ids === undefined) return forest
  const filterRows = (rows: readonly FolderRowNode[]): FolderRowNode[] => {
    const kept: FolderRowNode[] = []
    for (const row of rows) {
      if (row.kind === 'workspace') {
        if (row.leaf.workspaceId !== undefined && ids.has(row.leaf.workspaceId)) kept.push(row)
      } else {
        const children = filterRows(row.node.rows)
        if (children.length > 0) kept.push({ ...row, node: { ...row.node, rows: children } })
      }
    }
    return kept
  }
  return { ...forest, topRows: filterRows(forest.topRows), ungrouped: undefined }
}
