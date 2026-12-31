import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { compactWorkspaceSessions, type SessionNode } from '../src/client/model.ts'

function session(id: string, overrides: Partial<SessionNode> = {}): SessionNode {
  return {
    id: id as SessionId,
    current: false,
    title: `Session ${id}`,
    blank: false,
    archived: false,
    pinned: false,
    running: false,
    runningSubagentCount: 0,
    completed: false,
    updatedAt: 1_000,
    cwd: `/workspaces/${id}`,
    recentInputs: [],
    recentOutputs: [],
    ...overrides,
  }
}

const statusCases = [
  ['running', { running: true }],
  ['running subagent', { runningSubagentCount: 2 }],
  ['approval', { pendingInteraction: 'approval' }],
  ['escalation', { pendingInteraction: 'escalation' }],
  ['plan review', { pendingInteraction: 'plan-review' }],
  ['question', { pendingInteraction: 'question' }],
  ['unread completion', { completed: true }],
] satisfies ReadonlyArray<readonly [string, Partial<SessionNode>]>

describe('compactWorkspaceSessions', () => {
  it.each(statusCases)('retains %s beyond the first three recent rows', (_label, status) => {
    const sessions = [
      session('first'),
      session('second'),
      session('third'),
      session('hidden-idle'),
      session('active', status),
      session('last-idle'),
    ]

    expect(compactWorkspaceSessions(sessions, true)).toEqual([
      sessions[0], sessions[1], sessions[2], sessions[4],
    ])
  })

  it('keeps every row when all recent sessions carry a status', () => {
    const sessions = statusCases.map(([label, status]) => session(label, status))

    expect(compactWorkspaceSessions(sessions, true)).toEqual(sessions)
  })

  it('unions the first three and status rows once each in original order without mutation', () => {
    const sessions = Object.freeze([
      Object.freeze(session('z', { completed: true, updatedAt: 1 })),
      Object.freeze(session('a', { running: true, updatedAt: 99 })),
      Object.freeze(session('m', { pendingInteraction: 'question', updatedAt: 5 })),
      Object.freeze(session('hidden', { updatedAt: 1_000 })),
      Object.freeze(session('b', { runningSubagentCount: 1, updatedAt: 2 })),
      Object.freeze(session('x', { completed: true, updatedAt: 200 })),
    ])
    const before = [...sessions]
    const compacted = compactWorkspaceSessions(sessions, true)

    expect(compacted).toEqual([sessions[0], sessions[1], sessions[2], sessions[4], sessions[5]])
    expect(new Set(compacted.map(row => row.id)).size).toBe(compacted.length)
    compacted.forEach(row => expect(row).toBe(sessions.find(source => source.id === row.id)))
    expect(sessions).toEqual(before)
  })

  it.each(statusCases)('does not retain a blank recent row beyond the first three for %s', (_label, status) => {
    const sessions = [
      session('first'),
      session('second'),
      session('third'),
      session('blank', { ...status, blank: true }),
    ]

    expect(compactWorkspaceSessions(sessions, true)).toEqual(sessions.slice(0, 3))
  })

  it('still counts a blank row among the first three by its original index', () => {
    const sessions = [
      session('blank', { blank: true, running: true }),
      session('second'),
      session('third'),
      session('fourth'),
    ]

    expect(compactWorkspaceSessions(sessions, true)).toEqual(sessions.slice(0, 3))
  })

  it('keeps only the first three recent rows when there are no statuses', () => {
    const sessions = Array.from({ length: 7 }, (_, index) => session(String(index)))

    expect(compactWorkspaceSessions(sessions, true)).toEqual(sessions.slice(0, 3))
  })

  it('preserves the ordinary first-five behavior even when later rows carry statuses', () => {
    const sessions = Array.from({ length: 5 }, (_, index) => session(String(index)))
    sessions.push(...statusCases.map(([label, status]) => session(label, status)))

    expect(compactWorkspaceSessions(sessions, false)).toEqual(sessions.slice(0, 5))
  })

  it.each([true, false])('handles empty and short lists with recent=%s', recent => {
    expect(compactWorkspaceSessions([], recent)).toEqual([])
    const sessions = [session('first'), session('second')]
    expect(compactWorkspaceSessions(sessions, recent)).toEqual(sessions)
  })

  it('keeps every pinned row in addition to the full ordinary recent budget', () => {
    const pinned = [
      session('p1', { pinned: true }),
      session('p2', { pinned: true }),
    ]
    const ordinary = Array.from({ length: 6 }, (_, index) => session(`o${index}`))
    const sessions = [...pinned, ...ordinary]

    expect(compactWorkspaceSessions(sessions, false).map(row => row.id)).toEqual([
      'p1', 'p2', 'o0', 'o1', 'o2', 'o3', 'o4',
    ])
    expect(compactWorkspaceSessions(sessions, true).map(row => row.id)).toEqual([
      'p1', 'p2', 'o0', 'o1', 'o2',
    ])
  })

  it('keeps status-bearing ordinary rows beyond the recent budget in compact sections', () => {
    const pinned = [
      session('p1', { pinned: true }),
      session('p2', { pinned: true }),
    ]
    const ordinary = [
      session('o0'),
      session('o1'),
      session('o2'),
      session('o3', { running: true }),
    ]
    const sessions = [...pinned, ...ordinary]

    expect(compactWorkspaceSessions(sessions, true).map(row => row.id)).toEqual([
      'p1', 'p2', 'o0', 'o1', 'o2', 'o3',
    ])
    expect(compactWorkspaceSessions(sessions, false).map(row => row.id)).toEqual([
      'p1', 'p2', 'o0', 'o1', 'o2', 'o3',
    ])
  })

  it('shows every pinned row in addition to the recent budget even when pins exceed it', () => {
    const pinned = Array.from({ length: 4 }, (_, index) => session(`p${index}`, { pinned: true }))
    const sessions = [...pinned, session('ordinary')]

    expect(compactWorkspaceSessions(sessions, false).map(row => row.id)).toEqual([
      'p0', 'p1', 'p2', 'p3', 'ordinary',
    ])
    expect(compactWorkspaceSessions(sessions, true).map(row => row.id)).toEqual([
      'p0', 'p1', 'p2', 'p3', 'ordinary',
    ])
  })
})
