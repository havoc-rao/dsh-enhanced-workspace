/**
 * Pure host-side mutations of the persisted layout envelope. The browser's
 * own model owns rendering; these functions are the smaller authoritative
 * operation set the agent tools need (adopt, place, create/move folders,
 * reorder sessions). Every function mutates the passed draft and throws on
 * an invalid operation.
 *
 * @module dsh-enhanced-workspace/host/layout-ops
 */

import type { PersistedEnvelope, PersistedFolderRecord } from './storage.ts'

export type LayoutChild = { kind: 'folder' | 'workspace'; id: string }

export interface Placement {
  folderId?: string
  newFolder?: { parentFolderId?: string; name: string; before?: LayoutChild }
  before?: LayoutChild
}

const MAX_DEPTH = 6

/** Stable error code + message for tool-facing validation failures. */
export class LayoutOpError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'LayoutOpError'
    this.code = code
  }
}

function record(envelope: PersistedEnvelope, folderId: string): PersistedFolderRecord {
  const found = envelope.folders[folderId]
  if (found === undefined) throw new LayoutOpError('FOLDER_NOT_FOUND', `folder '${folderId}' does not exist`)
  return found
}

/** Depth of a folder, root = 1. */
export function folderDepth(envelope: PersistedEnvelope, folderId: string): number {
  let depth = 0
  let cursor: string | null | undefined = folderId
  const seen = new Set<string>()
  while (cursor !== null && cursor !== undefined) {
    if (seen.has(cursor)) throw new LayoutOpError('FOLDER_CYCLE', 'folder tree contains a cycle')
    seen.add(cursor)
    const current: PersistedFolderRecord | undefined = envelope.folders[cursor]
    if (current === undefined) throw new LayoutOpError('FOLDER_NOT_FOUND', `folder '${cursor}' does not exist`)
    depth += 1
    cursor = current.parentFolderId
  }
  return depth
}

/** Names from root to the folder, root included. */
export function folderPath(envelope: PersistedEnvelope, folderId: string): string[] {
  const names: string[] = []
  let cursor: string | null | undefined = folderId
  const seen = new Set<string>()
  while (cursor !== null && cursor !== undefined) {
    if (seen.has(cursor)) throw new LayoutOpError('FOLDER_CYCLE', 'folder tree contains a cycle')
    seen.add(cursor)
    const current: PersistedFolderRecord | undefined = envelope.folders[cursor]
    if (current === undefined) throw new LayoutOpError('FOLDER_NOT_FOUND', `folder '${cursor}' does not exist`)
    names.unshift(current.name)
    cursor = current.parentFolderId
  }
  return names
}

/** Folder that accounts a workspace, or undefined when it is unplaced. */
export function folderOfWorkspace(envelope: PersistedEnvelope, workspaceId: string): string | undefined {
  for (const folder of Object.values(envelope.folders)) {
    if (folder.children?.some(child => child.kind === 'workspace' && child.id === workspaceId)) return folder.folderId
  }
  return undefined
}

function isDescendant(envelope: PersistedEnvelope, candidate: string, ancestor: string): boolean {
  let cursor: string | null | undefined = candidate
  const seen = new Set<string>()
  while (cursor !== null && cursor !== undefined) {
    if (seen.has(cursor)) throw new LayoutOpError('FOLDER_CYCLE', 'folder tree contains a cycle')
    seen.add(cursor)
    if (cursor === ancestor) return true
    cursor = envelope.folders[cursor]?.parentFolderId
  }
  return false
}

function assertFolderNameFree(envelope: PersistedEnvelope, parentId: string, name: string, exceptId?: string): void {
  const parent = record(envelope, parentId)
  for (const child of parent.children ?? []) {
    if (child.kind !== 'folder' || child.id === exceptId) continue
    if (envelope.folders[child.id]?.name === name) {
      throw new LayoutOpError('FOLDER_NAME_CONFLICT', `a sibling folder is already named '${name}'`)
    }
  }
}

function assertAnchor(envelope: PersistedEnvelope, parentId: string, before: LayoutChild | undefined): number {
  if (before === undefined) return record(envelope, parentId).children?.length ?? 0
  const parent = record(envelope, parentId)
  const index = (parent.children ?? []).findIndex(child => child.kind === before.kind && child.id === before.id)
  if (index < 0) throw new LayoutOpError('FOLDER_NOT_FOUND', `anchor ${before.kind}:${before.id} is not a child of folder '${parentId}'`)
  return index
}

function removeChild(envelope: PersistedEnvelope, child: LayoutChild): { parentId: string; index: number } | undefined {
  for (const folder of Object.values(envelope.folders)) {
    const index = (folder.children ?? []).findIndex(item => item.kind === child.kind && item.id === child.id)
    if (index >= 0) {
      folder.children!.splice(index, 1)
      folder.updatedAt = new Date().toISOString()
      return { parentId: folder.folderId, index }
    }
  }
  return undefined
}

function insertChild(envelope: PersistedEnvelope, parentId: string, child: LayoutChild, index: number): void {
  const parent = record(envelope, parentId)
  parent.children ??= []
  parent.children.splice(Math.max(0, Math.min(index, parent.children.length)), 0, child)
  parent.updatedAt = new Date().toISOString()
}

/** Adopt a workspace into the root account (idempotent). */
export function adoptWorkspace(envelope: PersistedEnvelope, workspaceId: string): void {
  if (folderOfWorkspace(envelope, workspaceId) !== undefined) return
  insertChild(envelope, 'root', { kind: 'workspace', id: workspaceId }, (record(envelope, 'root').children ?? []).length)
}

/** Create a folder; returns its id. */
export function createFolder(
  envelope: PersistedEnvelope,
  parentFolderId: string,
  name: string,
  folderId: string,
  before?: LayoutChild,
): string {
  if (name.trim() === '') throw new LayoutOpError('FOLDER_NAME_CONFLICT', 'folder name must not be empty')
  if (folderDepth(envelope, parentFolderId) >= MAX_DEPTH) {
    throw new LayoutOpError('FOLDER_DEPTH_EXCEEDED', `folder depth would exceed ${MAX_DEPTH}`)
  }
  assertFolderNameFree(envelope, parentFolderId, name)
  if (envelope.folders[folderId] !== undefined) throw new LayoutOpError('FOLDER_NAME_CONFLICT', `folder '${folderId}' already exists`)
  const now = new Date().toISOString()
  envelope.folders[folderId] = {
    folderId,
    name,
    parentFolderId,
    children: [],
    createdAt: now,
    updatedAt: now,
  }
  insertChild(envelope, parentFolderId, { kind: 'folder', id: folderId }, assertAnchor(envelope, parentFolderId, before))
  return folderId
}

/** Rename a folder (root is protected). */
export function renameFolder(envelope: PersistedEnvelope, folderId: string, name: string): void {
  if (folderId === 'root') throw new LayoutOpError('FOLDER_NOT_FOUND', 'cannot rename the root folder')
  if (name.trim() === '') throw new LayoutOpError('FOLDER_NAME_CONFLICT', 'folder name must not be empty')
  const folder = record(envelope, folderId)
  const parentId = folder.parentFolderId
  if (parentId === null) throw new LayoutOpError('FOLDER_NOT_FOUND', 'folder has no parent')
  assertFolderNameFree(envelope, parentId, name, folderId)
  folder.name = name
  folder.updatedAt = new Date().toISOString()
}

/** Move a folder under a parent at an optional anchor. */
export function moveFolder(
  envelope: PersistedEnvelope,
  folderId: string,
  parentFolderId: string,
  before?: LayoutChild,
): void {
  if (folderId === 'root') throw new LayoutOpError('FOLDER_NOT_FOUND', 'cannot move the root folder')
  const folder = record(envelope, folderId)
  record(envelope, parentFolderId)
  if (isDescendant(envelope, parentFolderId, folderId)) {
    throw new LayoutOpError('FOLDER_CYCLE', 'cannot move a folder under itself or a descendant')
  }
  if (folderDepth(envelope, parentFolderId) >= MAX_DEPTH) {
    throw new LayoutOpError('FOLDER_DEPTH_EXCEEDED', `folder depth would exceed ${MAX_DEPTH}`)
  }
  if (folder.parentFolderId === null) throw new LayoutOpError('FOLDER_NOT_FOUND', 'folder has no parent')
  // Anchor is resolved in the target before the source is removed; removing
  // the source from the same parent shifts the index if it sat before it.
  let index = assertAnchor(envelope, parentFolderId, before)
  const oldParent = record(envelope, folder.parentFolderId)
  const oldIndex = (oldParent.children ?? []).findIndex(child => child.kind === 'folder' && child.id === folderId)
  if (oldParent.folderId === parentFolderId && oldIndex >= 0 && oldIndex < index) index -= 1
  removeChild(envelope, { kind: 'folder', id: folderId })
  folder.parentFolderId = parentFolderId
  folder.updatedAt = new Date().toISOString()
  insertChild(envelope, parentFolderId, { kind: 'folder', id: folderId }, index)
}

/** Move a workspace row into a folder at an optional anchor. */
export function moveWorkspace(
  envelope: PersistedEnvelope,
  workspaceId: string,
  parentFolderId: string,
  before?: LayoutChild,
): void {
  record(envelope, parentFolderId)
  const owner = folderOfWorkspace(envelope, workspaceId)
  if (owner === undefined) throw new LayoutOpError('WORKSPACE_NOT_IN_LAYOUT', `workspace '${workspaceId}' is not in the layout tree`)
  let index = assertAnchor(envelope, parentFolderId, before)
  if (owner === parentFolderId) {
    const ownerRecord = record(envelope, owner)
    const oldIndex = (ownerRecord.children ?? []).findIndex(child => child.kind === 'workspace' && child.id === workspaceId)
    if (oldIndex >= 0 && oldIndex < index) index -= 1
  }
  removeChild(envelope, { kind: 'workspace', id: workspaceId })
  insertChild(envelope, parentFolderId, { kind: 'workspace', id: workspaceId }, index)
}

/** Delete a folder and promote its children (rollback helper). */
export function deleteFolder(envelope: PersistedEnvelope, folderId: string): void {
  if (folderId === 'root') throw new LayoutOpError('FOLDER_NOT_FOUND', 'cannot delete the root folder')
  const folder = record(envelope, folderId)
  const parentId = folder.parentFolderId
  if (parentId === null) throw new LayoutOpError('FOLDER_NOT_FOUND', 'folder has no parent')
  const parent = record(envelope, parentId)
  const index = (parent.children ?? []).findIndex(child => child.kind === 'folder' && child.id === folderId)
  if (index < 0) throw new LayoutOpError('FOLDER_NOT_FOUND', 'folder is absent from its parent')
  parent.children!.splice(index, 1)
  let insertAt = index
  for (const child of folder.children ?? []) {
    insertChild(envelope, parentId, child, insertAt++)
    if (child.kind === 'folder') {
      const childRecord = record(envelope, child.id)
      childRecord.parentFolderId = parentId
    }
  }
  delete envelope.folders[folderId]
  parent.updatedAt = new Date().toISOString()
}

/** Place a (possibly newly adopted) workspace into the requested sidebar position. */
export function placeWorkspace(
  envelope: PersistedEnvelope,
  workspaceId: string,
  placement: Placement | undefined,
): { folderId: string } {
  const placementValue = placement ?? {}
  if (placementValue.folderId !== undefined && placementValue.newFolder !== undefined) {
    throw new LayoutOpError('FOLDER_NAME_CONFLICT', 'placement.folderId and placement.newFolder are mutually exclusive')
  }
  let folderId = placementValue.folderId ?? 'root'
  if (placementValue.newFolder !== undefined) {
    const parentFolderId = placementValue.newFolder.parentFolderId ?? 'root'
    folderId = createFolder(envelope, parentFolderId, placementValue.newFolder.name, crypto.randomUUID(), placementValue.newFolder.before)
  } else {
    record(envelope, folderId)
  }
  const before = placementValue.newFolder !== undefined ? undefined : placementValue.before
  if (folderOfWorkspace(envelope, workspaceId) === undefined) {
    insertChild(envelope, folderId, { kind: 'workspace', id: workspaceId }, (record(envelope, folderId).children ?? []).length)
  } else {
    moveWorkspace(envelope, workspaceId, folderId, before)
  }
  return { folderId }
}
