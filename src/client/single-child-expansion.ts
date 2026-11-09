import type { FolderRowNode } from './model.ts'

/** Follow the displayed directory chain, ending at a workspace's session list. */
export function singleChildExpansion(rows: readonly FolderRowNode[], folderId: string): { folderIds: string[]; groupKeys: string[] } {
  const find = (items: readonly FolderRowNode[]): Extract<FolderRowNode, { kind: 'folder' }> | undefined => {
    for (const item of items) {
      if (item.kind !== 'folder') continue
      if (item.node.folderId === folderId) return item
      const nested = find(item.node.rows)
      if (nested) return nested
    }
    return undefined
  }
  const folderIds: string[] = [folderId]
  const groupKeys: string[] = []
  let children = find(rows)?.node.rows ?? []
  const seen = new Set(folderIds)
  while (children.length === 1) {
    const child = children[0]!
    if (child.kind === 'workspace') {
      groupKeys.push(child.leaf.key)
      break
    }
    if (seen.has(child.node.folderId)) break
    seen.add(child.node.folderId)
    folderIds.push(child.node.folderId)
    children = child.node.rows
  }
  return { folderIds, groupKeys }
}
