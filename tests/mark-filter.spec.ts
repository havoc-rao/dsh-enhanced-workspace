import { describe, expect, it } from 'vitest'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { deriveMarkedWorkspaceIds, filterForestByWorkspaceIds, type MarkFilter, type WorkspaceSummary } from '../src/client/mark-filter.ts'
import { FolderId, type FolderRowNode, type ForestResult } from '../src/client/model.ts'

const S = (id: string) => id as SessionId
const W = (id: string) => id as WorkspaceId
const session = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id: S(id), displayTitle: id, running: false, blank: false, retainedBy: {}, updatedAt: 1, ...extra,
})
const list = (items: readonly SessionSummary[]): SessionListState => ({
  ids: items.map(item => item.id), byId: Object.fromEntries(items.map(item => [item.id, item])),
  phase: 'ready', projectionsBySession: {},
})
const workspace = (id: string, members: readonly string[]): WorkspaceSummary => ({ workspaceId: W(id), sessionIds: members.map(S) })

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

function leaf(id: string, expanded = false): FolderRowNode {
  return { kind: 'workspace', leaf: {
    key: id, workspaceId: W(id), cwd: `/${id}`, createdAt: 1, label: id,
    sessionCount: 2, pinnedCount: 0, expanded, containsCurrent: false, status: { ongoing: 1 }, sessions: [],
  } }
}
function folder(id: string, rows: readonly FolderRowNode[], expanded = false, depth = 1): FolderRowNode {
  return { kind: 'folder', node: {
    folderId: FolderId(id), name: id, depth, expanded, rows,
    sessionCount: 10, containsCurrent: true, status: { ongoing: 2 },
  } }
}
function forestFixture(): ForestResult {
  const ungrouped = leaf('ungrouped')
  if (ungrouped.kind !== 'workspace') throw new Error('Expected workspace fixture')
  return {
    topRows: [
      leaf('first'),
      folder('ancestor', [leaf('skip'), folder('nested', [leaf('second', true)], false, 2), leaf('third')], true),
      folder('empty', []), folder('unmatched', [leaf('other')]), leaf('last'),
    ],
    ungrouped: { ...ungrouped.leaf, workspaceId: undefined },
  }
}

describe('deriveMarkedWorkspaceIds', () => {
  it('all means no restriction, even when no mark state exists', () => {
    expect(deriveMarkedWorkspaceIds('all', [], list([]), [], {})).toBeUndefined()
  })

  it.each(['todo', 'favorite'] as const)('%s requires real membership and a loaded nonblank, nonarchived top-level summary', filter => {
    const workspaces = freeze([
      workspace('valid', ['ok']), workspace('also-valid', ['ok', 'missing']),
      workspace('archive', ['archived']), workspace('child', ['child']),
      workspace('blank', ['blank']), workspace('current-blank', ['current-blank']),
      workspace('missing', ['missing']), workspace('unmarked', ['unmarked']), workspace('empty', []),
    ])
    const sessions = freeze(list([
      session('ok'), session('archived'), session('child', { origin: 'subagent', parentId: S('ok') }),
      session('blank', { blank: true }), session('current-blank', { blank: true, retainedBy: { mainView: 1 } }),
      session('unmarked'), session('stray'),
    ]))
    const marks = ['ok', 'archived', 'child', 'blank', 'current-blank', 'missing', 'stray']
    const state = freeze(filter === 'todo' ? { todoSessionIds: marks } : { favoriteSessionIds: marks })
    const archived = freeze([S('archived')])
    const before = JSON.stringify({ workspaces, sessions, state, archived })
    expect([...deriveMarkedWorkspaceIds(filter, workspaces, sessions, archived, state)!]).toEqual(['valid', 'also-valid'])
    expect(JSON.stringify({ workspaces, sessions, state, archived })).toBe(before)
  })

  it('keeps TODO and favorite independent while allowing the same session in both', () => {
    const workspaces = [workspace('todo', ['t']), workspace('favorite', ['f']), workspace('both', ['b'])]
    const sessions = list(['t', 'f', 'b'].map(id => session(id)))
    const state = { todoSessionIds: ['t', 'b'], favoriteSessionIds: ['f', 'b'] }
    expect([...deriveMarkedWorkspaceIds('todo', workspaces, sessions, [], state)!]).toEqual(['todo', 'both'])
    expect([...deriveMarkedWorkspaceIds('favorite', workspaces, sessions, [], state)!]).toEqual(['favorite', 'both'])
  })

  it.each(['todo', 'favorite'] as MarkFilter[])('%s defaults absent marks to an empty match set', filter => {
    expect(deriveMarkedWorkspaceIds(filter, [workspace('w', ['s'])], list([session('s')]), [], {})).toEqual(new Set())
  })
})

describe('filterForestByWorkspaceIds', () => {
  it('passes the original forest through unchanged when unrestricted, including ungrouped', () => {
    const forest = freeze(forestFixture())
    expect(filterForestByWorkspaceIds(forest, undefined)).toBe(forest)
  })

  it('retains only matching workspaces and ancestors without expanding or reordering or mutating input', () => {
    const forest = freeze(forestFixture())
    const before = JSON.stringify(forest)
    const ids = new Set(['third', 'second', 'first', 'last'])
    const filtered = filterForestByWorkspaceIds(forest, ids)
    expect(filtered.topRows).toHaveLength(3)
    expect(filtered.topRows[0]).toBe(forest.topRows[0])
    expect(filtered.topRows[2]).toBe(forest.topRows[4])
    const ancestor = filtered.topRows[1]
    expect(ancestor?.kind).toBe('folder')
    if (ancestor?.kind !== 'folder') throw new Error('Missing ancestor')
    expect(ancestor.node.expanded).toBe(true)
    expect(ancestor.node.rows.map(row => row.kind === 'folder' ? row.node.name : row.leaf.key)).toEqual(['nested', 'third'])
    const nested = ancestor.node.rows[0]
    if (nested?.kind !== 'folder') throw new Error('Missing nested ancestor')
    expect(nested.node.expanded).toBe(false)
    expect(nested.node.rows[0]?.kind === 'workspace' && nested.node.rows[0].leaf.expanded).toBe(true)
    expect(nested.node.depth).toBe(2)
    expect(ancestor.node.sessionCount).toBe(10)
    expect(ancestor.node.containsCurrent).toBe(true)
    expect(ancestor.node.status).toEqual({ ongoing: 2 })
    expect(filtered.ungrouped).toBeUndefined()
    expect(JSON.stringify(forest)).toBe(before)
    expect([...ids]).toEqual(['third', 'second', 'first', 'last'])
  })

  it('drops every folder and ungrouped when no workspace matches', () => {
    expect(filterForestByWorkspaceIds(freeze(forestFixture()), new Set())).toEqual({ topRows: [], ungrouped: undefined })
  })
})
