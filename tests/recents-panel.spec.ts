import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import {
  deriveRecentWorkspaces,
  groupRecentWorkspaces,
  recentGroupKey,
  recentsTimeBucket,
  searchRecentWorkspaces,
  sessionStatusTableOf,
  workspaceStatusChips,
  type ForestView,
} from '../src/client/model.ts'

const W = (id: string): WorkspaceId => id as WorkspaceId
const S = (id: string): SessionId => id as SessionId

function workspace(id: string, title: string, sessionIds: readonly string[], createdAt: number): WorkspaceView {
  return {
    workspaceId: W(id),
    path: `/projects/${id}`,
    title,
    sessionIds: sessionIds.map(S),
    createdAt: new Date(createdAt).toISOString(),
    updatedAt: new Date(createdAt).toISOString(),
  }
}

function summary(id: string, title: string, updatedAt: number): SessionSummary {
  return {
    id: S(id),
    displayTitle: title,
    running: false,
    blank: false,
    retainedBy: {},
    updatedAt,
  }
}

function sessionState(items: readonly SessionSummary[]): SessionListState {
  return {
    ids: items.map(item => item.id),
    byId: Object.fromEntries(items.map(item => [item.id, item])),
    phase: 'ready',
    projectionsBySession: {},
  }
}

function expandedView(ids: readonly string[]): ForestView {
  return {
    folderExpansion: {},
    groupExpansion: Object.fromEntries(ids.map(id => [recentGroupKey(W(id)), true])),
  }
}

describe('recentsTimeBucket', () => {
  const now = new Date(2026, 11, 17, 12, 0, 0).getTime()

  it('buckets local calendar days relative to now', () => {
    expect(recentsTimeBucket(new Date(2026, 11, 17, 0, 0, 0).getTime(), now)).toBe('today')
    expect(recentsTimeBucket(new Date(2026, 11, 16, 23, 59, 59).getTime(), now)).toBe('yesterday')
    expect(recentsTimeBucket(new Date(2026, 11, 14, 8, 0, 0).getTime(), now)).toBe('week')
    expect(recentsTimeBucket(new Date(2026, 11, 10, 23, 59, 59).getTime(), now)).toBe('earlier')
    expect(recentsTimeBucket(now + 60_000, now)).toBe('today')
  })
})

describe('groupRecentWorkspaces', () => {
  it('groups in fixed bucket order and keeps input order inside each bucket', () => {
    const now = new Date(2026, 11, 17, 12, 0, 0).getTime()
    const workspaces = [
      workspace('old', '旧', [], new Date(2026, 10, 1, 9).getTime()),
      workspace('today', '今', [], new Date(2026, 11, 17, 9).getTime()),
      workspace('week', '周', [], new Date(2026, 11, 14, 9).getTime()),
      workspace('yesterday', '昨', [], new Date(2026, 11, 16, 9).getTime()),
    ]
    const rows = deriveRecentWorkspaces(workspaces, sessionState([]), {}, Infinity, expandedView([]))
    const groups = groupRecentWorkspaces(rows, now)
    expect(groups.map(group => group.bucket)).toEqual(['today', 'yesterday', 'week', 'earlier'])
    expect(groups.map(group => group.rows.map(row => row.label))).toEqual([
      ['今'],
      ['昨'],
      ['周'],
      ['旧'],
    ])
  })
})

describe('searchRecentWorkspaces', () => {
  const base = new Date(2026, 11, 17, 10, 0, 0).getTime()
  const workspaces = [
    workspace('alpha', 'Alpha 项目', ['s1', 's2'], base - 10_000),
    workspace('beta', 'Beta 项目', ['s3'], base - 20_000),
  ]
  const sessions = sessionState([
    summary('s1', '设计讨论', base - 1_000),
    summary('s2', 'Plan review', base - 2_000),
    summary('s3', 'Alpha 实现', base - 3_000),
  ])
  const rows = deriveRecentWorkspaces(
    workspaces,
    sessions,
    {},
    Infinity,
    expandedView(['alpha', 'beta']),
  )

  it('returns every row with all sessions for a blank query', () => {
    const result = searchRecentWorkspaces(rows, '   ')
    expect(result).toHaveLength(2)
    expect(result[0]?.sessions.map(session => session.id)).toEqual(['s1', 's2'])
    expect(result[0]?.workspaceMatch).toBe(true)
  })

  it('matches workspace titles/paths (all sessions) and session titles (matching sessions only)', () => {
    const workspaceHit = searchRecentWorkspaces(rows, 'alpha')
    expect(workspaceHit.map(item => item.node.workspaceId)).toEqual([W('alpha'), W('beta')])
    expect(workspaceHit[0]?.workspaceMatch).toBe(true)
    expect(workspaceHit[0]?.sessions.map(session => session.id)).toEqual(['s1', 's2'])
    expect(workspaceHit[1]?.workspaceMatch).toBe(false)
    expect(workspaceHit[1]?.sessions.map(session => session.id)).toEqual(['s3'])
  })

  it('matches paths and returns no rows when nothing matches', () => {
    expect(searchRecentWorkspaces(rows, '/projects/beta').map(item => item.node.workspaceId))
      .toEqual([W('beta')])
    expect(searchRecentWorkspaces(rows, '不存在')).toEqual([])
  })
})

describe('workspaceStatusChips', () => {
  it('buckets visible sessions into ordered nonzero chips', () => {
    const base = new Date(2026, 11, 17, 10, 0, 0).getTime()
    const sessions = sessionState([
      summary('s-approval', '审批', base),
      summary('s-escalation', '提权', base),
      summary('s-question', '提问', base),
      summary('s-plan', '计划', base),
      { ...summary('s-running', '运行', base), running: true },
      summary('s-done', '完成', base),
      summary('s-failed', '失败', base),
      summary('s-idle', '空闲', base),
      { ...summary('s-blank', '空白', base), blank: true, running: true },
    ])
    const snapshot: SessionStatusSnapshot = new Map<SessionId, SessionStatus>([
      [S('s-approval'), {
        running: false,
        pendingInteraction: { key: 'approval:1', kind: 'approval', sessionId: S('s-approval') },
        completionUnread: false,
        completionFailed: false,
      }],
      [S('s-escalation'), {
        running: false,
        pendingInteraction: {
          key: 'approval:2',
          kind: 'approval',
          sessionId: S('s-escalation'),
          reason: 'escalate sandbox to workspace-write: fixture',
        },
        completionUnread: false,
        completionFailed: false,
      }],
      [S('s-question'), {
        running: false,
        pendingInteraction: { key: 'question:1', kind: 'question', sessionId: S('s-question') },
        completionUnread: true,
        completionFailed: false,
      }],
      [S('s-plan'), {
        running: false,
        // The installed roster declaration only names approval/question;
        // plan-review is published by the plan package at runtime.
        pendingInteraction: {
          key: 'plan:1',
          kind: 'plan-review',
          sessionId: S('s-plan'),
        } as unknown as NonNullable<SessionStatus['pendingInteraction']>,
        completionUnread: false,
        completionFailed: false,
      }],
      [S('s-done'), {
        running: false,
        pendingInteraction: undefined,
        completionUnread: true,
        completionFailed: false,
      }],
      [S('s-failed'), {
        running: false,
        pendingInteraction: undefined,
        completionUnread: true,
        completionFailed: true,
      }],
    ])
    const rows = deriveRecentWorkspaces(
      [workspace('w', '项目', sessions.ids, base)],
      sessions,
      {},
      Infinity,
      expandedView(['w']),
      [],
      sessionStatusTableOf(snapshot),
    )
    expect(workspaceStatusChips(rows[0]!.sessions)).toEqual([
      { kind: 'approval', count: 2 },
      { kind: 'pending', count: 2 },
      { kind: 'running', count: 1 },
      { kind: 'error', count: 1 },
      { kind: 'done', count: 1 },
    ])
  })

  it('returns no chips for idle or empty workspaces', () => {
    expect(workspaceStatusChips([])).toEqual([])
    const base = new Date(2026, 11, 17, 10, 0, 0).getTime()
    const sessions = sessionState([summary('s-idle', '空闲', base)])
    const rows = deriveRecentWorkspaces(
      [workspace('w', '项目', sessions.ids, base)],
      sessions,
      {},
      Infinity,
      expandedView(['w']),
    )
    expect(workspaceStatusChips(rows[0]!.sessions)).toEqual([])
  })
})
