/**
 * Archive scoping for the enhanced browser: which Workspaces the active
 * surfaces hide (user-archived or directory-missing) and which rows the
 * current filter renders. Pure functions, so the browser and its specs share
 * one definition of "archived".
 * @module dsh-enhanced-workspace/client/archive
 */

import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { MarkFilter } from './mark-filter.ts'
import type { FolderRowNode, ForestResult, SessionNode } from './model.ts'

/** The two durable archive accounts of the viewing envelope. */
export interface WorkspaceArchiveState {
  /** Workspaces the user archived explicitly. */
  readonly archivedWorkspaceIds?: readonly string[] | undefined
  /** Workspaces archived automatically because their directory is gone. */
  readonly missingWorkspaceIds?: readonly string[] | undefined
}

/**
 * Effective archived set: the union of both accounts. A missing directory is
 * archived automatically and the next probe clears that id once the directory
 * is back; the manual account is never touched by a probe.
 * @param state - the archive accounts of the viewing state.
 * @returns the ids hidden from the active surfaces.
 */
export function archivedWorkspaceIdSet(state: WorkspaceArchiveState): ReadonlySet<string> {
  return new Set([...(state.archivedWorkspaceIds ?? []), ...(state.missingWorkspaceIds ?? [])])
}

/**
 * Workspaces the active surfaces render: everything that is not archived.
 * @param workspaces - the Host baseline.
 * @param archived - the effective archived set.
 * @returns the non-archived Workspaces in baseline order.
 */
export function activeWorkspaces(
  workspaces: readonly WorkspaceView[],
  archived: ReadonlySet<string>,
): readonly WorkspaceView[] {
  return archived.size === 0 ? workspaces : workspaces.filter(workspace => !archived.has(workspace.workspaceId))
}

/**
 * Workspaces the current filter renders: the archive view shows only archived
 * ones, every other filter shows only active ones.
 * @param workspaces - the Host baseline.
 * @param archived - the effective archived set.
 * @param filter - the current workspace filter.
 * @returns the scoped Workspaces in baseline order.
 */
export function scopedWorkspaces(
  workspaces: readonly WorkspaceView[],
  archived: ReadonlySet<string>,
  filter: MarkFilter,
): readonly WorkspaceView[] {
  if (filter !== 'archived') return activeWorkspaces(workspaces, archived)
  return workspaces.filter(workspace => archived.has(workspace.workspaceId))
}

/**
 * Scope the flat session list to the filter: the archive view keeps only
 * sessions of archived Workspaces, every other filter drops them. Sessions
 * outside every Workspace are not archived by this rule, so they stay in the
 * ordinary view and disappear from the archive view.
 * @param rows - the unfiltered flat rows.
 * @param archivedSessionIds - session ids accounted to archived Workspaces.
 * @param archivedView - whether the archive filter is active.
 * @returns the scoped rows in their original order.
 */
export function scopeFlatRows(
  rows: readonly SessionNode[],
  archivedSessionIds: ReadonlySet<string>,
  archivedView: boolean,
): readonly SessionNode[] {
  if (archivedSessionIds.size === 0) return archivedView ? [] : rows
  return rows.filter(row => archivedSessionIds.has(row.id) === archivedView)
}

/**
 * Drop the archived Workspace rows from a derived forest while keeping every
 * other row: folders stay even when the removal empties them (an empty folder
 * is a real row the user created), and the ungrouped bucket stays because its
 * sessions belong to no Workspace. Returns the input unchanged when nothing is
 * archived, so memo identities survive unrelated renders.
 * @param forest - the complete derived forest.
 * @param excluded - the effective archived set.
 * @returns the forest without archived Workspace leaves.
 */
export function excludeArchivedWorkspaces(
  forest: ForestResult,
  excluded: ReadonlySet<string>,
): ForestResult {
  if (excluded.size === 0) return forest
  const filterRows = (rows: readonly FolderRowNode[]): readonly FolderRowNode[] => {
    let changed = false
    const kept: FolderRowNode[] = []
    for (const row of rows) {
      if (row.kind === 'folder') {
        const children = filterRows(row.node.rows)
        if (children === row.node.rows) {
          kept.push(row)
          continue
        }
        changed = true
        if (row.node.virtual && children.length === 0) continue
        kept.push({ ...row, node: { ...row.node, rows: children } })
        continue
      }
      if (row.leaf.workspaceId !== undefined && excluded.has(row.leaf.workspaceId)) {
        changed = true
        continue
      }
      kept.push(row)
    }
    return changed ? kept : rows
  }
  const topRows = filterRows(forest.topRows)
  return topRows === forest.topRows ? forest : { ...forest, topRows }
}
