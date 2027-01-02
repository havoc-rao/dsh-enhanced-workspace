import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionPendingInteractionBase } from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
// The browser (model.ts) declares the approval roster member it consumes;
// this spec's snapshots also carry question entries, standing in for the
// kind ui-user-questions augments into the assembled roster.
declare module '@deepseek-ai/dsh-client-ui-session/client' {
  interface SessionPendingInteractionMap {
    question: {
      readonly key: string
      readonly kind: 'question'
      readonly sessionId: SessionId
    }
  }
}

import {
  ChildAnchorMissingError,
  FolderCycleError,
  FolderDepthExceededError,
  FolderId,
  FolderNameConflictError,
  FolderNotFoundError,
  FolderRootProtectedError,
  MAX_FOLDER_DEPTH,
  ROOT_FOLDER_ID,
  WorkspaceNotInTreeError,
  adoptWorkspaceIn,
  createFolderIn,
  folderChild,
  isPersistedViewState,
  deleteFolderIn,
  depthOf,
  deriveFlat,
  chatTimeBucket,
  deriveTabSessionStatus,
  deriveFolderForest,
  deriveRecentWorkspaces,
  dirActive,
  filterFlatByQuery,
  filterForestByQuery,
  folderOfWorkspace,
  moveFolderIn,
  moveWorkspaceIn,
  mergeWorkspaceStatus,
  observeSessionActivity,
  orderDeltas,
  pendingInteractionOf,
  recentFileList,
  recentFileTree,
  recentGroupKey,
  relativeTime,
  renameFolderIn,
  restoredState,
  retainLiveKeys,
  sessionPendingInteractionsOf,
  sessionStatusDot,
  sessionStatusTableOf,
  sessionWorkingDirectory,
  treeOrder,
  UNGROUPED_KEY,
  isWorkAreaFolderId,
  workAreaDateFolderId,
  workAreaFolderId,
  workSessionLocationOf,
  workspaceChild,
  workspaceSessionStatus,
  type FolderNode,
  type FolderRecord,
  type FolderTree,
  type ForestResult,
  type ForestView,
  type LiveKeysSlice,
  type PersistedViewState,
  type SessionStatusView,
  type SubagentDescendantSummary,
  type WorkspaceLeaf,
} from '../src/client/model.ts'

const F = (id: string): FolderId => FolderId(id)
const W = (id: string): WorkspaceId => id as WorkspaceId
const S = (id: string): SessionId => id as SessionId

const NOW = '2026-09-04T00:00:00.000Z'

describe('sessionWorkingDirectory', () => {
  it('prefers the workingDirectory projection over the immutable header cwd', () => {
    expect(sessionWorkingDirectory({ cwd: '/old', projectionValues: { workingDirectory: '/new' } })).toBe('/new')
    expect(sessionWorkingDirectory({ cwd: '/old' })).toBe('/old')
    expect(sessionWorkingDirectory({ cwd: '/old', projectionValues: { workingDirectory: null } })).toBe('/old')
    expect(sessionWorkingDirectory({ cwd: '/old', projectionValues: { workingDirectory: '' } })).toBe('/old')
  })

  it('flows the projected cwd into derived session rows', () => {
    const id = S('moved')
    const summary = {
      id,
      displayTitle: 'Moved',
      running: false,
      blank: false,
      retainedBy: {},
      updatedAt: 100,
      cwd: '/old',
      projectionValues: { workingDirectory: '/new' },
    } as SessionSummary
    const sessions: SessionListState = { ids: [id], phase: 'ready', projectionsBySession: {}, byId: { [id]: summary } }
    expect(deriveFlat(sessions, [])[0]?.cwd).toBe('/new')
  })
})

describe('chatTimeBucket', () => {
  const now = new Date(2026, 11, 17, 12, 0, 0).getTime()

  it('buckets local calendar days into today/yesterday/last7/last30/earlier', () => {
    expect(chatTimeBucket(new Date(2026, 11, 17, 0, 0, 0).getTime(), now)).toBe('today')
    expect(chatTimeBucket(new Date(2026, 11, 16, 23, 59, 59).getTime(), now)).toBe('yesterday')
    expect(chatTimeBucket(new Date(2026, 11, 15, 0, 0, 0).getTime(), now)).toBe('last7')
    expect(chatTimeBucket(new Date(2026, 11, 11, 0, 0, 0).getTime(), now)).toBe('last7')
    expect(chatTimeBucket(new Date(2026, 11, 10, 23, 59, 59).getTime(), now)).toBe('last30')
    expect(chatTimeBucket(new Date(2026, 10, 18, 0, 0, 0).getTime(), now)).toBe('last30')
    expect(chatTimeBucket(new Date(2026, 10, 17, 23, 59, 59).getTime(), now)).toBe('earlier')
    expect(chatTimeBucket(now + 60_000, now)).toBe('today')
  })
})

function folder(id: string, name: string, parent: FolderId | null, folderIds: string[] = [], workspaceIds: string[] = []): FolderRecord {
  return {
    folderId: F(id),
    name,
    parentFolderId: parent,
    // The unified child account: subfolders first, then workspaces (the
    // legacy accounts' render order) — fixtures stay readable.
    children: [
      ...folderIds.map(id => folderChild(F(id))),
      ...workspaceIds.map(id => workspaceChild(W(id))),
    ],
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function rootTree(workspaceIds: string[] = []): FolderTree {
  return { [ROOT_FOLDER_ID]: folder('root', 'Root', null, [], workspaceIds) }
}

/** A record's folder-kind children, in account order. */
const folderIdsOf = (record: FolderRecord | undefined): FolderId[] =>
  (record?.children ?? []).filter(child => child.kind === 'folder').map(child => child.id as FolderId)

/** A record's workspace-kind children, in account order. */
const workspaceIdsOf = (record: FolderRecord | undefined): WorkspaceId[] =>
  (record?.children ?? []).filter(child => child.kind === 'workspace').map(child => child.id as WorkspaceId)

/** The forest's top-level folder rows, in display order. */
const topFoldersOf = (result: ForestResult): readonly FolderNode[] =>
  result.topRows.filter(row => row.kind === 'folder').map(row => row.node)

/** The forest's top-level workspace leaves, in display order. */
const topWorkspacesOf = (result: ForestResult): readonly WorkspaceLeaf[] =>
  result.topRows.filter(row => row.kind === 'workspace').map(row => row.leaf)

describe('folder tree depth and lookup', () => {
  it('counts depth with root = 1', () => {
    const tree = rootTree()
    expect(depthOf(tree, ROOT_FOLDER_ID)).toBe(1)
    const withChild = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    expect(depthOf(withChild, F('a'))).toBe(2)
    const withGrandchild = createFolderIn(withChild, F('a'), 'b', F('b'), NOW).folders
    expect(depthOf(withGrandchild, F('b'))).toBe(3)
  })

  it('throws on a missing folder', () => {
    const tree = rootTree()
    expect(() => depthOf(tree, F('nope'))).toThrow(FolderNotFoundError)
    expect(folderOfWorkspace(tree, W('w'))).toBeUndefined()
  })
})

describe('createFolderIn', () => {
  it('appends a new folder to the parent account and stamps both records', () => {
    const tree = rootTree()
    const next = createFolderIn(tree, ROOT_FOLDER_ID, '团队', F('a'), NOW)
    expect(folderIdsOf(next.folders[ROOT_FOLDER_ID])).toEqual([F('a')])
    expect(next.folders[F('a')]).toMatchObject({ name: '团队', parentFolderId: ROOT_FOLDER_ID, children: [] })
    expect(next.folders[F('a')]?.updatedAt).toBe(NOW)
  })

  it('rejects a missing parent and a sibling name conflict', () => {
    const tree = rootTree()
    expect(() => createFolderIn(tree, F('missing'), 'x', F('a'), NOW)).toThrow(FolderNotFoundError)
    const withA = createFolderIn(tree, ROOT_FOLDER_ID, 'same', F('a'), NOW).folders
    expect(() => createFolderIn(withA, ROOT_FOLDER_ID, 'same', F('b'), NOW)).toThrow(FolderNameConflictError)
    // Rejects also when only a deeper sibling shares the name? No — siblings only.
    const withAChild = createFolderIn(withA, ROOT_FOLDER_ID, 'top', F('c'), NOW).folders
    expect(() => createFolderIn(withAChild, F('a'), 'top', F('d'), NOW)).not.toThrow()
  })

  it('caps nesting at MAX_FOLDER_DEPTH levels including the root', () => {
    let tree = rootTree()
    let chain = ROOT_FOLDER_ID
    for (let level = 2; level <= MAX_FOLDER_DEPTH; level++) {
      const id = F(`lvl-${level}`)
      tree = createFolderIn(tree, chain, `lvl-${level}`, id, NOW).folders
      chain = id
    }
    // Depth MAX_FOLDER_DEPTH reached: one more level is rejected.
    expect(() => createFolderIn(tree, chain, 'too-deep', F('overflow'), NOW))
      .toThrow(FolderDepthExceededError)
    expect(() => createFolderIn(tree, ROOT_FOLDER_ID, 'sibling', F('x'), NOW)).not.toThrow()
  })
})

describe('renameFolderIn', () => {
  it('renames and enforces sibling uniqueness', () => {
    const tree = createFolderIn(rootTree(), ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    const next = renameFolderIn(tree, F('a'), 'A2', NOW)
    expect(next[F('a')]?.name).toBe('A2')
    expect(() => renameFolderIn(tree, F('a'), 'a', NOW)).not.toThrow()
  })

  it('protects the root and rejects unknown folders', () => {
    expect(() => renameFolderIn(rootTree(), ROOT_FOLDER_ID, 'x', NOW)).toThrow(FolderRootProtectedError)
    expect(() => renameFolderIn(rootTree(), F('nope'), 'x', NOW)).toThrow(FolderNotFoundError)
  })
})

describe('deleteFolderIn (promotion)', () => {
  function populated(): FolderTree {
    // root children: folder 'a' (holds b + w1) … root workspaces w0
    let tree = rootTree(['w0'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = createFolderIn(tree, F('a'), 'b', F('b'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w0'), F('a'), undefined, NOW) // w0 into a (end)
    tree = moveWorkspaceIn(tree, W('w0'), ROOT_FOLDER_ID, undefined, NOW) // w0 back to root (end)
    return tree
  }

  it("promotes the deleted folder's whole child account at its slot (subfolders, then workspaces)", () => {
    // Build: root children = [a]; its workspaces move into `a`.
    let tree = rootTree(['w1', 'w2'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = createFolderIn(tree, F('a'), 'b', F('b'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w1'), F('a'), undefined, NOW)
    tree = moveWorkspaceIn(tree, W('w2'), F('a'), undefined, NOW)
    const rootBefore = tree[ROOT_FOLDER_ID]!
    expect(folderIdsOf(rootBefore)).toEqual([F('a')])
    expect(workspaceIdsOf(rootBefore)).toEqual([])

    const next = deleteFolderIn(tree, F('a'), NOW)
    const root = next[ROOT_FOLDER_ID]!
    // Subfolders first, then workspaces, in relative order — all at slot 0.
    expect(folderIdsOf(root)).toEqual([F('b')])
    expect(workspaceIdsOf(root)).toEqual([W('w1'), W('w2')])
    expect(next[F('a')]).toBeUndefined()
    // Promoted child re-parented to the root.
    expect(next[F('b')]?.parentFolderId).toBe(ROOT_FOLDER_ID)
  })

  it('inserts promoted items at the deleted folder slot among existing siblings', () => {
    let tree = rootTree(['w0', 'w1'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'x', F('x'), NOW).folders
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'y', F('y'), NOW).folders
    tree = createFolderIn(tree, F('a'), 'b', F('b'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w1'), F('a'), undefined, NOW)
    // root children: [x, a, y] (folders) with [w0] at the head; delete `a`
    // at its slot, its own children land there.
    const next = deleteFolderIn(tree, F('a'), NOW)
    // Root children: [w0, x, a, y] with a=[b, w1]; the deleted slot splices
    // the whole mixed account in place.
    expect(next[ROOT_FOLDER_ID]?.children).toEqual([
      workspaceChild(W('w0')),
      folderChild(F('x')),
      folderChild(F('b')),
      workspaceChild(W('w1')),
      folderChild(F('y')),
    ])
  })

  it('promotes an interleaved child account keeping its mixed order at the slot', () => {
    let tree = rootTree(['w0', 'w1'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w0'), F('a'), undefined, NOW)
    tree = createFolderIn(tree, F('a'), 'sub', F('sub'), NOW).folders
    // Interleave inside `a`: workspace w1, workspace w0, folder sub.
    tree = moveWorkspaceIn(tree, W('w1'), F('a'), workspaceChild(W('w0')), NOW)
    const next = deleteFolderIn(tree, F('a'), NOW)
    expect(next[ROOT_FOLDER_ID]?.children).toEqual([
      workspaceChild(W('w1')),
      workspaceChild(W('w0')),
      folderChild(F('sub')),
    ])
    expect(next[F('sub')]?.parentFolderId).toBe(ROOT_FOLDER_ID)
  })

  it('protects the root and rejects unknown folders', () => {
    expect(() => deleteFolderIn(rootTree(), ROOT_FOLDER_ID, NOW)).toThrow(FolderRootProtectedError)
    expect(() => deleteFolderIn(rootTree(), F('nope'), NOW)).toThrow(FolderNotFoundError)
  })
})

describe('moveFolderIn', () => {
  function tree(): FolderTree {
    let t = rootTree()
    for (const id of ['a', 'b', 'c']) t = createFolderIn(t, ROOT_FOLDER_ID, id, F(id), NOW).folders
    t = createFolderIn(t, F('a'), 'deep', F('deep'), NOW).folders
    return t
  }

  it('reorders within the same parent (anchor / end / no-op)', () => {
    // [a, b, c] → move a before c → [b, a, c].
    const move = moveFolderIn(tree(), F('a'), folderChild(F('c')), undefined, NOW)
    expect(folderIdsOf(move[ROOT_FOLDER_ID])).toEqual([F('b'), F('a'), F('c')])
    // Then a to the end: [b, c, a].
    const toEnd = moveFolderIn(move, F('a'), undefined, undefined, NOW)
    expect(folderIdsOf(toEnd[ROOT_FOLDER_ID])).toEqual([F('b'), F('c'), F('a')])
    expect(folderIdsOf(moveFolderIn(tree(), F('a'), folderChild(F('b')), undefined, NOW)[ROOT_FOLDER_ID]))
      .toEqual([F('a'), F('b'), F('c')])
  })

  it('moves across parents (re-parent + position) and updates parentFolderId', () => {
    const moved = moveFolderIn(tree(), F('b'), undefined, F('a'), NOW)
    expect(folderIdsOf(moved[F('a')])).toEqual([F('deep'), F('b')])
    expect(moved[F('b')]?.parentFolderId).toBe(F('a'))
    expect(folderIdsOf(moved[ROOT_FOLDER_ID])).toEqual([F('a'), F('c')])
    // Anchored insert into the target.
    const anchored = moveFolderIn(tree(), F('b'), folderChild(F('deep')), F('a'), NOW)
    expect(folderIdsOf(anchored[F('a')])).toEqual([F('b'), F('deep')])
  })

  it('rejects a cycle (self or descendant target), depth overflow, and root moves', () => {
    const t = tree()
    expect(() => moveFolderIn(t, F('a'), undefined, F('a'), NOW)).toThrow(FolderCycleError)
    expect(() => moveFolderIn(t, F('a'), undefined, F('deep'), NOW)).toThrow(FolderCycleError)
    // Deep-chain `a → chain-3 → … → chain-6` down to the cap on one branch;
    // moving the sibling branch `b` under the deepest chain node is no cycle
    // (the target's parent chain never reaches `b`) but overflows the cap.
    let t2 = t
    let chain = F('a')
    for (let level = 3; level <= MAX_FOLDER_DEPTH; level++) {
      const id = F(`chain-${level}`)
      t2 = createFolderIn(t2, chain, `chain-${level}`, id, NOW).folders
      chain = id
    }
    expect(() => moveFolderIn(t2, F('b'), undefined, chain, NOW)).toThrow(FolderDepthExceededError)
    expect(() => moveFolderIn(t, ROOT_FOLDER_ID, undefined, F('a'), NOW)).toThrow(FolderRootProtectedError)
  })

  it('rejects unknown folders and anchors not in the target', () => {
    const t = tree()
    expect(() => moveFolderIn(t, F('nope'), undefined, ROOT_FOLDER_ID, NOW)).toThrow(FolderNotFoundError)
    expect(() => moveFolderIn(t, F('a'), folderChild(F('c')), F('a'), NOW)).toThrow(ChildAnchorMissingError)
    // A workspace-kind anchor is a valid folder anchor: move b before w-x.
    let interleaved = rootTree(['w-x'])
    interleaved = createFolderIn(interleaved, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    interleaved = createFolderIn(interleaved, ROOT_FOLDER_ID, 'b', F('b'), NOW).folders
    const moved = moveFolderIn(interleaved, F('b'), workspaceChild(W('w-x')), undefined, NOW)
    expect(moved[ROOT_FOLDER_ID]?.children).toEqual([
      folderChild(F('b')),
      workspaceChild(W('w-x')),
      folderChild(F('a')),
    ])
  })
})

describe('moveWorkspaceIn', () => {
  it('reorders within one folder and moves across folders at the anchor', () => {
    let t = rootTree(['w1', 'w2', 'w3'])
    const within = moveWorkspaceIn(t, W('w3'), ROOT_FOLDER_ID, workspaceChild(W('w1')), NOW)
    expect(workspaceIdsOf(within[ROOT_FOLDER_ID])).toEqual([W('w3'), W('w1'), W('w2')])
    t = createFolderIn(t, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    const moved = moveWorkspaceIn(t, W('w2'), F('a'), undefined, NOW)
    expect(workspaceIdsOf(moved[F('a')])).toEqual([W('w2')])
    expect(workspaceIdsOf(moved[ROOT_FOLDER_ID])).toEqual([W('w1'), W('w3')])
  })

  it('interleaves a workspace between folders via a folder-kind anchor', () => {
    // moving w-x before folder `b` lands it BETWEEN a and b.
    let t = rootTree(['w-x'])
    t = createFolderIn(t, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    t = createFolderIn(t, ROOT_FOLDER_ID, 'b', F('b'), NOW).folders
    const interleaved = moveWorkspaceIn(t, W('w-x'), ROOT_FOLDER_ID, folderChild(F('b')), NOW)
    expect(interleaved[ROOT_FOLDER_ID]?.children).toEqual([
      folderChild(F('a')),
      workspaceChild(W('w-x')),
      folderChild(F('b')),
    ])
    // The same anchor inside a folder level: w-y lands between a and deep.
    let inner = createFolderIn(rootTree(['w-y']), ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    inner = createFolderIn(inner, F('a'), 'deep', F('deep'), NOW).folders
    const inside = moveWorkspaceIn(inner, W('w-y'), F('a'), folderChild(F('deep')), NOW)
    expect(inside[F('a')]?.children).toEqual([workspaceChild(W('w-y')), folderChild(F('deep'))])
  })

  it('rejects unknown targets and workspaces outside the tree', () => {
    const t = rootTree(['w1'])
    expect(() => moveWorkspaceIn(t, W('w1'), F('nope'), undefined, NOW)).toThrow(FolderNotFoundError)
    expect(() => moveWorkspaceIn(t, W('nope'), ROOT_FOLDER_ID, undefined, NOW)).toThrow(WorkspaceNotInTreeError)
    expect(() => moveWorkspaceIn(t, W('w1'), ROOT_FOLDER_ID, workspaceChild(W('nope')), NOW)).toThrow(ChildAnchorMissingError)
    // A folder-kind anchor that the target folder does not hold is rejected too.
    expect(() => moveWorkspaceIn(t, W('w1'), ROOT_FOLDER_ID, folderChild(F('nope')), NOW)).toThrow(ChildAnchorMissingError)
  })
})

describe('adoptWorkspaceIn', () => {
  it('prepends to the root account and is idempotent', () => {
    const adopted = adoptWorkspaceIn(rootTree([]), W('w1'), NOW)
    expect(workspaceIdsOf(adopted[ROOT_FOLDER_ID])).toEqual([W('w1')])
    expect(adoptWorkspaceIn(adopted, W('w1'), NOW)).toBe(adopted)
  })
})

describe('retainLiveKeys', () => {
  const slice = (): LiveKeysSlice => ({
    folders: (() => {
      let t = rootTree(['w1'])
      t = createFolderIn(t, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
      return moveWorkspaceIn(t, W('w1'), F('a'), undefined, NOW)
    })(),
    folderExpansion: { a: true },
    recentTouchById: { w1: 1, dead: 2 },
    groupExpansion: { w1: true, dead: true },
    sessionOrderByAccount: { w1: ['s'], dead: ['x'] },
    sessionUpdatedAtByAccount: { w1: { s: 1 }, dead: { x: 2 } },
  })

  it('prunes dead workspace ids everywhere but keeps folders', () => {
    const retained = retainLiveKeys(slice(), [W('w1')])
    expect(workspaceIdsOf(retained.folders[F('a')])).toEqual([W('w1')])
    expect(folderIdsOf(retained.folders[ROOT_FOLDER_ID])).toEqual([F('a')])
    expect(retained.recentTouchById).toEqual({ w1: 1 })
    expect(retained.groupExpansion).toEqual({ w1: true })
    expect(retained.sessionOrderByAccount).toEqual({ w1: ['s'] })
    expect(retained.sessionUpdatedAtByAccount).toEqual({ w1: { s: 1 } })
    expect(retained.folderExpansion).toEqual({ a: true })
  })

  it('strips dead workspace memberships from folder accounts without deleting the folder', () => {
    const retained = retainLiveKeys(slice(), [])
    expect(workspaceIdsOf(retained.folders[F('a')])).toEqual([])
    expect(retained.folders[F('a')]).toBeDefined()
  })

  it('prunes interleaved accounts in place, keeping every folder entry where it sits', () => {
    let t = rootTree(['w1', 'dead'])
    t = createFolderIn(t, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    // Interleaved root: w1, a, dead.
    t = moveWorkspaceIn(t, W('w1'), ROOT_FOLDER_ID, folderChild(F('a')), NOW)
    const state: LiveKeysSlice = {
      folders: t,
      folderExpansion: {},
      recentTouchById: {},
      groupExpansion: {},
      sessionOrderByAccount: {},
      sessionUpdatedAtByAccount: {},
    }
    const retained = retainLiveKeys(state, [W('w1')])
    expect(retained.folders[ROOT_FOLDER_ID]?.children).toEqual([
      workspaceChild(W('w1')),
      folderChild(F('a')),
    ])
  })

  it('returns the same references when nothing is dead', () => {
    const state: LiveKeysSlice = {
      folders: rootTree(['w1']),
      folderExpansion: {},
      recentTouchById: { w1: 1 },
      groupExpansion: { w1: true },
      sessionOrderByAccount: { w1: ['s'] },
      sessionUpdatedAtByAccount: { w1: { s: 1 } },
    }
    expect(retainLiveKeys(state, [W('w1')])).toBe(state)
  })
})

describe('treeOrder', () => {
  it('walks depth-first following the unified child account, root first', () => {
    let t = rootTree(['w0', 'w1', 'w2'])
    t = createFolderIn(t, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    t = createFolderIn(t, F('a'), 'b', F('b'), NOW).folders
    t = moveWorkspaceIn(t, W('w1'), F('a'), undefined, NOW)
    t = moveWorkspaceIn(t, W('w2'), F('b'), undefined, NOW)
    // Root children: w0, w2, a — the account order itself (w1 was moved out
    // after a's workspaces), so w0 surfaces BEFORE the folder subtrees.
    expect(treeOrder(t)).toEqual([W('w0'), W('w2'), W('w1')])
    // The classic "folders first" layout still walks folders first: a layout
    // whose children account leads with its folders.
    let t2 = rootTree(['w0'])
    t2 = createFolderIn(t2, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    t2 = createFolderIn(t2, ROOT_FOLDER_ID, 'b', F('b'), NOW).folders
    t2 = createFolderIn(t2, F('a'), 'deep', F('deep'), NOW).folders
    t2 = moveWorkspaceIn(t2, W('w0'), ROOT_FOLDER_ID, undefined, NOW) // append after both folders
    expect(treeOrder(t2)).toEqual([W('w0')])
  })

  it('follows an interleaved account: workspaces surface at their mixed slot', () => {
    let t = rootTree(['w0'])
    t = createFolderIn(t, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    t = createFolderIn(t, ROOT_FOLDER_ID, 'b', F('b'), NOW).folders
    // Root children: a, w0, b.
    t = moveWorkspaceIn(t, W('w0'), ROOT_FOLDER_ID, folderChild(F('b')), NOW)
    expect(treeOrder(t)).toEqual([W('w0')])
    // w-solo inside b surfaces after b's subtree: b, a, w0 → b's member first.
    let t2 = rootTree(['w0', 'w-solo'])
    t2 = createFolderIn(t2, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    t2 = moveWorkspaceIn(t2, W('w-solo'), F('a'), undefined, NOW)
    t2 = createFolderIn(t2, ROOT_FOLDER_ID, 'b', F('b'), NOW).folders
    t2 = moveWorkspaceIn(t2, W('w0'), ROOT_FOLDER_ID, folderChild(F('b')), NOW)
    expect(treeOrder(t2)).toEqual([W('w-solo'), W('w0')])
  })
})

describe('orderDeltas', () => {
  const ids = (...xs: string[]): WorkspaceId[] => xs.map(W)

  it('emits nothing for an already-aligned order', () => {
    expect(orderDeltas(ids('a', 'b', 'c'), ids('a', 'b', 'c'))).toEqual([])
    expect(orderDeltas(ids('a', 'b', 'c'), ids('a', 'b', 'c'))).toHaveLength(0)
  })

  it('moves one item before its anchor', () => {
    // current a b c → desired b a c: the LIS keeps b, c stable (current
    // positions 1, 2), so the single minimal move pushes a before c — the
    // same final order as moving b before a, but the stable tail anchors at c.
    expect(orderDeltas(ids('a', 'b', 'c'), ids('b', 'a', 'c'))).toEqual([
      { workspaceId: W('a'), beforeWorkspaceId: W('c') },
    ])
  })

  it('moves one item to the end', () => {
    expect(orderDeltas(ids('a', 'b', 'c'), ids('b', 'c', 'a'))).toEqual([
      { workspaceId: W('a') },
    ])
  })

  it('keeps the longest stable run and moves only the rest, in application order', () => {
    // Stable run a, b, d (in order in current); only c moves — appended to the end.
    expect(orderDeltas(ids('a', 'b', 'c', 'd'), ids('a', 'b', 'd', 'c'))).toEqual([
      { workspaceId: W('c') },
    ])
  })

  it('reverses a full list with one end-append per moved item', () => {
    // Desired [c, b, a]: nothing is stable except c; appending b then a reaches it.
    expect(orderDeltas(ids('a', 'b', 'c'), ids('c', 'b', 'a'))).toEqual([
      { workspaceId: W('b') },
      { workspaceId: W('a') },
    ])
  })

  it('keeps repeated same-anchor inserts in desired order', () => {
    // current: a b c d e ; desired: c a b e d → stable a, b, e; c anchors at a, d appends.
    expect(orderDeltas(ids('a', 'b', 'c', 'd', 'e'), ids('c', 'a', 'b', 'e', 'd'))).toEqual([
      { workspaceId: W('d') },
      { workspaceId: W('c'), beforeWorkspaceId: W('a') },
    ])
  })
})

describe('observeSessionActivity', () => {
  const summary = (id: string, updatedAt: number): SessionSummary => ({
    id: S(id),
    displayTitle: id,
    running: false,
    blank: false,
    retainedBy: {},
    updatedAt,
  })

  it('baseline-seeds first-seen sessions and reports no advances', () => {
    const first = observeSessionActivity({}, { [S('s1')]: summary('s1', 100) })
    expect(first.advanced).toEqual([])
    expect(first.seen).toEqual({ s1: 100 })
  })

  it('reports only sessions whose stamp advanced (a new query) and reseeds the table', () => {
    const first = observeSessionActivity({}, {
      [S('s1')]: summary('s1', 100),
      [S('s2')]: summary('s2', 200),
    })
    const second = observeSessionActivity(first.seen, {
      [S('s1')]: summary('s1', 100), // unchanged: no advance
      [S('s2')]: summary('s2', 350), // advanced: a new query landed
      [S('s3')]: summary('s3', 50), // newly seen: seeded, never reported
    })
    expect(second.advanced).toEqual([S('s2')])
    expect(second.seen).toEqual({ s1: 100, s2: 350, s3: 50 })
  })

  it('forgets sessions that vanished instead of reporting them', () => {
    const first = observeSessionActivity({}, { [S('s1')]: summary('s1', 100) })
    const second = observeSessionActivity(first.seen, {})
    expect(second.advanced).toEqual([])
    expect(second.seen).toEqual({})
  })

  it('never reports a stamp moving backwards', () => {
    const first = observeSessionActivity({}, { [S('s1')]: summary('s1', 100) })
    const second = observeSessionActivity(first.seen, { [S('s1')]: summary('s1', 50) })
    expect(second.advanced).toEqual([])
    expect(second.seen).toEqual({ s1: 50 })
  })
})

describe('sessionStatusDot / dirActive', () => {
  it('prioritizes pending interaction, live activity, then the completion reminder', () => {
    const node = (overrides: Partial<Parameters<typeof sessionStatusDot>[0]> = {}): Parameters<typeof sessionStatusDot>[0] => ({
      pendingInteraction: undefined,
      running: false,
      runningSubagentCount: 0,
      completed: false,
      blank: false,
      ...overrides,
    })
    expect(sessionStatusDot(node())).toBeUndefined() // idle: no dot
    expect(sessionStatusDot(node({ blank: true, completed: true }))).toBeUndefined()
    expect(sessionStatusDot(node({ pendingInteraction: 'approval' }))).toBe('warning')
    expect(sessionStatusDot(node({ pendingInteraction: 'escalation' }))).toBe('warning')
    // Pending interaction outranks running.
    expect(sessionStatusDot(node({ pendingInteraction: 'question', running: true }))).toBe('warning')
    expect(sessionStatusDot(node({ running: true }))).toBe('ongoing')
    expect(sessionStatusDot(node({ runningSubagentCount: 2 }))).toBe('ongoing')
    expect(sessionStatusDot(node({ completed: true }))).toBe('done')
    expect(sessionStatusDot(node({ completed: true, failed: true }))).toBe('error')
    expect(sessionStatusDot(node({ failed: true }))).toBeUndefined()
    expect(sessionStatusDot(node({ completed: true, failed: true, running: true }))).toBe('ongoing')
    expect(sessionStatusDot(node({ completed: true, failed: true, runningSubagentCount: 1 }))).toBe('ongoing')
    expect(sessionStatusDot(node({ completed: true, failed: true, pendingInteraction: 'approval' }))).toBe('warning')
  })

  it('marks every dir holding the current session, collapsed or expanded', () => {
    // The mark is the ancestor trail: it must survive collapse, so a hidden
    // session still leaves every father dir lit level by level.
    expect(dirActive(true)).toBe(true)
    expect(dirActive(false)).toBe(false)
  })

  it('aggregates a workspace group\'s status counts: waiting > working > completed; blanks never count', () => {
    // Same per-session outranking as the session rows' dots; the counts must
    // come from the member summaries so a COLLAPSED leaf (whose session rows
    // list is empty) still carries the marker.
    const summary = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
      id: S(id),
      displayTitle: id,
      running: false,
      blank: false,
      retainedBy: {},
      updatedAt: 100,
      ...overrides,
    })
    // indexSubagentDescendants is private; feed the projected map the same
    // shape sessionNode consumes (running descendants per parent id).
    const descendants = new Map<SessionId, SubagentDescendantSummary>([
      [S('s2'), { count: 1, runningCount: 1 }],
    ])
    // UI-status facts: the completion reminder (s3/s4) and the pending
    // approval (s5) — built-in parity: only these render/ count, never idle.
    const statuses = new Map<SessionId, SessionStatusView>([
      [S('s3'), { pendingInteraction: undefined, completionUnread: true }],
      [S('s4'), { pendingInteraction: undefined, completionUnread: true }],
      [S('s5'), { pendingInteraction: { kind: 'approval' }, completionUnread: false }],
    ])
    expect(workspaceSessionStatus([], descendants)).toEqual({})
    expect(workspaceSessionStatus([summary('u')], descendants, statuses)).toEqual({}) // idle: no state
    expect(workspaceSessionStatus([
      summary('u'),
      summary('s1', { running: true }), // own activity → working
      summary('s2'), // subagent running under it → working
      summary('s3'), // completion reminder → done
      summary('s4', { running: true }), // activity outranks the reminder
      summary('s5'), // pending interaction → waiting (outranks idle)
      summary('s6', { blank: true, running: true }), // not a visible session
    ], descendants, statuses)).toEqual({ warning: 1, ongoing: 3, done: 1 })
  })
})

describe('deriveTabSessionStatus', () => {
  it('splits live top-level tasks by tab and skips archived, blank and subagent rows', () => {
    const workspace = (id: string, title: string, sessionIds: string[]): WorkspaceView => ({
      workspaceId: W(id),
      path: `/projects/${id}`,
      title,
      sessionIds: sessionIds.map(S),
      createdAt: NOW,
      updatedAt: NOW,
    })
    const chat = workspace('w-chat', 'default-workspace', ['c1', 'c2', 'c-arch', 'c-blank'])
    const work = workspace('w-work', 'Work', ['w1', 'w2', 'w3', 'w4', 'w5', 'w-arch'])
    const archived = workspace('w-archived', 'Archived', ['a1'])
    const summary = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
      id: S(id),
      displayTitle: id,
      running: false,
      blank: false,
      retainedBy: {},
      updatedAt: 100,
      ...overrides,
    })
    const list: SessionListState = {
      ids: [S('c1'), S('c2'), S('c-arch'), S('c-blank'), S('w1'), S('w2'), S('w3'), S('w4'), S('w5'), S('w-arch'), S('a1'), S('u1'), S('sub')],
      phase: 'ready',
      projectionsBySession: {},
      byId: {
        c1: summary('c1', { running: true }),
        c2: summary('c2'),
        'c-arch': summary('c-arch'),
        'c-blank': summary('c-blank', { blank: true, running: true }),
        w1: summary('w1'),
        w2: summary('w2'),
        w3: summary('w3'),
        w4: summary('w4'),
        w5: summary('w5'),
        'w-arch': summary('w-arch', { running: true }),
        a1: summary('a1', { running: true }),
        u1: summary('u1', { running: true }),
        sub: summary('sub', { origin: 'subagent', parentId: S('w1'), running: true }),
      } as Record<SessionId, SessionSummary>,
    }
    const statuses = new Map<SessionId, SessionStatusView>([
      [S('c2'), { pendingInteraction: undefined, completionUnread: true }],
      [S('c-arch'), { pendingInteraction: undefined, completionUnread: true }],
      [S('w2'), { pendingInteraction: { kind: 'approval' }, completionUnread: false }],
      [S('w3'), { pendingInteraction: undefined, completionUnread: true, completionFailed: true }],
      [S('w4'), { pendingInteraction: undefined, completionUnread: true }],
      [S('w-arch'), { pendingInteraction: undefined, completionUnread: true }],
    ])

    const counts = deriveTabSessionStatus(
      [chat, work, archived],
      list,
      statuses,
      new Set([S('c1'), S('c2'), S('c-arch'), S('c-blank')]),
      new Set(['w-archived']),
      [S('c-arch'), S('w-arch')],
    )

    // c1 running; c2 done; archived/blank chat rows ignored.
    expect(counts.chat).toEqual({ ongoing: 1, done: 1 })
    // w1 promoted by its running subagent; w2 waiting; w3 error; w4 done;
    // w5 idle; ungrouped u1 counts; archived Workspace a1 and archived w-arch ignored.
    expect(counts.workspace).toEqual({ warning: 1, ongoing: 2, error: 1, done: 1 })
  })
})

describe('pendingInteractionOf / sessionPendingInteractionsOf', () => {
  it('maps the three framework kinds onto the row presentation union', () => {
    expect(pendingInteractionOf({ kind: 'approval' })).toBe('approval')
    expect(pendingInteractionOf({ kind: 'plan-review' })).toBe('plan-review')
    expect(pendingInteractionOf({ kind: 'question' })).toBe('question')
    expect(pendingInteractionOf(undefined)).toBeUndefined()
    expect(pendingInteractionOf({ kind: 'unknown-kind' })).toBeUndefined()
  })

  it('refines the sandbox-escalation approval into the dedicated annotation, keyed off the stable reason prefix', () => {
    // approveEscalation composes `escalate sandbox to <mode>: <justification>`.
    expect(pendingInteractionOf({ kind: 'approval', reason: 'escalate sandbox to workspace-write: fixture' })).toBe('escalation')
    expect(pendingInteractionOf({ kind: 'approval', reason: 'escalate sandbox to danger-full-access: fixture' })).toBe('escalation')
    // Any other reason — or none at all — stays a plain approval.
    expect(pendingInteractionOf({ kind: 'approval', reason: 'allow read of ~/.ssh/config' })).toBe('approval')
    expect(pendingInteractionOf({ kind: 'approval' })).toBe('approval')
  })

  it('reads the ui-session snapshot as the browser entry view (the roster seam types the escalation reason)', () => {
    // The plugin's local compile knows the approval roster member; base
    // entries stand in for the kinds other packages augment (question…).
    const snapshot: SessionStatusSnapshot = new Map<SessionId, SessionStatus>([
      [S('s1'), { running: false, pendingInteraction: { key: 'approval:1', kind: 'approval', sessionId: S('s1'), reason: 'escalate sandbox to workspace-write: fixture' }, completionUnread: false, completionFailed: false }],
      [S('s2'), { running: false, pendingInteraction: { key: 'approval:2', kind: 'approval', sessionId: S('s2') }, completionUnread: false, completionFailed: false }],
      [S('s3'), { running: false, pendingInteraction: { key: 'question:1', kind: 'question', sessionId: S('s3') }, completionUnread: true, completionFailed: false }],
    ])
    const viewed = sessionPendingInteractionsOf(snapshot)
    expect(pendingInteractionOf(viewed.get(S('s1')))).toBe('escalation')
    expect(pendingInteractionOf(viewed.get(S('s2')))).toBe('approval')
    expect(pendingInteractionOf(viewed.get(S('s3')))).toBe('question')
    expect(pendingInteractionOf(viewed.get(S('s4')))).toBeUndefined()
    // The status table is the single projection the row dots read: pending
    // interaction + the completion reminder; absent sessions carry nothing.
    const table = sessionStatusTableOf(snapshot)
    expect(table.get(S('s1'))?.completionUnread).toBe(false)
    expect(table.get(S('s3'))?.completionUnread, 'the unread completion flows into the table').toBe(true)
    expect(table.get(S('s4'))).toBeUndefined()
    expect(table.get(S('s3'))?.pendingInteraction).toBeDefined()
  })
})

describe('sessionStatusTableOf', () => {
  it('propagates failed completions into rows and collapsed workspace counts until acknowledged', () => {
    const id = S('failed-session')
    const failure = { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: true }
    const snapshot: SessionStatusSnapshot = new Map([[id, failure]])
    const summary: SessionSummary = { id, displayTitle: 'Failed', running: false, blank: false, retainedBy: {}, updatedAt: 100 }
    const sessions: SessionListState = { ids: [id], phase: 'ready', projectionsBySession: {}, byId: { [id]: summary } }
    const table = sessionStatusTableOf(snapshot, {}, sessions)
    expect(table.get(id)?.completionFailed).toBe(true)
    expect(deriveFlat(sessions, [], table)[0]).toMatchObject({ failed: true, completed: true })
    expect(workspaceSessionStatus([summary], undefined, table)).toEqual({ error: 1 })
    const read = sessionStatusTableOf(snapshot, { [id]: 100 }, sessions)
    expect(workspaceSessionStatus([summary], undefined, read)).toEqual({})
    expect(snapshot.get(id)?.completionUnread).toBe(true)
  })

  it('hides only an acknowledged revision and restores the reminder for a later revision', () => {
    const id = S('revision-session')
    const pendingInteraction: SessionStatus['pendingInteraction'] = {
      key: 'q:revision', kind: 'question', sessionId: id,
    }
    const snapshot: SessionStatusSnapshot = new Map<SessionId, SessionStatus>([
      [id, { running: false, pendingInteraction, completionUnread: true, completionFailed: false }],
    ])
    const sessions: SessionListState = {
      ids: [id], phase: 'ready', projectionsBySession: {},
      byId: { [id]: { id, displayTitle: 'Revision', running: false, blank: false, retainedBy: {}, updatedAt: 100 } },
    }
    const acknowledged = { [id]: 100 }
    expect(sessionStatusTableOf(snapshot, acknowledged, sessions).get(id)).toEqual({
      pendingInteraction, completionUnread: false,
    })
    const advanced: SessionListState = {
      ...sessions, byId: { [id]: { ...sessions.byId[id]!, updatedAt: 101 } },
    }
    expect(sessionStatusTableOf(snapshot, acknowledged, advanced).get(id)?.completionUnread).toBe(true)
    expect(sessionStatusTableOf(snapshot, { [id]: 101 }, advanced).get(id)?.completionUnread).toBe(false)
    expect(sessionStatusTableOf(snapshot, {}, sessions).get(id)?.completionUnread).toBe(true)
    expect(sessionStatusTableOf(snapshot, acknowledged).get(id)?.completionUnread).toBe(true)
    expect(sessionStatusTableOf(snapshot, acknowledged, { ...sessions, byId: {} }).get(id)?.completionUnread).toBe(true)
    expect(snapshot.get(id)?.completionUnread).toBe(true)
    expect(acknowledged).toEqual({ [id]: 100 })
  })

  it('never invents an unread completion for an idle or absent status', () => {
    const id = S('idle-revision')
    const snapshot: SessionStatusSnapshot = new Map<SessionId, SessionStatus>([
      [id, { running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false }],
    ])
    expect(sessionStatusTableOf(snapshot, { [id]: 1 }).get(id)?.completionUnread).toBe(false)
    expect(sessionStatusTableOf(snapshot, { missing: 1 }).get(S('missing'))).toBeUndefined()
  })

  it('projects pending interactions and the completion reminder 1:1 from the snapshot', () => {
    const snapshot: SessionStatusSnapshot = new Map<SessionId, SessionStatus>([
      [S('s1'), { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
      [S('s2'), { running: true, pendingInteraction: { key: 'q:2', kind: 'question', sessionId: S('s2') }, completionUnread: false, completionFailed: false }],
    ])
    const table = sessionStatusTableOf(snapshot)
    expect(table.get(S('s1'))).toEqual({ pendingInteraction: undefined, completionUnread: true })
    expect(table.get(S('s2'))).toEqual({
      pendingInteraction: { key: 'q:2', kind: 'question', sessionId: S('s2') },
      completionUnread: false,
    })
  })
})

describe('deriveRecentWorkspaces', () => {
  const workspace = (id: string, sessionIds: readonly string[], createdAt: string, title = id): WorkspaceView => ({
    workspaceId: W(id),
    path: `/projects/${id}`,
    title,
    sessionIds: sessionIds.map(S),
    createdAt,
    updatedAt: createdAt,
  })
  const rootTreeForRecents = (workspaceIds: readonly string[]): FolderTree => ({
    [ROOT_FOLDER_ID]: {
      folderId: ROOT_FOLDER_ID,
      name: 'Root',
      parentFolderId: null,
      children: workspaceIds.map(id => workspaceChild(W(id))),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  })
  const summary = (id: string, updatedAt: number, extra: Partial<SessionSummary> = {}): SessionSummary => ({
    id: S(id),
    displayTitle: id,
    running: false,
    blank: false,
    retainedBy: {},
    updatedAt,
    ...extra,
  })
  const sessionState = (items: readonly SessionSummary[]): SessionListState => ({
    ids: items.map(item => item.id),
    byId: Object.fromEntries(items.map(item => [item.id, item])),
    phase: 'ready',
    projectionsBySession: {},
  })

  it('scores by max(touch, derived activity) and falls back to createdAt', () => {
    const workspaces = [
      workspace('old', ['s1'], '2026-01-01T00:00:00.000Z'),
      workspace('touched', [], '2026-01-01T00:00:00.000Z'),
      workspace('recent', [], '2026-09-01T00:00:00.000Z'),
    ]
    const sessions = sessionState([summary('s1', Date.parse('2026-08-01T00:00:00.000Z'))])
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const rows = deriveRecentWorkspaces(workspaces, sessions, { touched: Date.parse('2026-09-02T00:00:00.000Z') }, 10, view)
    // touched (touch 09-02) > recent (created 09-01) > old (session 08-01)
    expect(rows.map(row => row.workspaceId)).toEqual([W('touched'), W('recent'), W('old')])
    expect(rows[0]?.updatedAt).toBe(Date.parse('2026-09-02T00:00:00.000Z'))
    expect(rows[1]?.updatedAt).toBe(Date.parse('2026-09-01T00:00:00.000Z'))
  })

  it('bounds by limit and tie-breaks on the id', () => {
    const workspaces = [workspace('z', [], '2026-09-01T00:00:00.000Z'), workspace('a', [], '2026-09-01T00:00:00.000Z')]
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const rows = deriveRecentWorkspaces(workspaces, sessionState([]), {}, 1, view)
    expect(rows.map(row => row.workspaceId)).toEqual([W('a')])
  })

  it('retains all terminal-busy workspaces beyond the budget without changing order or session status', () => {
    const workspaces = [
      workspace('term-a', [], '2026-01-01T00:00:00.000Z'),
      workspace('term-b', [], '2026-02-01T00:00:00.000Z'),
      workspace('idle', [], '2026-03-01T00:00:00.000Z'),
      workspace('recent', [], '2026-09-01T00:00:00.000Z'),
    ]
    const sessions = sessionState([])
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const rows = deriveRecentWorkspaces(workspaces, sessions, {}, 1, view, [], undefined, [], new Map(), 1000,
      new Set(['term-a', 'term-b', 'recent', 'deleted']))
    expect(rows.map(row => row.workspaceId)).toEqual([W('recent'), W('term-b'), W('term-a')])
    expect(rows.every(row => Object.values(row.status).every(count => count === 0))).toBe(true)
    expect(deriveRecentWorkspaces(workspaces, sessions, {}, 1, view).map(row => row.workspaceId)).toEqual([W('recent')])
  })

  it('unions the recent budget with all status-bearing workspaces without a cap, duplicates, or status promotion', () => {
    const base = Date.parse('2026-09-01T00:00:00.000Z')
    const ids = Array.from({ length: 18 }, (_, index) => `retained-${index}`)
    const workspaces = [
      ...ids.map(id => workspace(id, [id], '2026-01-01T00:00:00.000Z')),
      workspace('idle-outside-budget', [], '2026-08-31T00:00:00.000Z'),
      workspace('recent-running', ['recent-running'], '2026-01-01T00:00:00.000Z'),
      workspace('touched', [], '2026-01-01T00:00:00.000Z'),
    ].reverse() // Host order must not become the final status-row order.
    const sessions = sessionState([
      summary('recent-running', base + 1_000, { running: true }),
      ...ids.map((id, index) => summary(id, base - index * 1_000, { running: index % 3 === 1 })),
    ])
    const statuses = new Map<SessionId, SessionStatusView>(ids.map((id, index) => [S(id), {
      pendingInteraction: index % 3 === 0 ? { kind: 'question' } : undefined,
      completionUnread: index % 3 === 2,
    }]))
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const rows = deriveRecentWorkspaces(workspaces, sessions, { touched: base + 2_000 }, 2, view, [], statuses)
    expect(rows.map(row => row.workspaceId)).toEqual(['touched', 'recent-running', ...ids].map(W))
    expect(rows).toHaveLength(20) // More than both the budget and a conventional 10-row cap.
    expect(new Set(rows.map(row => row.workspaceId)).size).toBe(rows.length)
    expect(rows.map(row => row.updatedAt)).toEqual([base + 2_000, base + 1_000, ...ids.map((_, index) => base - index * 1_000)])
    expect(rows.slice(2).map(row => row.status)).toEqual(ids.map((_, index) => (
      index % 3 === 0 ? { warning: 1 } : index % 3 === 1 ? { ongoing: 1 } : { done: 1 }
    )))
    // Collapsing removes session rows, never the aggregate status or membership.
    expect(rows.every(row => !row.expanded && row.sessions.length === 0)).toBe(true)
    expect(deriveRecentWorkspaces(workspaces, sessions, { touched: base + 2_000 }, 0, view, [], statuses).map(row => row.workspaceId))
      .toEqual(['recent-running', ...ids].map(W))
  })

  it.each(['warning', 'ongoing', 'done'] as const)('drops an out-of-budget %s workspace when its last status clears', (kind) => {
    const workspaces = [workspace('recent', [], NOW), workspace('old', ['s'], '2026-01-01T00:00:00.000Z')]
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const before = sessionState([summary('s', 100, { running: kind === 'ongoing' })])
    const statuses = new Map<SessionId, SessionStatusView>([
      [S('s'), { pendingInteraction: kind === 'warning' ? { kind: 'approval' } : undefined, completionUnread: kind === 'done' }],
    ])
    const retained = deriveRecentWorkspaces(workspaces, before, {}, 1, view, [], statuses)
    expect(retained.map(row => row.workspaceId)).toEqual([W('recent'), W('old')])
    expect(retained[1]?.status).toEqual({ [kind]: 1 })
    const cleared = new Map<SessionId, SessionStatusView>([
      [S('s'), { pendingInteraction: undefined, completionUnread: false }],
    ])
    expect(deriveRecentWorkspaces(workspaces, sessionState([summary('s', 100)]), {}, 1, view, [], cleared).map(row => row.workspaceId))
      .toEqual([W('recent')])
  })

  it('keeps an old workspace continuously across running → completion-unread until the reminder is read', () => {
    const workspaces = [workspace('recent', [], NOW), workspace('old', ['s'], '2026-01-01T00:00:00.000Z')]
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const running = deriveRecentWorkspaces(workspaces, sessionState([summary('s', 100, { running: true })]), {}, 1, view)
    const stopped = sessionState([summary('s', 100)])
    const unread = new Map<SessionId, SessionStatusView>([[S('s'), { pendingInteraction: undefined, completionUnread: true }]])
    const completed = deriveRecentWorkspaces(workspaces, stopped, {}, 1, view, [], unread)
    expect(running.map(row => row.workspaceId)).toEqual([W('recent'), W('old')])
    expect(completed.map(row => row.workspaceId)).toEqual(running.map(row => row.workspaceId))
    expect(running[1]?.status).toEqual({ ongoing: 1 })
    expect(completed[1]?.status).toEqual({ done: 1 })
    expect(completed[1]?.updatedAt).toBe(running[1]?.updatedAt)
    expect(deriveRecentWorkspaces(workspaces, stopped, {}, 1, view).map(row => row.workspaceId)).toEqual([W('recent')])
  })

  it('retains a multi-session workspace while any member has a status, even when its newest member is idle', () => {
    const workspaces = [workspace('recent', [], NOW), workspace('old', ['newest-idle', 'waiting', 'completed'], '2026-01-01T00:00:00.000Z')]
    const sessions = sessionState([summary('newest-idle', 300), summary('waiting', 200), summary('completed', 100)])
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const statuses = new Map<SessionId, SessionStatusView>([
      [S('waiting'), { pendingInteraction: { kind: 'question' }, completionUnread: false }],
      [S('completed'), { pendingInteraction: undefined, completionUnread: true }],
    ])
    const both = deriveRecentWorkspaces(workspaces, sessions, {}, 1, view, [], statuses)
    expect(both.map(row => row.workspaceId)).toEqual([W('recent'), W('old')])
    expect(both[1]?.status).toEqual({ warning: 1, done: 1 })
    statuses.delete(S('waiting'))
    const one = deriveRecentWorkspaces(workspaces, sessions, {}, 1, view, [], statuses)
    expect(one.map(row => row.workspaceId)).toEqual([W('recent'), W('old')])
    expect(one[1]?.status).toEqual({ done: 1 })
    statuses.delete(S('completed'))
    expect(deriveRecentWorkspaces(workspaces, sessions, {}, 1, view, [], statuses).map(row => row.workspaceId)).toEqual([W('recent')])
  })

  it.each(['warning', 'ongoing', 'done'] as const)('does not retain archived or blank sessions with a %s status', (kind) => {
    const workspaces = [workspace('recent', [], NOW), ...['archived', 'blank', 'current-blank'].map(id => workspace(id, [id], '2026-01-01T00:00:00.000Z'))]
    const sessions = sessionState([
      summary('archived', 100, { running: kind === 'ongoing' }),
      summary('blank', 100, { blank: true, running: kind === 'ongoing' }),
      // A retained blank is visible under the existing leaf rules, but has no status dot.
      summary('current-blank', 100, { blank: true, running: kind === 'ongoing', retainedBy: { mainView: 1 } }),
    ])
    const statuses = new Map<SessionId, SessionStatusView>(['archived', 'blank', 'current-blank'].map(id => [S(id), {
      pendingInteraction: kind === 'warning' ? { kind: 'question' } : undefined,
      completionUnread: kind === 'done',
    }]))
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    expect(deriveRecentWorkspaces(workspaces, sessions, {}, 1, view, [S('archived')], statuses).map(row => row.workspaceId)).toEqual([W('recent')])
    // Archive/blank rules remove status retention, not ordinary recency eligibility.
    const all = deriveRecentWorkspaces(workspaces, sessions, {}, 4, view, [S('archived')], statuses)
    expect(all).toHaveLength(4)
    expect(all.slice(1).every(row => Object.keys(row.status).length === 0)).toBe(true)
  })

  it('retains a collapsed idle parent through running subagent descendants using the existing aggregation', () => {
    const workspaces = [workspace('recent', [], NOW), workspace('old', ['parent', 'child', 'grandchild'], '2026-01-01T00:00:00.000Z')]
    const members = [
      summary('parent', 100),
      summary('child', 100, { origin: 'subagent', parentId: S('parent') }),
      summary('grandchild', 100, { origin: 'subagent', parentId: S('child'), running: true }),
    ]
    const view: ForestView = { folderExpansion: {}, groupExpansion: {} }
    const rows = deriveRecentWorkspaces(workspaces, sessionState(members), {}, 1, view)
    expect(rows.map(row => row.workspaceId)).toEqual([W('recent'), W('old')])
    expect(rows[1]).toMatchObject({ expanded: false, sessions: [], sessionCount: 1, status: { ongoing: 1 } })
    const stopped = sessionState(members.map(member => ({ ...member, running: false })))
    expect(deriveRecentWorkspaces(workspaces, stopped, {}, 1, view).map(row => row.workspaceId)).toEqual([W('recent')])
    expect(deriveRecentWorkspaces(workspaces, sessionState(members), {}, 1, view, [S('parent')]).map(row => row.workspaceId)).toEqual([W('recent')])
  })

  it('threads the status table into the recency rows (amber waiting state ON the recents section)', () => {
    const workspaces = [workspace('w', ['s1'], '2026-01-01T00:00:00.000Z')]
    const sessions = sessionState([{
      ...summary('s1', Date.parse('2026-09-01T00:00:00.000Z')),
      running: true,
    }] as SessionSummary[])
    const view: ForestView = { folderExpansion: {}, groupExpansion: { [recentGroupKey(W('w'))]: true } }
    const statuses = new Map<SessionId, SessionStatusView>([
      [S('s1'), { pendingInteraction: { kind: 'approval', reason: 'escalate sandbox to workspace-write: x' }, completionUnread: false }],
    ])
    const [row] = deriveRecentWorkspaces(workspaces, sessions, {}, 5, view, [], statuses)
    // Running + pending → the leaf's status reports the waiting state, and
    // the expanded session row carries the escalation annotation — the
    // recents section must NOT hard-code an empty status table.
    expect(row?.status.warning).toBe(1)
    expect(row?.status.ongoing).toBeUndefined()
    expect(row?.sessions[0]?.pendingInteraction).toBe('escalation')
    // Default remains status-free for existing callers.
    const [withoutStatuses] = deriveRecentWorkspaces(workspaces, sessions, {}, 5, view)
    expect(withoutStatuses?.status.warning).toBeUndefined()
    expect(withoutStatuses?.status.ongoing).toBe(1)
    expect(withoutStatuses?.sessions[0]?.pendingInteraction).toBeUndefined()
  })

  it('carries an expandable workspace leaf: sessions, expansion, containsCurrent, and archived filtering', () => {
    const workspaces = [workspace('w', ['s1', 's2'], '2026-01-01T00:00:00.000Z')]
    const sessions = sessionState([
      summary('s1', Date.parse('2026-09-01T00:00:00.000Z'), { retainedBy: { mainView: 1 } }),
      summary('s2', Date.parse('2026-09-02T00:00:00.000Z')),
    ])
    // The recency row's expansion lives under its own prefixed group key.
    const view: ForestView = { folderExpansion: {}, groupExpansion: { [recentGroupKey(W('w'))]: true } }
    const [row] = deriveRecentWorkspaces(workspaces, sessions, {}, 5, view)
    expect(row).toBeDefined()
    expect(row?.label).toBe('w')
    expect(row?.expanded).toBe(true)
    expect(row?.containsCurrent).toBe(true)
    expect(row?.sessionCount).toBe(2)
    // Default strategy 'updated': the expanded list is newest-first.
    expect(row?.sessions.map(session => session.id)).toEqual([S('s2'), S('s1')])
    // The row is a leaf: it can expand its session list like a tree workspace row.
    expect(row ? 'sessions' in row : false).toBe(true)

    // No open/close linkage: expanding the tree row does NOT expand the
    // recency row, and the recency row's key never leaks into the tree.
    expect(deriveRecentWorkspaces(workspaces, sessions, {}, 5, { folderExpansion: {}, groupExpansion: { w: true } })[0]?.expanded)
      .toBe(false)
    expect(topWorkspacesOf(deriveFolderForest(sessions, workspaces, rootTreeForRecents(['w']), [], { folderExpansion: {}, groupExpansion: { [recentGroupKey(W('w'))]: true } }))[0]?.expanded)
      .toBe(false)

    const manual = deriveRecentWorkspaces(workspaces, sessions, {}, 5, { ...view, orderBy: 'manual' })
    expect(manual[0]?.sessions.map(session => session.id)).toEqual([S('s1'), S('s2')])

    const archived = deriveRecentWorkspaces(workspaces, sessions, {}, 5, view, [S('s2')])
    expect(archived[0]?.sessionCount).toBe(1)
    expect(archived[0]?.sessions.map(session => session.id)).toEqual([S('s1')])
  })
})

describe('mergeWorkspaceStatus', () => {
  it('sums two count maps key-wise, keeping absent keys as zeros', () => {
    expect(mergeWorkspaceStatus({}, {})).toEqual({})
    expect(mergeWorkspaceStatus({ ongoing: 1 }, {})).toEqual({ ongoing: 1 })
    expect(mergeWorkspaceStatus({}, { done: 2 })).toEqual({ done: 2 })
    expect(mergeWorkspaceStatus({ warning: 1, ongoing: 2 }, { ongoing: 3, done: 4 }))
      .toEqual({ warning: 1, ongoing: 5, done: 4 })
    // Never mutates the inputs.
    const base = { ongoing: 1 }
    mergeWorkspaceStatus(base, { ongoing: 3 })
    expect(base).toEqual({ ongoing: 1 })
  })
})

describe('deriveFolderForest', () => {
  const workspace = (id: string, sessionIds: readonly string[], title = id): WorkspaceView => ({
    workspaceId: W(id),
    path: `/projects/${id}`,
    title,
    sessionIds: sessionIds.map(S),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  const summary = (id: string, updatedAt = 100, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
    id: S(id),
    displayTitle: id,
    running: false,
    blank: false,
    retainedBy: {},
    updatedAt,
    ...overrides,
  })
  const sessionState = (items: readonly SessionSummary[], current?: SessionId): SessionListState => {
    const byId: Record<SessionId, SessionSummary> = {}
    for (const item of items) {
      byId[item.id] = item.id === current
        ? { ...item, retainedBy: { ...item.retainedBy, mainView: 1 } }
        : item
    }
    return {
      ids: items.map(item => item.id),
      byId,
      phase: 'ready',
      projectionsBySession: {},
    }
  }

  it('derives large flat and workspace lists without repeated catalogue enumeration per row', () => {
    const items = Array.from({ length: 200 }, (_, i) => summary(`s${i}`))
    const state = sessionState(items, S('s199'))
    let enumerations = 0
    const counted = { ...state, byId: new Proxy(state.byId, {
      ownKeys(target) { enumerations++; return Reflect.ownKeys(target) },
    }) }
    const flat = deriveFlat(counted, [])
    expect(flat).toHaveLength(200)
    expect(flat.find(row => row.id === S('s199'))?.current).toBe(true)
    expect(enumerations).toBeLessThanOrEqual(4)
    enumerations = 0
    const forest = deriveFolderForest(counted, [workspace('w', items.map(x => x.id))], rootTree(['w']), [],
      { folderExpansion: {}, groupExpansion: { w: true } })
    expect(forest.topRows[0]?.kind).toBe('workspace')
    expect(enumerations).toBeLessThanOrEqual(5)
  })
  it.each(['forest', 'recents'] as const)('resolves selection once across many workspace rows in %s', kind => {
    const items = Array.from({ length: 256 }, (_, i) => summary(`s${i}`))
    const state = sessionState(items, S('s255'))
    const workspaces = Array.from({ length: 64 }, (_, i) => workspace(`w${i}`, items.slice(i * 4, i * 4 + 4).map(item => item.id)))
    let enumerations = 0
    const counted = { ...state, byId: new Proxy(state.byId, {
      ownKeys(target) { enumerations++; return Reflect.ownKeys(target) },
    }) }
    const view = { folderExpansion: {}, groupExpansion: Object.fromEntries(workspaces.flatMap(item => [[item.workspaceId, true], [recentGroupKey(item.workspaceId), true]])) }
    const rows = kind === 'forest'
      ? topWorkspacesOf(deriveFolderForest(counted, workspaces, rootTree(workspaces.map(item => item.workspaceId)), [], view))
      : deriveRecentWorkspaces(workspaces, counted, {}, Infinity, view)
    expect(rows).toHaveLength(64)
    expect(rows.filter(row => row.containsCurrent).map(row => row.workspaceId)).toEqual([W('w63')])
    expect(rows.flatMap(row => row.sessions).filter(row => row.current).map(row => row.id)).toEqual([S('s255')])
    expect(enumerations).toBeLessThanOrEqual(2)
  })

  it('assembles the forest from the root and skips unreachable folders', () => {
    let tree = rootTree(['w0', 'w1'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w1'), F('a'), undefined, NOW)
    tree = createFolderIn(tree, F('a'), 'b', F('b'), NOW).folders
    // An orphan folder that nothing references (not reachable from root).
    const orphaned = { ...tree, [F('orphan')]: folder('orphan', 'orphan', F('missing'), [], []) }
    const result = deriveFolderForest(
      sessionState([summary('s0')]),
      [workspace('w0', ['s0']), workspace('w1', [])],
      orphaned,
      [],
      { folderExpansion: {}, groupExpansion: {} },
    )
    expect(topFoldersOf(result)).toHaveLength(1)
    const a = topFoldersOf(result)[0]
    expect(a?.name).toBe('a')
    expect(a?.depth).toBe(1)
    expect(a?.rows.filter(row => row.kind === 'folder').map(row => row.node.folderId)).toEqual([F('b')])
    expect(a?.rows.filter(row => row.kind === 'workspace').map(row => row.leaf.workspaceId)).toEqual([W('w1')])
    // Root-owned workspaces surface as top-level leaves.
    expect(topWorkspacesOf(result).map(leaf => leaf.workspaceId)).toEqual([W('w0')])
    expect(result.ungrouped).toBeUndefined()
  })

  it('renders an interleaved level in the stored child order (workspace between two dirs)', () => {
    let tree = rootTree(['w-mid'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'b', F('b'), NOW).folders
    // Root children: a, w-mid, b.
    tree = moveWorkspaceIn(tree, W('w-mid'), ROOT_FOLDER_ID, folderChild(F('b')), NOW)
    const result = deriveFolderForest(
      sessionState([]),
      [workspace('w-mid', [])],
      tree,
      [],
      { folderExpansion: {}, groupExpansion: {} },
    )
    expect(result.topRows.map(row => row.kind === 'folder' ? `f:${row.node.name}` : `w:${row.leaf.workspaceId}`))
      .toEqual(['f:a', 'w:w-mid', 'f:b'])
    expect(result.topRows[1]).toMatchObject({ kind: 'workspace' })
  })

  it('gates sessions by expansion, marks containsCurrent, and buckets stray sessions', () => {
    let tree = rootTree(['w0'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    const result = deriveFolderForest(
      sessionState([summary('s0'), summary('stray')], S('s0')),
      [workspace('w0', ['s0'])],
      tree,
      [],
      // The ungrouped bucket is a group like any other: expand it to read rows.
      { folderExpansion: { [F('a')]: true }, groupExpansion: { w0: true, [UNGROUPED_KEY]: true } },
    )
    const w0 = topWorkspacesOf(result)[0]
    expect(w0?.sessions.map(session => session.id)).toEqual([S('s0')])
    expect(w0?.containsCurrent).toBe(true)
    expect(result.ungrouped?.key).toBe(UNGROUPED_KEY)
    expect(result.ungrouped?.sessions.map(session => session.id)).toEqual([S('stray')])
  })

  it('localizes the default Workspace title and the ungrouped bucket through the view labels', () => {
    const result = deriveFolderForest(
      sessionState([summary('s0'), summary('stray')]),
      [workspace('w-default', ['s0'], 'default-workspace')],
      rootTree(['w-default']),
      [],
      {
        folderExpansion: {},
        groupExpansion: {},
        defaultWorkspaceLabel: '默认工作区',
        ungroupedLabel: '未分类会话',
      },
    )
    expect(topWorkspacesOf(result)[0]?.label).toBe('默认工作区')
    expect(result.ungrouped?.label).toBe('未分类会话')
  })

  it('keeps the stored default Workspace title when no localized label is supplied', () => {
    const result = deriveFolderForest(
      sessionState([summary('s0')]),
      [workspace('w-default', ['s0'], 'default-workspace')],
      rootTree(['w-default']),
      [],
      { folderExpansion: {}, groupExpansion: {} },
    )
    expect(topWorkspacesOf(result)[0]?.label).toBe('default-workspace')
  })

  it('searches a default Workspace by its stored title and by its localized label', () => {
    const ws = workspace('w-default', ['s0'], 'default-workspace')
    const state = sessionState([summary('s0')])
    const forest = deriveFolderForest(state, [ws], rootTree(['w-default']), [], {
      folderExpansion: {},
      groupExpansion: {},
      defaultWorkspaceLabel: '默认工作区',
    })
    expect(topWorkspacesOf(filterForestByQuery(forest, state, [ws], 'default-workspace', []))).toHaveLength(1)
    expect(topWorkspacesOf(filterForestByQuery(forest, state, [ws], '默认工作区', []))).toHaveLength(1)
  })

  it('labels the recency module with the localized default Workspace title', () => {
    const ws = workspace('w-default', ['s0'], 'default-workspace')
    const state = sessionState([summary('s0')])
    const recents = deriveRecentWorkspaces([ws], state, {}, 5, {
      folderExpansion: {},
      groupExpansion: {},
      defaultWorkspaceLabel: '默认工作区',
    })
    expect(recents[0]?.label).toBe('默认工作区')
  })

  it('parses work-session paths under the work root', () => {
    expect(workSessionLocationOf('/root/2026-12-22/session-abc', '/root'))
      .toEqual({ date: '2026-12-22', sessionId: 'session-abc' })
    expect(workSessionLocationOf('C:\\root\\2026-12-22\\session-abc', 'C:\\root'))
      .toEqual({ date: '2026-12-22', sessionId: 'session-abc' })
    expect(workSessionLocationOf('/root', '/root')).toBeUndefined()
    expect(workSessionLocationOf('/root/2026-12-22', '/root')).toBeUndefined()
    expect(workSessionLocationOf('/root/2026-12-22/session-abc/extra', '/root')).toBeUndefined()
    expect(workSessionLocationOf('/root/not-a-date/session-abc', '/root')).toBeUndefined()
    expect(isWorkAreaFolderId(workAreaFolderId())).toBe(true)
    expect(isWorkAreaFolderId(workAreaDateFolderId('2026-12-22'))).toBe(true)
    expect(isWorkAreaFolderId('real-folder')).toBe(false)
  })

  it('derives the virtual default-work area and hides its workspaces from stored folders', () => {
    const chat = { ...workspace('w-chat', ['s0'], 'default-workspace'), path: '/root' }
    const work = { ...workspace('w-work', ['s1'], 'session-abc'), path: '/root/2026-12-22/session-abc' }
    const other = workspace('w-other', ['s2'])
    const state = sessionState([summary('s0'), summary('s1'), summary('s2')])
    const result = deriveFolderForest(
      state,
      [chat, work, other],
      rootTree(['w-chat', 'w-work', 'w-other']),
      [],
      {
        folderExpansion: {
          [workAreaFolderId()]: true,
          [workAreaDateFolderId('2026-12-22')]: true,
        },
        groupExpansion: {},
        workRoot: '/root',
        defaultWorkspaceLabel: '默认工作区',
        ungroupedLabel: '未分类会话',
      },
    )
    const area = result.topRows[0]
    expect(area?.kind).toBe('folder')
    if (area?.kind !== 'folder') throw new Error('expected the virtual default-work folder')
    expect(area.node.folderId).toBe(workAreaFolderId())
    expect(area.node.virtual).toBe(true)
    expect(area.node.expanded).toBe(true)
    expect(area.node.rows).toHaveLength(2)
    const chatLeaf = area.node.rows[0]
    expect(chatLeaf?.kind).toBe('workspace')
    if (chatLeaf?.kind === 'workspace') {
      expect(chatLeaf.leaf.workspaceId).toBe(W('w-chat'))
      expect(chatLeaf.leaf.defaultWorkspace).toBe(true)
      expect(chatLeaf.leaf.locked).toBe(true)
    }
    const dateFolder = area.node.rows[1]
    expect(dateFolder?.kind).toBe('folder')
    if (dateFolder?.kind === 'folder') {
      expect(dateFolder.node.folderId).toBe(workAreaDateFolderId('2026-12-22'))
      expect(dateFolder.node.name).toBe('2026-12-22')
      expect(dateFolder.node.virtual).toBe(true)
      const workLeaf = dateFolder.node.rows[0]
      expect(workLeaf?.kind).toBe('workspace')
      if (workLeaf?.kind === 'workspace') {
        expect(workLeaf.leaf.workspaceId).toBe(W('w-work'))
        expect(workLeaf.leaf.workSession).toEqual({ date: '2026-12-22', sessionId: 'session-abc' })
        expect(workLeaf.leaf.locked).toBe(true)
      }
    }
    // The stored folder account still holds only the unrelated workspace.
    expect(topWorkspacesOf(result).map(leaf => leaf.workspaceId)).toEqual([W('w-other')])
  })

  it('keeps the virtual work area in search results for date and session matches', () => {
    const chat = { ...workspace('w-chat', ['s0'], 'default-workspace'), path: '/root' }
    const work = { ...workspace('w-work', ['s1'], 'session-abc'), path: '/root/2026-12-22/session-abc' }
    const state = sessionState([summary('s0'), summary('s1')])
    const forest = deriveFolderForest(state, [chat, work], rootTree(['w-chat', 'w-work']), [], {
      folderExpansion: {},
      groupExpansion: {},
      workRoot: '/root',
      defaultWorkspaceLabel: '默认工作区',
    })
    for (const query of ['session-abc', '2026-12-22', '默认工作区']) {
      const filtered = filterForestByQuery(forest, state, [chat, work], query, [])
      const area = filtered.topRows[0]
      expect(area?.kind, query).toBe('folder')
    }
  })

  it('orders sessions per the strategy: updated (default) sorts by activity, manual keeps the account order', () => {
    const base = (orderBy?: ForestView['orderBy'], sessionOrderBy?: Record<string, string[]>): ForestView => ({
      folderExpansion: {},
      groupExpansion: { w0: true },
      ...(orderBy === undefined ? {} : { orderBy }),
      ...(sessionOrderBy === undefined ? {} : { sessionOrderBy }),
    })
    // Account order lists the newest session LAST — 'updated' must re-sort it.
    const sessions = sessionState([summary('old', 100), summary('new', 300)])
    const leaf = (view: ForestView): readonly string[] =>
      topWorkspacesOf(deriveFolderForest(sessions, [workspace('w0', ['old', 'new'])], rootTree(['w0']), [], view))[0]!
        .sessions.map(session => session.id)

    expect(leaf(base('updated'))).toEqual([S('new'), S('old')])
    expect(leaf(base(undefined))).toEqual([S('new'), S('old')])
    expect(leaf(base('manual'))).toEqual([S('old'), S('new')])
    // Manual + stored order: stored first, unknown/new ids trail in account order.
    expect(leaf(base('manual', { w0: ['new'] }))).toEqual([S('new'), S('old')])
  })

  it('excludes archived and subagent sessions from every surface', () => {
    const result = deriveFolderForest(
      sessionState([summary('arch'), summary('child', 100, { origin: 'subagent' }), summary('ok')]),
      [workspace('w0', ['arch', 'child', 'ok'])],
      rootTree(['w0']),
      [S('arch')],
      { folderExpansion: {}, groupExpansion: { w0: true } },
    )
    const w0 = topWorkspacesOf(result)[0]
    expect(w0?.sessionCount).toBe(1)
    expect(w0?.sessions.map(session => session.id)).toEqual([S('ok')])
  })

  it('follows the native archived filter: hide by default, show beside, or archived only', () => {
    const sessions = sessionState([summary('arch'), summary('ok')])
    const workspaces = [workspace('w0', ['arch', 'ok'])]
    const forestFor = (archivedFilter: NonNullable<ForestView['archivedFilter']>): ForestResult =>
      deriveFolderForest(
        sessions, workspaces, rootTree(['w0']), [S('arch')],
        { folderExpansion: {}, groupExpansion: { w0: true }, archivedFilter },
      )
    expect(topWorkspacesOf(forestFor('default'))[0]?.sessions.map(node => node.id)).toEqual([S('ok')])

    const shown = forestFor('show')
    expect(topWorkspacesOf(shown)[0]?.sessionCount).toBe(2)
    expect(topWorkspacesOf(shown)[0]?.sessions).toMatchObject([
      { id: S('arch'), archived: true },
      { id: S('ok'), archived: false },
    ])

    const only = forestFor('only')
    expect(topWorkspacesOf(only)[0]?.sessionCount).toBe(1)
    expect(topWorkspacesOf(only)[0]?.sessions).toMatchObject([{ id: S('arch'), archived: true }])
  })

  it('drops workspaces and folders without an archived session from the archived-only view', () => {
    let tree = rootTree(['w-arch', 'w-live', 'w-empty'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w-arch'), F('a'), undefined, NOW)
    tree = moveWorkspaceIn(tree, W('w-live'), F('a'), undefined, NOW)
    const result = deriveFolderForest(
      sessionState([summary('a1'), summary('l1'), summary('e1')]),
      [workspace('w-arch', ['a1']), workspace('w-live', ['l1']), workspace('w-empty', ['e1'])],
      tree,
      [S('a1')],
      { folderExpansion: { a: true }, groupExpansion: {}, archivedFilter: 'only' },
    )
    // The empty root workspace and the archive-less folder member disappear;
    // the folder stays because its archived descendant keeps it reachable.
    expect(topWorkspacesOf(result)).toEqual([])
    expect(topFoldersOf(result).map(node => node.folderId)).toEqual([F('a')])
    expect(topFoldersOf(result)[0]?.rows.map(row =>
      row.kind === 'folder' ? row.node.folderId : row.leaf.workspaceId)).toEqual([W('w-arch')])
  })

  it('never counts an archived member\'s unread completion in the group status', () => {
    const statuses = sessionStatusTableOf(new Map<SessionId, SessionStatus>([
      [S('arch'), { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ]))
    expect(workspaceSessionStatus([summary('arch')], undefined, statuses)).toEqual({ done: 1 })
    expect(workspaceSessionStatus([summary('arch')], undefined, statuses, new Set([S('arch')]))).toEqual({})
  })

  it('aggregates every descendant workspace\'s status counts into each folder level (the father-dir chain)', () => {
    // w0's s1 runs (ongoing); w1's s2 carries the unread completion reminder
    // (done). The folder rows must carry the SUMS subtree-wide — level by
    // level, exactly like the workspace rows do for their hidden sessions —
    // so a COLLAPSED folder still marks the way to the work below it.
    // Tree: root → a → (w0, b → w1).
    let tree = rootTree(['w0', 'w1'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w0'), F('a'), undefined, NOW)
    tree = createFolderIn(tree, F('a'), 'b', F('b'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w1'), F('b'), undefined, NOW)
    const statuses = sessionStatusTableOf(new Map<SessionId, SessionStatus>([
      [S('s2'), { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ]))
    const sessions = sessionState([
      summary('s1', 100, { running: true }),
      summary('s2'),
    ])
    const result = deriveFolderForest(
      sessions,
      [workspace('w0', ['s1']), workspace('w1', ['s2'])],
      tree,
      [],
      { folderExpansion: {}, groupExpansion: {} },
      statuses,
    )
    const a = topFoldersOf(result)[0]!
    // The leaves carry their own counts (the workspace-row markers).
    const w0 = a.rows.find(row => row.kind === 'workspace')!.leaf
    expect(w0.status).toEqual({ ongoing: 1 })
    const b = a.rows.find(row => row.kind === 'folder')!.node
    expect(b.rows.find(row => row.kind === 'workspace')!.leaf.status).toEqual({ done: 1 })
    // Each ancestor level sums its whole subtree: b = w1 only; a = w0 + b.
    expect(b.status).toEqual({ done: 1 })
    expect(a.status).toEqual({ ongoing: 1, done: 1 })
  })

  it('leaves a fully idle subtree with no folder-level status counts', () => {
    let tree = rootTree(['w0'])
    tree = createFolderIn(tree, ROOT_FOLDER_ID, 'a', F('a'), NOW).folders
    tree = moveWorkspaceIn(tree, W('w0'), F('a'), undefined, NOW)
    const result = deriveFolderForest(
      sessionState([summary('s0')]),
      [workspace('w0', ['s0'])],
      tree,
      [],
      { folderExpansion: {}, groupExpansion: {} },
    )
    expect(topFoldersOf(result)[0]?.status).toEqual({})
  })
})

describe('deriveFlat', () => {
  const flatState = (retainedByA: boolean): SessionListState => ({
    ids: [S('a'), S('b')],
    byId: {
      [S('a')]: { id: S('a'), displayTitle: 'a', running: false, blank: false, retainedBy: retainedByA ? { mainView: 1 } : {}, updatedAt: 1 },
      [S('b')]: { id: S('b'), displayTitle: 'b', running: false, blank: false, retainedBy: {}, updatedAt: 2 },
    },
    phase: 'ready',
    projectionsBySession: {},
  })

  it('renders every visible session newest-first', () => {
    const rows = deriveFlat(flatState(false), [])
    expect(rows.map(row => row.id)).toEqual([S('b'), S('a')])
  })

  it('marks the viewer-open session row as current', () => {
    const rows = deriveFlat(flatState(true), [])
    expect(rows.find(row => row.id === S('a'))?.current, 'the open session row is current').toBe(true)
    expect(rows.find(row => row.id === S('b'))?.current, 'every other row is not').toBe(false)
  })

  it('follows the archived filter and flags the archived rows it surfaces', () => {
    expect(deriveFlat(flatState(false), [S('b')]).map(row => row.id)).toEqual([S('a')])
    expect(deriveFlat(flatState(false), [S('b')], new Map(), 'show')).toMatchObject([
      { id: S('b'), archived: true },
      { id: S('a'), archived: false },
    ])
    expect(deriveFlat(flatState(false), [S('b')], new Map(), 'only')).toMatchObject([
      { id: S('b'), archived: true },
    ])
  })
})

describe('filterForestByQuery (in-place dirs-list filter)', () => {
  /** One fixture summary; `cwd` optional (exactOptionalPropertyTypes). */
  function summary(id: string, displayTitle: string, updatedAt: number, extra: Partial<SessionSummary> = {}): SessionSummary {
    return {
      id: S(id),
      displayTitle,
      blank: false,
      running: false,
      retainedBy: {},
      updatedAt,
      ...extra,
    }
  }

  const sessions: SessionListState = {
    ids: [S('s1'), S('s2'), S('s3'), S('s4'), S('sub'), S('blank'), S('u1')],
    byId: {
      [S('s1')]: summary('s1', '画布草图', 900),
      [S('s2')]: summary('s2', '配色研究', 800),
      [S('s3')]: summary('s3', '构图笔记', 700),
      [S('s4')]: summary('s4', 'README 整理', 600),
      [S('sub')]: summary('sub', '子代理汇报', 500, { origin: 'subagent', parentId: S('s1') }),
      [S('blank')]: summary('blank', '', 400, { blank: true }),
      [S('u1')]: summary('u1', '未分组草稿', 300),
    },
    phase: 'ready',
    projectionsBySession: {},
  }
  const workspaces: WorkspaceView[] = [
    { workspaceId: W('w-art'), path: '/projects/w-art', title: '绘画收集', sessionIds: [S('s1'), S('s2'), S('s3'), S('sub')], createdAt: NOW, updatedAt: NOW },
    { workspaceId: W('w-docs'), path: '/projects/w-docs', title: '文档', sessionIds: [S('s4')], createdAt: NOW, updatedAt: NOW },
  ]
  /** The derived forest: 产品组 holds w-art (s1..s3), w-docs sits at the root, u1 is ungrouped. */
  function forest(): ForestResult {
    const team = createFolderIn(rootTree(['w-art', 'w-docs']), ROOT_FOLDER_ID, '产品组', F('team'), NOW)
    const moved = moveWorkspaceIn(team.folders, W('w-art'), F('team'), undefined, NOW)
    return deriveFolderForest(sessions, workspaces, moved, [], {
      folderExpansion: {},
      groupExpansion: {},
      orderBy: 'updated',
    })
  }

  it('dir-level match: a workspace title keeps that leaf, everything else hides', () => {
    const filtered = filterForestByQuery(forest(), sessions, workspaces, '文档', [])
    expect(topFoldersOf(filtered)).toEqual([])
    expect(topWorkspacesOf(filtered).map(leaf => leaf.workspaceId)).toEqual([W('w-docs')])
    expect(filtered.ungrouped).toBeUndefined()
  })

  it('dir-level match: the cwd basename keeps a renamed workspace leaf', () => {
    const filtered = filterForestByQuery(forest(), sessions, workspaces, 'w-docs', [])
    expect(topWorkspacesOf(filtered).map(leaf => leaf.workspaceId)).toEqual([W('w-docs')])
  })

  it('session-level match keeps the owning dir, and the folder path opens to reveal it', () => {
    const filtered = filterForestByQuery(forest(), sessions, workspaces, '构图', [])
    expect(topWorkspacesOf(filtered)).toEqual([])
    expect(filtered.ungrouped).toBeUndefined()
    expect(topFoldersOf(filtered)).toHaveLength(1)
    const folder = topFoldersOf(filtered)[0]!
    expect(folder.name).toBe('产品组')
    expect(folder.rows.filter(row => row.kind === 'workspace').map(row => row.leaf.workspaceId)).toEqual([W('w-art')])
    expect(folder.expanded, 'a folder holding a descendant match opens').toBe(true)
  })

  it('a folder name match alone keeps the folder without opening it', () => {
    const filtered = filterForestByQuery(forest(), sessions, workspaces, '产品组', [])
    expect(topFoldersOf(filtered)).toHaveLength(1)
    const folder = topFoldersOf(filtered)[0]!
    expect(folder.name).toBe('产品组')
    expect(folder.expanded, 'name-only matches keep the folder‘s own expansion').toBe(false)
    expect(folder.rows.filter(row => row.kind === 'workspace'), 'non-matching workspaces hide inside a name-matched folder').toEqual([])
  })

  it('the ungrouped bucket stays when its label or a stray session title matches', () => {
    expect(filterForestByQuery(forest(), sessions, workspaces, 'ungrouped', []).ungrouped?.workspaceId).toBeUndefined()
    expect(filterForestByQuery(forest(), sessions, workspaces, '未分组草稿', []).ungrouped?.key).toBe(UNGROUPED_KEY)
  })

  it('blank / subagent-origin sessions never match, and a blank query passes the forest through unchanged', () => {
    const f = forest()
    expect(topWorkspacesOf(filterForestByQuery(f, sessions, workspaces, '子代理汇报', []))).toEqual([])
    expect(topFoldersOf(filterForestByQuery(f, sessions, workspaces, '子代理汇报', []))).toEqual([])
    expect(filterForestByQuery(f, sessions, workspaces, '   ', []), 'a blank query returns the forest untouched').toBe(f)
    // Archived sessions never match: the only hit (s1) is hidden, so the
    // whole subtree filters out along with the leaf.
    const archived = filterForestByQuery(f, sessions, workspaces, '画布草图', [S('s1')])
    expect(topWorkspacesOf(archived)).toEqual([])
    expect(topFoldersOf(archived)).toEqual([])
  })

  it('search follows the archived filter: show surfaces archived titles, only hides live ones', () => {
    // w-art sits inside the 产品组 folder: the match keeps the folder path.
    const searchable = (archivedFilter: NonNullable<ForestView['archivedFilter']>): readonly WorkspaceId[] => {
      const filtered = filterForestByQuery(forest(), sessions, workspaces, '画布草图', [S('s1')], archivedFilter)
      return topFoldersOf(filtered).flatMap(folder =>
        folder.rows.flatMap(row => row.kind === 'workspace' ? [row.leaf.workspaceId!] : []))
    }
    expect(searchable('default')).toEqual([])
    expect(searchable('show')).toEqual([W('w-art')])
    expect(searchable('only')).toEqual([W('w-art')])
    // Under the archived-only filter a live-only title no longer matches.
    expect(topWorkspacesOf(filterForestByQuery(forest(), sessions, workspaces, 'README 整理', [S('s1')], 'only')))
      .toEqual([])
  })
})

describe('filterFlatByQuery', () => {
  it('keeps title matches case-insensitively and never matches blank placeholders', () => {
    const sessions: SessionListState = {
      ids: [S('a'), S('b')],
      byId: {
        [S('a')]: { id: S('a'), displayTitle: 'Alpha notes', running: false, blank: false, retainedBy: {}, updatedAt: 1 },
        [S('b')]: { id: S('b'), displayTitle: 'Beta', running: false, blank: false, retainedBy: {}, updatedAt: 2 },
      },
      phase: 'ready',
      projectionsBySession: {},
    }
    const flat = deriveFlat(sessions, [])
    expect(filterFlatByQuery(flat, 'alpha').map(row => row.id)).toEqual([S('a')])
    expect(filterFlatByQuery(flat, '')).toBe(flat)

    // A blank (current) placeholder never matches, even on the canonical title.
    const withBlank: SessionListState = {
      ...sessions,
      ids: [S('a'), S('blank')],
      byId: {
        ...sessions.byId,
        [S('blank')]: { id: S('blank'), displayTitle: 'New Session', running: false, blank: true, retainedBy: { mainView: 1 }, updatedAt: 5 },
      },
    }
    const flatWithBlank = deriveFlat(withBlank, [])
    expect(flatWithBlank.map(row => row.id)).toContain(S('blank'))
    expect(filterFlatByQuery(flatWithBlank, 'new').map(row => row.id)).not.toContain(S('blank'))
  })
})

describe('relativeTime', () => {
  const now = Date.parse('2026-09-04T00:00:00.000Z')
  it('buckets by elapsed time', () => {
    expect(relativeTime(now - 30_000, now)).toEqual({ unit: 'now', n: 0 })
    expect(relativeTime(now - 5 * 60_000, now)).toEqual({ unit: 'minutes', n: 5 })
    expect(relativeTime(now - 3 * 3_600_000, now)).toEqual({ unit: 'hours', n: 3 })
    expect(relativeTime(now - 2 * 86_400_000, now)).toEqual({ unit: 'days', n: 2 })
    expect(relativeTime(now - 4 * 30 * 86_400_000, now)).toEqual({ unit: 'months', n: 4 })
    expect(relativeTime(now - 365 * 86_400_000, now)).toEqual({ unit: 'years', n: 1 })
  })
})

describe('isPersistedViewState', () => {
  /** An envelope whose tree is built through the model functions themselves. */
  function envelope(): Record<string, unknown> {
    let folders: FolderTree = {
      root: {
        folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
        children: [], createdAt: '0', updatedAt: '0',
      },
    }
    folders = adoptWorkspaceIn(folders, W('w1'), NOW)
    folders = createFolderIn(folders, ROOT_FOLDER_ID, '团队', F('f1'), NOW).folders
    folders = createFolderIn(folders, F('f1'), '产品', F('f2'), NOW).folders
    folders = moveWorkspaceIn(folders, W('w1'), F('f2'), undefined, NOW)
    return {
      folders,
      folderExpansion: { f1: true },
      recentTouchById: { w1: 1788514153563 },
      groupBy: 'workspace',
      orderBy: 'manual',
      groupExpansion: { w1: true, 'recent:w1': true },
      sessionOrderByAccount: { w1: ['s1'] },
      sessionUpdatedAtByAccount: { w1: { s1: 1 } },
    }
  }

  it('accepts a model-built envelope', () => {
    expect(isPersistedViewState(envelope())).toBe(true)
  })

  it('rejects a missing root and a root with a parent', () => {
    const orphan = envelope()
    delete (orphan.folders as FolderTree).root
    expect(isPersistedViewState(orphan)).toBe(false)
    const parented = envelope()
    ;(parented.folders as FolderTree).root = {
      folderId: 'root' as FolderId, name: 'Root', parentFolderId: F('f1'),
      children: [], createdAt: '0', updatedAt: '0',
    }
    expect(isPersistedViewState(parented)).toBe(false)
  })

  it('rejects a cycle that the bidirectional account checks pass', () => {
    const cycle = envelope()
    const folders = cycle.folders as FolderTree
    folders.root = {
      folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
      children: [workspaceChild(W('w1'))], createdAt: '0', updatedAt: '0',
    }
    const f1 = folders[F('f1')]!
    const f2 = folders[F('f2')]!
    // f1 ↔ f2 mutual parenting: both account checks agree, only the
    // parent-chain walk can reject the loop.
    folders[F('f1')] = { ...f1, parentFolderId: F('f2') }
    folders[F('f2')] = { ...f2, parentFolderId: F('f1'), children: [folderChild(F('f1'))] }
    expect(isPersistedViewState(cycle)).toBe(false)
  })

  it('rejects nesting deeper than MAX_FOLDER_DEPTH (a bidirectionally sound chain lets the walk reject)', () => {
    // Root + `count` folders, every parent listing its child: only the
    // parent-chain walk can reject a chain past the cap.
    const chain = (count: number): Record<string, unknown> => {
      const next = envelope()
      const folders = next.folders as FolderTree
      // The fixture tree's f1/f2 do not exist in the chain: drop them so
      // the bidirectional account checks pass and the walk decides.
      delete folders[F('f1')]
      delete folders[F('f2')]
      folders.root = {
        folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
        children: [folderChild(F('d1'))], createdAt: '0', updatedAt: '0',
      }
      for (let level = 1; level <= count; level++) {
        const id = F(`d${level}`)
        folders[id] = {
          folderId: id, name: `lvl-${level}`,
          parentFolderId: level === 1 ? ROOT_FOLDER_ID : F(`d${level - 1}`),
          children: level === count ? [] : [folderChild(F(`d${level + 1}`))],
          createdAt: '0', updatedAt: '0',
        }
      }
      return next
    }
    // Root + 5 folders = depth 6 (the cap, root included): accepted.
    expect(isPersistedViewState(chain(MAX_FOLDER_DEPTH - 1))).toBe(true)
    // One folder deeper than the cap: rejected.
    expect(isPersistedViewState(chain(MAX_FOLDER_DEPTH))).toBe(false)
  })

  it('accepts a legacy two-account envelope (folders first) for upgrade reads', () => {
    const legacy = envelope()
    const folders = legacy.folders as Record<string, Record<string, unknown>>
    // Rewrite every record onto the PRE-unified shape: workspaceIds + folderIds.
    const toLegacy = (record: FolderRecord): Record<string, unknown> => ({
      folderId: record.folderId,
      name: record.name,
      parentFolderId: record.parentFolderId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      folderIds: record.children.filter(child => child.kind === 'folder').map(child => child.id),
      workspaceIds: record.children.filter(child => child.kind === 'workspace').map(child => child.id),
    })
    for (const [folderId, record] of Object.entries(folders)) {
      folders[folderId] = toLegacy(record as unknown as FolderRecord)
    }
    expect(isPersistedViewState(legacy)).toBe(true)
  })

  it('rejects records mixing or missing both child-account shapes, and anonymous children entries', () => {
    const mixed = envelope()
    const mixedRecord = mixed.folders as FolderTree
    mixedRecord.root = {
      folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
      children: [], workspaceIds: [], folderIds: [], createdAt: '0', updatedAt: '0',
    } as unknown as FolderRecord
    expect(isPersistedViewState(mixed)).toBe(false)
    const none = envelope()
    ;(none.folders as FolderTree).root = {
      folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
      createdAt: '0', updatedAt: '0',
    } as unknown as FolderRecord
    expect(isPersistedViewState(none)).toBe(false)
    const anonymous = envelope()
    ;(anonymous.folders as FolderTree).root = {
      folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
      children: [{ id: 'x' }], createdAt: '0', updatedAt: '0',
    } as unknown as FolderRecord
    expect(isPersistedViewState(anonymous)).toBe(false)
    const duplicated = envelope()
    ;(duplicated.folders as FolderTree).root = {
      folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
      children: [workspaceChild(W('w')), workspaceChild(W('w'))], createdAt: '0', updatedAt: '0',
    } as unknown as FolderRecord
    expect(isPersistedViewState(duplicated)).toBe(false)
  })

  it('rejects mistyped maps and enums', () => {
    expect(isPersistedViewState({ ...envelope(), groupBy: 'tree' })).toBe(false)
    expect(isPersistedViewState({ ...envelope(), orderBy: 'abc' })).toBe(false)
    expect(isPersistedViewState({ ...envelope(), recentTouchById: { w1: 'yesterday' } })).toBe(false)
    expect(isPersistedViewState({ ...envelope(), folderExpansion: { f1: 1 } })).toBe(false)
    expect(isPersistedViewState({ ...envelope(), sessionOrderByAccount: { w1: 42 } })).toBe(false)
    expect(isPersistedViewState({ ...envelope(), sessionUpdatedAtByAccount: { w1: { s1: 'x' } } })).toBe(false)
  })

  it('tolerates expansion keys of unknown folders (client-side guard is structural, not strict)', () => {
    const loose = envelope()
    ;(loose.folderExpansion as Record<string, boolean>).ghost = true
    expect(isPersistedViewState(loose)).toBe(true)
  })
})

describe('restoredState', () => {
  /** Envelope with f1 → f2 (w1 inside f2), dead workspace w2 at root, w3 everywhere. */
  function envelope(): Record<string, unknown> {
    let folders: FolderTree = {
      root: {
        folderId: 'root' as FolderId, name: 'Root', parentFolderId: null,
        children: [workspaceChild(W('w2'))], createdAt: '0', updatedAt: '0',
      },
    }
    folders = adoptWorkspaceIn(folders, W('w2'), NOW)
    folders = adoptWorkspaceIn(folders, W('w1'), NOW)
    folders = createFolderIn(folders, ROOT_FOLDER_ID, '团队', F('f1'), NOW).folders
    folders = createFolderIn(folders, F('f1'), '产品', F('f2'), NOW).folders
    folders = moveWorkspaceIn(folders, W('w1'), F('f2'), undefined, NOW)
    return {
      folders,
      folderExpansion: { f1: true, ghost: true },
      recentTouchById: { w1: 1, w2: 2, w3: 3 },
      groupBy: 'flat',
      orderBy: 'manual',
      groupExpansion: { w1: true, 'recent:w1': true, w3: true },
      sessionOrderByAccount: { w1: ['s1'], w3: ['s2'] },
      sessionUpdatedAtByAccount: { w1: { s1: 1 }, w2: { s2: 2 } },
    }
  }

  it('restores the tree and viewing maps, adopting live workspaces the envelope lacks', () => {
    const next = restoredState(envelope(), [W('w1'), W('w2'), W('w3')], NOW)
    expect(workspaceIdsOf(next.folders[F('f2')])).toEqual([W('w1')])
    expect(workspaceIdsOf(next.folders[ROOT_FOLDER_ID])).toContain(W('w2'))
    expect(workspaceIdsOf(next.folders[ROOT_FOLDER_ID])).toContain(W('w3'))
    expect(next.folderExpansion[F('f1')]).toBe(true)
    expect(next.groupBy).toBe('flat')
    expect(next.orderBy).toBe('manual')
  })

  it('prunes dead workspace ids from every workspace-keyed map and folder account', () => {
    const next = restoredState(envelope(), [W('w1')], NOW)
    expect(workspaceIdsOf(next.folders[ROOT_FOLDER_ID])).toEqual([])
    expect(next.recentTouchById).toEqual({ w1: 1 })
    expect(next.groupExpansion).toEqual({ w1: true, 'recent:w1': true })
    expect(next.sessionOrderByAccount).toEqual({ w1: ['s1'] })
    expect(next.sessionUpdatedAtByAccount).toEqual({ w1: { s1: 1 } })
  })

  it('migrates a legacy two-account envelope onto the unified children shape', () => {
    const legacy = envelope()
    const folders = legacy.folders as Record<string, Record<string, unknown>>
    const toLegacy = (record: FolderRecord): Record<string, unknown> => ({
      folderId: record.folderId,
      name: record.name,
      parentFolderId: record.parentFolderId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      folderIds: record.children.filter(child => child.kind === 'folder').map(child => child.id),
      workspaceIds: record.children.filter(child => child.kind === 'workspace').map(child => child.id),
    })
    for (const [folderId, record] of Object.entries(folders)) {
      folders[folderId] = toLegacy(record as unknown as FolderRecord)
    }
    const delivered: PersistedViewState = restoredState(legacy, [W('w1'), W('w2')], NOW)
    // Every record now carries the unified account; nothing reordered.
    expect(delivered.folders[F('f2')]?.children).toEqual([workspaceChild(W('w1'))])
    for (const record of Object.values(delivered.folders)) {
      expect(Array.isArray(record.children)).toBe(true)
      expect('workspaceIds' in record).toBe(false)
    }
    // A subsequent restore round-trips as the unified shape.
    expect(isPersistedViewState(delivered)).toBe(true)
  })

  it('drops expansion keys of folders the envelope does not hold', () => {
    const next = restoredState(envelope(), [W('w1')], NOW)
    expect(next.folderExpansion).toEqual({ f1: true })
    expect(next.folderExpansion.ghost).toBeUndefined()
  })

  it('restores the work root and keeps derived work-area expansion keys', () => {
    const withWork = {
      ...envelope(),
      workRoot: '/root',
      folderExpansion: {
        f1: true,
        ghost: true,
        [workAreaFolderId()]: true,
        [workAreaDateFolderId('2026-12-22')]: true,
      },
    }
    const next = restoredState(withWork, [W('w1')], NOW)
    expect(next.workRoot).toBe('/root')
    expect(next.folderExpansion[workAreaFolderId()]).toBe(true)
    expect(next.folderExpansion[workAreaDateFolderId('2026-12-22')]).toBe(true)
    expect(next.folderExpansion.ghost).toBeUndefined()
    expect(next.folderExpansion.f1).toBe(true)
  })

  it('throws a TypeError on an invalid envelope', () => {
    expect(() => restoredState({ folders: {}, groupBy: 'x' }, [W('w1')], NOW)).toThrow(TypeError)
  })
})

describe('recentFileTree', () => {
  it('folds recency-ordered paths into indented dir rows before file rows', () => {
    expect(recentFileTree(['src/deep/b.ts', 'src/a.ts', 'README.md'], 20)).toEqual({
      rows: [
        { depth: 0, kind: 'dir', name: 'src', path: 'src/' },
        { depth: 1, kind: 'dir', name: 'deep', path: 'src/deep/' },
        { depth: 2, kind: 'file', name: 'b.ts', path: 'src/deep/b.ts' },
        { depth: 1, kind: 'file', name: 'a.ts', path: 'src/a.ts' },
        { depth: 0, kind: 'file', name: 'README.md', path: 'README.md' },
      ],
      hiddenFiles: 0,
    })
  })

  it('drops the leading separator of absolute paths and keeps a Windows drive segment', () => {
    expect(recentFileTree(['/Users/me/proj/main.ts', 'C:\\proj\\win.ts'], 20)).toEqual({
      rows: [
        // Each path's singleton directory chain merges into one row.
        { depth: 0, kind: 'dir', name: 'Users/me/proj', path: 'Users/me/proj/' },
        { depth: 1, kind: 'file', name: 'main.ts', path: 'Users/me/proj/main.ts' },
        { depth: 0, kind: 'dir', name: 'C:/proj', path: 'C:/proj/' },
        { depth: 1, kind: 'file', name: 'win.ts', path: 'C:/proj/win.ts' },
      ],
      hiddenFiles: 0,
    })
  })

  it('renders paths inside the project root relative to it, and outside paths in full', () => {
    const root = '/Users/havoc/projects/deepseek-harness/'
    expect(recentFileTree([
      '/Users/havoc/projects/deepseek-harness/packages/client/rows/Rows.tsx',
      '/Users/havoc/projects/deepseek-harness/packages/client/tree.ts',
      '/Users/havoc/other/notes.md',
    ], 20, root)).toEqual({
      rows: [
        // packages/client merge; tree.ts lives at that level and stops the
        // chain, so rows stays a separate level under it.
        { depth: 0, kind: 'dir', name: 'packages/client', path: 'packages/client/' },
        { depth: 1, kind: 'dir', name: 'rows', path: 'packages/client/rows/' },
        { depth: 2, kind: 'file', name: 'Rows.tsx', path: 'packages/client/rows/Rows.tsx' },
        { depth: 1, kind: 'file', name: 'tree.ts', path: 'packages/client/tree.ts' },
        // Outside the root: the full absolute path stays.
        { depth: 0, kind: 'dir', name: 'Users/havoc/other', path: 'Users/havoc/other/' },
        { depth: 1, kind: 'file', name: 'notes.md', path: 'Users/havoc/other/notes.md' },
      ],
      hiddenFiles: 0,
    })
    // A root with no trailing separator matches too, and a path equal to the
    // root (no segments after shortening) is skipped entirely.
    expect(recentFileTree(['/p/src/a.ts', '/p/other/b.ts', '/p'], 20, '/p')).toEqual({
      rows: [
        { depth: 0, kind: 'dir', name: 'src', path: 'src/' },
        { depth: 1, kind: 'file', name: 'a.ts', path: 'src/a.ts' },
        { depth: 0, kind: 'dir', name: 'other', path: 'other/' },
        { depth: 1, kind: 'file', name: 'b.ts', path: 'other/b.ts' },
      ],
      hiddenFiles: 0,
    })
    // A sibling that merely shares the root's prefix is not under it.
    expect(recentFileTree(['/p/src/a.ts', '/project/x.ts'], 20, '/p')).toEqual({
      rows: [
        { depth: 0, kind: 'dir', name: 'src', path: 'src/' },
        { depth: 1, kind: 'file', name: 'a.ts', path: 'src/a.ts' },
        { depth: 0, kind: 'dir', name: 'project', path: 'project/' },
        { depth: 1, kind: 'file', name: 'x.ts', path: 'project/x.ts' },
      ],
      hiddenFiles: 0,
    })
  })

  it('shortens the single-file flat row under the project root', () => {
    expect(recentFileTree(['/Users/h/proj/src/client/rows/Rows.tsx'], 20, '/Users/h/proj')).toEqual({
      rows: [{ depth: 0, kind: 'file', name: 'src/client/rows/Rows.tsx', path: 'src/client/rows/Rows.tsx' }],
      hiddenFiles: 0,
    })
  })

  it('flattens paths into name | path rows, shortened under the root and deduplicated', () => {
    expect(recentFileList([
      '/Users/u/proj/packages/client/rows.ts',
      '/Users/u/proj/packages/client/tree.ts',
      '/Users/u/elsewhere/notes.md',
      '/Users/u/proj/packages/client/rows.ts',
      '/Users/u/proj',
    ], '/Users/u/proj')).toEqual([
      { name: 'rows.ts', path: 'packages/client/rows.ts' },
      { name: 'tree.ts', path: 'packages/client/tree.ts' },
      { name: 'notes.md', path: 'Users/u/elsewhere/notes.md' },
    ])
    // No root: the leading separator is still normalized away, matching the
    // tree form.
    expect(recentFileList(['/x/y.ts', '/x/y.ts'])).toEqual([{ name: 'y.ts', path: 'x/y.ts' }])
    expect(recentFileList(['/p'], '/p')).toEqual([])
  })

  it('caps rendered rows at the budget and reports the exact hidden file count', () => {
    expect(recentFileTree(['a/1.ts', 'a/2.ts', 'a/3.ts', 'b.ts', 'c.ts'], 4)).toEqual({
      rows: [
        { depth: 0, kind: 'dir', name: 'a', path: 'a/' },
        { depth: 1, kind: 'file', name: '1.ts', path: 'a/1.ts' },
        { depth: 1, kind: 'file', name: '2.ts', path: 'a/2.ts' },
        { depth: 1, kind: 'file', name: '3.ts', path: 'a/3.ts' },
      ],
      hiddenFiles: 2,
    })
  })

  it('deduplicates defensively and skips separator-only and empty inputs', () => {
    expect(recentFileTree(['x/y.ts', 'x/y.ts', '/', '', 'src\\'], 20)).toEqual({
      rows: [
        { depth: 0, kind: 'dir', name: 'x', path: 'x/' },
        { depth: 1, kind: 'file', name: 'y.ts', path: 'x/y.ts' },
        // A trailing separator leaves one segment; nothing nests under it.
        { depth: 0, kind: 'file', name: 'src', path: 'src' },
      ],
      hiddenFiles: 0,
    })
  })

  it('keeps one leaf per name inside a directory across separator spellings', () => {
    expect(recentFileTree(['a/b.ts', 'a\\b.ts'], 20)).toEqual({
      rows: [
        { depth: 0, kind: 'dir', name: 'a', path: 'a/' },
        { depth: 1, kind: 'file', name: 'b.ts', path: 'a/b.ts' },
      ],
      // Both paths arrived; the second leaf shares the first's row, so it
      // counts as kept off the card.
      hiddenFiles: 1,
    })
  })
})
