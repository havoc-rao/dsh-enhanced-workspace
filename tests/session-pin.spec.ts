import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  ROOT_FOLDER_ID,
  FolderId,
  deriveFlat,
  deriveFolderForest,
  deriveRecentWorkspaces,
  deriveWorkspaceLeaf,
  orderPinnedFirst,
  recentGroupKey,
  workspaceChild,
  type FolderRecord,
  type FolderTree,
  type ForestView,
} from '../src/client/model.ts'

const S = (id: string): SessionId => id as SessionId
const W = (id: string): WorkspaceId => id as WorkspaceId
const F = (id: string): FolderId => FolderId(id)

const NOW = '2026-09-04T00:00:00.000Z'

function summary(id: string, updatedAt: number): SessionSummary {
  return {
    id: S(id),
    displayTitle: id,
    blank: false,
    running: false,
    retainedBy: {},
    updatedAt,
  }
}

function sessionState(items: readonly SessionSummary[]): SessionListState {
  return {
    ids: items.map(item => item.id),
    byId: Object.fromEntries(items.map(item => [item.id, item])) as SessionListState['byId'],
    phase: 'ready',
    projectionsBySession: {},
  }
}

function workspace(id: string, sessionIds: readonly string[]): WorkspaceView {
  return {
    workspaceId: W(id),
    path: `/projects/${id}`,
    title: id,
    sessionIds: sessionIds.map(S),
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function view(expanded: readonly string[], archivedFilter: ForestView['archivedFilter'] = 'default'): ForestView {
  return {
    folderExpansion: {},
    groupExpansion: Object.fromEntries(expanded.map(id => [id, true])),
    archivedFilter,
  }
}

function rootTree(workspaceIds: readonly string[]): FolderTree {
  const root: FolderRecord = {
    folderId: ROOT_FOLDER_ID,
    name: 'Root',
    parentFolderId: null,
    children: workspaceIds.map(id => workspaceChild(W(id))),
    createdAt: NOW,
    updatedAt: NOW,
  }
  return { [ROOT_FOLDER_ID]: root }
}

describe('orderPinnedFirst', () => {
  it('promotes pins in registry order and preserves the remaining caller order', () => {
    const rows = [{ id: S('a') }, { id: S('b') }, { id: S('c') }, { id: S('d') }]
    expect(orderPinnedFirst(rows, [S('c'), S('a')]).map(row => row.id)).toEqual([
      S('c'), S('a'), S('b'), S('d'),
    ])
    expect(orderPinnedFirst(rows, [S('c'), S('c')]).map(row => row.id)).toEqual([
      S('c'), S('a'), S('b'), S('d'),
    ])
  })

  it('never promotes a blank or excluded row', () => {
    const rows = [{ id: S('blank'), blank: true }, { id: S('a') }, { id: S('b') }]
    expect(orderPinnedFirst(rows, [S('blank'), S('a')]).map(row => row.id)).toEqual([
      S('a'), S('blank'), S('b'),
    ])
    expect(orderPinnedFirst(rows, [S('b')], new Set([S('b')])).map(row => row.id)).toEqual([
      S('blank'), S('a'), S('b'),
    ])
  })
})

describe('workspace pin derivation', () => {
  it('leads with pinned rows, flags them, and counts them even while collapsed', () => {
    const ws = workspace('w', ['s1', 's2', 's3', 's4'])
    const sessions = sessionState([
      summary('s1', 400),
      summary('s2', 300),
      summary('s3', 200),
      summary('s4', 100),
    ])

    const leaf = deriveWorkspaceLeaf(sessions, ws, [], view(['w']), undefined, [S('s3'), S('s1')])
    expect(leaf.sessions.map(session => session.id)).toEqual([S('s3'), S('s1'), S('s2'), S('s4')])
    expect(leaf.sessions.map(session => session.pinned)).toEqual([true, true, false, false])
    expect(leaf.pinnedCount).toBe(2)

    const collapsed = deriveWorkspaceLeaf(sessions, ws, [], view([]), undefined, [S('s3'), S('s1')])
    expect(collapsed.sessions).toEqual([])
    expect(collapsed.pinnedCount).toBe(2)
  })

  it('does not promote or count an archived pin when archived rows are visible', () => {
    const ws = workspace('w', ['s1', 's2', 's3'])
    const sessions = sessionState([
      summary('s1', 400),
      summary('s2', 300),
      summary('s3', 200),
    ])

    const leaf = deriveWorkspaceLeaf(
      sessions,
      ws,
      [S('s3')],
      view(['w'], 'show'),
      undefined,
      [S('s3'), S('s1')],
    )
    expect(leaf.sessions.map(session => session.id)).toEqual([S('s1'), S('s2'), S('s3')])
    expect(leaf.sessions.map(session => session.pinned)).toEqual([true, false, false])
    expect(leaf.pinnedCount).toBe(1)
  })

  it('pins flat rows first while keeping the rest newest-first', () => {
    const sessions = sessionState([
      summary('s1', 100),
      summary('s2', 400),
      summary('s3', 300),
      summary('s4', 200),
    ])
    const rows = deriveFlat(sessions, [], undefined, 'default', [S('s1')])
    expect(rows.map(row => row.id)).toEqual([S('s1'), S('s2'), S('s3'), S('s4')])
    expect(rows.map(row => row.pinned)).toEqual([true, false, false, false])
  })

  it('passes pins through the folder forest and the recency module', () => {
    const ws = workspace('w', ['s1', 's2', 's3'])
    const sessions = sessionState([
      summary('s1', 300),
      summary('s2', 200),
      summary('s3', 100),
    ])

    const forest = deriveFolderForest(
      sessions,
      [ws],
      rootTree(['w']),
      [],
      view(['w']),
      undefined,
      [S('s2'), S('s1')],
    )
    const leaf = forest.topRows[0]
    expect(leaf?.kind).toBe('workspace')
    if (leaf?.kind === 'workspace') {
      expect(leaf.leaf.sessions.map(session => session.id)).toEqual([S('s2'), S('s1'), S('s3')])
      expect(leaf.leaf.pinnedCount).toBe(2)
    }

    const [recent] = deriveRecentWorkspaces(
      [ws],
      sessions,
      {},
      5,
      view([recentGroupKey(W('w'))]),
      [],
      undefined,
      [S('s2')],
    )
    expect(recent?.sessions.map(session => session.id)).toEqual([S('s2'), S('s1'), S('s3')])
    expect(recent?.pinnedCount).toBe(1)
  })
})
