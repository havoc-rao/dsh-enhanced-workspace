/**
 * Row presentation shared by the complete recents panel's calendar list and
 * its all-workspaces (sidebar "All" tree) view: the session row, the relative
 * time label, and the workspace status-chip cluster.
 * @module dsh-enhanced-workspace/client/RecentsRows
 */

import type { ReactNode } from 'react'
import { StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StateDotState, TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { EnhancedWorkspaceBrowserProps } from './contract.ts'
import { workspaceStatusLabel } from './HoverCards.tsx'
import type { EnhancedWorkspaceKey } from './locales.ts'
import {
  relativeTime,
  sessionStatusDot,
  workspaceStatusChips,
  type SessionNode,
  type WorkspaceStatusChipKind,
} from './model.ts'
import { SessionFavoriteHeart, SessionPinMark, SessionTodoMark } from './SessionMarks.tsx'
import css from './RecentsPanel.module.css'

/** Translate seat accepted by the shared row helpers (the browser/panel locale prop). */
export type RecentsTranslate = EnhancedWorkspaceBrowserProps['t']

/** Platform Tag tone per workspace status chip. */
const CHIP_TONES: Readonly<Record<WorkspaceStatusChipKind, TagTone>> = {
  approval: 'warning',
  pending: 'warning',
  running: 'info',
  error: 'danger',
  done: 'success',
}

/** Locale key of each workspace status chip's short label. */
const CHIP_LABEL_KEYS: Readonly<Record<WorkspaceStatusChipKind, EnhancedWorkspaceKey>> = {
  approval: 'recentsChipApproval',
  pending: 'recentsChipPending',
  running: 'recentsChipRunning',
  error: 'recentsChipError',
  done: 'recentsChipDone',
}

/** Relative-time label using the same buckets as the sidebar's row timestamps. */
export function relativeTimeLabel(updatedAt: number, now: number, t: RecentsTranslate): string {
  const { unit, n } = relativeTime(updatedAt, now)
  switch (unit) {
    case 'now': return t('timeNow')
    case 'minutes': return t('timeMinutes', { n })
    case 'hours': return t('timeHours', { n })
    case 'days': return t('timeDays', { n })
    case 'months': return t('timeMonths', { n })
    case 'years': return t('timeYears', { n })
  }
}

/** Full hover description of one workspace status chip. */
function statusChipTitle(kind: WorkspaceStatusChipKind, count: number, t: RecentsTranslate): string {
  if (kind === 'approval') {
    return t(count === 1 ? 'workspaceSessionsApprovalOne' : 'workspaceSessionsApprovalOther', { n: count })
  }
  const dot: StateDotState = kind === 'running' ? 'ongoing' : kind === 'pending' ? 'warning' : kind
  return workspaceStatusLabel(dot, count, t)
}

/** Nonzero workspace status chips (待审批 / 待处理 / 运行中 / 出错 / 已完成). */
export function StatusChips(props: {
  sessions: readonly SessionNode[]
  t: RecentsTranslate
}): ReactNode {
  const { sessions, t } = props
  const chips = workspaceStatusChips(sessions)
  if (chips.length === 0) return null
  return (
    <span className={css.statusChips}>
      {chips.map(chip => (
        <span
          key={chip.kind}
          className={css.statusChip}
          data-status-chip={chip.kind}
          title={statusChipTitle(chip.kind, chip.count, t)}
        >
          <Tag tone={CHIP_TONES[chip.kind]} className={css.statusChipTag}>
            {t(CHIP_LABEL_KEYS[chip.kind])}
            <span className={css.statusChipCount}>{chip.count}</span>
          </Tag>
        </span>
      ))}
    </span>
  )
}

/** Compact workspace-row summary of its pinned sessions. */
export function PinnedCountChip({ count, t }: {
  count: number
  t: RecentsTranslate
}): ReactNode {
  if (count <= 0) return null
  return (
    <span
      className={css.pinnedCountChip}
      data-workspace-pin-count={count}
      title={t('sessionPinnedCount', { n: count })}
    >
      <SessionPinMark label={t('sessionPinned')} size={12} />
      <span>{count}</span>
    </span>
  )
}

/** Session-row status dot label (same mapping as the sidebar's session rows). */
export function sessionDotLabel(session: SessionNode, dot: StateDotState, t: RecentsTranslate): string {
  if (dot === 'warning') {
    return session.pendingInteraction === 'escalation'
      ? t('sessionStatusEscalation')
      : t('sessionStatusWarning')
  }
  if (dot === 'ongoing') return t('sessionStatusOngoing')
  if (dot === 'error') return t('sessionStatusFailed')
  return t('sessionStatusDone')
}

/** One session row (calendar-list expansion or the all-workspaces tree/flat list). */
export function SessionItem(props: {
  session: SessionNode
  favorite: boolean
  todo: boolean
  now: number
  t: RecentsTranslate
  onOpen: (session: SessionNode) => void
}): ReactNode {
  const { session, favorite, todo, now, t, onOpen } = props
  const dot = sessionStatusDot({
    pendingInteraction: session.pendingInteraction,
    running: session.running,
    runningSubagentCount: session.runningSubagentCount,
    completed: session.completed,
    failed: session.failed === true,
    blank: session.blank,
  })
  const dotLabel = dot === undefined ? undefined : sessionDotLabel(session, dot, t)
  const content = (
    <>
      <span className={css.sessionDot} aria-hidden={dot === undefined ? true : undefined}>
        {dot !== undefined && <StateDot state={dot} />}
        {dotLabel !== undefined && <span className={css.visuallyHidden}>{dotLabel}</span>}
      </span>
      <span className={css.sessionTitle}>{session.blank ? t('newSession') : session.title}</span>
      {!session.blank && session.pinned && <SessionPinMark label={t('sessionPinned')} />}
      {!session.blank && todo && <SessionTodoMark label={t('sessionTodo')} />}
      {!session.blank && favorite && <SessionFavoriteHeart label={t('sessionFavorited')} />}
      {session.archived && <span className={css.archivedBadge}>{t('sessionArchived')}</span>}
      <time
        className={css.sessionTime}
        dateTime={new Date(session.updatedAt).toISOString()}
        title={new Date(session.updatedAt).toLocaleString()}
      >
        {relativeTimeLabel(session.updatedAt, now, t)}
      </time>
    </>
  )
  if (session.archived) {
    return (
      <li>
        <div
          className={`${css.sessionRow} ${css.archived} ${session.current ? css.current : ''}`}
          aria-disabled="true"
          title={t('archivedSessionNotOpenable')}
        >
          {content}
        </div>
      </li>
    )
  }
  return (
    <li>
      <button
        type="button"
        className={`${css.sessionRow} ${session.current ? css.current : ''}`}
        onClick={() => { onOpen(session) }}
      >
        {content}
      </button>
    </li>
  )
}
