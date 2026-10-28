import { describe, expect, it } from 'vitest'
import { currentPathRemaining, currentPathStyle } from '../src/client/current-path.ts'
import type { FolderNode } from '../src/client/model.ts'

describe('current-path background intensity', () => {
  it('uses an arithmetic progression from 30% to the original wash', () => {
    expect([0, 1, 2, 3].map(depth => currentPathStyle(depth, 3 - depth))).toEqual([
      { '--ew-current-wash': '4.2%' },
      { '--ew-current-wash': '7.4667%' },
      { '--ew-current-wash': '10.7333%' },
      { '--ew-current-wash': '14%' },
    ])
  })
  it('keeps a standalone endpoint at full intensity', () => {
    expect(currentPathStyle(0, 0)).toEqual({ '--ew-current-wash': '14%' })
    expect(currentPathStyle(0, 1)).toEqual({ '--ew-current-wash': '4.2%' })
  })
  it('counts only the current branch and retains hidden path levels', () => {
    const workspace = { kind: 'workspace', leaf: { containsCurrent: true, expanded: false, sessions: [] } }
    const inner = { containsCurrent: true, expanded: false, rows: [workspace] }
    const outer = { rows: [
      { kind: 'folder', node: { containsCurrent: false, rows: [] } },
      { kind: 'folder', node: inner },
    ] } as unknown as FolderNode
    expect(currentPathRemaining(outer)).toBe(3)
    expect(currentPathRemaining({ ...outer, expanded: true })).toBe(3)
    expect(currentPathRemaining({ ...outer, rows: [] })).toBe(0)
  })
})
