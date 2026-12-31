/**
 * Archive scoping: the two durable accounts, the active/archive split the
 * browser derives from them, and the flat-list rule that keeps ungrouped
 * sessions out of the archive view.
 */
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  activeWorkspaces,
  archivedWorkspaceIdSet,
  scopeFlatRows,
  scopedWorkspaces,
} from '../src/client/archive.ts'
import { deriveMarkedWorkspaceIds } from '../src/client/mark-filter.ts'
import type { SessionNode } from '../src/client/model.ts'

const W = (id: string): WorkspaceId => id as WorkspaceId

function workspace(id: string, members: readonly string[] = []): WorkspaceView {
  return {
    workspaceId: W(id),
    path: `/projects/${id}`,
    title: id,
    sessionIds: members.map(member => member as SessionId),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function sessionRow(id: string): SessionNode {
  return {
    id: id as SessionId,
    current: false,
    title: id,
    blank: false,
    archived: false,
    pinned: false,
    running: false,
    runningSubagentCount: 0,
    completed: false,
    updatedAt: 1,
    recentInputs: [],
    recentOutputs: [],
  }
}

const WORKSPACES = [workspace('art', ['s1']), workspace('docs', ['s2']), workspace('gone', ['s3'])]

describe('archivedWorkspaceIdSet', () => {
  it('is empty without either account and never invents ids', () => {
    expect(archivedWorkspaceIdSet({}).size).toBe(0)
    expect(archivedWorkspaceIdSet({ archivedWorkspaceIds: [], missingWorkspaceIds: [] }).size).toBe(0)
  })

  it('unions the explicit archive with the automatic directory-missing archive', () => {
    const ids = archivedWorkspaceIdSet({ archivedWorkspaceIds: ['docs'], missingWorkspaceIds: ['gone', 'docs'] })
    expect([...ids].sort()).toEqual(['docs', 'gone'])
  })
})

describe('activeWorkspaces / scopedWorkspaces', () => {
  const archived = archivedWorkspaceIdSet({ archivedWorkspaceIds: ['docs'], missingWorkspaceIds: ['gone'] })

  it('returns the same baseline reference when nothing is archived', () => {
    expect(activeWorkspaces(WORKSPACES, new Set())).toBe(WORKSPACES)
  })

  it('hides every archived Workspace from the active surfaces in baseline order', () => {
    expect(activeWorkspaces(WORKSPACES, archived).map(item => item.workspaceId)).toEqual(['art'])
  })

  it('shows only archived Workspaces under the archive filter', () => {
    expect(scopedWorkspaces(WORKSPACES, archived, 'archived').map(item => item.workspaceId)).toEqual(['docs', 'gone'])
  })

  it('keeps every ordinary filter on the active set', () => {
    for (const filter of ['all', 'todo', 'favorite'] as const) {
      expect(scopedWorkspaces(WORKSPACES, archived, filter).map(item => item.workspaceId)).toEqual(['art'])
    }
  })
})

describe('deriveMarkedWorkspaceIds with the archive filter', () => {
  it('never narrows the archive view: that scope is the caller’s workspace list', () => {
    const result = deriveMarkedWorkspaceIds('archived', [], { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }, [], {})
    expect(result).toBeUndefined()
  })
})

describe('scopeFlatRows', () => {
  const rows = [sessionRow('s1'), sessionRow('s2'), sessionRow('loose')]

  it('drops archived Workspace sessions from the ordinary view and keeps ungrouped rows', () => {
    expect(scopeFlatRows(rows, new Set(['s2']), false).map(row => row.id)).toEqual(['s1', 'loose'])
  })

  it('keeps only archived Workspace sessions in the archive view', () => {
    expect(scopeFlatRows(rows, new Set(['s2']), true).map(row => row.id)).toEqual(['s2'])
  })

  it('shows nothing in the archive view when no Workspace is archived', () => {
    expect(scopeFlatRows(rows, new Set(), true)).toEqual([])
    expect(scopeFlatRows(rows, new Set(), false)).toBe(rows)
  })
})
