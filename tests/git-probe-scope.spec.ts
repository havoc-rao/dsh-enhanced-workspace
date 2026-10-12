import { describe, expect, it } from 'vitest'
import { collectRegisteredGitPaths } from '../src/client/git-model.ts'

describe('registered git probe scope', () => {
  const sessions = {
    kept: { cwd: '/repo/worktree' },
    removed: { cwd: '/remote/removed' },
    empty: { cwd: '' },
  }
  it('includes associated worktrees but excludes historical orphan sessions', () => {
    expect(collectRegisteredGitPaths([
      { path: '/repo', sessionIds: ['kept', 'empty', 'missing'] },
    ], sessions)).toEqual(['/repo', '/repo/worktree'])
  })
  it('drops removed workspace paths even while their sessions remain', () => {
    const kept = { path: '/repo', sessionIds: ['kept'] }
    const removed = { path: '/remote/removed', sessionIds: ['removed'] }
    expect(collectRegisteredGitPaths([kept, removed], sessions)).toContain('/remote/removed')
    expect(collectRegisteredGitPaths([kept], sessions)).not.toContain('/remote/removed')
    expect(collectRegisteredGitPaths([], sessions)).toEqual([])
  })
  it('deduplicates registered roots and session cwds', () => {
    expect(collectRegisteredGitPaths([
      { path: '/repo/worktree', sessionIds: ['kept'] },
      { path: '/repo/worktree', sessionIds: ['kept'] },
    ], sessions)).toEqual(['/repo/worktree'])
  })
})
