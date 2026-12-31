import { describe, expect, it } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  observeRecentRetention,
  RECENT_STATUS_GRACE_MS,
  type WorkspaceLeaf,
} from '../src/client/model.ts'

const NOW = 1_000_000

function workspace(
  id: string,
  status: WorkspaceLeaf['status'] = {},
): WorkspaceLeaf {
  return {
    key: id,
    workspaceId: id as WorkspaceId,
    cwd: `/workspaces/${id}`,
    createdAt: 0,
    label: id,
    sessionCount: 0,
    pinnedCount: 0,
    expanded: false,
    containsCurrent: false,
    status,
    sessions: [],
  }
}

describe('observeRecentRetention', () => {
  it('exports a ten-minute status grace period', () => {
    expect(RECENT_STATUS_GRACE_MS).toBe(10 * 60 * 1000)
  })

  it('does not retain initially idle workspaces, including zero status counts', () => {
    const previous: ReadonlyMap<string, number | null> = new Map()
    const next = observeRecentRetention(previous, [
      workspace('idle'),
      workspace('zero', { done: 0, ongoing: 0, warning: 0 }),
    ], NOW)

    expect([...next]).toEqual([])
    expect(next).toBe(previous)
  })

  it.each(['done', 'ongoing', 'warning'] as const)(
    'retains a collapsed workspace with a positive %s count as active',
    status => {
      const previous: ReadonlyMap<string, number | null> = new Map()
      const next = observeRecentRetention(previous, [
        workspace('active', { done: 0, ongoing: 0, warning: 0, [status]: 2 }),
        workspace('idle'),
      ], NOW)

      expect([...next]).toEqual([['active', null]])
      expect([...previous]).toEqual([])
    },
  )

  it('retains terminal-busy workspaces and starts grace only after both terminal and session activity clear', () => {
    const rows = [workspace('term'), workspace('idle')]
    const active = observeRecentRetention(new Map(), rows, NOW, new Set(['term', 'deleted']))
    expect([...active]).toEqual([['term', null]])
    const sessionActive = observeRecentRetention(active, [workspace('term', { ongoing: 1 })], NOW + 100)
    expect(sessionActive.get('term')).toBeNull()
    const terminalActive = observeRecentRetention(sessionActive, rows, NOW + 200, new Set(['term']))
    expect(terminalActive.get('term')).toBeNull()
    const clearedAt = NOW + 300
    const idle = observeRecentRetention(terminalActive, rows, clearedAt)
    expect(idle.get('term')).toBe(clearedAt + RECENT_STATUS_GRACE_MS)
    expect(observeRecentRetention(idle, rows, clearedAt + 100)).toBe(idle)
    expect(observeRecentRetention(idle, rows, clearedAt + RECENT_STATUS_GRACE_MS).has('term')).toBe(false)
  })

  it('starts the grace period only when the last status clears', () => {
    const active = observeRecentRetention(new Map(), [
      workspace('a', { ongoing: 1, warning: 1 }),
    ], NOW)
    const partlyCleared = observeRecentRetention(active, [
      workspace('a', { ongoing: 0, warning: 1 }),
    ], NOW + 100)
    expect(partlyCleared.get('a')).toBeNull()

    const clearedAt = NOW + 200
    const idle = observeRecentRetention(partlyCleared, [workspace('a')], clearedAt)
    expect(idle.get('a')).toBe(clearedAt + RECENT_STATUS_GRACE_MS)
    expect(partlyCleared.get('a')).toBeNull()
  })

  it('does not extend the deadline on repeated idle observations', () => {
    const deadline = NOW + RECENT_STATUS_GRACE_MS
    const previous: ReadonlyMap<string, number | null> = new Map([['a', deadline]])
    const next = observeRecentRetention(previous, [workspace('a')], NOW + 1)
    const repeated = observeRecentRetention(next, [workspace('a')], deadline - 1)

    expect(next.get('a')).toBe(deadline)
    expect(repeated.get('a')).toBe(deadline)
    expect(next).toBe(previous)
    expect(repeated).toBe(previous)
  })

  it('cancels an old deadline on reactivation and restarts grace on the next clear', () => {
    const oldDeadline = NOW + RECENT_STATUS_GRACE_MS
    const previous: ReadonlyMap<string, number | null> = new Map([['a', oldDeadline]])
    const active = observeRecentRetention(previous, [workspace('a', { done: 1 })], NOW + 100)
    expect(active.get('a')).toBeNull()
    expect(previous.get('a')).toBe(oldDeadline)

    const clearedAt = NOW + 200
    const idle = observeRecentRetention(active, [workspace('a')], clearedAt)
    expect(idle.get('a')).toBe(clearedAt + RECENT_STATUS_GRACE_MS)
    expect(active.get('a')).toBeNull()
  })

  it.each([0, 1, RECENT_STATUS_GRACE_MS])(
    'removes an idle workspace at or after its deadline (offset %i ms)',
    offset => {
      const deadline = NOW + RECENT_STATUS_GRACE_MS
      const previous: ReadonlyMap<string, number | null> = new Map([['a', deadline]])
      const next = observeRecentRetention(previous, [workspace('a')], deadline + offset)

      expect(next.has('a')).toBe(false)
      expect(previous.get('a')).toBe(deadline)
    },
  )

  it('keeps newly active status even when its previous deadline has expired', () => {
    const previous: ReadonlyMap<string, number | null> = new Map([['a', NOW]])
    const next = observeRecentRetention(previous, [workspace('a', { warning: 1 })], NOW + 1)

    expect(next.get('a')).toBeNull()
    expect(next.has('a')).toBe(true)
  })

  it('removes deleted workspaces whether active or in grace, using all supplied rows', () => {
    const deadline = NOW + RECENT_STATUS_GRACE_MS
    const previous: ReadonlyMap<string, number | null> = new Map([
      ['deleted-active', null],
      ['deleted-idle', deadline],
      ['live-active', null],
      ['live-idle', deadline],
    ])
    const next = observeRecentRetention(previous, [
      workspace('live-active', { ongoing: 1 }),
      workspace('live-idle'),
      workspace('new-idle'),
      workspace('new-active', { done: 1 }),
    ], NOW)

    expect(next.size).toBe(3)
    expect(next.has('deleted-active')).toBe(false)
    expect(next.has('deleted-idle')).toBe(false)
    expect(next.has('new-idle')).toBe(false)
    expect(next.get('live-active')).toBeNull()
    expect(next.get('live-idle')).toBe(deadline)
    expect(next.get('new-active')).toBeNull()
    expect(previous.size).toBe(4)
  })

  it('clears all retention when all workspaces are deleted', () => {
    const previous: ReadonlyMap<string, number | null> = new Map([
      ['active', null],
      ['idle', NOW + RECENT_STATUS_GRACE_MS],
    ])
    const next = observeRecentRetention(previous, [], NOW)
    expect(next.size).toBe(0)
    expect(previous.size).toBe(2)
    expect(observeRecentRetention(next, [], NOW + 1)).toBe(next)
  })

  it('preserves the previous reference when active and idle retention is unchanged', () => {
    const previous: ReadonlyMap<string, number | null> = new Map([
      ['active', null],
      ['idle', NOW + RECENT_STATUS_GRACE_MS],
    ])
    const next = observeRecentRetention(previous, [
      workspace('idle'),
      workspace('unretained-idle'),
      workspace('active', { ongoing: 2 }),
    ], NOW)

    expect(next).toBe(previous)
  })
})
