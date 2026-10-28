import type { CSSProperties } from 'react'
import type { FolderNode } from './model.ts'

/** Logical path, independent of expansion: folding must not renormalize brightness. */
export function currentPathRemaining(node: FolderNode): number {
  for (const row of node.rows) {
    if (row.kind === 'folder' && row.node.containsCurrent) return 1 + currentPathRemaining(row.node)
    if (row.kind === 'workspace' && row.leaf.containsCurrent) return 2 // workspace + current session
  }
  return 0
}

/** 100% means the existing 14% blue wash, not an opaque background. */
export function currentPathStyle(depth: number, remaining: number): CSSProperties {
  const strength = depth + remaining === 0 ? 1 : 0.3 + 0.7 * depth / (depth + remaining)
  return { '--ew-current-wash': `${Number((14 * strength).toFixed(4))}%` } as CSSProperties
}
