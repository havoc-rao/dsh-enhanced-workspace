/**
 * The enhanced workspace browser's viewing store: the folder tree, the
 * per-folder expansion state, the recency touch timestamps, and the session
 * list viewing fields — persisted across surface remounts and reloads under
 * `dsh.enhanced-workspace.v1`. Module level exports the factory only (a
 * module-level handle would pin the store identity across plugin reloads);
 * the registration receives the factory's return type via its store
 * declaration.
 * @module dsh-enhanced-workspace/client/store
 */

import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  RECENT_GROUP_KEY_PREFIX,
  PINNED_GROUP_KEY_PREFIX,
  adoptWorkspaceIn,
  createFolderIn,
  deleteFolderIn,
  moveFolderIn,
  moveWorkspaceIn,
  renameFolderIn,
  restoredState,
  retainLiveKeys,
  type FolderChild,
  type FolderId,
  type FolderTree,
  type LiveKeysSlice,
  type PersistedViewState,
  type ArchivedFilter,
  type SessionGroupBy,
  type SessionOrderBy,
} from './model.ts'
export type { SessionGroupBy, SessionOrderBy } from './model.ts'

/** Browser-local order account key for the hierarchy-free flat Session list. */
export const FLAT_SESSION_ORDER_KEY = '__flat_session_order__'

/**
 * Enhanced workspace browser viewing state (the persisted envelope). The
 * state is stored as one JSON file on the Host side (`~/.dsh/storages/`,
 * see `src/host/storage.ts`) — never localStorage, whose origin (the
 * webserver port) changes on every desktop launch.
 */
export type EnhancedWorkspaceState = PersistedViewState

/** Annotation twin of the actions literal below; drift fails assignability at the defineStore call. */
type EnhancedWorkspaceActions = {
  markCompletionsRead: (draft: EnhancedWorkspaceState, revisions: Record<string, number>) => void
  /** Set session membership without duplicates or workspace-baseline pruning. */
  setSessionFavorite: (draft: EnhancedWorkspaceState, sessionId: string, favorite: boolean) => void
  /** Set TODO membership without duplicates or workspace-baseline pruning. */
  setSessionTodo: (draft: EnhancedWorkspaceState, sessionId: string, todo: boolean) => void
  /** Append a new pin without moving existing pins; unpin removes it without touching tree order. */
  setWorkspacePinned: (draft: EnhancedWorkspaceState, workspaceId: WorkspaceId, pinned: boolean) => void
  /** Move existing pins as a block, preserving their relative order. */
  moveWorkspacePins: (draft: EnhancedWorkspaceState, workspaceIds: readonly WorkspaceId[], anchor: WorkspaceId, zone: 'before' | 'after') => void
  /**
   * Set explicit archive membership. Unarchiving also drops the automatic
   * directory-missing mark, so a restored row returns the moment the user asks.
   */
  setWorkspaceArchived: (draft: EnhancedWorkspaceState, workspaceId: WorkspaceId, archived: boolean) => void
  /** Replace the automatic archive account with the probe's current missing set (idempotent). */
  setMissingWorkspaces: (draft: EnhancedWorkspaceState, workspaceIds: readonly WorkspaceId[]) => void
  setGroupBy: (draft: EnhancedWorkspaceState, mode: SessionGroupBy) => void
  setOrderBy: (draft: EnhancedWorkspaceState, mode: SessionOrderBy) => void
  /** Archived-Session visibility (native three-way filter); persisted with the view state. */
  setArchivedFilter: (draft: EnhancedWorkspaceState, filter: ArchivedFilter) => void
  setGroupExpanded: (draft: EnhancedWorkspaceState, key: string, expanded: boolean) => void
  setFolderExpanded: (draft: EnhancedWorkspaceState, folderId: FolderId, expanded: boolean) => void
  /**
   * Collapse every expandable row of the workspace-list section (“全部”):
   * expanded folders AND the tree/ungrouped workspace session groups fold
   * back to the top-level outline. The recency and pinned rows keep their expansion —
   * their prefixed keys are owned by the corresponding section actions. The
   * tree and the recency stamps themselves stay untouched.
   */
  collapseAll: (draft: EnhancedWorkspaceState) => void
  /**
   * Collapse only the recency module's rows (近期项目): every
   * `recent:`-prefixed session group folds back. Folders and tree-row
   * expansion stay untouched — the workspace-list header owns them
   * ({@link collapseAll}).
   */
  collapseRecents: (draft: EnhancedWorkspaceState) => void
  /** Collapse pinned shortcuts without changing recents or ordinary tree rows. */
  collapsePinned: (draft: EnhancedWorkspaceState) => void
  /**
   * Collapse EVERY expandable row — pinned shortcuts, recency rows AND
   * the workspace-list rows (folders + tree/ungrouped session groups) —
   * the browser header's collapse-all ({@link collapseAll} + {@link
   * collapseRecents} + {@link collapsePinned} in one). The tree and the recency stamps themselves
   * stay untouched.
   */
  collapseEverything: (draft: EnhancedWorkspaceState) => void
  /**
   * Record a recency stamp at Date.now() on observed session activity or an
   * explicit palette jump. Ordinary row clicks and opens never touch.
   */
  touchWorkspace: (draft: EnhancedWorkspaceState, workspaceId: WorkspaceId) => void
  syncSessionOrderAccount: (
    draft: EnhancedWorkspaceState,
    accountKey: string,
    order: string[],
    updatedAt: Record<string, number>,
  ) => void
  setSessionOrder: (draft: EnhancedWorkspaceState, accountKey: string, order: string[]) => void
  /** Create a folder under `parentFolderId`; validation throws the model errors. */
  createFolder: (draft: EnhancedWorkspaceState, parentFolderId: FolderId, name: string) => void
  /** Rename a folder; sibling-uniqueness and root protection throw the model errors. */
  renameFolder: (draft: EnhancedWorkspaceState, folderId: FolderId, name: string) => void
  /** Delete a folder, promoting its children into the parent; the root is protected. */
  deleteFolder: (draft: EnhancedWorkspaceState, folderId: FolderId) => void
  /** Move a folder (re-parent + child positioning); cycle/depth guards throw. */
  moveFolder: (
    draft: EnhancedWorkspaceState,
    folderId: FolderId,
    beforeChild?: FolderChild,
    parentFolderId?: FolderId,
  ) => void
  /** Move a workspace into a folder at the anchor (omitted anchor appends). */
  moveWorkspaceIn: (
    draft: EnhancedWorkspaceState,
    workspaceId: WorkspaceId,
    targetFolderId: FolderId,
    beforeChild?: FolderChild,
  ) => void
  /** Adopt a Host-created workspace at the root account head (idempotent). */
  adoptWorkspace: (draft: EnhancedWorkspaceState, workspaceId: WorkspaceId) => void
  /** Set the canonical root used for work-session directories. */
  setWorkRoot: (draft: EnhancedWorkspaceState, root: string) => void
  /** Prune every dead workspace id after the Host baseline (one-way convergence). */
  retainLiveKeys: (draft: EnhancedWorkspaceState, liveWorkspaceIds: readonly WorkspaceId[]) => void
  /**
   * Restore the persisted envelope — the folder tree, the expansion maps,
   * the recency stamps, and the viewing mode — replacing the current state,
   * then converge onto the Host baseline (adopt live workspaces the
   * envelope does not know, prune dead ids, drop expansion keys of folders
   * the envelope does not hold). Throws `TypeError` on an invalid envelope.
   */
  restoreEnvelope: (draft: EnhancedWorkspaceState, envelope: unknown, liveWorkspaceIds: readonly WorkspaceId[]) => void
}

/** ISO-8601 now (a fresh stamp per action call). */
function now(): string {
  return new Date().toISOString()
}

/**
 * Create the enhanced workspace browser store handle.
 * @returns the store handle (spec + type + identity + factory in one).
 */
export function createEnhancedWorkspaceStore(): EngineStoreHandle<EnhancedWorkspaceState, EnhancedWorkspaceActions> {
  return defineStore({
    init: (): EnhancedWorkspaceState => ({
      favoriteSessionIds: [],
      todoSessionIds: [],
      pinnedWorkspaceIds: [],
      archivedWorkspaceIds: [],
      missingWorkspaceIds: [],
      folders: {
        root: {
          folderId: 'root' as FolderId,
          name: 'Root',
          parentFolderId: null,
          children: [],
          createdAt: '0',
          updatedAt: '0',
        },
      },
      folderExpansion: {},
      recentTouchById: {},
      groupBy: 'workspace',
      orderBy: 'updated',
      archivedFilter: 'default',
      groupExpansion: {},
      sessionOrderByAccount: {},
      sessionUpdatedAtByAccount: {},
    }),
    // NOTE: no `persist` key. The desktop app binds its webserver to an
    // OS-assigned port per launch and Chromium partitions localStorage per
    // origin (port included), so localStorage-based persistence silently
    // lost the folder tree on every restart. Durability now lives on the
    // Host side (`~/.dsh/storages/dsh-enhanced-workspace.json`) via the
    // `/enhanced-workspace` RPC channel; the browser hydrates with
    // `restoreEnvelope` and writes back debounced.
    actions: {
      markCompletionsRead: (draft, revisions) => {
        draft.completionReadAtById = { ...draft.completionReadAtById, ...revisions }
      },
      setSessionFavorite: (draft, sessionId, favorite) => {
        const ids = draft.favoriteSessionIds ?? []
        const included = ids.includes(sessionId)
        if (favorite && !included) draft.favoriteSessionIds = [...ids, sessionId]
        else if (!favorite && included) draft.favoriteSessionIds = ids.filter(id => id !== sessionId)
      },
      setSessionTodo: (draft, sessionId, todo) => {
        const ids = draft.todoSessionIds ?? []
        const included = ids.includes(sessionId)
        if (todo && !included) draft.todoSessionIds = [...ids, sessionId]
        else if (!todo && included) draft.todoSessionIds = ids.filter(id => id !== sessionId)
      },
      setWorkspacePinned: (draft, workspaceId, pinned) => {
        const ids = draft.pinnedWorkspaceIds ?? []
        if (pinned) {
          if (!ids.includes(workspaceId)) draft.pinnedWorkspaceIds = [...ids, workspaceId]
        } else {
          draft.pinnedWorkspaceIds = ids.filter(id => id !== workspaceId)
        }
      },
      moveWorkspacePins: (draft, workspaceIds, anchor, zone) => {
        const ids = draft.pinnedWorkspaceIds ?? []
        const moving = new Set(workspaceIds)
        if (moving.has(anchor) || !ids.includes(anchor)) return
        const block = ids.filter(id => moving.has(id))
        if (block.length === 0) return
        const next = ids.filter(id => !moving.has(id))
        next.splice(next.indexOf(anchor) + (zone === 'after' ? 1 : 0), 0, ...block)
        if (next.some((id, index) => id !== ids[index])) draft.pinnedWorkspaceIds = next
      },
      setWorkspaceArchived: (draft, workspaceId, archived) => {
        const ids = draft.archivedWorkspaceIds ?? []
        if (archived) {
          if (!ids.includes(workspaceId)) draft.archivedWorkspaceIds = [...ids, workspaceId]
          return
        }
        draft.archivedWorkspaceIds = ids.filter(id => id !== workspaceId)
        draft.missingWorkspaceIds = (draft.missingWorkspaceIds ?? []).filter(id => id !== workspaceId)
      },
      setMissingWorkspaces: (draft, workspaceIds) => {
        const next = [...new Set(workspaceIds)]
        const previous = draft.missingWorkspaceIds ?? []
        if (next.length === previous.length && next.every((id, index) => id === previous[index])) return
        draft.missingWorkspaceIds = next
      },
      setGroupBy: (draft, mode) => { draft.groupBy = mode },
      setOrderBy: (draft, mode) => { draft.orderBy = mode },
      setArchivedFilter: (draft, filter) => { draft.archivedFilter = filter },
      setGroupExpanded: (draft, key, expanded) => { draft.groupExpansion[key] = expanded },
      setFolderExpanded: (draft, folderId, expanded) => { draft.folderExpansion[folderId] = expanded },
      collapseAll: draft => {
        draft.folderExpansion = {}
        for (const key of Object.keys(draft.groupExpansion)) {
          if (!key.startsWith(RECENT_GROUP_KEY_PREFIX) && !key.startsWith(PINNED_GROUP_KEY_PREFIX)) delete draft.groupExpansion[key]
        }
      },
      collapseRecents: draft => {
        for (const key of Object.keys(draft.groupExpansion)) {
          if (key.startsWith(RECENT_GROUP_KEY_PREFIX)) delete draft.groupExpansion[key]
        }
      },
      collapsePinned: draft => {
        for (const key of Object.keys(draft.groupExpansion)) {
          if (key.startsWith(PINNED_GROUP_KEY_PREFIX)) delete draft.groupExpansion[key]
        }
      },
      collapseEverything: draft => {
        draft.folderExpansion = {}
        draft.groupExpansion = {}
      },
      touchWorkspace: (draft, workspaceId) => {
        draft.recentTouchById[workspaceId] = Date.now()
      },
      syncSessionOrderAccount: (draft, accountKey, order, updatedAt) => {
        draft.sessionOrderByAccount[accountKey] = order
        draft.sessionUpdatedAtByAccount[accountKey] = updatedAt
      },
      setSessionOrder: (draft, accountKey, order) => {
        draft.sessionOrderByAccount[accountKey] = order
      },
      createFolder: (draft, parentFolderId, name) => {
        const folderId = crypto.randomUUID() as FolderId
        const next = createFolderIn(draft.folders, parentFolderId, name, folderId, now())
        draft.folders = next.folders
      },
      renameFolder: (draft, folderId, name) => {
        draft.folders = renameFolderIn(draft.folders, folderId, name, now())
      },
      deleteFolder: (draft, folderId) => {
        draft.folders = deleteFolderIn(draft.folders, folderId, now())
        delete draft.folderExpansion[folderId]
      },
      moveFolder: (draft, folderId, beforeChild, parentFolderId) => {
        draft.folders = moveFolderIn(draft.folders, folderId, beforeChild, parentFolderId, now())
      },
      moveWorkspaceIn: (draft, workspaceId, targetFolderId, beforeChild) => {
        draft.folders = moveWorkspaceIn(draft.folders, workspaceId, targetFolderId, beforeChild, now())
      },
      adoptWorkspace: (draft, workspaceId) => {
        draft.folders = adoptWorkspaceIn(draft.folders, workspaceId, now())
      },
      setWorkRoot: (draft, root) => {
        draft.workRoot = root
      },
      retainLiveKeys: (draft, liveWorkspaceIds) => {
        const slice: LiveKeysSlice = {
          pinnedWorkspaceIds: draft.pinnedWorkspaceIds ?? [],
          archivedWorkspaceIds: draft.archivedWorkspaceIds ?? [],
          missingWorkspaceIds: draft.missingWorkspaceIds ?? [],
          folders: draft.folders,
          folderExpansion: draft.folderExpansion,
          recentTouchById: draft.recentTouchById,
          groupExpansion: draft.groupExpansion,
          sessionOrderByAccount: draft.sessionOrderByAccount,
          sessionUpdatedAtByAccount: draft.sessionUpdatedAtByAccount,
        }
        const retained = retainLiveKeys(slice, liveWorkspaceIds)
        draft.pinnedWorkspaceIds = retained.pinnedWorkspaceIds ?? []
        draft.archivedWorkspaceIds = retained.archivedWorkspaceIds ?? []
        draft.missingWorkspaceIds = retained.missingWorkspaceIds ?? []
        draft.folders = retained.folders
        draft.folderExpansion = retained.folderExpansion
        draft.recentTouchById = retained.recentTouchById
        draft.groupExpansion = retained.groupExpansion
        draft.sessionOrderByAccount = retained.sessionOrderByAccount
        draft.sessionUpdatedAtByAccount = retained.sessionUpdatedAtByAccount
      },
      restoreEnvelope: (draft, envelope, liveWorkspaceIds) => {
        const next = restoredState(envelope, liveWorkspaceIds, now())
        // The automatic "directory is gone" account is a runtime verdict, not
        // durable state: the persistence layer strips it from every save, so
        // the restored envelope never carries it. Hydration must therefore keep
        // the live account — overwriting it with the absent envelope value
        // would put a vanished Workspace back on the active list (and back on
        // the terminal watch). A legacy envelope that still holds ids may only
        // ADD to the live account, never clear it; both sides are pruned
        // against the Host baseline exactly like `retainLiveKeys` does.
        const live = new Set<string>(liveWorkspaceIds)
        // `restoredState` validated the envelope just above and deliberately
        // leaves this runtime-only field out of its output, so a legacy value
        // is read from the validated input itself.
        const envelopeMissing = (envelope as PersistedViewState).missingWorkspaceIds ?? []
        const runtimeMissing = draft.missingWorkspaceIds ?? []
        draft.missingWorkspaceIds = [...new Set([...runtimeMissing, ...envelopeMissing])]
          .filter(id => live.has(id))
        draft.favoriteSessionIds = next.favoriteSessionIds ?? []
        draft.todoSessionIds = next.todoSessionIds ?? []
        draft.completionReadAtById = next.completionReadAtById ?? {}
        draft.pinnedWorkspaceIds = next.pinnedWorkspaceIds ?? []
        draft.archivedWorkspaceIds = next.archivedWorkspaceIds ?? []
        draft.folders = next.folders
        draft.folderExpansion = next.folderExpansion
        draft.recentTouchById = next.recentTouchById
        draft.groupBy = next.groupBy
        draft.orderBy = next.orderBy
        draft.archivedFilter = next.archivedFilter ?? 'default'
        draft.groupExpansion = next.groupExpansion
        draft.sessionOrderByAccount = next.sessionOrderByAccount
        draft.sessionUpdatedAtByAccount = next.sessionUpdatedAtByAccount
        if (next.workRoot === undefined) delete draft.workRoot
        else draft.workRoot = next.workRoot
      },
    },
  })
}
