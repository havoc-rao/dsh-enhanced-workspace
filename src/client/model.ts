/**
 * Pure data plane of the enhanced workspace browser: the folder-tree model
 * (records, CRUD decisions, guards), the Host-order reconciliation, the
 * recency derivation, and the session-group derivations the browser renders.
 * Every function here is side-effect free — the store actions that persist
 * the tree and the components that render it both operate on these outputs.
 * @module dsh-enhanced-workspace/client/model
 */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionProjectionMap } from '@deepseek-ai/dsh-session-projection/types'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'

/**
 * Pending interaction kinds a session row surfaces. The framework removed its
 * exported union with the client-runtime split; the member values are stable.
 *
 * `escalation` is the browser's OWN refinement of the `approval` kind: the
 * sandbox-elevation flavor `approveEscalation` requests (a user must grant
 * wider sandbox permissions), told apart from plain approvals by the stable
 * reason prefix {@link ESCALATION_REASON_PREFIX}. The built-in ui-workspace
 * tree does not make this distinction — it renders every approval as the
 * plain amber waiting dot — so the dedicated annotation is an enhancement
 * this browser adds on top of DSH's presentation, not hidden parity work.
 */
export type PendingInteractionStatus = 'approval' | 'escalation' | 'plan-review' | 'question'

/**
 * The reason prefix every sandbox-escalation approval carries: `approveEscalation`
 * (dsh-sandbox) composes `escalate sandbox to <mode>: <justification>` into the
 * approval request's `reason`, and ui-approval's `PendingApproval` publishes it
 * verbatim. Off this prefix the browser tells the elevation flavor of an
 * `approval` apart from plain approvals. Tolerance: the row annotation degrades
 * to a plain approval whenever the reason is absent or unexpected.
 */
export const ESCALATION_REASON_PREFIX = 'escalate sandbox to '

/** One pending-interaction entry as the browser consumes it. */
export interface SessionPendingInteractionEntry {
  readonly kind: string
  /**
   * Escalation/approval reason when the assembled runtime publishes one
   * (ui-approval's `PendingApproval` carries `reason`). Optional on purpose:
   * the read is best-effort and degrades gracefully when absent.
   */
  readonly reason?: string
}

/** Pending interactions by Session, as published by the ui-session assembly. */
export type SessionPendingInteractions = ReadonlyMap<SessionId, SessionPendingInteractionEntry>

/**
 * The current session id: the row the main view retains. The list state no
 * longer carries a selection field; retention by the main view is the
 * selection fact.
 * @param list - session list snapshot.
 * @returns the current session id, or undefined when nothing is retained.
 */
export function currentSessionIdOf(list: SessionListState): SessionId | undefined {
  return Object.values(list.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id
}

/**
 * The assembled client's pending-interaction roster (the declaration-merged
 * `SessionPendingInteractionMap` other DSH packages augment): this browser
 * declares the entry member IT consumes — ui-approval's `PendingApproval`,
 * narrowed to the fields of interest — so the snapshot's `reason` reads as a
 * typed, public-contract field instead of a blind cast. The runtime guard in
 * {@link pendingInteractionOf} still tolerates assemblies that publish no
 * reason (the row then annotates a plain approval).
 */
declare module '@deepseek-ai/dsh-client-ui-session/client' {
  interface SessionPendingInteractionMap {
    /** Pending approval as this browser consumes it (ui-approval's
     *  `PendingApproval` and this plugin's own approval-status fallback entry
     *  both satisfy it — the shared kind drives the row's amber waiting dot
     *  whichever seat won; toolName/callId ride along when the publisher
     *  carried them). */
    approval: {
      readonly key: string
      readonly kind: 'approval'
      readonly sessionId: SessionId
      /** Tool requesting the decision, when the publisher carried it. */
      readonly toolName?: string
      /** Correlated Tool call, when the publisher carried it. */
      readonly callId?: string
      readonly reason?: string
    }
  }
}

/**
 * The browser's view of the ui-session status snapshot. The assembly
 * publishes domain instances — ui-approval's `PendingApproval`, the roster
 * member declared above — so the escalation `reason` is part of the typed
 * contract and the mapping is purely structural. One boundary keeps every
 * derivation on the plugin's own entry shape.
 */
export function sessionPendingInteractionsOf(
  snapshot: SessionStatusSnapshot,
): SessionPendingInteractions {
  const result = new Map<SessionId, SessionPendingInteractionEntry>()
  for (const [id, status] of snapshot) {
    if (status.pendingInteraction !== undefined) result.set(id, status.pendingInteraction)
  }
  return result
}

/** One session's UI-status facts as the browser consumes them: the pending
 *  interaction (if any) and whether an observed stop outside the main view
 *  still needs acknowledgement. The completion reminder is the ONLY
 *  green-dot fact — a session that neither runs, waits, nor carries one is
 *  idle and renders no dot (the built-in tree's own status derivation). */
export interface SessionStatusView {
  pendingInteraction: SessionPendingInteractionEntry | undefined
  completionUnread: boolean
  completionFailed?: boolean
}

/** Session UI-status facts by id, projected 1:1 from the ui-session status
 *  snapshot; a session absent from the snapshot carries no facts (idle). */
export type SessionStatusTable = ReadonlyMap<SessionId, SessionStatusView>

/**
 * Project the ui-session status snapshot onto the browser's per-session
 * status table. One boundary keeps the wire shape out of the derivations:
 * every row-dot fact (amber waiting, completion reminder) reads from here.
 * ui-session currently exposes no public acknowledgement verb. The browser
 * therefore overlays its durable read revisions without mutating that service.
 * @param snapshot - the ui-session status snapshot (`useSessionStatus`).
 * @param acknowledged - session updatedAt revisions explicitly marked read.
 * @param sessions - live summaries; a new revision restores the reminder.
 * @returns the browser's status table.
 */
export function sessionStatusTableOf(
  snapshot: SessionStatusSnapshot,
  acknowledged: Readonly<Record<string, number>> = {},
  sessions?: SessionListState,
): SessionStatusTable {
  const result = new Map<SessionId, SessionStatusView>()
  for (const [id, status] of snapshot) {
    result.set(id, {
      pendingInteraction: status.pendingInteraction,
      // Older ui-session versions omit this public status field.
      ...((status as { readonly completionFailed?: boolean }).completionFailed === true
        ? { completionFailed: true } : {}),
      completionUnread: status.completionUnread === true
        && !(sessions?.byId[id] !== undefined
          && acknowledged[id] !== undefined
          && acknowledged[id] === sessions.byId[id]!.updatedAt),
    })
  }
  return result
}

/** No pending interactions: the default for derivations that render no indicator. */
const EMPTY_PENDING: SessionPendingInteractions = new Map()

/** No status facts: the default for derivations that render no indicator. */
const EMPTY_STATUS_TABLE: SessionStatusTable = new Map()

/**
 * Map one domain-owned pending-interaction entry onto the row presentation
 * union. An `approval` whose `reason` carries the escalation prefix
 * ({@link ESCALATION_REASON_PREFIX}) becomes the dedicated `escalation`
 * annotation; everything else maps exactly like the built-in tree.
 */
export function pendingInteractionOf(
  entry: SessionPendingInteractionEntry | undefined,
): PendingInteractionStatus | undefined {
  const kind = entry?.kind
  if (kind === 'approval' && entry !== undefined) {
    return typeof entry.reason === 'string' && entry.reason.startsWith(ESCALATION_REASON_PREFIX)
      ? 'escalation'
      : 'approval'
  }
  return kind === 'plan-review' || kind === 'question' ? kind : undefined
}

/**
 * Identifies one folder record. The reserved root id (`ROOT_FOLDER_ID`) is a
 * constant; everything else is a generated uuid. Brands are compile-time
 * only — records persist as plain strings.
 */
export type FolderId = string & { readonly '__enhanced-workspace-folder': 'FolderId' }

/** Brand a string as a {@link FolderId}. */
export function FolderId(id: string): FolderId {
  return id as FolderId
}

/** Reserved id of the root folder record (children are the browser's top level). */
export const ROOT_FOLDER_ID = FolderId('root')

/**
 * Maximum tree depth, root included (root = 1). A folder may become a child
 * of a folder whose depth equals the cap; the next level would exceed it.
 */
export const MAX_FOLDER_DEPTH = 6

/** One entry of a folder's unified child account: a subfolder or a workspace. */
export type FolderChild =
  | { readonly kind: 'folder'; readonly id: FolderId }
  | { readonly kind: 'workspace'; readonly id: WorkspaceId }

/** A folder-kind child entry. */
export function folderChild(id: FolderId): FolderChild {
  return { kind: 'folder', id }
}

/** A workspace-kind child entry. */
export function workspaceChild(id: WorkspaceId): FolderChild {
  return { kind: 'workspace', id }
}

/** Whether a child entry holds the given kind and id. */
export function isChildOf(child: FolderChild, kind: FolderChild['kind'], id: string): boolean {
  return child.kind === kind && child.id === id
}

/** Child-entry equality (kind + id). */
export function sameChild(left: FolderChild, right: FolderChild): boolean {
  return left.kind === right.kind && left.id === right.id
}

/** One durable folder record: identity, name, parent, and ONE ordered child
 *  account. Subfolders and workspaces share the `children` list, so a level
 *  may interleave custom dirs and workspaces in any order (a "dirs first"
 *  layout needs no special casing — the leaf just sits after its folder). */
export interface FolderRecord {
  folderId: FolderId
  /** Display name; non-empty, unique among the folder's siblings (workspace titles may match). */
  name: string
  /** Owning folder; null only for the root record. */
  parentFolderId: FolderId | null
  /** Direct children (subfolders and workspaces) in display order, interleavable. */
  children: FolderChild[]
  /** ISO-8601 creation instant. */
  createdAt: string
  /** ISO-8601 last-mutation instant. */
  updatedAt: string
}

/** A folder operation named a folder the tree does not hold. */
export class FolderNotFoundError extends Error {
  constructor(readonly folderId: FolderId) {
    super(`folder '${folderId}' does not exist`)
    this.name = 'FolderNotFoundError'
  }
}

/** A folder create or rename duplicated a sibling folder name. */
export class FolderNameConflictError extends Error {
  constructor(readonly name: string) {
    super(`a sibling folder is already named '${name}'`)
    this.name = 'FolderNameConflictError'
  }
}

/** A rename or delete named the root folder, which is immortal. */
export class FolderRootProtectedError extends Error {
  constructor(readonly operation: string) {
    super(`cannot ${operation} the root folder`)
    this.name = 'FolderRootProtectedError'
  }
}

/** A folder move named a target that is the folder itself or one of its descendants. */
export class FolderCycleError extends Error {
  constructor(readonly folderId: FolderId, readonly parentFolderId: FolderId) {
    super(`cannot move folder '${folderId}' under '${parentFolderId}': the target is the folder or one of its descendants`)
    this.name = 'FolderCycleError'
  }
}

/** A folder create or move would nest the tree deeper than MAX_FOLDER_DEPTH. */
export class FolderDepthExceededError extends Error {
  constructor(readonly folderId: FolderId, readonly parentFolderId: FolderId, readonly maxDepth: number) {
    super(`cannot nest folder '${folderId}' under '${parentFolderId}': depth would exceed the ${maxDepth}-level cap`)
    this.name = 'FolderDepthExceededError'
  }
}

/** A workspace move named a workspace the tree does not hold. */
export class WorkspaceNotInTreeError extends Error {
  constructor(readonly workspaceId: WorkspaceId) {
    super(`workspace '${workspaceId}' is not in the folder tree`)
    this.name = 'WorkspaceNotInTreeError'
  }
}

/** A workspace move named an anchor that the target folder does not hold. */
export class ChildAnchorMissingError extends Error {
  constructor(readonly child: FolderChild, readonly folderId: FolderId) {
    super(`child '${child.kind}:${child.id}' is not accounted by folder '${folderId}'`)
    this.name = 'ChildAnchorMissingError'
  }
}

/**
 * Folder record map keyed by folder id (the durable tree). The plain string
 * index keeps computed spread keys and the root literal unambiguous.
 */
export type FolderTree = Record<string, FolderRecord>

/**
 * Depth of a folder, root = 1. Throws {@link FolderNotFoundError} on a
 * missing record; the walk is cycle-guarded (a corrupt tree fails loud
 * instead of hanging).
 */
export function depthOf(folders: FolderTree, folderId: FolderId): number {
  const visited = new Set<FolderId>()
  let depth = 0
  let cursor: FolderId | undefined = folderId
  while (cursor !== undefined) {
    if (visited.has(cursor)) {
      throw new Error(`folder tree is inconsistent: cycle through '${cursor}'`)
    }
    visited.add(cursor)
    depth += 1
    // Explicit annotation breaks the loop's circular inference (cursor is
    // re-assigned from record.parentFolderId at the tail, which would make
    // `record`'s type depend on itself through the loop-back).
    const record: FolderRecord | undefined = folders[cursor]
    if (record === undefined) throw new FolderNotFoundError(cursor)
    cursor = record.parentFolderId ?? undefined
  }
  return depth
}

/** The folder whose child account holds the id, when one does. */
export function folderOfWorkspace(folders: FolderTree, workspaceId: WorkspaceId): FolderId | undefined {
  for (const record of Object.values(folders)) {
    if (record.children.some(child => isChildOf(child, 'workspace', workspaceId))) return record.folderId
  }
  return undefined
}

/**
 * Whether `candidate`'s parent chain reaches `ancestor` (cycle-guarded walk).
 * Shared by the folder-move guard (cycle rejection) and the group-drop
 * resolver (`resolveGroupDrop` pre-skips a folder source whose own subtree
 * contains the drop target — the guard would reject it anyway).
 */
export function isDescendantOf(folders: FolderTree, candidate: FolderId, ancestor: FolderId): boolean {
  const visited = new Set<FolderId>()
  let cursor: FolderId | undefined = candidate
  while (cursor !== undefined) {
    if (cursor === ancestor) return true
    if (visited.has(cursor)) {
      throw new Error(`folder tree is inconsistent: cycle through '${cursor}'`)
    }
    visited.add(cursor)
    // See depthOf: the loop-back assignment makes the record type circular.
    const record: FolderRecord | undefined = folders[cursor]
    if (record === undefined) throw new FolderNotFoundError(cursor)
    cursor = record.parentFolderId ?? undefined
  }
  return false
}

function assertSiblingNameFree(folders: FolderTree, parent: FolderRecord, excludeId: FolderId | undefined, name: string): void {
  if (parent.children.some(child =>
    child.kind === 'folder' && child.id !== excludeId && folders[child.id]?.name === name)) {
    throw new FolderNameConflictError(name)
  }
}

/**
 * Create one folder under an existing parent: validate depth and sibling-name
 * uniqueness, then append the new record to the parent's `children` account.
 * @param folders - current tree.
 * @param parentFolderId - owning folder (the root creates a top-level folder).
 * @param name - display name, non-empty and sibling-unique.
 * @param folderId - the new record's id (generated by the caller — purity).
 * @param now - ISO-8601 stamp for both records.
 * @returns the next tree plus the new record's id.
 */
export function createFolderIn(
  folders: FolderTree,
  parentFolderId: FolderId,
  name: string,
  folderId: FolderId,
  now: string,
): { folders: FolderTree; folderId: FolderId } {
  const parent = folders[parentFolderId]
  if (parent === undefined) throw new FolderNotFoundError(parentFolderId)
  if (name.trim() === '') throw new FolderNameConflictError(name)
  if (depthOf(folders, parentFolderId) >= MAX_FOLDER_DEPTH) {
    throw new FolderDepthExceededError(folderId, parentFolderId, MAX_FOLDER_DEPTH)
  }
  assertSiblingNameFree(folders, parent, undefined, name)
  const record: FolderRecord = {
    folderId,
    name,
    parentFolderId,
    children: [],
    createdAt: now,
    updatedAt: now,
  }
  return {
    folders: {
      ...folders,
      [folderId]: record,
      [parentFolderId]: { ...parent, children: [...parent.children, folderChild(folderId)], updatedAt: now },
    },
    folderId,
  }
}

/**
 * Rename one folder. The name must be free among the folder's siblings; the
 * root cannot be renamed.
 * @param folders - current tree.
 * @param folderId - folder to rename.
 * @param name - new display name.
 * @param now - ISO-8601 stamp.
 * @returns the next tree.
 */
export function renameFolderIn(folders: FolderTree, folderId: FolderId, name: string, now: string): FolderTree {
  if (folderId === ROOT_FOLDER_ID) throw new FolderRootProtectedError('rename')
  const record = folders[folderId]
  if (record === undefined) throw new FolderNotFoundError(folderId)
  if (record.name === name) return folders
  const parent = record.parentFolderId === null ? undefined : folders[record.parentFolderId]
  if (parent === undefined) {
    throw new Error(`folder tree is inconsistent: folder '${folderId}' names a missing parent`)
  }
  assertSiblingNameFree(folders, parent, folderId, name)
  return { ...folders, [folderId]: { ...record, name, updatedAt: now } }
}

/**
 * Delete one folder and promote its children into the parent: the deleted
 * folder's whole child list (subfolders and workspaces in their stored,
 * possibly interleaved order) lands at the deleted folder's slot in the
 * parent's unified account. The root cannot be deleted.
 * @param folders - current tree.
 * @param folderId - folder to delete.
 * @param now - ISO-8601 stamp for the touched parent.
 * @returns the next tree without the folder.
 */
export function deleteFolderIn(folders: FolderTree, folderId: FolderId, now: string): FolderTree {
  if (folderId === ROOT_FOLDER_ID) throw new FolderRootProtectedError('delete')
  const record = folders[folderId]
  if (record === undefined) throw new FolderNotFoundError(folderId)
  const parentId = record.parentFolderId
  if (parentId === null) {
    throw new Error(`folder tree is inconsistent: folder '${folderId}' with no parent is not the root`)
  }
  const parent = folders[parentId]
  if (parent === undefined) throw new FolderNotFoundError(parentId)
  const at = parent.children.findIndex(child => isChildOf(child, 'folder', folderId))
  if (at === -1) {
    throw new Error(`folder tree is inconsistent: folder '${folderId}' is absent from its parent's account`)
  }
  const next: FolderTree = { ...folders }
  delete next[folderId]
  next[parentId] = {
    ...parent,
    children: [...parent.children.slice(0, at), ...record.children, ...parent.children.slice(at + 1)],
    updatedAt: now,
  }
  for (const child of record.children) {
    if (child.kind !== 'folder') continue
    const childRecord = next[child.id]
    if (childRecord !== undefined) next[child.id] = { ...childRecord, parentFolderId: parentId, updatedAt: now }
  }
  return next
}

/**
 * Move one folder within the tree, DOM-insertBefore-like: with an anchor the
 * folder lands before that child entry (a folder OR a workspace — levels may
 * interleave, so a folder can be anchored before a workspace row and vice
 * versa); without one it appends to the end of the target parent's unified
 * `children` account. The target parent defaults to the folder's current
 * parent, so an omitted parent is an in-place reorder.
 * Moving under the folder itself or one of its descendants is rejected as a
 * cycle; a target whose depth already equals {@link MAX_FOLDER_DEPTH} is
 * rejected as too deep.
 * @param folders - current tree.
 * @param folderId - folder to move.
 * @param beforeChild - child anchor in the target parent; omitted appends.
 * @param parentFolderId - target parent; omitted keeps the current parent.
 * @param now - ISO-8601 stamp for every touched record.
 * @returns the next tree.
 */
export function moveFolderIn(
  folders: FolderTree,
  folderId: FolderId,
  beforeChild: FolderChild | undefined,
  parentFolderId: FolderId | undefined,
  now: string,
): FolderTree {
  const record = folders[folderId]
  if (record === undefined) throw new FolderNotFoundError(folderId)
  const currentParentId = record.parentFolderId
  if (currentParentId === null) throw new FolderRootProtectedError('move')
  const currentParent = folders[currentParentId]
  if (currentParent === undefined) throw new FolderNotFoundError(currentParentId)
  if (!currentParent.children.some(child => isChildOf(child, 'folder', folderId))) {
    throw new Error(`folder tree is inconsistent: folder '${folderId}' is absent from its parent's account`)
  }
  const targetParentId = parentFolderId ?? currentParentId
  const targetParent = folders[targetParentId]
  if (targetParent === undefined) throw new FolderNotFoundError(targetParentId)
  if (beforeChild !== undefined && !targetParent.children.some(child => sameChild(child, beforeChild))) {
    throw new ChildAnchorMissingError(beforeChild, targetParentId)
  }
  if (targetParentId !== currentParentId) {
    if (targetParentId === folderId || isDescendantOf(folders, targetParentId, folderId)) {
      throw new FolderCycleError(folderId, targetParentId)
    }
    if (depthOf(folders, targetParentId) >= MAX_FOLDER_DEPTH) {
      throw new FolderDepthExceededError(folderId, targetParentId, MAX_FOLDER_DEPTH)
    }
  }
  const entry = folderChild(folderId)
  if (targetParentId === currentParentId) {
    if (beforeChild !== undefined && sameChild(beforeChild, entry)) return folders
    const without = currentParent.children.filter(child => !isChildOf(child, 'folder', folderId))
    const at = beforeChild === undefined ? without.length : without.findIndex(child => sameChild(child, beforeChild))
    const children = [...without.slice(0, at), entry, ...without.slice(at)]
    if (children.every((child, index) => sameChild(child, currentParent.children[index]!))) return folders
    return { ...folders, [currentParentId]: { ...currentParent, children, updatedAt: now } }
  }
  const without = currentParent.children.filter(child => !isChildOf(child, 'folder', folderId))
  const at = beforeChild === undefined ? targetParent.children.length : targetParent.children.findIndex(child => sameChild(child, beforeChild))
  return {
    ...folders,
    [currentParentId]: { ...currentParent, children: without, updatedAt: now },
    [targetParentId]: {
      ...targetParent,
      children: [...targetParent.children.slice(0, at), entry, ...targetParent.children.slice(at)],
      updatedAt: now,
    },
    [folderId]: { ...record, parentFolderId: targetParentId, updatedAt: now },
  }
}

/**
 * Move one workspace within the tree: out of its current owner's unified
 * child account and into the target folder's account (at the anchor, appended
 * when omitted). The anchor may be ANY child entry of the target — a
 * workspace can land between workspaces, and directly before or after a
 * folder row, interleaving the level. Depth and cycle guards do not apply —
 * workspaces are leaves.
 * @param folders - current tree.
 * @param workspaceId - workspace to move.
 * @param targetFolderId - new owner folder.
 * @param beforeChild - child anchor in the target folder; omitted appends.
 * @param now - ISO-8601 stamp for every touched record.
 * @returns the next tree.
 */
export function moveWorkspaceIn(
  folders: FolderTree,
  workspaceId: WorkspaceId,
  targetFolderId: FolderId,
  beforeChild: FolderChild | undefined,
  now: string,
): FolderTree {
  const target = folders[targetFolderId]
  if (target === undefined) throw new FolderNotFoundError(targetFolderId)
  if (beforeChild !== undefined && !target.children.some(child => sameChild(child, beforeChild))) {
    throw new ChildAnchorMissingError(beforeChild, targetFolderId)
  }
  const ownerId = folderOfWorkspace(folders, workspaceId)
  if (ownerId === undefined) throw new WorkspaceNotInTreeError(workspaceId)
  const owner = folders[ownerId] as FolderRecord
  const entry = workspaceChild(workspaceId)
  if (ownerId === targetFolderId) {
    if (beforeChild !== undefined && sameChild(beforeChild, entry)) return folders
    const without = owner.children.filter(child => !isChildOf(child, 'workspace', workspaceId))
    const at = beforeChild === undefined ? without.length : without.findIndex(child => sameChild(child, beforeChild))
    const children = [...without.slice(0, at), entry, ...without.slice(at)]
    if (children.every((child, index) => sameChild(child, owner.children[index]!))) return folders
    return { ...folders, [ownerId]: { ...owner, children, updatedAt: now } }
  }
  const without = owner.children.filter(child => !isChildOf(child, 'workspace', workspaceId))
  const at = beforeChild === undefined ? target.children.length : target.children.findIndex(child => sameChild(child, beforeChild))
  return {
    ...folders,
    [ownerId]: { ...owner, children: without, updatedAt: now },
    [targetFolderId]: {
      ...target,
      children: [...target.children.slice(0, at), entry, ...target.children.slice(at)],
      updatedAt: now,
    },
  }
}

/**
 * Adopt a Host-created workspace into the tree at the root account head
 * (mirrors the Host's newest-first create semantics). Workspaces already in
 * the tree are left untouched.
 * @param folders - current tree.
 * @param workspaceId - the workspace the Host created.
 * @param now - ISO-8601 stamp for the root record.
 * @returns the next tree.
 */
export function adoptWorkspaceIn(folders: FolderTree, workspaceId: WorkspaceId, now: string): FolderTree {
  if (folderOfWorkspace(folders, workspaceId) !== undefined) return folders
  const root = folders[ROOT_FOLDER_ID]
  if (root === undefined) return folders
  return {
    ...folders,
    [ROOT_FOLDER_ID]: { ...root, children: [workspaceChild(workspaceId), ...root.children], updatedAt: now },
  }
}

/**
 * The persisted slice `retainLiveKeys` prunes: workspace-keyed maps plus the
 * folder tree. Workspaces the Host no longer lists are removed from every
 * folder's child account (folder-kind entries stay put and keep the
 * interleaved order), from the expansion state, the touch timestamps, the
 * session order accounts, and the update-stamp accounts; folders themselves
 * are kept (only a folder delete removes a folder).
 */
export interface LiveKeysSlice {
  /** Optional only for legacy callers; pruning preserves the stored pin order. */
  pinnedWorkspaceIds?: WorkspaceId[]
  /** Optional only for legacy callers; the archive accounts are pruned like pins. */
  archivedWorkspaceIds?: WorkspaceId[]
  missingWorkspaceIds?: WorkspaceId[]
  folders: FolderTree
  folderExpansion: Record<string, boolean>
  recentTouchById: Record<string, number>
  groupExpansion: Record<string, boolean>
  sessionOrderByAccount: Record<string, string[]>
  sessionUpdatedAtByAccount: Record<string, Record<string, number>>
}

/**
 * One-way convergence against the Host baseline: keep exactly the live
 * workspace ids and drop everything else (local storage never writes back to
 * the Host). Folder keys in the expansion map are retained untouched.
 * @param state - the persisted slice.
 * @param liveWorkspaceIds - workspaces the Host baseline lists.
 * @returns the pruned slice (same references where nothing changed).
 */
export function retainLiveKeys(state: LiveKeysSlice, liveWorkspaceIds: readonly WorkspaceId[]): LiveKeysSlice {
  const live = new Set(liveWorkspaceIds.map(id => id as string))
  // Prefixed recent/pinned row keys live and die with their workspace id.
  const isLiveKey = (key: string): boolean =>
    live.has(key) || [RECENT_GROUP_KEY_PREFIX, PINNED_GROUP_KEY_PREFIX]
      .some(prefix => key.startsWith(prefix) && live.has(key.slice(prefix.length)))
  const pruneWorkspaceKeys = (map: Record<string, unknown>): boolean =>
    Object.keys(map).some(key => !isLiveKey(key))
  const deadWorkspaceChild = (record: FolderRecord): boolean =>
    record.children.some(child => child.kind === 'workspace' && !live.has(child.id as string))
  if (!(state.pinnedWorkspaceIds ?? []).some(id => !live.has(id))
    && !(state.archivedWorkspaceIds ?? []).some(id => !live.has(id))
    && !(state.missingWorkspaceIds ?? []).some(id => !live.has(id))
    && !pruneWorkspaceKeys(state.recentTouchById)
    && !pruneWorkspaceKeys(state.groupExpansion)
    && !pruneWorkspaceKeys(state.sessionOrderByAccount)
    && !pruneWorkspaceKeys(state.sessionUpdatedAtByAccount)
    && !Object.values(state.folders).some(deadWorkspaceChild)) {
    return state
  }
  const folders: FolderTree = {}
  for (const [folderId, record] of Object.entries(state.folders)) {
    if (!deadWorkspaceChild(record)) {
      folders[folderId as FolderId] = record
      continue
    }
    folders[folderId as FolderId] = {
      ...record,
      children: record.children.filter(child => child.kind === 'folder' || live.has(child.id as string)),
    }
  }
  const keep = (map: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(map).filter(([key]) => isLiveKey(key)))
  return {
    pinnedWorkspaceIds: (state.pinnedWorkspaceIds ?? []).filter(id => live.has(id)),
    archivedWorkspaceIds: (state.archivedWorkspaceIds ?? []).filter(id => live.has(id)),
    missingWorkspaceIds: (state.missingWorkspaceIds ?? []).filter(id => live.has(id)),
    folders,
    folderExpansion: state.folderExpansion,
    recentTouchById: keep(state.recentTouchById) as Record<string, number>,
    groupExpansion: keep(state.groupExpansion) as Record<string, boolean>,
    sessionOrderByAccount: keep(state.sessionOrderByAccount) as Record<string, string[]>,
    sessionUpdatedAtByAccount: keep(state.sessionUpdatedAtByAccount) as Record<string, Record<string, number>>,
  }
}

/**
 * The persisted slice of the viewing state — exactly the store's durable
 * fields (the folder tree, the expansion maps, the recency stamps, and the
 * viewing mode), also known as the *envelope*: the host half stores this
 * shape under `<dsh-home>/storages/dsh-enhanced-workspace.json` and the
 * browser restores it through {@link restoredState}. The reserved
 * `__flat_session_order__` account key lives inside `sessionOrderByAccount`,
 * so the flat-list order travels with the envelope like every other order.
 */
export interface PersistedViewState {
  /** Session favorites in first-favorited order; independent of the workspace baseline. */
  favoriteSessionIds?: string[]
  /** Session TODO membership in first-marked order; independent of workspace ids. */
  todoSessionIds?: string[]
  /** Acknowledged completion revision per session; a later update restores the reminder. */
  completionReadAtById?: Record<string, number>
  /** Workspace pins in first-pinned order; omitted in legacy envelopes (restored as []). */
  pinnedWorkspaceIds?: WorkspaceId[]
  /** Workspaces the user archived explicitly; omitted in legacy envelopes (restored as []). */
  archivedWorkspaceIds?: WorkspaceId[]
  /** Workspaces archived because their directory is gone; the next probe that finds it clears the id. */
  missingWorkspaceIds?: WorkspaceId[]
  /** The folder tree (root record included); display order = the records' unified
   *  child accounts (subfolders and workspaces interleaved). */
  folders: FolderTree
  /** Per-folder expand/collapse (root itself is never rendered, never keyed here). */
  folderExpansion: Record<string, boolean>
  /** New-query-send stamps by workspace id (derived activity time needs no storage). */
  recentTouchById: Record<string, number>
  /** Session-list grouping mode: workspace sections or one flat recency list. */
  groupBy: SessionGroupBy
  /** Session-order strategy: newest activity or the stored per-account order. */
  orderBy: SessionOrderBy
  /** Archived-session visibility (native view-state parity); omitted in legacy
   *  envelopes and read as `'default'` (hide archived). */
  archivedFilter?: ArchivedFilter
  /** Explicit zero-or-five-session state keyed by Workspace group identity. */
  groupExpansion: Record<string, boolean>
  /** Shared editable order per Workspace group plus the browser-local flat-list account. */
  sessionOrderByAccount: Record<string, string[]>
  /** Last observed update timestamps per order account for one-time promotion events. */
  sessionUpdatedAtByAccount: Record<string, Record<string, number>>
  /**
   * Canonical root used for work-session directories (the default Workspace
   * path or a picked fallback). Absent until the first work session exists.
   */
  workRoot?: string
}

/** Session-list grouping mode: workspace sections, the git-repo view, or one flat recency list. */
export type SessionGroupBy = 'workspace' | 'repo' | 'flat'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBooleanMap(value: unknown): value is Record<string, boolean> {
  return isPlainRecord(value) && Object.values(value).every(item => typeof item === 'boolean')
}

function isFiniteNumberMap(value: unknown): value is Record<string, number> {
  return isPlainRecord(value) && Object.values(value).every(item => typeof item === 'number' && Number.isFinite(item))
}

/**
 * Whether `value` is a structurally sound {@link PersistedViewState}: a
 * root-anchored, depth-capped, cycle-free folder tree plus the typed viewing
 * maps. This is the client-side twin of the host's `validateEnvelope`; the
 * host gate already vets what crosses the RPC boundary, so this guard exists
 * to keep a stale or hand-edited value from crashing the browser's own
 * render path.
 * @param value - candidate envelope (any JSON value).
 * @returns whether every structural check passes.
 */
export function isPersistedViewState(value: unknown): value is PersistedViewState {
  if (!isPlainRecord(value)) return false
  if ('completionReadAtById' in value && !isFiniteNumberMap(value.completionReadAtById)) return false
  if ('favoriteSessionIds' in value
    && (!Array.isArray(value.favoriteSessionIds)
      || !value.favoriteSessionIds.every(id => typeof id === 'string')
      || new Set(value.favoriteSessionIds).size !== value.favoriteSessionIds.length)) return false
  if ('todoSessionIds' in value
    && (!Array.isArray(value.todoSessionIds)
      || !value.todoSessionIds.every(id => typeof id === 'string')
      || new Set(value.todoSessionIds).size !== value.todoSessionIds.length)) return false
  if ('pinnedWorkspaceIds' in value
    && (!Array.isArray(value.pinnedWorkspaceIds)
      || !value.pinnedWorkspaceIds.every(id => typeof id === 'string')
      || new Set(value.pinnedWorkspaceIds).size !== value.pinnedWorkspaceIds.length)) return false
  if ('archivedWorkspaceIds' in value
    && (!Array.isArray(value.archivedWorkspaceIds)
      || !value.archivedWorkspaceIds.every(id => typeof id === 'string')
      || new Set(value.archivedWorkspaceIds).size !== value.archivedWorkspaceIds.length)) return false
  if ('missingWorkspaceIds' in value
    && (!Array.isArray(value.missingWorkspaceIds)
      || !value.missingWorkspaceIds.every(id => typeof id === 'string')
      || new Set(value.missingWorkspaceIds).size !== value.missingWorkspaceIds.length)) return false
  if (value.groupBy !== 'workspace' && value.groupBy !== 'repo' && value.groupBy !== 'flat') return false
  if (value.orderBy !== 'updated' && value.orderBy !== 'manual') return false
  if ('archivedFilter' in value
    && value.archivedFilter !== 'default' && value.archivedFilter !== 'show' && value.archivedFilter !== 'only') return false
  if ('workRoot' in value && (typeof value.workRoot !== 'string' || value.workRoot === '')) return false
  if (!isBooleanMap(value.folderExpansion) || !isBooleanMap(value.groupExpansion)) return false
  if (!isFiniteNumberMap(value.recentTouchById)) return false
  if (!isPlainRecord(value.sessionOrderByAccount)
    || !Object.values(value.sessionOrderByAccount).every(entry => Array.isArray(entry) && entry.every(item => typeof item === 'string'))) return false
  if (!isPlainRecord(value.sessionUpdatedAtByAccount)
    || !Object.values(value.sessionUpdatedAtByAccount).every(isFiniteNumberMap)) return false

  const folders = value.folders
  if (!isPlainRecord(folders)) return false
  const root = folders[ROOT_FOLDER_ID]
  if (!isPlainRecord(root) || root.folderId !== 'root' || root.parentFolderId !== null) return false
  for (const [key, record] of Object.entries(folders)) {
    if (!isPlainRecord(record)) return false
    if (record.folderId !== key) return false
    if (typeof record.name !== 'string' || record.name.trim() === '') return false
    // Exactly one child-account shape: the unified `children` list
    // (interleavable) or the legacy pair (`folderIds` + `workspaceIds`,
    // subfolders always first). A record mixing or missing both is corrupt.
    const unified = Array.isArray(record.children)
    const legacy = Array.isArray(record.folderIds) && Array.isArray(record.workspaceIds)
    if (unified === legacy) return false
    let children: unknown[]
    if (unified) {
      children = record.children as unknown[]
      const seen = new Set<string>()
      for (const child of children as Array<Record<string, unknown>>) {
        if (!isPlainRecord(child)) return false
        if (child.kind !== 'folder' && child.kind !== 'workspace') return false
        if (typeof child.id !== 'string') return false
        const keyOf = `${child.kind}\u0000${child.id}`
        if (seen.has(keyOf)) return false
        seen.add(keyOf)
      }
    } else {
      const folderIds = record.folderIds as unknown[]
      const workspaceIds = record.workspaceIds as unknown[]
      if (!folderIds.every(item => typeof item === 'string')
        || !workspaceIds.every(item => typeof item === 'string')) return false
      children = [
        ...folderIds.map(id => ({ kind: 'folder', id })),
        ...workspaceIds.map(id => ({ kind: 'workspace', id })),
      ] as unknown[]
    }
    const parent = record.parentFolderId
    if (parent !== null) {
      if (typeof parent !== 'string') return false
      const parentRecord = folders[parent] as { readonly children?: unknown; readonly folderIds?: unknown } | undefined
      if (parentRecord === undefined) return false
      // Back-refs resolve against the parent's folder-kind children in EITHER
      // shape (legacy accounts render as folders-first, so normalization and
      // the unified walk agree on membership).
      const listed = Array.isArray(parentRecord.children)
        ? parentRecord.children.some((child: unknown) =>
          isPlainRecord(child) && child.kind === 'folder' && child.id === key)
        : Array.isArray(parentRecord.folderIds) && (parentRecord.folderIds as unknown[]).includes(key)
      if (!listed) return false
    }
    // Folder-kind children must exist and name this folder back; workspace
    // ids are opaque leaves with no back-reference.
    for (const child of children as Array<{ kind: string; id: string }>) {
      if (child.kind !== 'folder') continue
      const folderChildRecord = folders[child.id] as { readonly parentFolderId: unknown } | undefined
      if (folderChildRecord === undefined || folderChildRecord.parentFolderId !== key) return false
    }
  }
  for (const folderId of Object.keys(folders)) {
    const visited = new Set<string>()
    let cursor: string | undefined = folderId
    let depth = 0
    while (cursor !== undefined) {
      depth += 1
      if (depth > MAX_FOLDER_DEPTH) return false
      if (visited.has(cursor)) return false
      visited.add(cursor)
      // See depthOf: the loop-back assignment makes the record type circular.
      const record: { readonly parentFolderId: string | null } | undefined =
        folders[cursor] as { readonly parentFolderId: string | null } | undefined
      if (record === undefined) return false
      cursor = record.parentFolderId ?? undefined
    }
  }
  return true
}

/** Structural JSON shape of a pre-interleave folder record (two accounts). */
interface LegacyFolderRecordJSON {
  folderId: string
  name: string
  parentFolderId: string | null
  workspaceIds: string[]
  folderIds: string[]
  createdAt: string
  updatedAt: string
}

/**
 * Normalize one child account onto the unified {@link FolderRecord} shape:
 * a record already carrying `children` passes through; a legacy record
 * (the `folderIds` + `workspaceIds` pair) becomes `children` with the
 * subfolders first, then the workspaces — exactly the order the old renderer
 * displayed, so upgrading reshuffles nothing.
 * @param record - validated record in either shape.
 * @returns the unified-shape record (legacy keys dropped).
 */
function normalizeFolderRecord(record: FolderRecord | LegacyFolderRecordJSON): FolderRecord {
  if (Array.isArray((record as FolderRecord).children)) return record as FolderRecord
  const legacy = record as LegacyFolderRecordJSON
  return {
    folderId: legacy.folderId as FolderId,
    name: legacy.name,
    parentFolderId: legacy.parentFolderId as FolderId | null,
    createdAt: legacy.createdAt,
    updatedAt: legacy.updatedAt,
    children: [
      ...legacy.folderIds.map(id => folderChild(id as FolderId)),
      ...legacy.workspaceIds.map(id => workspaceChild(id as WorkspaceId)),
    ],
  }
}

/**
 * Normalize a validated envelope's whole tree onto the unified child-account
 * shape ({@link normalizeFolderRecord} per record).
 * @param folders - validated folder tree in either record shape.
 * @returns the unified-shape tree.
 */
function normalizeFolderTree(folders: FolderTree): FolderTree {
  let out: FolderTree = folders
  for (const [folderId, record] of Object.entries(folders)) {
    if (Array.isArray((record as FolderRecord).children)) continue
    if (out === folders) out = { ...folders }
    out[folderId as FolderId] = normalizeFolderRecord(record as unknown as LegacyFolderRecordJSON)
  }
  return out
}

/**
 * Rebuild the viewing state from a persisted envelope and converge it onto
 * the Host baseline: take the stored tree and maps, adopt every live
 * workspace the envelope does not know yet (root-account head, idempotent),
 * then prune every dead workspace id from the workspace-keyed maps exactly
 * like the store's `retainLiveKeys` action does. Expansion keys of folders
 * the stored tree does not hold are dropped as well. Ordering converges
 * once the Host baseline is ready: callers must never pass a loading or
 * stale baseline here, because an empty list authoritatively prunes all ids.
 * Legacy envelopes (the two-account folder record shape) are normalized onto
 * the unified interleavable shape at the boundary — validators accept both,
 * but application state always writes the unified shape back.
 * @param envelope - the persisted envelope (validated by
 *   {@link isPersistedViewState}; anything else throws `TypeError`).
 * @param liveWorkspaceIds - workspaces the Host baseline lists.
 * @param now - ISO-8601 stamp for records the convergence touches.
 * @returns the next viewing state (fresh object graph; the envelope is not mutated).
 */
export function restoredState(
  envelope: unknown,
  liveWorkspaceIds: readonly WorkspaceId[],
  now: string,
): PersistedViewState {
  if (!isPersistedViewState(envelope)) {
    throw new TypeError('dsh-enhanced-workspace: refusing to restore an invalid persisted envelope')
  }
  const live = liveWorkspaceIds.map(id => id as WorkspaceId)
  let folders = normalizeFolderTree(envelope.folders)
  for (const workspaceId of live) {
    folders = adoptWorkspaceIn(folders, workspaceId, now)
  }
  const folderIds = new Set(Object.keys(folders).map(id => id as FolderId))
  const keptExpansion: Record<string, boolean> = {}
  for (const [folderId, expanded] of Object.entries(envelope.folderExpansion)) {
    // Derived work-area folders have no stored record; their expansion keys
    // are still meaningful and must survive restore.
    if (folderIds.has(folderId as FolderId) || isWorkAreaFolderId(folderId)) keptExpansion[folderId] = expanded
  }
  const retained = retainLiveKeys(
    {
      pinnedWorkspaceIds: envelope.pinnedWorkspaceIds ?? [],
      archivedWorkspaceIds: envelope.archivedWorkspaceIds ?? [],
      missingWorkspaceIds: envelope.missingWorkspaceIds ?? [],
      folders,
      folderExpansion: keptExpansion,
      recentTouchById: envelope.recentTouchById,
      groupExpansion: envelope.groupExpansion,
      sessionOrderByAccount: envelope.sessionOrderByAccount,
      sessionUpdatedAtByAccount: envelope.sessionUpdatedAtByAccount,
    },
    live,
  )
  return {
    // Session and workspace baselines differ: never prune session memberships against workspace ids.
    favoriteSessionIds: [...(envelope.favoriteSessionIds ?? [])],
    todoSessionIds: [...(envelope.todoSessionIds ?? [])],
    completionReadAtById: { ...(envelope.completionReadAtById ?? {}) },
    pinnedWorkspaceIds: retained.pinnedWorkspaceIds ?? [],
    archivedWorkspaceIds: retained.archivedWorkspaceIds ?? [],
    folders: retained.folders,
    folderExpansion: retained.folderExpansion,
    recentTouchById: retained.recentTouchById,
    groupBy: envelope.groupBy,
    orderBy: envelope.orderBy,
    archivedFilter: envelope.archivedFilter ?? 'default',
    groupExpansion: retained.groupExpansion,
    sessionOrderByAccount: retained.sessionOrderByAccount,
    sessionUpdatedAtByAccount: retained.sessionUpdatedAtByAccount,
    ...(envelope.workRoot === undefined ? {} : { workRoot: envelope.workRoot }),
  }
}

/**
 * Depth-first workspace order over the folder tree following each folder's
 * unified `children` account: a folder child's whole subtree first, then the
 * child itself contributes its direct workspaces, in the stored (possibly
 * interleaved) order, starting at the root. This is the order the browser
 * renders AND the order the Host's flat registry display is reconciled to
 * (see {@link orderDeltas}).
 * @param folders - current tree.
 * @returns workspace ids in tree order (unreachable folders contribute nothing).
 */
export function treeOrder(folders: FolderTree): WorkspaceId[] {
  const out: WorkspaceId[] = []
  const walk = (folderId: FolderId, visited: Set<FolderId>): void => {
    if (visited.has(folderId)) return
    visited.add(folderId)
    const record = folders[folderId]
    if (record === undefined) return
    for (const child of record.children) {
      if (child.kind === 'folder') walk(child.id, visited)
      else out.push(child.id)
    }
  }
  walk(ROOT_FOLDER_ID, new Set())
  return out
}

/**
 * Minimal `insertBefore` move set transforming the Host's current flat order
 * into the desired order: the longest subsequence of the desired order that
 * already appears in the current order stays put (longest increasing
 * subsequence over current positions), and every other item moves before its
 * next stable item — or to the end when none follows. Moves are emitted so a
 * straight application in order produces exactly the desired order:
 * end-appends first (in desired order), then anchored moves in reverse
 * desired order (repeated inserts before the same anchor keep their order).
 * @param current - the Host's current durable order.
 * @param desired - the tree order to reconcile to.
 * @returns the move instructions in application order.
 */
export function orderDeltas(
  current: readonly WorkspaceId[],
  desired: readonly WorkspaceId[],
): Array<{ workspaceId: WorkspaceId; beforeWorkspaceId?: WorkspaceId }> {
  if (current.length === 0 || desired.length === 0) return []
  const position = new Map(current.map((id, index) => [id, index]))
  const aligned: WorkspaceId[] = []
  for (const id of desired) {
    if (position.has(id)) aligned.push(id)
  }
  if (aligned.length <= 1) return []
  const positions = aligned.map(id => position.get(id) as number)
  // Longest increasing subsequence over positions (O(n²) — registries are small).
  const length = new Array<number>(positions.length).fill(1)
  const prev = new Array<number>(positions.length).fill(-1)
  let bestEnd = 0
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < i; j++) {
      if (positions[j]! < positions[i]! && length[j]! + 1 > length[i]!) {
        length[i] = length[j]! + 1
        prev[i] = j
      }
    }
    if (length[i]! > length[bestEnd]!) bestEnd = i
  }
  const stable = new Set<WorkspaceId>()
  for (let i = bestEnd; i >= 0; i = prev[i]!) {
    stable.add(aligned[i] as WorkspaceId)
    if (prev[i] === -1) break
  }
  const moves: Array<{ workspaceId: WorkspaceId; beforeWorkspaceId?: WorkspaceId }> = []
  const ends: WorkspaceId[] = []
  const anchored: Array<{ workspaceId: WorkspaceId; beforeWorkspaceId: WorkspaceId }> = []
  let nextStable: WorkspaceId | undefined
  for (let i = aligned.length - 1; i >= 0; i--) {
    const id = aligned[i] as WorkspaceId
    if (stable.has(id)) {
      nextStable = id
      continue
    }
    if (nextStable === undefined) ends.push(id)
    else anchored.push({ workspaceId: id, beforeWorkspaceId: nextStable })
  }
  // End-appends run first, in desired order (appending e1 then e2 produces
  // e1 before e2); anchored moves follow in reverse desired order so repeated
  // inserts before the same anchor keep their order.
  for (let i = ends.length - 1; i >= 0; i--) moves.push({ workspaceId: ends[i] as WorkspaceId })
  for (const move of anchored) moves.push(move)
  return moves
}

/**
 * Archived-Session visibility, mirroring the built-in browser's view option:
 * `'default'` hides archived rows, `'show'` keeps them beside the live ones,
 * and `'only'` lists the archived ones alone.
 */
export type ArchivedFilter = 'default' | 'show' | 'only'

/**
 * Whether a session row is visible: not a subagent child, blank only when
 * current, and matching the archived filter (native `ArchivedFilter`).
 * @param session - candidate summary.
 * @param current - the session the main view retains.
 * @param archived - registry-global archive set.
 * @param archivedFilter - archived-row visibility choice (default: hide).
 * @returns whether the row belongs on the visible surfaces.
 */
export function sessionVisible(
  session: SessionSummary,
  current: SessionId | undefined,
  archived: ReadonlySet<SessionId>,
  archivedFilter: ArchivedFilter = 'default',
): boolean {
  if (session.origin === 'subagent') return false
  if (session.blank && session.id !== current) return false
  switch (archivedFilter) {
    case 'default': return !archived.has(session.id)
    case 'show': return true
    case 'only': return archived.has(session.id)
  }
}

/** A blank session's canonical title never enters search or labels; the renderer localizes it. */
function sessionTitle(session: SessionSummary): string {
  return session.blank ? 'New Session' : session.displayTitle
}

/** Descendant counts projected for one possible parent session (runtime subagent-lineage contract). */
export interface SubagentDescendantSummary {
  /** All descendants connected through uninterrupted subagent-origin lineage. */
  count: number
  /** Descendants whose exact session summary is currently running. */
  runningCount: number
}

/**
 * Local twin of the runtime's `indexSubagentDescendants`. The published
 * `@deepseek-ai/dsh-client-runtime` client bundle is the DSH `__ModuleLoader__`
 * wire layer — no importable node/browser-neutral entry exists — so the pure
 * semantics below mirror the published implementation 1:1 (subagent-origin
 * chain walk, ordinary forks terminate propagation, cycles fail soft, orphan
 * owners stay harmless map keys). The browser's own row badges are the only
 * consumer; type-level sharing keeps the runtime import out of this module's
 * runtime graph.
 * @param summaries - retained session summaries keyed by id.
 * @returns descendant totals and running totals keyed by possible parent id.
 */
function indexSubagentDescendants(
  summaries: Readonly<Record<SessionId, SessionSummary>>,
): ReadonlyMap<SessionId, SubagentDescendantSummary> {
  const indexed = new Map<SessionId, SubagentDescendantSummary>()
  for (const descendant of Object.values(summaries)) {
    if (descendant.origin !== 'subagent') continue
    const seen = new Set<SessionId>()
    let current: SessionSummary | undefined = descendant
    while (current?.origin === 'subagent' && current.parentId !== undefined && !seen.has(current.id)) {
      seen.add(current.id)
      const aggregate = indexed.get(current.parentId)
      if (aggregate === undefined) {
        indexed.set(current.parentId, { count: 1, runningCount: descendant.running ? 1 : 0 })
      } else {
        aggregate.count += 1
        if (descendant.running) aggregate.runningCount += 1
      }
      current = summaries[current.parentId]
    }
  }
  return indexed
}

/** Recency comparator: newest first, id as the deterministic tiebreak. */
function byRecency(a: SessionSummary, b: SessionSummary): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  return a.id < b.id ? -1 : 1
}

/** Session-row status dot (built-in parity): pending interaction outranks
 *  live activity, which outranks the completion reminder. */
export type SessionStatusDot = 'done' | 'ongoing' | 'warning' | 'error'

/**
 * The session row's status dot, mirroring the built-in presentation: a
 * pending user interaction renders amber ('warning'), own or subagent
 * activity renders the blue pixel-chase loading dot ('ongoing'), a finished
 * but unviewed session renders red ('error') on failure or green ('done') otherwise, and idle sessions — like the
 * blank New Session placeholder — show no dot at all.
 * @param node - the derived session row.
 * @returns the dot state, or undefined for no dot.
 */
export function sessionStatusDot(
  node: {
    pendingInteraction: PendingInteractionStatus | undefined
    running: boolean
    runningSubagentCount: number
    completed: boolean
    failed?: boolean
    blank: boolean
  },
): SessionStatusDot | undefined {
  if (node.blank) return undefined
  if (node.pendingInteraction !== undefined) return 'warning'
  if (node.running || node.runningSubagentCount > 0) return 'ongoing'
  if (node.completed) return node.failed ? 'error' : 'done'
  return undefined
}

/**
 * The directory row's activity sync: a workspace or folder row holding the
 * current session lights its folder glyph in the business color — whether
 * the group is expanded or not. When the session's own rows are collapsed
 * away, every ancestor dir on the path still carries the mark, so the open
 * session's trail reads down the tree from any collapsed level.
 * @param containsCurrent - whether the group holds the selected session.
 */
export function dirActive(containsCurrent: boolean): boolean {
  return containsCurrent
}

/** One top-level session row in a group or the flat list. */
export interface SessionNode {
  id: SessionId
  /** Whether this row is the session currently open in the viewer (the row
   *  that is "on display right now" — drives the current-session wash). */
  current: boolean
  title: string
  blank: boolean
  /** Archived membership: the row renders muted and is not openable (native parity). */
  archived: boolean
  /** Registry-global pin membership: pinned rows lead their group and render
   *  the neutral pin marker. Blank/archived rows never carry a pin. */
  pinned: boolean
  pendingInteraction?: PendingInteractionStatus
  running: boolean
  runningSubagentCount: number
  completed: boolean
  failed?: boolean
  updatedAt: number
  cwd?: string
  recentInputs: readonly string[]
  recentOutputs: readonly string[]
}

/** Group key for sessions outside every workspace. */
export const UNGROUPED_KEY = ''

/**
 * Recency-row expansion keyspace: `recent:<workspaceId>`. The recency module
 * renders the same workspaces as the tree below it, but its expand/collapse
 * state must NOT travel to the tree rows (no open/close linkage) — the
 * prefixed group key gives the section its own expansion memory.
 */
export const RECENT_GROUP_KEY_PREFIX = 'recent:'

/** Independent expansion memory for pinned workspace shortcuts. */
export const PINNED_GROUP_KEY_PREFIX = 'pinned:'

/** Expansion key prefix for a git-repo group row (repo grouping view). */
export const REPO_GROUP_KEY_PREFIX = 'repo:'

/**
 * Virtual folder-id prefix of the derived default-work area: the top
 * `workarea:default` folder and its `workarea:date:<YYYY-MM-DD>` children.
 * These ids never enter the persisted folder tree; only their expansion
 * keys may appear in `folderExpansion`.
 */
export const WORK_AREA_FOLDER_PREFIX = 'workarea:'

/** Folder id of the derived default-work area. */
export function workAreaFolderId(): FolderId {
  return `${WORK_AREA_FOLDER_PREFIX}default` as FolderId
}

/** Folder id of one derived date group inside the default-work area. */
export function workAreaDateFolderId(date: string): FolderId {
  return `${WORK_AREA_FOLDER_PREFIX}date:${date}` as FolderId
}

/** Whether a folder id names a derived default-work folder (not a stored record). */
export function isWorkAreaFolderId(folderId: string): boolean {
  return folderId.startsWith(WORK_AREA_FOLDER_PREFIX)
}

/** One work session's directory coordinates under the default work root. */
export interface WorkSessionLocation {
  /** Host-local creation date (`YYYY-MM-DD`). */
  readonly date: string
  /** Session id used as the directory leaf. */
  readonly sessionId: string
}

const WORK_SESSION_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const WORK_SESSION_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/

/** Keep storage membership intact; only split navigation surfaces. A date
 * directory alone is not proof that an ordinary project is a work session. */
export function deriveChatScope(items: readonly WorkspaceView[], root: string | undefined) {
  const automatic = items.find(item => item.title === 'default-workspace')
  const shared = items.find(item => isDefaultWorkRootPath(item.path, root)) ?? automatic
  const workspaceIds = new Set<string>()
  const sessionIds = new Set<string>()
  const workIds = new Set<string>()
  for (const item of items) {
    const location = workSessionLocationOf(item.path, root ?? automatic?.path)
    const work = location !== undefined && (location.sessionId.startsWith('session-')
      || item.sessionIds.some(id => id === location.sessionId))
    if (!work && item !== shared && item !== automatic) continue
    workspaceIds.add(item.workspaceId)
    for (const id of item.sessionIds) {
      sessionIds.add(id)
      if (work) workIds.add(id)
    }
  }
  return { workspaceIds, sessionIds, workIds, shared }
}

/**
 * Parse a Workspace path as `<root>/<YYYY-MM-DD>/<sessionId>/`.
 * @param path - canonical Workspace path.
 * @param root - canonical default work root.
 * @returns the date/session coordinates, or undefined for the root itself or any other path.
 */
export function workSessionLocationOf(path: string, root: string | undefined): WorkSessionLocation | undefined {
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

/**
 * Whether a Workspace path is exactly the default work root (the shared chat
 * area) rather than one of its work-session subdirectories.
 * @param path - canonical Workspace path.
 * @param root - canonical default work root.
 * @returns whether the paths name the same directory.
 */
export function isDefaultWorkRootPath(path: string, root: string | undefined): boolean {
  if (root === undefined || root === '') return false
  return path.replace(/[\\/]+$/, '') === root.replace(/[\\/]+$/, '')
}

export function pinnedGroupKey(workspaceId: WorkspaceId): string {
  return `${PINNED_GROUP_KEY_PREFIX}${workspaceId}`
}

/** The recency module's standalone group key for one workspace. */
export function recentGroupKey(workspaceId: WorkspaceId): string {
  return `${RECENT_GROUP_KEY_PREFIX}${workspaceId}`
}

/** Display label for the ungrouped bucket row. */
export const UNGROUPED_LABEL = 'Ungrouped'

/** One workspace leaf row: a workspace's group inside a folder (or the ungrouped bucket). */
export interface WorkspaceLeaf {
  /** Group key: the workspace id or {@link UNGROUPED_KEY}. */
  key: string
  workspaceId: WorkspaceId | undefined
  cwd: string | undefined
  createdAt: number | undefined
  label: string
  sessionCount: number
  /** Visible pinned sessions in this group; computed from members so a
   *  collapsed leaf still shows the workspace-row pin count. */
  pinnedCount: number
  expanded: boolean
  containsCurrent: boolean
  /** Aggregated session-status counts of the group's visible sessions (the
   *  collapsed-dir marker's data). Computed from the member summaries, so a
   *  COLLAPSED leaf still carries it (its `sessions` list is empty while
   *  folded): the row renders the top-priority dot in the actions slot and
   *  the hover card lists every nonzero count. */
  status: WorkspaceSessionStatus
  sessions: readonly SessionNode[]
  /** The Workspace still carries DSH's automatic default title. */
  defaultWorkspace?: true
  /** The leaf lives inside the derived default-work area (drag/move disabled). */
  locked?: true
  /** Work-session coordinates when the leaf is a `<root>/<date>/<sessionId>` Workspace. */
  workSession?: WorkSessionLocation
}

/** One derived row of a folder level: a subfolder node or a workspace leaf,
 *  in the record's unified child order (levels may interleave freely). */
export type FolderRowNode =
  | { readonly kind: 'folder'; readonly node: FolderNode }
  | { readonly kind: 'workspace'; readonly leaf: WorkspaceLeaf }

/** One folder node of the derived forest. */
export interface FolderNode {
  folderId: FolderId
  name: string
  /** Tree depth, root = 0 (top-level folders render at depth 1, indent depth - 1). */
  depth: number
  expanded: boolean
  /** Child rows in display order: subfolders and workspaces interleaved. */
  rows: readonly FolderRowNode[]
  /** Visible top-level sessions directly in this folder's workspaces. */
  sessionCount: number
  /** The subtree contains the selected session. */
  containsCurrent: boolean
  /** Aggregated session-status counts of the WHOLE subtree — every descendant
   *  workspace leaf's visible sessions — the folder row's collapsed-dir
   *  marker data ({@link mergeWorkspaceStatus}). Computed from the leaves, so
   *  a COLLAPSED folder (whose rows list is still populated but hidden)
   *  carries the marker at every level of the father-dir chain, exactly like
   *  the workspace rows do for their hidden sessions. */
  status: WorkspaceSessionStatus
  /** Derived default-work folder: no stored record, actions and drag are disabled. */
  virtual?: true
}

/** The derived forest: the root's interleaved child rows plus the trailing ungrouped bucket. */
export interface ForestResult {
  /** Top-level rows (the root record's unified children) in display order —
   *  subfolders and workspaces may interleave. */
  topRows: readonly FolderRowNode[]
  ungrouped: WorkspaceLeaf | undefined
}

/** Session-order strategy within a workspace group (and the recency rows' lists). */
export type SessionOrderBy = 'manual' | 'updated'

/** Viewing state consumed by the forest derivation. */
export interface ForestView {
  folderExpansion: Readonly<Record<string, boolean>>
  groupExpansion: Readonly<Record<string, boolean>>
  /** Archived-Session visibility (native view-state parity); omitted reads as `'default'`. */
  archivedFilter?: ArchivedFilter
  /**
   * Session-order strategy: `'updated'` (default) sorts a group's sessions by
   * newest activity; `'manual'` prefers the stored per-account order with
   * unknown/new sessions trailing in account order.
   */
  orderBy?: SessionOrderBy
  /** Stored per-account session order (workspace id → order); missing accounts keep account order. */
  sessionOrderBy?: Readonly<Record<string, readonly string[]>>
  ungroupedOrder?: readonly string[]
  /**
   * Canonical root of the derived default-work area. When set, the forest
   * derives a virtual "默认工作区" folder holding the root Workspace (shared
   * chat) and date groups of `<root>/<YYYY-MM-DD>/<sessionId>` Workspaces.
   */
  workRoot?: string
  /**
   * Localized label of the trailing ungrouped-session bucket. Absent keeps
   * the historical `Ungrouped` fallback (pure-function callers/tests).
   */
  ungroupedLabel?: string
  /**
   * Localized name of the first-use default Workspace. A Workspace still
   * carrying the language-neutral automatic title (`default-workspace`) is
   * labeled with this; every other stored title reads verbatim. Absent keeps
   * the stored title, matching DSH's `workspaceDisplayTitle` semantics.
   */
  defaultWorkspaceLabel?: string
}

/**
 * Reorder visible members per the order strategy: `'updated'` sorts by
 * newest activity (id as the deterministic tiebreak); `'manual'` applies the
 * stored account order with unknown/new ids trailing in account order.
 */
function orderedMembers(
  members: readonly SessionSummary[],
  stored: readonly string[] | undefined,
  orderBy: SessionOrderBy,
): SessionSummary[] {
  if (orderBy !== 'manual') return [...members].sort(byRecency)
  if (stored === undefined || stored.length === 0) return [...members]
  const byId = new Map(members.map(session => [session.id as string, session]))
  const included = new Set<string>()
  const ordered: SessionSummary[] = []
  for (const key of stored) {
    const session = byId.get(key)
    if (session === undefined || included.has(key)) continue
    ordered.push(session)
    included.add(key)
  }
  for (const session of members) {
    if (included.has(session.id)) continue
    ordered.push(session)
  }
  return ordered
}

/**
 * Promote pinned rows ahead of the rest in registry pin order (most recently
 * pinned first), preserving caller order within both partitions. Blank and
 * excluded (archived) rows never lead; callers pass the archive set so a stale
 * pin on an archived row cannot outrank live rows.
 */
export function orderPinnedFirst<T extends { id: SessionId; blank?: boolean }>(
  rows: readonly T[],
  pinnedSessionIds: readonly SessionId[],
  excluded: ReadonlySet<SessionId> = new Set(),
): T[] {
  if (pinnedSessionIds.length === 0) return [...rows]
  const byId = new Map(rows.map(row => [row.id, row]))
  const seen = new Set<SessionId>()
  const leading: T[] = []
  for (const id of pinnedSessionIds) {
    if (seen.has(id)) continue
    const row = byId.get(id)
    if (row === undefined || row.blank === true || excluded.has(id)) continue
    leading.push(row)
    seen.add(id)
  }
  if (leading.length === 0) return [...rows]
  return [...leading, ...rows.filter(row => !seen.has(row.id))]
}

/**
 * Projection-table local contract of the session-stats domain package (a
 * plugin-side peer, not a peer dependency here): its key merges into
 * {@link SessionProjectionMap} at the host deployment, so consumers read the
 * slice through this local spelling instead of a value import that would
 * break the purity gate (the read is a plain property access either way).
 */
interface SessionStatsProjection {
  recentInputs?: readonly string[]
  recentOutputs?: readonly string[]
}

/** Read the session-stats slice off a projection-value table, when present. */
function projectionSessionStats(
  values: Readonly<Partial<SessionProjectionMap>> | undefined,
): SessionStatsProjection | undefined {
  if (values === undefined) return undefined
  return (values as unknown as { sessionStats?: SessionStatsProjection }).sessionStats
}

/**
 * Effective local working directory of a session summary: the
 * `workingDirectory` projection value (updated by `workspace-root/change`
 * when a live session is moved) wins over the immutable original `cwd`
 * recorded in the session header.
 * @param session - session summary (or any object carrying its cwd fields).
 * @returns the projected working directory, else the header cwd.
 */
export function sessionWorkingDirectory(
  session: { readonly cwd?: string; readonly projectionValues?: unknown },
): string | undefined {
  const projected = (session.projectionValues as { workingDirectory?: unknown } | undefined)?.workingDirectory
  if (typeof projected === 'string' && projected !== '') return projected
  return session.cwd
}

function sessionNode(
  session: SessionSummary,
  descendants: ReadonlyMap<SessionId, { runningCount: number }>,
  current: SessionId | undefined,
  statuses: SessionStatusTable = EMPTY_STATUS_TABLE,
  archived = false,
  pinned = false,
): SessionNode {
  const stats = projectionSessionStats(session.projectionValues)
  const cwd = sessionWorkingDirectory(session)
  const status = statuses.get(session.id)
  const pendingInteraction = pendingInteractionOf(status?.pendingInteraction)
  return {
    id: session.id,
    current: session.id === current,
    title: sessionTitle(session),
    blank: session.blank,
    archived,
    pinned: pinned && !archived && !session.blank,
    running: session.running,
    runningSubagentCount: descendants.get(session.id)?.runningCount ?? 0,
    // Built-in parity: ONLY the completion reminder (an observed stop outside
    // the main view that still needs acknowledgement) renders green — never
    // every non-running session, which would mark idle rows as done. Archived
    // rows never carry the reminder: the built-in browser reads them as read.
    completed: !archived && status?.completionUnread === true,
    failed: status?.completionFailed === true,
    updatedAt: session.updatedAt,
    recentInputs: stats?.recentInputs ?? [],
    recentOutputs: stats?.recentOutputs ?? [],
    ...(cwd === undefined ? {} : { cwd }),
    ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
  }
}

/**
 * Aggregated session-status counts of a workspace group (the collapsed-dir
 * status marker's data): how many of the group's visible sessions sit in
 * each row-dot state. Absent keys read 0.
 */
export type WorkspaceSessionStatus = Partial<Record<SessionStatusDot, number>>

/** Sum two status-count maps key-wise (absent keys read 0) — the folder-level
 *  aggregation: a folder's collapsed-dir marker adds up every descendant
 *  workspace leaf's counts, so each ancestor level of the father-dir chain
 *  carries the work below it. */
export function mergeWorkspaceStatus(
  base: WorkspaceSessionStatus,
  add: WorkspaceSessionStatus,
): WorkspaceSessionStatus {
  const merged: WorkspaceSessionStatus = { ...base }
  for (const entry of Object.entries(add) as Array<[SessionStatusDot, number]>) {
    const [state, count] = entry
    merged[state] = (merged[state] ?? 0) + count
  }
  return merged
}

/**
 * Aggregate a workspace group's visible sessions into the collapsed-dir
 * status marker's counts. Each session lands in exactly one state, following
 * `sessionStatusDot`'s per-session outranking — pending interaction
 * ('warning') > own/subagent activity ('ongoing') > completion ('done');
 * idle sessions and blank placeholders never count. Computed from the member
 * summaries so a COLLAPSED leaf whose `sessions` list is empty still carries
 * the marker: the row renders the top-priority dot in the actions slot, its
 * hover card lists every nonzero count.
 * @param members - the workspace's visible session summaries.
 * @param descendants - subagent descendant index
 *   ({@link indexSubagentDescendants}); absent keeps own activity only.
 * @param statuses - per-session UI-status facts (pending interaction +
 *   completion reminder; defaults to none — every row idle).
 * @param archived - registry-global archive set: archived members never
 *   contribute the completion reminder (the built-in browser reads them as read).
 */
export function workspaceSessionStatus(
  members: readonly SessionSummary[],
  descendants: ReadonlyMap<SessionId, SubagentDescendantSummary> = new Map(),
  statuses: SessionStatusTable = EMPTY_STATUS_TABLE,
  archived: ReadonlySet<SessionId> = new Set(),
): WorkspaceSessionStatus {
  const counts: WorkspaceSessionStatus = {}
  for (const member of members) {
    const status = statuses.get(member.id)
    const dot = sessionStatusDot({
      pendingInteraction: pendingInteractionOf(status?.pendingInteraction),
      running: member.running,
      runningSubagentCount: descendants.get(member.id)?.runningCount ?? 0,
      // Built-in parity: only the completion reminder counts as done, and
      // archived rows never carry it.
      completed: !archived.has(member.id) && status?.completionUnread === true,
      failed: status?.completionFailed === true,
      blank: member.blank,
    })
    if (dot === undefined) continue
    counts[dot] = (counts[dot] ?? 0) + 1
  }
  return counts
}

/** Per-tab row-dot counts for the two sidebar scopes. */
export interface TabSessionStatus {
  readonly workspace: WorkspaceSessionStatus
  readonly chat: WorkspaceSessionStatus
}

/**
 * Bucket every live top-level session into its sidebar tab and row-dot state.
 *
 * The two scopes are mutually exclusive: sessions belonging to a chat
 * Workspace (shared default area, work sessions, automatic default Workspace)
 * land in `chat`; every other top-level session — including sessions outside
 * every Workspace — lands in `workspace`. Archived Sessions, archived
 * Workspaces (user or directory-missing), blank placeholders and
 * subagent-origin rows never contribute; running descendants still promote
 * their parent row through the same subagent index the row dots use.
 *
 * Counts deliberately ignore the active tab, search query, mark filter and
 * archived-session visibility choice: they describe the tasks each tab owns,
 * not the rows a transient filter happens to show. The same row-dot
 * outranking applies (pending interaction > activity > completion reminder),
 * and only unread completion reminders count as done / error.
 * @param items - Workspace baseline (membership and archive facts).
 * @param list - sessions list snapshot.
 * @param statuses - per-session UI-status facts (pending + completion reminder).
 * @param chatSessionIds - session ids owned by the chat tab.
 * @param archivedWorkspaceIds - effective archived Workspace ids.
 * @param archivedSessionIds - registry-global archived session ids.
 * @returns per-tab counts, absent keys read 0.
 */
export function deriveTabSessionStatus(
  items: readonly WorkspaceView[],
  list: SessionListState,
  statuses: SessionStatusTable,
  chatSessionIds: ReadonlySet<string>,
  archivedWorkspaceIds: ReadonlySet<string>,
  archivedSessionIds: readonly string[],
): TabSessionStatus {
  const archivedSessions = new Set(archivedSessionIds)
  const archivedWorkspaceSessions = new Set<SessionId>()
  for (const item of items) {
    if (!archivedWorkspaceIds.has(item.workspaceId)) continue
    for (const id of item.sessionIds) archivedWorkspaceSessions.add(id)
  }
  const descendants = indexSubagentDescendants(list.byId)
  const workspace: WorkspaceSessionStatus = {}
  const chat: WorkspaceSessionStatus = {}
  for (const id of list.ids) {
    const session = list.byId[id]
    if (session === undefined) continue
    if (session.origin === 'subagent' || session.blank) continue
    if (archivedSessions.has(id) || archivedWorkspaceSessions.has(id)) continue
    const status = statuses.get(id)
    const dot = sessionStatusDot({
      pendingInteraction: pendingInteractionOf(status?.pendingInteraction),
      running: session.running,
      runningSubagentCount: descendants.get(id)?.runningCount ?? 0,
      completed: status?.completionUnread === true,
      failed: status?.completionFailed === true,
      blank: session.blank,
    })
    if (dot === undefined) continue
    const bucket = chatSessionIds.has(id) ? chat : workspace
    bucket[dot] = (bucket[dot] ?? 0) + 1
  }
  return { workspace, chat }
}

/** One nonzero status bucket of the complete recents panel's workspace chips. */
export interface WorkspaceStatusChip {
  kind: WorkspaceStatusChipKind
  count: number
}

/**
 * Chip buckets shown on a complete-recents workspace row: pending
 * interactions split into approvals/escalations and plan reviews/questions,
 * then live activity, failed completion reminders, and unread completion
 * reminders.
 */
export type WorkspaceStatusChipKind = 'approval' | 'pending' | 'running' | 'error' | 'done'

/** Fixed display order of the recents panel's status chips: attention first. */
export const WORKSPACE_STATUS_CHIP_ORDER: readonly WorkspaceStatusChipKind[] = [
  'approval', 'pending', 'running', 'error', 'done',
]

/**
 * Bucket a workspace's visible sessions into the complete recents panel's
 * status chips. Each session lands in exactly one bucket following
 * `sessionStatusDot`'s outranking — pending interaction (approvals/escalations
 * as `approval`, plan reviews/questions as `pending`) > own/subagent activity
 * (`running`) > completion reminder (`error` when failed, else `done`); idle
 * and blank sessions count nowhere, and zero-count buckets are omitted.
 * @param sessions - the workspace's visible session rows (the panel pre-fills
 *   them for every active workspace even while the group renders collapsed).
 * @returns nonzero chips in display order.
 */
export function workspaceStatusChips(sessions: readonly SessionNode[]): WorkspaceStatusChip[] {
  const counts: Record<WorkspaceStatusChipKind, number> = {
    approval: 0,
    pending: 0,
    running: 0,
    error: 0,
    done: 0,
  }
  for (const session of sessions) {
    if (session.blank) continue
    if (session.pendingInteraction !== undefined) {
      if (session.pendingInteraction === 'approval' || session.pendingInteraction === 'escalation') {
        counts.approval += 1
      } else {
        counts.pending += 1
      }
      continue
    }
    if (session.running || session.runningSubagentCount > 0) {
      counts.running += 1
      continue
    }
    if (session.completed) {
      if (session.failed === true) counts.error += 1
      else counts.done += 1
    }
  }
  return WORKSPACE_STATUS_CHIP_ORDER
    .filter(kind => counts[kind] > 0)
    .map(kind => ({ kind, count: counts[kind] }))
}

/**
 * Build one workspace leaf row: its visible members (archived / blank /
 * subagent rows filtered), the group expansion from the view, the stored
 * per-account session order, and the session rows when expanded. Shared by
 * the folder forest and the recency module so both render the same row.
 * @param workspace - the real workspace view.
 * @param list - sessions list snapshot.
 * @param current - selected session resolved once for the containing derivation.
 * @param archived - registry-global archive set.
 * @param expandedGroups - group keys the user expanded.
 * @param view - expansion state and per-account session orders.
 * @param descendants - subagent descendant index ({@link indexSubagentDescendants}).
 * @param statuses - per-session UI-status facts (pending interaction +
 *   completion reminder; defaults to none).
 * @param pinnedSessionIds - registry-global pin set, most recently pinned
 *   first; pinned members lead the session rows and feed the leaf count.
 * @param rowKey - the group key this row's expansion reads/writes; defaults to
 *   the workspace id (the tree rows), the recency module passes its prefixed
 *   key ({@link recentGroupKey}) so its rows expand independently.
 */
function buildLeaf(
  workspace: WorkspaceView,
  list: SessionListState,
  current: SessionId | undefined,
  archived: ReadonlySet<SessionId>,
  expandedGroups: ReadonlySet<string>,
  view: ForestView,
  descendants: ReadonlyMap<SessionId, SubagentDescendantSummary>,
  statuses: SessionStatusTable = EMPTY_STATUS_TABLE,
  pinnedSessionIds: readonly SessionId[] = [],
  rowKey: string = workspace.workspaceId,
): WorkspaceLeaf {
  const archivedFilter = view.archivedFilter ?? 'default'
  const members: SessionSummary[] = []
  for (const id of workspace.sessionIds) {
    const summary = list.byId[id]
    if (summary === undefined) continue // account may lead the list pull; the row appears when the summary lands
    if (!sessionVisible(summary, current, archived, archivedFilter)) continue
    members.push(summary)
  }
  const key = rowKey
  const expanded = expandedGroups.has(key)
  // The stored session order belongs to the workspace, not to the row's
  // expansion key: tree rows and recency rows share one account order.
  const ordered = orderPinnedFirst(
    orderedMembers(members, view.sessionOrderBy?.[workspace.workspaceId], view.orderBy ?? 'updated'),
    pinnedSessionIds,
    archived,
  )
  const pinnedSet = new Set(pinnedSessionIds)
  const pinnedCount = ordered.filter(member => pinnedSet.has(member.id) && !archived.has(member.id) && !member.blank).length
  const workSession = view.workRoot === undefined
    ? undefined
    : workSessionLocationOf(workspace.path, view.workRoot)
  const defaultWorkspace = workspace.title === 'default-workspace'
    || (view.workRoot !== undefined && isDefaultWorkRootPath(workspace.path, view.workRoot))
  return {
    key,
    workspaceId: workspace.workspaceId,
    cwd: workspace.path,
    createdAt: Date.parse(workspace.createdAt),
    label: view.defaultWorkspaceLabel === undefined
      ? workspace.title
      : workspaceDisplayTitle(workspace.title, view.defaultWorkspaceLabel),
    ...(defaultWorkspace ? { defaultWorkspace: true as const } : {}),
    ...(workSession === undefined ? {} : { workSession }),
    sessionCount: members.length,
    pinnedCount,
    expanded,
    containsCurrent: current !== undefined && workspace.sessionIds.includes(current),
    status: workspaceSessionStatus(members, descendants, statuses, archived),
    sessions: expanded
      ? ordered.map(member => sessionNode(
        member,
        descendants,
        current,
        statuses,
        archived.has(member.id),
        pinnedSet.has(member.id),
      ))
      : [],
  }
}

/** Expanded group keys from the view (shared by the forest and the recency module). */
function expandedGroupKeys(view: ForestView): ReadonlySet<string> {
  return new Set(Object.entries(view.groupExpansion)
    .filter(([, expanded]) => expanded)
    .map(([key]) => key))
}

/**
 * Standalone workspace leaf (the recency module's building block): same row
 * as the forest renders for that workspace — expansion, session rows, order,
 * `containsCurrent` — for callers that hold the workspace directly instead
 * of a folder account.
 * @param list - sessions list snapshot.
 * @param workspace - the real workspace view.
 * @param archivedSessionIds - registry-global archive set.
 * @param view - expansion state and per-account session orders.
 * @param statuses - per-session UI-status facts (defaults to none).
 * @param pinnedSessionIds - registry-global pin set, most recently pinned first.
 */
export function deriveWorkspaceLeaf(
  list: SessionListState,
  workspace: WorkspaceView,
  archivedSessionIds: readonly SessionId[],
  view: ForestView,
  statuses: SessionStatusTable = EMPTY_STATUS_TABLE,
  pinnedSessionIds: readonly SessionId[] = [],
): WorkspaceLeaf {
  return buildLeaf(
    workspace,
    list,
    currentSessionIdOf(list),
    new Set(archivedSessionIds),
    expandedGroupKeys(view),
    view,
    indexSubagentDescendants(list.byId),
    statuses,
    pinnedSessionIds,
  )
}

/**
 * Derive the browser forest: the folder tree (top level = the root record's
 * children) with every folder's rows — subfolders and workspaces interleaved
 * in the stored child order — sessions populated under expanded groups, plus
 * the trailing ungrouped bucket for sessions outside every workspace.
 * Unreachable folders (not reachable from the root) are never rendered.
 * @param list - sessions list snapshot (`current` feeds containsCurrent).
 * @param workspaces - real workspaces in stable Host order (leaves resolve by id).
 * @param folders - the plugin's folder tree.
 * @param archivedSessionIds - registry-global archive set.
 * @param view - expansion state and the browser-local ungrouped order.
 * @param statuses - per-session UI-status facts (defaults to none).
 * @param pinnedSessionIds - registry-global pin set, most recently pinned first.
 * @returns top-level rows in render order plus the ungrouped bucket.
 */
export function deriveFolderForest(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  folders: FolderTree,
  archivedSessionIds: readonly SessionId[],
  view: ForestView,
  statuses: SessionStatusTable = EMPTY_STATUS_TABLE,
  pinnedSessionIds: readonly SessionId[] = [],
): ForestResult {
  const archived = new Set(archivedSessionIds)
  const archivedFilter = view.archivedFilter ?? 'default'
  const expandedGroups = expandedGroupKeys(view)
  const ungroupedOrder = view.ungroupedOrder
  const descendants = indexSubagentDescendants(list.byId)
  const workspaceById = new Map(workspaces.map(workspace => [workspace.workspaceId, workspace]))
  const current = currentSessionIdOf(list)
  const currentGroup: string | undefined = current === undefined
    ? undefined
    : (workspaces.find(workspace => workspace.sessionIds.includes(current))?.workspaceId as string | undefined)
      ?? UNGROUPED_KEY
  // Derived default-work area: the root Workspace is the shared chat area,
  // and `<root>/<YYYY-MM-DD>/<sessionId>` Workspaces are grouped by date.
  // Both are hidden from the stored folder rows so they appear once, inside
  // the virtual "默认工作区" folder.
  const workRoot = view.workRoot
  const workAreaWorkspaceIds = new Set<WorkspaceId>()
  let workAreaChat: WorkspaceView | undefined
  const workSessionsByDate = new Map<string, WorkspaceView[]>()
  if (workRoot !== undefined) {
    for (const workspace of workspaces) {
      if (isDefaultWorkRootPath(workspace.path, workRoot)) {
        workAreaChat = workspace
        workAreaWorkspaceIds.add(workspace.workspaceId)
        continue
      }
      const location = workSessionLocationOf(workspace.path, workRoot)
      if (location === undefined) continue
      workAreaWorkspaceIds.add(workspace.workspaceId)
      const group = workSessionsByDate.get(location.date)
      if (group === undefined) workSessionsByDate.set(location.date, [workspace])
      else group.push(workspace)
    }
  }

  const buildFolder = (record: FolderRecord, depth: number, visited: Set<FolderId>): FolderNode => {
    const rows: FolderRowNode[] = []
    let sessionCount = 0
    let containsCurrent = false
    let status: WorkspaceSessionStatus = {}
    if (!visited.has(record.folderId)) {
      const nextVisited = new Set(visited)
      nextVisited.add(record.folderId)
      for (const child of record.children) {
        if (child.kind === 'folder') {
          const childRecord = folders[child.id]
          if (childRecord === undefined) continue
          const node = buildFolder(childRecord, depth + 1, nextVisited)
          // The archived-only view lists archives, not the Workspace
          // inventory: a folder holding no archived session contributes no row.
          if (archivedFilter === 'only' && node.rows.length === 0) continue
          rows.push({ kind: 'folder', node })
          sessionCount += node.sessionCount
          containsCurrent ||= node.containsCurrent
          status = mergeWorkspaceStatus(status, node.status)
        } else {
          const workspace = workspaceById.get(child.id)
          if (workspace === undefined || workAreaWorkspaceIds.has(workspace.workspaceId)) continue
          const leaf = buildLeaf(workspace, list, current, archived, expandedGroups, view, descendants, statuses, pinnedSessionIds)
          if (archivedFilter === 'only' && leaf.sessionCount === 0) continue
          rows.push({ kind: 'workspace', leaf })
          sessionCount += leaf.sessionCount
          containsCurrent ||= leaf.containsCurrent
          status = mergeWorkspaceStatus(status, leaf.status)
        }
      }
    }
    return {
      folderId: record.folderId,
      name: record.name,
      depth,
      expanded: view.folderExpansion[record.folderId] === true,
      rows,
      sessionCount,
      containsCurrent,
      status,
    }
  }

  const root = folders[ROOT_FOLDER_ID]
  let topRows: readonly FolderRowNode[] = []
  if (root !== undefined) {
    topRows = buildFolder(root, 0, new Set()).rows
  }

  if (workRoot !== undefined) {
    const workAreaRows: FolderRowNode[] = []
    if (workAreaChat !== undefined) {
      const leaf = buildLeaf(workAreaChat, list, current, archived, expandedGroups, view, descendants, statuses, pinnedSessionIds)
      if (!(archivedFilter === 'only' && leaf.sessionCount === 0)) {
        workAreaRows.push({
          kind: 'workspace',
          leaf: { ...leaf, defaultWorkspace: true as const, locked: true as const },
        })
      }
    }
    const dates = [...workSessionsByDate.keys()].sort((left, right) => right.localeCompare(left))
    for (const date of dates) {
      const rows: FolderRowNode[] = []
      let sessionCount = 0
      let containsCurrent = false
      let status: WorkspaceSessionStatus = {}
      const group = [...workSessionsByDate.get(date)!].sort((left, right) =>
        Date.parse(right.createdAt) - Date.parse(left.createdAt)
        || String(left.workspaceId).localeCompare(String(right.workspaceId)))
      for (const workspace of group) {
        const leaf = buildLeaf(workspace, list, current, archived, expandedGroups, view, descendants, statuses, pinnedSessionIds)
        if (archivedFilter === 'only' && leaf.sessionCount === 0) continue
        const location = workSessionLocationOf(workspace.path, workRoot)
        if (location === undefined) continue
        rows.push({ kind: 'workspace', leaf: { ...leaf, locked: true as const, workSession: location } })
        sessionCount += leaf.sessionCount
        containsCurrent ||= leaf.containsCurrent
        status = mergeWorkspaceStatus(status, leaf.status)
      }
      if (rows.length === 0) continue
      const folderId = workAreaDateFolderId(date)
      workAreaRows.push({
        kind: 'folder',
        node: {
          folderId,
          name: date,
          depth: 2,
          expanded: view.folderExpansion[folderId] === true,
          rows,
          sessionCount,
          containsCurrent,
          status,
          virtual: true,
        },
      })
    }
    if (workAreaRows.length > 0) {
      let sessionCount = 0
      let containsCurrent = false
      let status: WorkspaceSessionStatus = {}
      for (const row of workAreaRows) {
        if (row.kind === 'folder') {
          sessionCount += row.node.sessionCount
          containsCurrent ||= row.node.containsCurrent
          status = mergeWorkspaceStatus(status, row.node.status)
        } else {
          sessionCount += row.leaf.sessionCount
          containsCurrent ||= row.leaf.containsCurrent
          status = mergeWorkspaceStatus(status, row.leaf.status)
        }
      }
      const folderId = workAreaFolderId()
      const area: FolderNode = {
        folderId,
        name: view.defaultWorkspaceLabel ?? '默认工作区',
        depth: 1,
        expanded: view.folderExpansion[folderId] === true,
        rows: workAreaRows,
        sessionCount,
        containsCurrent,
        status,
        virtual: true,
      }
      topRows = [{ kind: 'folder', node: area }, ...topRows]
    }
  }

  const accounted = new Set<SessionId>()
  for (const workspace of workspaces) {
    for (const id of workspace.sessionIds) accounted.add(id)
  }
  const stray = list.ids
    .map(id => list.byId[id])
    .filter((session): session is SessionSummary =>
      session !== undefined && !accounted.has(session.id) && sessionVisible(session, current, archived, archivedFilter))
  let ungrouped: WorkspaceLeaf | undefined
  if (stray.length > 0) {
    const baseOrdered = ungroupedOrder === undefined
      ? [...stray].sort(byRecency)
      : (() => {
        const byId = new Map(stray.map(session => [session.id as string, session]))
        const included = new Set<string>()
        const out: SessionSummary[] = []
        for (const key of ungroupedOrder) {
          const session = byId.get(key)
          if (session === undefined || included.has(key)) continue
          out.push(session)
          included.add(key)
        }
        for (const session of [...stray].sort(byRecency)) {
          if (included.has(session.id)) continue
          out.push(session)
        }
        return out
      })()
    const ordered = orderPinnedFirst(baseOrdered, pinnedSessionIds, archived)
    const pinnedSet = new Set(pinnedSessionIds)
    const pinnedCount = ordered.filter(session => pinnedSet.has(session.id) && !archived.has(session.id) && !session.blank).length
    ungrouped = {
      key: UNGROUPED_KEY,
      workspaceId: undefined,
      cwd: undefined,
      createdAt: undefined,
      label: view.ungroupedLabel ?? UNGROUPED_LABEL,
      sessionCount: ordered.length,
      pinnedCount,
      expanded: expandedGroups.has(UNGROUPED_KEY),
      containsCurrent: currentGroup === UNGROUPED_KEY,
      status: workspaceSessionStatus(ordered, descendants, statuses),
      sessions: expandedGroups.has(UNGROUPED_KEY)
        ? ordered.map(session => sessionNode(
          session,
          descendants,
          current,
          statuses,
          archived.has(session.id),
          pinnedSet.has(session.id),
        ))
        : [],
    }
  }
  return { topRows, ungrouped }
}

/**
 * Derive the flat session list ("In one list" mode): every session — fork
 * children included — as a top-level row, strictly newest-first.
 * @param list - sessions list snapshot.
 * @param archivedSessionIds - registry-global archive set.
 * @param statuses - per-session UI-status facts (defaults to none).
 * @param archivedFilter - archived-row visibility choice (default: hide).
 * @param pinnedSessionIds - registry-global pin set, most recently pinned first.
 * @returns flat rows in render order.
 */
export function deriveFlat(
  list: SessionListState,
  archivedSessionIds: readonly SessionId[],
  statuses: SessionStatusTable = EMPTY_STATUS_TABLE,
  archivedFilter: ArchivedFilter = 'default',
  pinnedSessionIds: readonly SessionId[] = [],
): SessionNode[] {
  const archived = new Set(archivedSessionIds)
  const descendants = indexSubagentDescendants(list.byId)
  const current = currentSessionIdOf(list)
  const rows: SessionSummary[] = []
  for (const id of list.ids) {
    const session = list.byId[id]
    if (session === undefined || !sessionVisible(session, current, archived, archivedFilter)) continue
    rows.push(session)
  }
  rows.sort(byRecency)
  const ordered = orderPinnedFirst(rows, pinnedSessionIds, archived)
  const pinnedSet = new Set(pinnedSessionIds)
  return ordered.map(session => sessionNode(
    session,
    descendants,
    current,
    statuses,
    archived.has(session.id),
    pinnedSet.has(session.id),
  ))
}

/**
 * Filter flat session rows down to the ones matching `query`
 * (case-insensitive substring on the display title). Blank placeholders
 * never match (their canonical title displays localized, so matching it
 * would tie search to one language).
 * @param rows - the derived flat list ("In one list" mode).
 * @param query - caller text; surrounding whitespace is ignored.
 * @returns the matching rows, unchanged for a blank query.
 */
export function filterFlatByQuery(rows: readonly SessionNode[], query: string): readonly SessionNode[] {
  const q = query.trim().toLowerCase()
  if (q === '') return rows
  return rows.filter(row => !row.blank && row.title.toLowerCase().includes(q))
}

/**
 * Filter the derived folder forest down to the rows matching `query`
 * (case-insensitive substring), preserving the ORIGINAL tree structure:
 * a workspace leaf stays when its display label, its cwd basename, or any
 * of its visible sessions' titles matches ("dir-level" and "session-level"
 * hits keep the same row); a folder stays when its own name matches or any
 * descendant stays; folders holding a descendant match render expanded so
 * the kept rows are reachable without extra clicks. Blank / archived /
 * subagent-origin sessions never match under the default filter; the
 * show/only archived filters move archived titles into (or out of) the
 * searchable set exactly like the visible rows.
 * @param forest - the browser's derived folder forest.
 * @param sessions - sessions list snapshot (session-title authority).
 * @param workspaces - Workspace membership and display titles.
 * @param query - caller text; surrounding whitespace is ignored.
 * @param archivedSessionIds - registry-global archive set.
 * @param archivedFilter - archived-row visibility choice (default: hide).
 * @returns the filtered forest, preserving the original row shapes; all
 *   sections are empty when nothing matches (the caller shows the hint).
 */
export function filterForestByQuery(
  forest: ForestResult,
  sessions: SessionListState,
  workspaces: readonly WorkspaceView[],
  query: string,
  archivedSessionIds: readonly SessionId[],
  archivedFilter: ArchivedFilter = 'default',
): ForestResult {
  const q = query.trim().toLowerCase()
  if (q === '') return forest
  const current = currentSessionIdOf(sessions)
  const archived = new Set(archivedSessionIds)
  const has = (text: string | undefined): boolean => text !== undefined && text.toLowerCase().includes(q)
  const basename = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? ''

  // Stray sessions (outside every workspace) are the ungrouped bucket's members.
  const accounted = new Set<SessionId>()
  for (const workspace of workspaces) {
    for (const id of workspace.sessionIds) accounted.add(id)
  }
  const forestUngroupedSessionIds = sessions.ids.filter(id => !accounted.has(id))
  // Session-level matches of one workspace (or the ungrouped bucket): the
  // visible summaries behind its session ids.
  const visibleSessionTitles = (sessionIds: readonly SessionId[]): readonly string[] => {
    const titles: string[] = []
    for (const id of sessionIds) {
      const summary = sessions.byId[id]
      if (summary === undefined || summary.blank
        || !sessionVisible(summary, current, archived, archivedFilter)) continue
      titles.push(sessionTitle(summary))
    }
    return titles
  }
  const workspaceMatches = (leaf: WorkspaceLeaf): boolean => {
    if (has(leaf.label)) return true
    if (has(basename(leaf.cwd ?? ''))) return true
    if (leaf.workspaceId !== undefined) {
      const workspace = workspaces.find(candidate => candidate.workspaceId === leaf.workspaceId)
      if (workspace !== undefined) {
        // Match the stored title as well as the localized display label: the
        // default Workspace is displayed under its localized name while its
        // stored title stays language-neutral (`default-workspace`).
        if (has(workspace.title)) return true
        return visibleSessionTitles(workspace.sessionIds).some(title => has(title))
      }
      return false
    }
    // The ungrouped bucket: label or any stray session title.
    return visibleSessionTitles(forestUngroupedSessionIds).some(title => has(title))
  }

  /** Keep the interleaved rows whose folder subtree / workspace leaf matches. */
  const filterRows = (rows: readonly FolderRowNode[]): FolderRowNode[] => {
    const kept: FolderRowNode[] = []
    for (const row of rows) {
      if (row.kind === 'folder') {
        const filtered = filterFolder(row.node)
        if (filtered !== undefined) kept.push({ kind: 'folder', node: filtered })
      } else if (workspaceMatches(row.leaf)) {
        kept.push(row)
      }
    }
    return kept
  }

  const filterFolder = (node: FolderNode): FolderNode | undefined => {
    const rows = filterRows(node.rows)
    if (rows.length === 0 && !has(node.name)) return undefined
    return {
      ...node,
      rows,
      // A folder holding a descendant match opens so the kept rows show;
      // a name-only match keeps the folder's own expansion state.
      expanded: node.expanded || rows.length > 0,
    }
  }

  return {
    topRows: filterRows(forest.topRows),
    ungrouped: forest.ungrouped !== undefined && workspaceMatches(forest.ungrouped) ? forest.ungrouped : undefined,
  }
}

/** One new-query observation pass over the session list. */
export interface SessionActivityObservation {
  /** Sessions whose stamp advanced past what the previous pass saw (a new query send). */
  advanced: readonly SessionId[]
  /** The next seen table: every current session seeded at its stamp. */
  seen: Readonly<Record<string, number>>
}

/**
 * Detect new-query sends from the sessions snapshot. The host bumps a
 * session's `updatedAt` on every durable session mutation, and sending a new
 * query is the dominant one — so a stamp advancing past what a previous pass
 * saw means the session received fresh activity since (the read API exposes
 * no separate "query sent" event, so the stamp advance is the observation).
 * First-seen sessions are baseline-seeded and never reported (their
 * appearance is not a query send); sessions that vanished are forgotten.
 * Side-effect free: the caller maps `advanced` to workspace touches.
 * @param seen - stamps recorded by the previous pass ({@link SessionActivityObservation.seen}).
 * @param byId - current session summaries keyed by id.
 * @returns the advanced sessions plus the next seen table.
 */
export function observeSessionActivity(
  seen: Readonly<Record<string, number>>,
  byId: Readonly<Record<SessionId, SessionSummary>>,
): SessionActivityObservation {
  const advanced: SessionId[] = []
  const nextSeen: Record<string, number> = {}
  for (const [id, session] of Object.entries(byId)) {
    const previous = seen[id]
    if (previous !== undefined && session.updatedAt > previous) advanced.push(session.id)
    nextSeen[id] = session.updatedAt
  }
  return { advanced, seen: nextSeen }
}

/** Compact session names in a workspace: compact sections (recents and
 * pinned) use a three-row base plus every status-bearing session; ordinary
 * tree rows keep their five-row budget. Pinned rows are always kept and lead
 * the result WITHOUT consuming that base budget — pinning is an extra row,
 * not a promotion within the recent quota. Filtering the original order
 * avoids duplicates and status jumps. */
export function compactWorkspaceSessions(
  sessions: readonly SessionNode[],
  compact: boolean,
): readonly SessionNode[] {
  const limit = compact ? 3 : 5
  const pinned = sessions.filter(session => session.pinned)
  const ordinary = sessions.filter(session => !session.pinned)
  const shownOrdinary = ordinary.filter((session, index) =>
    index < limit
    || (compact && sessionStatusDot({ ...session, pendingInteraction: session.pendingInteraction }) !== undefined))
  return [...pinned, ...shownOrdinary]
}

/** Grace period after a workspace's last status indicator clears. */
export const RECENT_STATUS_GRACE_MS = 10 * 60 * 1000

/** Observe status transitions without extending an already-running grace period.
 * null = currently active; a timestamp = the grace deadline. Only live rows
 * survive. Reusing the previous map on no-op observations keeps React effects
 * stable. This is transient UI memory, not a recency touch or an unread flag. */
export function observeRecentRetention(
  previous: ReadonlyMap<string, number | null>,
  rows: readonly WorkspaceLeaf[],
  now: number,
  busyTerminalWorkspaceIds: ReadonlySet<string> = new Set(),
): ReadonlyMap<string, number | null> {
  const next = new Map<string, number | null>()
  for (const row of rows) {
    if (row.workspaceId === undefined) continue
    const id = row.workspaceId
    if (busyTerminalWorkspaceIds.has(id) || Object.values(row.status).some(count => count > 0)) {
      next.set(id, null)
    } else if (previous.has(id)) {
      const deadline = previous.get(id) === null ? now + RECENT_STATUS_GRACE_MS : previous.get(id)!
      if (deadline > now) next.set(id, deadline)
    }
  }
  if (next.size === previous.size && [...next].every(([id, deadline]) => previous.has(id) && previous.get(id) === deadline)) return previous
  return next
}

/** One rendered row of the recency module: a workspace leaf (expandable session list, order, `containsCurrent`) plus its recency stamp. */
export interface RecentsNode extends WorkspaceLeaf {
  /** The row's score: max(query-send touch, derived activity time). */
  updatedAt: number
}

/**
 * Derive the recency module rows: the `limit` most recently queried
 * workspaces PLUS every workspace with a visible session-status indicator,
 * as full {@link WorkspaceLeaf} rows — the same expandable
 * workspace row the forest renders (session list, row menu, contain
 * `containsCurrent`), plus the recency stamp for the trailing relative time.
 * Every workspace is scored by `max(touchAt, derivedAt)` where derived
 * activity is the newest session `updatedAt` (falling back to the workspace
 * `createdAt` without sessions), newest first with the workspace id as the
 * deterministic tiebreak. Touch stamps are written by
 * {@link observeSessionActivity} or an explicit palette navigation request
 * (ordinary row clicks and opens never touch), while the derived activity keeps
 * workspaces ranked on session activity the observer had not seen yet.
 * @param workspaces - real workspaces in stable Host order.
 * @param sessions - sessions list snapshot.
 * @param touches - recorded query-send timestamps by workspace id.
 * Running (including subagents), waiting, and completion-unread workspaces
 * remain reachable beyond the recency budget, even while collapsed. Reuse
 * the leaf's status aggregation so archived/blank/hidden sessions follow the
 * same rules as row indicators. Status affects membership, never ordering;
 * clearing the last indicator returns a workspace to the ordinary budget
 * after the observer's optional grace deadline expires.
 * @param limit - base recency budget; status-bearing rows are uncapped.
 * @param view - expansion state and per-account session orders.
 * @param archivedSessionIds - registry-global archive set.
 * @param statuses - per-session UI-status facts (defaults to none).
 * @param pinnedSessionIds - registry-global pin set, most recently pinned first.
 * @param retention - transient status observations / grace deadlines.
 * @param now - current time for expiry (injected by timer/tests).
 * @param busyTerminalWorkspaceIds - terminal-busy workspaces retained like session
 * activity, without changing session indicators, recency scores, or ordering.
 * @returns recency rows in display order.
 */
export function deriveRecentWorkspaces(
  workspaces: readonly WorkspaceView[],
  sessions: SessionListState,
  touches: Readonly<Record<string, number>>,
  limit: number,
  view: ForestView,
  archivedSessionIds: readonly SessionId[] = [],
  statuses: SessionStatusTable = EMPTY_STATUS_TABLE,
  pinnedSessionIds: readonly SessionId[] = [],
  retention: ReadonlyMap<string, number | null> = new Map(),
  now: number = Date.now(),
  busyTerminalWorkspaceIds: ReadonlySet<string> = new Set(),
): RecentsNode[] {
  const archived = new Set(archivedSessionIds)
  const expandedGroups = expandedGroupKeys(view)
  const descendants = indexSubagentDescendants(sessions.byId)
  const current = currentSessionIdOf(sessions)
  const scored = workspaces.map((workspace): { node: RecentsNode; score: number } => {
    let derived = Date.parse(workspace.createdAt)
    for (const id of workspace.sessionIds) {
      const summary = sessions.byId[id]
      if (summary !== undefined) derived = Math.max(derived, summary.updatedAt)
    }
    const score = Math.max(touches[workspace.workspaceId] ?? 0, derived)
    return {
      node: {
        // The prefixed row key keeps the recency module's expand/collapse
        // independent from the workspace list's rows (no linkage).
        ...buildLeaf(workspace, sessions, current, archived, expandedGroups, view, descendants, statuses, pinnedSessionIds, recentGroupKey(workspace.workspaceId)),
        updatedAt: score,
      },
      score,
    }
  })
  scored.sort((left, right) => right.score - left.score
    || (left.node.key < right.node.key ? -1 : 1))
  return scored
    .filter((entry, index) => {
      const id = entry.node.workspaceId
      if (index < limit || Object.values(entry.node.status).some(count => count > 0)
        || (id !== undefined && busyTerminalWorkspaceIds.has(id))) return true
      if (id === undefined || !retention.has(id)) return false
      const deadline = retention.get(id)
      // Active in the last committed observation: bridge the clearing render
      // until the observer records the deadline, with no one-frame disappearance.
      return deadline === null || (deadline !== undefined && deadline > now)
    })
    .map(entry => entry.node)
}

/** Calendar bucket of a recency score on the complete recents panel. */
export type RecentsTimeBucket = 'today' | 'yesterday' | 'week' | 'earlier'

/** Fixed display order of the recents panel's calendar buckets. */
export const RECENTS_TIME_BUCKETS: readonly RecentsTimeBucket[] = ['today', 'yesterday', 'week', 'earlier']

/** Calendar bucket of a chat session's last update in the sidebar's chat tab. */
export type ChatTimeBucket = 'today' | 'yesterday' | 'last7' | 'last30' | 'earlier'

/**
 * Bucket a chat session by local calendar day relative to `now`: today,
 * yesterday, the last 7 days (2–6 days ago, sharing the recents panel's
 * 7-day window after the today/yesterday split), the last 30 days
 * (7–29 days ago), or earlier. Future stamps stay in today's bucket.
 * @param updatedAt - epoch ms of the session's last update.
 * @param now - current epoch ms (injected for pure rendering).
 * @returns the bucket for the stamp.
 */
export function chatTimeBucket(updatedAt: number, now: number): ChatTimeBucket {
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime()
  const startOfLast7 = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6).getTime()
  const startOfLast30 = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29).getTime()
  if (updatedAt >= startOfToday) return 'today'
  if (updatedAt >= startOfYesterday) return 'yesterday'
  if (updatedAt >= startOfLast7) return 'last7'
  if (updatedAt >= startOfLast30) return 'last30'
  return 'earlier'
}

/**
 * Bucket a recency score by local calendar day relative to `now`: today,
 * yesterday, the previous six days ("past 7 days" including today), or
 * earlier. Future scores stay in today's bucket.
 * @param updatedAt - epoch ms of the workspace's recency score.
 * @param now - current epoch ms (injected for pure rendering).
 * @returns the bucket for the score.
 */
export function recentsTimeBucket(updatedAt: number, now: number): RecentsTimeBucket {
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime()
  const startOfWeek = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6).getTime()
  if (updatedAt >= startOfToday) return 'today'
  if (updatedAt >= startOfYesterday) return 'yesterday'
  if (updatedAt >= startOfWeek) return 'week'
  return 'earlier'
}

/** One calendar group of the complete recents panel. */
export interface RecentGroup {
  bucket: RecentsTimeBucket
  rows: readonly RecentsNode[]
}

/**
 * Group recency rows into the panel's calendar buckets, preserving the input
 * order inside each bucket and the fixed bucket order (empty buckets are
 * omitted).
 * @param rows - recency rows in display order.
 * @param now - current epoch ms (injected for pure rendering).
 * @returns the non-empty buckets in display order.
 */
export function groupRecentWorkspaces(
  rows: readonly RecentsNode[],
  now: number,
): readonly RecentGroup[] {
  const grouped = new Map<RecentsTimeBucket, RecentsNode[]>()
  for (const row of rows) {
    const bucket = recentsTimeBucket(row.updatedAt, now)
    const existing = grouped.get(bucket)
    if (existing === undefined) grouped.set(bucket, [row])
    else existing.push(row)
  }
  const result: RecentGroup[] = []
  for (const bucket of RECENTS_TIME_BUCKETS) {
    const bucketRows = grouped.get(bucket)
    if (bucketRows !== undefined) result.push({ bucket, rows: bucketRows })
  }
  return result
}

/** One workspace row of the complete recents panel after search filtering. */
export interface RecentSearchRow {
  node: RecentsNode
  /** Sessions the row shows: all visible ones for a workspace hit, matching ones for a session-only hit. */
  sessions: readonly SessionNode[]
  /** True when the query matched the workspace title or path (sessions stay unfiltered). */
  workspaceMatch: boolean
}

/**
 * Filter the complete recents rows by a case-insensitive query over the
 * workspace title, its path, and its visible session titles. A workspace hit
 * keeps every visible session; a session-only hit keeps only the matching
 * sessions. An empty/blank query returns every row unchanged.
 * @param rows - recency rows (their `sessions` must already be populated).
 * @param query - raw search input.
 * @returns matching rows in input order.
 */
export function searchRecentWorkspaces(
  rows: readonly RecentsNode[],
  query: string,
): readonly RecentSearchRow[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return rows.map(node => ({ node, sessions: node.sessions, workspaceMatch: true }))
  }
  const result: RecentSearchRow[] = []
  for (const node of rows) {
    const workspaceMatch = node.label.toLowerCase().includes(needle)
      || (node.cwd ?? '').toLowerCase().includes(needle)
    if (workspaceMatch) {
      result.push({ node, sessions: node.sessions, workspaceMatch: true })
      continue
    }
    const sessions = node.sessions.filter(session => session.title.toLowerCase().includes(needle))
    if (sessions.length > 0) result.push({ node, sessions, workspaceMatch: false })
  }
  return result
}

/** One rendered row of the recent-files directory tree: a path segment at its depth. */
export interface RecentFileTreeRow {
  /** Segment depth below the path root; the renderer indents by it. */
  depth: number
  /** `dir` rows render with a trailing separator. */
  kind: 'dir' | 'file'
  /** The segment's own name (never empty; separators were split off). */
  name: string
  /** The row's full path from the root, for the clipped-name tooltip. */
  path: string
}

/** One directory node of the recent-files tree: subdirectories and leaf names. */
interface RecentFileDir {
  dirs: Map<string, RecentFileDir>
  files: string[]
}

/**
 * Split one path into its non-empty segments on both separators, so POSIX
 * and Windows roots alike lose their leading separator (a drive letter like
 * `C:` remains a first segment).
 */
function pathSegments(path: string): string[] {
  return path.split(/[/\\]/).filter(segment => segment !== '')
}

/**
 * Shorten one path against the project root: a path under `root` (the
 * session's project directory) loses the root prefix, a sibling merely
 * sharing the prefix keeps its full form, and a root-equal path becomes
 * empty. Omitted root keeps the path verbatim.
 * @param path - the stored, model-facing path.
 * @param root - the project directory to shorten.
 * @returns the display path.
 */
function displayPath(path: string, root?: string): string {
  if (root === undefined) return path
  const base = root.replace(/[/\\]+$/, '')
  if (path === base) return ''
  const separator = path[base.length]
  if (path.startsWith(base) && (separator === '/' || separator === '\\')) {
    return path.slice(base.length)
  }
  return path
}

/**
 * One flat list row: the file's name and its display path (shortened under
 * `root`), the "name | path" shape the hover card's list mode renders.
 */
export interface RecentFileListRow {
  /** The file's basename. */
  name: string
  /** The display path (root-shortened when under it). */
  path: string
}

/**
 * The hover card's flat file list (list mode): every path as one row of
 * `name | path`, in the recency order the projection served, deduplicated
 * defensively. No directory scaffolding, no row budget — the scrollable file
 * box bounds the card instead.
 * @param paths - recency-ordered distinct paths (exactly one of the
 *   projection's `recentInputs`/`recentOutputs` lists).
 * @param root - the project directory to shorten; omitted keeps paths verbatim.
 * @returns the list rows.
 */
export function recentFileList(paths: readonly string[], root?: string): readonly RecentFileListRow[] {
  const rows: RecentFileListRow[] = []
  const seen = new Set<string>()
  for (const path of paths) {
    if (seen.has(path)) continue
    const segments = pathSegments(displayPath(path, root))
    if (segments.length === 0) continue
    seen.add(path)
    rows.push({ name: segments.at(-1) as string, path: segments.join('/') })
  }
  return rows
}

/**
 * The session hover card's recent-files directory tree: the recency-ordered
 * path list folded into nested segments and rendered depth-first with each
 * level's directories before its files (both in the order the paths arrived,
 * which is most-recently-modified first). Two compaction rules keep the card
 * short: a single file renders as one flat VSCode-style path row (no dir
 * rows at all), and a run of directories where every level holds exactly one
 * subdirectory and no file merges into one row — `src/client/rows/` renders
 * as a single merged row instead of three. Paths inside `root` (the
 * session's project directory) display relative to it; paths outside keep
 * their full form. The render budget is `rowLimit` rows — every retained
 * but unrendered file counts into `hiddenFiles` so the card can report the
 * exact remainder.
 * @param paths - recency-ordered distinct paths (exactly one of the
 *   projection's `recentInputs`/`recentOutputs` lists; deduplicated
 *   defensively here regardless).
 * @param rowLimit - maximum rendered `dir` + `file` rows.
 * @param root - the project directory to shorten; omitted keeps paths verbatim.
 * @returns the flattened rows and the number of files kept off the card.
 */
export function recentFileTree(
  paths: readonly string[],
  rowLimit: number,
  root?: string,
): { rows: readonly RecentFileTreeRow[]; hiddenFiles: number } {
  const treeRoot: RecentFileDir = { dirs: new Map(), files: [] }
  const seen = new Set<string>()
  let fileCount = 0
  let singlePath = ''
  for (const path of paths) {
    if (seen.has(path)) continue
    const display = displayPath(path, root)
    const segments = pathSegments(display)
    if (segments.length === 0) continue
    seen.add(path)
    if (fileCount === 0) singlePath = segments.join('/')
    fileCount += 1
    let dir = treeRoot
    for (const segment of segments.slice(0, -1)) {
      let child = dir.dirs.get(segment)
      if (child === undefined) {
        child = { dirs: new Map(), files: [] }
        dir.dirs.set(segment, child)
      }
      dir = child
    }
    const name = segments.at(-1) as string
    if (!dir.files.includes(name)) dir.files.push(name)
  }
  // VSCode-style single-file display: one path, one flat row. The path is
  // the row's name (shortened under `root`), so a lone deep file needs no
  // directory scaffolding.
  if (fileCount === 1) {
    return { rows: [{ depth: 0, kind: 'file', name: singlePath, path: singlePath }], hiddenFiles: 0 }
  }
  const rows: RecentFileTreeRow[] = []
  let renderedFiles = 0
  /**
   * Emit one row for `name` (a directory) merged with any descending
   * singleton chain — every level that holds exactly one subdirectory and no
   * file of its own — then recurse into the chain end's children. A file
   * at any level stops the chain there, so `src/client/` with `tree.ts`
   * still renders `src` and its chain separately.
   * @param name - this directory's segment.
   * @param dir - this directory's node.
   * @param depth - the row's indent depth.
   * @param prefix - accumulated path before this directory's segment.
   */
  const walk = (name: string, dir: RecentFileDir, depth: number, prefix: string): void => {
    if (rows.length >= rowLimit) return
    const chain: string[] = [name]
    let node = dir
    let chainPrefix = `${prefix}${name}/`
    while (node.dirs.size === 1 && node.files.length === 0) {
      // The size guard means this loop body runs exactly once.
      for (const [nextName, child] of node.dirs) {
        chain.push(nextName)
        chainPrefix += `${nextName}/`
        node = child
      }
    }
    rows.push({ depth, kind: 'dir', name: chain.join('/'), path: chainPrefix })
    for (const [childName, child] of node.dirs) {
      if (rows.length >= rowLimit) return
      walk(childName, child, depth + 1, chainPrefix)
    }
    for (const childName of node.files) {
      if (rows.length >= rowLimit) return
      rows.push({ depth: depth + 1, kind: 'file', name: childName, path: `${chainPrefix}${childName}` })
      renderedFiles += 1
    }
  }
  for (const [name, dir] of treeRoot.dirs) walk(name, dir, 0, '')
  for (const name of treeRoot.files) {
    if (rows.length >= rowLimit) return { rows, hiddenFiles: fileCount - renderedFiles }
    rows.push({ depth: 0, kind: 'file', name, path: name })
    renderedFiles += 1
  }
  return { rows, hiddenFiles: fileCount - renderedFiles }
}

/** Relative-time bucket of a row's trailing label. */
export type RelativeTimeUnit = 'now' | 'minutes' | 'hours' | 'days' | 'months' | 'years'

/** Structured relative time: the bucket plus its magnitude (0 for 'now'). */
export interface RelativeTime {
  unit: RelativeTimeUnit
  n: number
}

/**
 * Compact relative time for recency rows, as a structured bucket the renderer
 * localizes.
 * @param updatedAt - epoch ms of the last activity.
 * @param now - current epoch ms (injected for pure rendering).
 * @returns the bucket and magnitude.
 */
export function relativeTime(updatedAt: number, now: number): RelativeTime {
  const MIN = 60_000
  const HOUR = 3_600_000
  const DAY = 86_400_000
  const diff = Math.max(0, now - updatedAt)
  if (diff < MIN) return { unit: 'now', n: 0 }
  if (diff < HOUR) return { unit: 'minutes', n: Math.floor(diff / MIN) }
  if (diff < DAY) return { unit: 'hours', n: Math.floor(diff / HOUR) }
  if (diff < 30 * DAY) return { unit: 'days', n: Math.floor(diff / DAY) }
  if (diff < 365 * DAY) return { unit: 'months', n: Math.floor(diff / (30 * DAY)) }
  return { unit: 'years', n: Math.floor(diff / (365 * DAY)) }
}
