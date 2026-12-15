// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  FolderDepthExceededError,
  FolderNameConflictError,
  FolderRootProtectedError,
  FolderId,
  ROOT_FOLDER_ID,
  type FolderRecord,
} from '../src/client/model.ts'
import { createEnhancedWorkspaceStore } from '../src/client/store.ts'

const W = (id: string): WorkspaceId => id as WorkspaceId
const F = (id: string): FolderId => FolderId(id)

/** A record's folder-kind children, in account order. */
const folderIdsOf = (record: FolderRecord | undefined): FolderId[] =>
  (record?.children ?? []).filter(child => child.kind === 'folder').map(child => child.id as FolderId)

/** A record's workspace-kind children, in account order. */
const workspaceIdsOf = (record: FolderRecord | undefined): WorkspaceId[] =>
  (record?.children ?? []).filter(child => child.kind === 'workspace').map(child => child.id as WorkspaceId)

beforeEach(() => {
  localStorage.clear()
})

describe('enhanced workspace store', () => {
  it('persists the archived-session filter and restores the default for legacy envelopes', () => {
    const instance = createEnhancedWorkspaceStore().create()
    expect(instance.getSnapshot().archivedFilter).toBe('default')
    instance.actions.setArchivedFilter('show')
    expect(instance.getSnapshot().archivedFilter).toBe('show')
    const envelope = structuredClone(instance.getSnapshot())
    instance.actions.setArchivedFilter('only')
    instance.actions.restoreEnvelope(envelope, [])
    expect(instance.getSnapshot().archivedFilter).toBe('show')
    const legacy = structuredClone(envelope) as unknown as Record<string, unknown>
    delete legacy.archivedFilter
    instance.actions.restoreEnvelope(legacy, [])
    expect(instance.getSnapshot().archivedFilter).toBe('default')
    // The mode is durable view state: restoring it keeps the rest untouched.
    expect(instance.getSnapshot().groupBy).toBe('workspace')
  })

  it('sets TODO idempotently in insertion order independently from favorites and workspace pruning', () => {
    const instance = createEnhancedWorkspaceStore().create()
    const before = instance.getSnapshot()
    expect(before.todoSessionIds).toEqual([])
    instance.actions.setSessionTodo('missing', false)
    expect(instance.getSnapshot()).toBe(before)
    instance.actions.setSessionFavorite('s1', true)
    instance.actions.setSessionTodo('s2', true)
    instance.actions.setSessionTodo('s1', true)
    const marked = instance.getSnapshot()
    instance.actions.setSessionTodo('s2', true)
    expect(instance.getSnapshot()).toBe(marked)
    expect(marked.todoSessionIds).toEqual(['s2', 's1'])
    instance.actions.setSessionTodo('s2', false)
    instance.actions.setSessionTodo('s2', true)
    instance.actions.retainLiveKeys([])
    const next = instance.getSnapshot()
    expect(next.todoSessionIds).toEqual(['s1', 's2'])
    expect(next.favoriteSessionIds).toEqual(['s1'])
    expect(next.folders).toBe(before.folders)
    expect(next.recentTouchById).toBe(before.recentTouchById)
    expect(next.groupExpansion).toBe(before.groupExpansion)
  })

  it('restores a copied TODO account and resets it when restoring old envelopes', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.setSessionTodo('s1', true)
    const envelope = structuredClone(instance.getSnapshot())
    instance.actions.restoreEnvelope(envelope, [])
    expect(instance.getSnapshot().todoSessionIds).toEqual(['s1'])
    expect(instance.getSnapshot().todoSessionIds).not.toBe(envelope.todoSessionIds)
    instance.actions.setSessionTodo('s2', true)
    expect(envelope.todoSessionIds).toEqual(['s1'])
    delete envelope.todoSessionIds
    instance.actions.restoreEnvelope(envelope, [])
    expect(instance.getSnapshot().todoSessionIds).toEqual([])
    instance.actions.setSessionTodo('s3', true)
    expect(instance.getSnapshot().todoSessionIds).toEqual(['s3'])
  })

  it('merges completion acknowledgements by revision without changing unrelated viewing state', () => {
    const instance = createEnhancedWorkspaceStore().create()
    const before = instance.getSnapshot()
    instance.actions.markCompletionsRead({ s1: 100, s2: 200 })
    const first = instance.getSnapshot()
    instance.actions.markCompletionsRead({ s1: 101, s3: 300 })
    const next = instance.getSnapshot()
    expect(next.completionReadAtById).toEqual({ s1: 101, s2: 200, s3: 300 })
    expect(first.completionReadAtById).toEqual({ s1: 100, s2: 200 })
    expect(next.folders).toBe(before.folders)
    expect(next.recentTouchById).toBe(before.recentTouchById)
    expect(next.groupExpansion).toBe(before.groupExpansion)
    instance.actions.retainLiveKeys([])
    expect(instance.getSnapshot().completionReadAtById).toEqual({ s1: 101, s2: 200, s3: 300 })
  })

  it('round-trips acknowledgement revisions and clears them when restoring a legacy envelope', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.markCompletionsRead({ s1: 100 })
    const envelope = structuredClone(instance.getSnapshot())
    const restored = createEnhancedWorkspaceStore().create()
    restored.actions.restoreEnvelope(envelope, [])
    expect(restored.getSnapshot().completionReadAtById).toEqual({ s1: 100 })
    restored.actions.markCompletionsRead({ s1: 101 })
    expect(envelope.completionReadAtById).toEqual({ s1: 100 })
    delete envelope.completionReadAtById
    restored.actions.restoreEnvelope(envelope, [])
    expect(restored.getSnapshot().completionReadAtById).toEqual({})
  })

  it('initializes with the root folder record and default view fields', () => {
    const store = createEnhancedWorkspaceStore().create()
    const state = store.getSnapshot()
    expect(state.folders[ROOT_FOLDER_ID]).toMatchObject({
      folderId: 'root',
      parentFolderId: null,
      children: [],
    })
    expect(state.groupBy).toBe('workspace')
    expect(state.orderBy).toBe('updated')
    expect(state.folderExpansion).toEqual({})
    expect(state.recentTouchById).toEqual({})
    expect(state.pinnedWorkspaceIds).toEqual([])
    expect(state.favoriteSessionIds).toEqual([])
  })

  it('pins idempotently in insertion order without changing tree or recency', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.adoptWorkspace(W('w1'))
    instance.actions.adoptWorkspace(W('w2'))
    const before = instance.getSnapshot()
    instance.actions.setWorkspacePinned(W('w2'), true)
    instance.actions.setWorkspacePinned(W('w1'), true)
    instance.actions.setWorkspacePinned(W('w2'), true)
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual(['w2', 'w1'])
    instance.actions.setWorkspacePinned(W('missing'), false)
    instance.actions.setWorkspacePinned(W('w2'), false)
    instance.actions.setWorkspacePinned(W('w2'), true)
    const after = instance.getSnapshot()
    expect(after.pinnedWorkspaceIds).toEqual(['w1', 'w2'])
    expect(after.folders).toBe(before.folders)
    expect(after.recentTouchById).toBe(before.recentTouchById)
    instance.actions.retainLiveKeys([W('w2')])
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual(['w2'])
    instance.actions.retainLiveKeys([])
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([])
  })

  it('moves existing pins as a block without changing membership, folders or recency', () => {
    const instance = createEnhancedWorkspaceStore().create()
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      instance.actions.adoptWorkspace(W(id))
      instance.actions.setWorkspacePinned(W(id), true)
    }
    const before = instance.getSnapshot()
    instance.actions.moveWorkspacePins([W('d'), W('b'), W('unpinned')], W('a'), 'before')
    const after = instance.getSnapshot()
    expect(after.pinnedWorkspaceIds).toEqual(['b', 'd', 'a', 'c', 'e'])
    expect(after.folders).toBe(before.folders)
    expect(after.recentTouchById).toBe(before.recentTouchById)

    instance.actions.moveWorkspacePins([W('b'), W('d')], W('a'), 'before')
    instance.actions.moveWorkspacePins([W('b'), W('d')], W('b'), 'after')
    instance.actions.moveWorkspacePins([W('b')], W('missing'), 'after')
    expect(instance.getSnapshot()).toBe(after)

    const restored = createEnhancedWorkspaceStore().create()
    restored.actions.restoreEnvelope(after, ['a', 'b', 'c', 'd', 'e'].map(W))
    expect(restored.getSnapshot().pinnedWorkspaceIds).toEqual(['b', 'd', 'a', 'c', 'e'])
  })

  it('restores pins and defaults old envelopes to an empty pin account', () => {
    const instance = createEnhancedWorkspaceStore().create()
    const envelope = structuredClone(instance.getSnapshot())
    envelope.pinnedWorkspaceIds = [W('w2'), W('dead'), W('w1')]
    instance.actions.restoreEnvelope(envelope, [W('w1'), W('w2')])
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual(['w2', 'w1'])
    delete envelope.pinnedWorkspaceIds
    instance.actions.restoreEnvelope(envelope, [W('w1'), W('w2')])
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([])
  })

  it('keeps the runtime directory-missing account across hydration instead of clearing it', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.setMissingWorkspaces([W('w2'), W('dead')])
    instance.actions.setWorkspaceArchived(W('w1'), true)
    // The persistence layer strips the runtime account from every save, so the
    // durable envelope never carries it. Hydration must keep the live verdict.
    const envelope = structuredClone(instance.getSnapshot()) as unknown as Record<string, unknown>
    delete envelope.missingWorkspaceIds
    instance.actions.restoreEnvelope(envelope, [W('w1'), W('w2')])
    expect(instance.getSnapshot().missingWorkspaceIds).toEqual([W('w2')])
    // The explicit user archive is a separate durable account and is untouched.
    expect(instance.getSnapshot().archivedWorkspaceIds).toEqual([W('w1')])

    // A legacy envelope that still holds ids may only ADD to the runtime
    // account (dead ids pruned against the Host baseline), never clear it.
    const legacy = structuredClone(instance.getSnapshot()) as unknown as Record<string, unknown>
    legacy.missingWorkspaceIds = [W('w1'), W('dead')]
    instance.actions.restoreEnvelope(legacy, [W('w1'), W('w2')])
    expect(instance.getSnapshot().missingWorkspaceIds).toEqual([W('w2'), W('w1')])
  })

  it('favorites and unfavorites idempotently without changing other viewing state', () => {
    const instance = createEnhancedWorkspaceStore().create()
    const before = instance.getSnapshot()
    instance.actions.setSessionFavorite('missing', false)
    expect(instance.getSnapshot()).toBe(before)
    instance.actions.setSessionFavorite('s2', true)
    instance.actions.setSessionFavorite('s1', true)
    const favorited = instance.getSnapshot()
    instance.actions.setSessionFavorite('s2', true)
    expect(instance.getSnapshot()).toBe(favorited)
    expect(favorited.favoriteSessionIds).toEqual(['s2', 's1'])
    instance.actions.setSessionFavorite('s2', false)
    const unfavorited = instance.getSnapshot()
    instance.actions.setSessionFavorite('s2', false)
    expect(instance.getSnapshot()).toBe(unfavorited)
    instance.actions.setSessionFavorite('s2', true)
    expect(instance.getSnapshot().favoriteSessionIds).toEqual(['s1', 's2'])
    expect(instance.getSnapshot().folders).toBe(before.folders)
    expect(instance.getSnapshot().recentTouchById).toBe(before.recentTouchById)
    instance.actions.retainLiveKeys([W('unrelated-workspace')])
    instance.actions.retainLiveKeys([])
    expect(instance.getSnapshot().favoriteSessionIds).toEqual(['s1', 's2'])
  })

  it('restores favorites and cancellation through JSON, and clears them for a legacy envelope', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.setSessionFavorite('s1', true)
    instance.actions.setSessionFavorite('s2', true)
    const saved = JSON.parse(JSON.stringify(instance.getSnapshot()))
    const restored = createEnhancedWorkspaceStore().create()
    restored.actions.restoreEnvelope(saved, [])
    expect(restored.getSnapshot().favoriteSessionIds).toEqual(['s1', 's2'])
    restored.actions.setSessionFavorite('s1', false)
    const cancelled = JSON.parse(JSON.stringify(restored.getSnapshot()))
    instance.actions.restoreEnvelope(cancelled, [W('new-workspace')])
    expect(instance.getSnapshot().favoriteSessionIds).toEqual(['s2'])
    delete saved.favoriteSessionIds
    instance.actions.restoreEnvelope(saved, [])
    expect(instance.getSnapshot().favoriteSessionIds).toEqual([])
  })

  it('creates folders through the action and persists sibling checks', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.createFolder(ROOT_FOLDER_ID, '产品组')
    const after = instance.getSnapshot()
    expect(folderIdsOf(after.folders[ROOT_FOLDER_ID])).toHaveLength(1)
    expect(() => instance.actions.createFolder(ROOT_FOLDER_ID, '产品组')).toThrow(FolderNameConflictError)
    expect(() => instance.actions.renameFolder(ROOT_FOLDER_ID, 'x')).toThrow(FolderRootProtectedError)
  })

  it('enforces the depth cap through the action', () => {
    const instance = createEnhancedWorkspaceStore().create()
    let parent = ROOT_FOLDER_ID
    for (let level = 2; level <= 6; level++) {
      instance.actions.createFolder(parent, `lvl-${level}`)
      // The action mints the record id itself (crypto.randomUUID): read the
      // new folder's id back from the tree instead of assuming the name.
      parent = folderIdsOf(instance.getSnapshot().folders[parent]).at(-1)!
    }
    expect(() => instance.actions.createFolder(parent, 'too-deep')).toThrow(FolderDepthExceededError)
  })

  it('deletes folders with promotion and clears their expansion entry', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.createFolder(ROOT_FOLDER_ID, 'a')
    const a = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    instance.actions.setFolderExpanded(a, true)
    instance.actions.deleteFolder(a)
    const after = instance.getSnapshot()
    expect(folderIdsOf(after.folders[ROOT_FOLDER_ID])).toEqual([])
    expect(after.folderExpansion[a]).toBeUndefined()
  })

  it('moves workspaces between folders and keeps the tree consistent', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.adoptWorkspace(W('w1'))
    instance.actions.createFolder(ROOT_FOLDER_ID, '团队')
    const team = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    instance.actions.moveWorkspaceIn(W('w1'), team)
    const after = instance.getSnapshot()
    expect(workspaceIdsOf(after.folders[team])).toEqual([W('w1')])
    expect(workspaceIdsOf(after.folders[ROOT_FOLDER_ID])).toEqual([])
    // Idempotent adoption does not duplicate membership.
    instance.actions.adoptWorkspace(W('w1'))
    expect(workspaceIdsOf(instance.getSnapshot().folders[team])).toEqual([W('w1')])
  })

  it('records touches and prunes dead keys on the baseline', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.adoptWorkspace(W('w1'))
    instance.actions.touchWorkspace(W('w1'))
    expect(instance.getSnapshot().recentTouchById[W('w1')]).toBeGreaterThan(0)
    instance.actions.retainLiveKeys([W('other')])
    const after = instance.getSnapshot()
    expect(after.recentTouchById).toEqual({})
    expect(workspaceIdsOf(after.folders[ROOT_FOLDER_ID])).toEqual([])
    expect(after.folders[ROOT_FOLDER_ID]).toBeDefined()
  })

  it('collapses only the workspace-list rows through the all action', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.adoptWorkspace(W('w1'))
    instance.actions.createFolder(ROOT_FOLDER_ID, 'a')
    const a = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    instance.actions.setFolderExpanded(a, true)
    instance.actions.setGroupExpanded(W('w1'), true)
    instance.actions.setGroupExpanded('recent:w1', true)
    instance.actions.collapseAll()
    const after = instance.getSnapshot()
    // The "all" section folds — folder and tree-row session groups — while
    // the recency rows keep their expansion; the tree itself stays intact.
    expect(after.folderExpansion).toEqual({})
    expect(after.groupExpansion).toEqual({ 'recent:w1': true })
    expect(folderIdsOf(after.folders[ROOT_FOLDER_ID])).toEqual([a])
  })

  it('collapses only the recency rows through the recents action', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.adoptWorkspace(W('w1'))
    instance.actions.createFolder(ROOT_FOLDER_ID, 'a')
    const a = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    instance.actions.setFolderExpanded(a, true)
    instance.actions.setGroupExpanded(W('w1'), true)
    instance.actions.setGroupExpanded('recent:w1', true)
    instance.actions.collapseRecents()
    const after = instance.getSnapshot()
    // Only the prefixed recency-row keys fold; the folder and the tree-row
    // keys stay expanded.
    expect(after.groupExpansion).toEqual({ [W('w1')]: true })
    expect(after.folderExpansion).toEqual({ [a]: true })
  })

  it('collapses both modules through the everything action', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.adoptWorkspace(W('w1'))
    instance.actions.createFolder(ROOT_FOLDER_ID, 'a')
    const a = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    instance.actions.setFolderExpanded(a, true)
    instance.actions.setGroupExpanded(W('w1'), true)
    instance.actions.setGroupExpanded('recent:w1', true)
    instance.actions.collapseEverything()
    const after = instance.getSnapshot()
    // The header's collapse is the union of both section actions: folders,
    // tree-row groups, AND recency rows all fold; the tree stays intact.
    expect(after.folderExpansion).toEqual({})
    expect(after.groupExpansion).toEqual({})
    expect(folderIdsOf(after.folders[ROOT_FOLDER_ID])).toEqual([a])
  })

  it('keeps prefixed recency-row expansion keys in step with their workspace on the baseline', () => {
    const instance = createEnhancedWorkspaceStore().create()
    instance.actions.setGroupExpanded('recent:w1', true)
    instance.actions.setGroupExpanded(W('w1'), true)
    // Live baseline: both the row key and the tree key survive…
    instance.actions.retainLiveKeys([W('w1')])
    let after = instance.getSnapshot()
    expect(after.groupExpansion).toEqual({ 'recent:w1': true, [W('w1')]: true })
    // …and a dead workspace takes its prefixed row key with it.
    instance.actions.retainLiveKeys([W('other')])
    after = instance.getSnapshot()
    expect(after.groupExpansion).toEqual({})
  })
})
describe('enhanced workspace store persistence envelope', () => {
  it('restores the envelope through the action and converges onto the baseline', () => {
    const instance = createEnhancedWorkspaceStore().create()
    // Build a durable envelope through the same actions (models a previous
    // session's state): folder 团队 with w1 inside, dead w2 at root.
    instance.actions.adoptWorkspace(W('w2'))
    instance.actions.createFolder(ROOT_FOLDER_ID, '团队')
    const team = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    instance.actions.adoptWorkspace(W('w1'))
    instance.actions.moveWorkspaceIn(W('w1'), team)
    instance.actions.setFolderExpanded(team, true)
    instance.actions.touchWorkspace(W('w1'))
    const snapshot = instance.getSnapshot()
    const envelope = structuredClone(snapshot)

    // A fresh instance starts empty; the envelope lands wholesale.
    const fresh = createEnhancedWorkspaceStore().create()
    fresh.actions.restoreEnvelope(envelope, [W('w1'), W('w3')])
    const after = fresh.getSnapshot()
    expect(workspaceIdsOf(after.folders[team])).toEqual([W('w1')])
    expect(after.folderExpansion[team]).toBe(true)
    expect(after.recentTouchById[W('w1')]).toBeGreaterThan(0)
    // W('w2') is no longer live: pruned from the root account, and W('w3')
    // (live but absent from the envelope) is adopted at the root head.
    expect(workspaceIdsOf(after.folders[ROOT_FOLDER_ID])).toEqual([W('w3')])
  })

  it('rejects a garbage envelope with a TypeError', () => {
    const instance = createEnhancedWorkspaceStore().create()
    expect(() => instance.actions.restoreEnvelope({ folders: {}, groupBy: 'nope' }, [W('w1')])).toThrow(TypeError)
  })
})
