/**
 * Complete recency list shown in the central (chat) area through the
 * plugin-owned `main` panel key. It reuses the sidebar's recency derivation
 * without the five-row budget: every active Workspace sorted by the same
 * score, grouped by calendar day, with a local search over Workspace titles,
 * paths, and visible Session titles. Opening a Session/Workspace uses the
 * shared navigation actions, which reveal the Conversation panel again.
 * @module dsh-enhanced-workspace/client/RecentsPanel
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconFolderOpenRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  StateDot,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StateDotState, TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  GlobalStandardProps,
  InjectFace,
  PropsLocale,
  PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { activeWorkspaces, archivedWorkspaceIdSet } from './archive.ts'
import type { RecentsPanelInjected } from './contract.ts'
import { workspaceStatusLabel } from './HoverCards.tsx'
import { NS, type EnhancedWorkspaceKey } from './locales.ts'
import {
  deriveRecentWorkspaces,
  groupRecentWorkspaces,
  recentGroupKey,
  relativeTime,
  searchRecentWorkspaces,
  sessionStatusDot,
  sessionStatusTableOf,
  workspaceStatusChips,
  type RecentsTimeBucket,
  type SessionNode,
  type WorkspaceStatusChipKind,
} from './model.ts'
import { SessionFavoriteHeart, SessionTodoMark } from './SessionMarks.tsx'
import type { createEnhancedWorkspaceStore } from './store.ts'
import css from './RecentsPanel.module.css'

/** Full props of the complete recents panel (main slot occupant). */
export type RecentsPanelProps =
  & GlobalStandardProps
  & PropsStore<ReturnType<typeof createEnhancedWorkspaceStore>>
  & InjectFace<RecentsPanelInjected>
  & PropsLocale<typeof NS>

/** Stable selector identity for the framework hook cache. */
const identity = <T,>(snapshot: T): T => snapshot

/** Calendar bucket → locale key. */
const BUCKET_KEYS: Readonly<Record<RecentsTimeBucket, EnhancedWorkspaceKey>> = {
  today: 'recentsPanelToday',
  yesterday: 'recentsPanelYesterday',
  week: 'recentsPanelWeek',
  earlier: 'recentsPanelEarlier',
}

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
function relativeTimeLabel(
  updatedAt: number,
  now: number,
  t: RecentsPanelProps['t'],
): string {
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
function statusChipTitle(kind: WorkspaceStatusChipKind, count: number, t: RecentsPanelProps['t']): string {
  if (kind === 'approval') {
    return t(count === 1 ? 'workspaceSessionsApprovalOne' : 'workspaceSessionsApprovalOther', { n: count })
  }
  const dot: StateDotState = kind === 'running' ? 'ongoing' : kind === 'pending' ? 'warning' : kind
  return workspaceStatusLabel(dot, count, t)
}

/** Session-row status dot label (same mapping as the sidebar's session rows). */
function sessionDotLabel(session: SessionNode, dot: StateDotState, t: RecentsPanelProps['t']): string {
  if (dot === 'warning') {
    return session.pendingInteraction === 'escalation'
      ? t('sessionStatusEscalation')
      : t('sessionStatusWarning')
  }
  if (dot === 'ongoing') return t('sessionStatusOngoing')
  if (dot === 'error') return t('sessionStatusFailed')
  return t('sessionStatusDone')
}

/** One session row inside an expanded workspace group. */
function SessionItem(props: {
  session: SessionNode
  favorite: boolean
  todo: boolean
  now: number
  t: RecentsPanelProps['t']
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

/**
 * Complete recently-used Workspaces panel (central area). All active
 * Workspaces are ranked by the sidebar's recency score; rows are grouped by
 * calendar day and filtered by a local search.
 */
export function RecentsPanel({
  useWorkspaces,
  useSessions,
  useSessionStatus,
  useStore,
  t,
  open,
  startSession,
  closeRecents,
}: RecentsPanelProps): ReactNode {
  const workspaces = useWorkspaces(identity)
  const sessions = useSessions(identity)
  const state = useStore(identity)
  const statuses = sessionStatusTableOf(
    useSessionStatus(identity),
    state.completionReadAtById,
    sessions,
  )
  const [query, setQuery] = useState('')
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [searchCollapsedIds, setSearchCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [now, setNow] = useState(() => Date.now())
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeRecents()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [closeRecents])

  const archivedFilter = state.archivedFilter ?? 'default'
  const archivedIds = useMemo(
    () => archivedWorkspaceIdSet(state),
    [state.archivedWorkspaceIds, state.missingWorkspaceIds],
  )
  const activeList = useMemo(
    () => activeWorkspaces(workspaces.items, archivedIds),
    [workspaces.items, archivedIds],
  )
  // The panel renders its own expansion state, so populate every leaf's
  // session list up front instead of borrowing the sidebar's expansion keys.
  const recentsView = useMemo(
    () => ({
      folderExpansion: state.folderExpansion,
      groupExpansion: Object.fromEntries(
        activeList.map(workspace => [recentGroupKey(workspace.workspaceId), true]),
      ),
      archivedFilter,
      orderBy: state.orderBy,
      sessionOrderBy: state.sessionOrderByAccount,
    }),
    [
      state.folderExpansion,
      activeList,
      archivedFilter,
      state.orderBy,
      state.sessionOrderByAccount,
    ],
  )
  const rows = useMemo(
    () => deriveRecentWorkspaces(
      activeList,
      sessions,
      state.recentTouchById,
      Infinity,
      recentsView,
      workspaces.archivedSessionIds,
      statuses,
    ),
    [activeList, sessions, state.recentTouchById, recentsView, workspaces.archivedSessionIds, statuses],
  )
  const searching = query.trim().length > 0
  const searched = useMemo(() => searchRecentWorkspaces(rows, query), [rows, query])
  const searchByKey = useMemo(
    () => new Map(searched.map(item => [item.node.key, item] as const)),
    [searched],
  )
  const groups = useMemo(
    () => groupRecentWorkspaces(searched.map(item => item.node), now),
    [searched, now],
  )
  const todoSet = useMemo(() => new Set(state.todoSessionIds ?? []), [state.todoSessionIds])
  const favoriteSet = useMemo(() => new Set(state.favoriteSessionIds ?? []), [state.favoriteSessionIds])

  const toggleExpanded = (key: string): void => {
    if (searching) {
      setSearchCollapsedIds(previous => {
        const next = new Set(previous)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
      return
    }
    setExpandedIds(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const openSession = (session: SessionNode): void => {
    if (!session.archived) open(session.id)
  }

  return (
    <section className={css.panel} aria-label={t('recents')}>
      <div className={css.inner}>
        <header className={css.header}>
          <button
            type="button"
            className={css.backButton}
            onClick={closeRecents}
            title={t('recentsPanelBackHint')}
          >
            <IconChevronLeftOutlineRegular size={16} />
            <span>{t('recentsPanelBack')}</span>
          </button>
          <div className={css.titleRow}>
            <div className={css.heading}>
              <h1 className={css.title}>{t('recents')}</h1>
              <p className={css.subtitle}>{t('recentsPanelSubtitle', { n: searched.length })}</p>
            </div>
            <div className={css.searchField}>
              <IconSearchOutlineRegular className={css.searchIcon} size={16} />
              <input
                ref={searchRef}
                className={css.searchInput}
                type="search"
                value={query}
                onChange={event => {
                  // A new query re-expands every matching row (collapse state is per query).
                  setQuery(event.target.value)
                  setSearchCollapsedIds(new Set())
                }}
                placeholder={t('recentsPanelSearchPlaceholder')}
                aria-label={t('recentsPanelSearchAria')}
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className={`${css.searchClear} ${query === '' ? css.searchClearHidden : ''}`}
                aria-label={t('recentsPanelClearSearch')}
                tabIndex={query === '' ? -1 : 0}
                onClick={() => {
                  setQuery('')
                  setSearchCollapsedIds(new Set())
                  searchRef.current?.focus()
                }}
              >
                <IconCloseOutlineRegular size={12} />
              </button>
            </div>
          </div>
        </header>
        <div className={css.scroll}>
          {rows.length === 0
            ? <div className={css.empty}>{t('recentsPanelEmpty')}</div>
            : searched.length === 0
              ? <div className={css.empty}>{t('recentsPanelNoResults')}</div>
              : groups.map(group => (
                <section key={group.bucket} className={css.group} aria-label={t(BUCKET_KEYS[group.bucket])}>
                  <h2 className={css.groupTitle}>
                    <span>{t(BUCKET_KEYS[group.bucket])}</span>
                    <span className={css.groupCount}>{group.rows.length}</span>
                  </h2>
                  <ul className={css.workspaceList}>
                    {group.rows.map((node) => {
                      const item = searchByKey.get(node.key)
                      const visibleSessions = item?.sessions ?? []
                      const expanded = searching
                        ? !searchCollapsedIds.has(node.key)
                        : expandedIds.has(node.key)
                      const chips = workspaceStatusChips(node.sessions)
                      const hasTodo = visibleSessions.some(session => todoSet.has(session.id))
                      const workspaceId = node.workspaceId
                      return (
                        <li key={node.key} className={css.workspaceItem}>
                          <div className={`${css.workspaceRow} ${node.containsCurrent ? css.current : ''}`}>
                            <button
                              type="button"
                              className={css.workspaceToggle}
                              aria-expanded={expanded}
                              aria-label={t(
                                expanded ? 'recentsPanelCollapse' : 'recentsPanelExpand',
                                { name: node.label },
                              )}
                              onClick={() => { toggleExpanded(node.key) }}
                            >
                              <span className={css.toggleChevron} aria-hidden="true">
                                {expanded
                                  ? <IconChevronDownOutlineRegular size={14} />
                                  : <IconChevronRightOutlineRegular size={14} />}
                              </span>
                              <IconFolderOpenRegular size={16} className={css.folderIcon} />
                              <span className={css.workspaceName}>{node.label}</span>
                              {node.cwd !== undefined && (
                                <span className={css.workspacePath}>{node.cwd}</span>
                              )}
                              <span className={css.workspaceMeta}>
                                {hasTodo && <SessionTodoMark label={t('sessionTodo')} />}
                                {chips.length > 0 && (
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
                                )}
                                <span className={css.sessionCount}>
                                  {t('recentsPanelSessionCount', { n: node.sessionCount })}
                                </span>
                                <time
                                  className={css.time}
                                  dateTime={new Date(node.updatedAt).toISOString()}
                                  title={new Date(node.updatedAt).toLocaleString()}
                                >
                                  {relativeTimeLabel(node.updatedAt, now, t)}
                                </time>
                              </span>
                            </button>
                            {workspaceId !== undefined && (
                              <Tooltip
                                label={t('newSessionAria', { name: node.label })}
                                side="bottom"
                                delayMs={500}
                              >
                                <button
                                  type="button"
                                  className={css.rowAction}
                                  aria-label={t('newSessionAria', { name: node.label })}
                                  onClick={() => { startSession(workspaceId) }}
                                >
                                  <IconPlusOutlineRegular size={14} />
                                </button>
                              </Tooltip>
                            )}
                          </div>
                          {expanded && (
                            <ul className={css.sessionList}>
                              {visibleSessions.length === 0
                                ? (
                                  <li className={css.sessionEmpty}>
                                    {t('recentsPanelNoSessions')}
                                  </li>
                                )
                                : visibleSessions.map(session => (
                                  <SessionItem
                                    key={session.id}
                                    session={session}
                                    favorite={favoriteSet.has(session.id)}
                                    todo={todoSet.has(session.id)}
                                    now={now}
                                    t={t}
                                    onOpen={openSession}
                                  />
                                ))}
                            </ul>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ))}
        </div>
        <footer className={css.footer}>{t('recentsPanelFooterHint')}</footer>
      </div>
    </section>
  )
}
