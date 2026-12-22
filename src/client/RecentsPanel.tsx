/**
 * Complete recency list shown in the central (chat) area through the
 * plugin-owned `main` panel key. It reuses the sidebar's recency derivation
 * without the five-row budget: every active Workspace sorted by the same
 * score, grouped by calendar day, with a local search over Workspace titles,
 * paths, and visible Session titles. The header shares the sidebar's view
 * options (grouping / ordering / archived filter / mark filter) and can
 * switch to the sidebar's "All" workspace tree. Opening a Session/Workspace
 * uses the shared navigation actions, which reveal the Conversation panel
 * again.
 * @module dsh-enhanced-workspace/client/RecentsPanel
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconFolderOpenRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  GlobalStandardProps,
  InjectFace,
  PropsLocale,
  PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { AllWorkspacesView } from './AllWorkspacesView.tsx'
import { activeWorkspaces, archivedWorkspaceIdSet, scopedWorkspaces } from './archive.ts'
import type { RecentsPanelInjected } from './contract.ts'
import { NS, type EnhancedWorkspaceKey } from './locales.ts'
import { deriveMarkedWorkspaceIds, type MarkFilter } from './mark-filter.ts'
import {
  deriveChatScope,
  deriveRecentWorkspaces,
  groupRecentWorkspaces,
  recentGroupKey,
  searchRecentWorkspaces,
  sessionStatusTableOf,
  type RecentsTimeBucket,
  type SessionNode,
} from './model.ts'
import { relativeTimeLabel, SessionItem, StatusChips } from './RecentsRows.tsx'
import { SessionTodoMark } from './SessionMarks.tsx'
import type { createEnhancedWorkspaceStore } from './store.ts'
import { ViewOptionsMenu } from './ViewOptionsMenu.tsx'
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

/** Short label of the active workspace mark filter. */
function markFilterLabel(filter: MarkFilter, t: RecentsPanelProps['t']): string {
  switch (filter) {
    case 'todo': return t('markFilterTodo')
    case 'favorite': return t('markFilterFavorite')
    case 'archived': return t('markFilterArchived')
    default: return t('markFilterAll')
  }
}

/**
 * Complete recently-used Workspaces panel (central area). All active
 * Workspaces are ranked by the sidebar's recency score; rows are grouped by
 * calendar day and filtered by a local search. The header carries the shared
 * view-options menu and a switch to the sidebar's "All" workspace tree.
 */
export function RecentsPanel({
  useWorkspaces,
  useSessions,
  useSessionStatus,
  useStore,
  actions,
  t,
  open,
  startSession,
  closeRecents,
  viewState,
  probeGit,
  remoteGit,
}: RecentsPanelProps): ReactNode {
  const workspaces = useWorkspaces(identity)
  const sessions = useSessions(identity)
  const state = useStore(identity)
  const statuses = sessionStatusTableOf(
    useSessionStatus(identity),
    state.completionReadAtById,
    sessions,
  )
  const shared = useSyncExternalStore(viewState.subscribe, viewState.getSnapshot, viewState.getSnapshot)
  const markFilter = shared.markFilter
  const panelView = shared.panelView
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
  // Hide chat workspaces from project views, but keep the actual archive
  // account separate so an archived chat workspace can still be recovered.
  const excludedIds = useMemo(
    () => new Set([...archivedIds, ...deriveChatScope(workspaces.items, state.workRoot).workspaceIds]),
    [archivedIds, workspaces.items, state.workRoot],
  )
  const activeList = useMemo(
    () => activeWorkspaces(workspaces.items, excludedIds),
    [workspaces.items, excludedIds],
  )
  const archivedList = useMemo(
    () => scopedWorkspaces(workspaces.items, archivedIds, 'archived'),
    [workspaces.items, archivedIds],
  )
  const scopedList = markFilter === 'archived' ? archivedList : activeList
  const markedWorkspaceIds = useMemo(
    () => deriveMarkedWorkspaceIds(markFilter, scopedList, sessions, workspaces.archivedSessionIds, state),
    [markFilter, scopedList, sessions, workspaces.archivedSessionIds, state.todoSessionIds, state.favoriteSessionIds],
  )
  const filteredRecentsList = useMemo(
    () => markedWorkspaceIds === undefined
      ? scopedList
      : scopedList.filter(workspace => markedWorkspaceIds.has(workspace.workspaceId)),
    [scopedList, markedWorkspaceIds],
  )
  // The panel renders its own expansion state, so populate every leaf's
  // session list up front instead of borrowing the sidebar's expansion keys.
  const recentsView = useMemo(
    () => ({
      folderExpansion: state.folderExpansion,
      groupExpansion: Object.fromEntries(
        filteredRecentsList.map(workspace => [recentGroupKey(workspace.workspaceId), true]),
      ),
      archivedFilter,
      orderBy: state.orderBy,
      sessionOrderBy: state.sessionOrderByAccount,
      ungroupedLabel: t('ungrouped'),
      defaultWorkspaceLabel: t('defaultWorkspaceName'),
      ...(state.workRoot === undefined ? {} : { workRoot: state.workRoot }),
    }),
    [
      state.folderExpansion,
      filteredRecentsList,
      archivedFilter,
      state.orderBy,
      state.sessionOrderByAccount,
      state.workRoot,
      t,
    ],
  )
  const rows = useMemo(
    () => deriveRecentWorkspaces(
      filteredRecentsList,
      sessions,
      state.recentTouchById,
      Infinity,
      recentsView,
      workspaces.archivedSessionIds,
      statuses,
    ),
    [filteredRecentsList, sessions, state.recentTouchById, recentsView, workspaces.archivedSessionIds, statuses],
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

  const toggleSearchCollapsed = (key: string): void => {
    setSearchCollapsedIds(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const toggleExpandedId = (key: string): void => {
    setExpandedIds(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const toggleExpanded = (key: string): void => {
    if (searching) {
      toggleSearchCollapsed(key)
      return
    }
    toggleExpandedId(key)
  }
  const openSession = (session: SessionNode): void => {
    if (!session.archived) open(session.id)
  }

  const totalWorkspaces = activeList.length + archivedList.length
  const allSubtitleCount = markedWorkspaceIds === undefined
    ? scopedList.length
    : scopedList.filter(workspace => markedWorkspaceIds.has(workspace.workspaceId)).length
  const title = panelView === 'all' ? t('markFilterAll') : t('recents')
  const subtitle = panelView === 'all'
    ? t('recentsPanelAllSubtitle', { n: allSubtitleCount })
    : t('recentsPanelSubtitle', { n: searched.length })
  const recentsEmptyMessage = rows.length === 0
    ? totalWorkspaces === 0
      ? t('recentsPanelEmpty')
      : searching
        ? t('recentsPanelNoResults')
        : markFilter === 'archived'
          ? t('archivedEmpty')
          : t('recentsPanelFilterEmpty')
    : searched.length === 0
      ? t('recentsPanelNoResults')
      : undefined

  return (
    <section className={css.panel} aria-label={t('recents')}>
      <div className={css.inner}>
        <header className={css.header}>
          <div className={css.headerRow}>
            <div className={css.lead}>
              <button
                type="button"
                className={css.backButton}
                onClick={closeRecents}
                title={t('recentsPanelBackHint')}
              >
                <IconChevronLeftOutlineRegular size={16} />
                <span>{t('recentsPanelBack')}</span>
              </button>
              <span className={css.headerDivider} aria-hidden="true" />
              <div className={css.heading}>
                <h1 className={css.title}>{title}</h1>
                <p className={css.subtitle}>{subtitle}</p>
              </div>
            </div>
            <div className={css.controls}>
              <div className={css.viewSwitch} role="group" aria-label={t('recentsPanelViewAria')}>
                <button
                  type="button"
                  className={`${css.viewSwitchButton} ${panelView === 'recents' ? css.viewSwitchActive : ''}`}
                  aria-pressed={panelView === 'recents'}
                  onClick={() => { viewState.setPanelView('recents') }}
                >
                  {t('recents')}
                </button>
                <button
                  type="button"
                  className={`${css.viewSwitchButton} ${panelView === 'all' ? css.viewSwitchActive : ''}`}
                  aria-pressed={panelView === 'all'}
                  onClick={() => { viewState.setPanelView('all') }}
                >
                  {t('markFilterAll')}
                </button>
              </div>
              <div className={css.searchGroup}>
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
                <div className={css.viewOptionsSlot}>
                  <ViewOptionsMenu
                    groupBy={state.groupBy}
                    orderBy={state.orderBy}
                    markFilter={markFilter}
                    archivedFilter={archivedFilter}
                    onMarkFilterPick={viewState.setMarkFilter}
                    onArchivedFilterPick={filter => actions.setArchivedFilter(filter)}
                    onGroupPick={mode => actions.setGroupBy(mode)}
                    onOrderPick={mode => actions.setOrderBy(mode)}
                    showLayout={panelView === 'all'}
                    t={t}
                  />
                </div>
              </div>
            </div>
          </div>
          {(markFilter !== 'all' || archivedFilter !== 'default') && (
            <div className={css.activeFilters}>
              {markFilter !== 'all' && (
                <button
                  type="button"
                  className={css.filterChip}
                  title={t('recentsPanelClearMarkFilter')}
                  onClick={() => { viewState.setMarkFilter('all') }}
                >
                  <span>{markFilterLabel(markFilter, t)}</span>
                  <IconCloseOutlineRegular size={12} />
                </button>
              )}
              {archivedFilter !== 'default' && (
                <button
                  type="button"
                  className={css.filterChip}
                  title={t('recentsPanelClearArchivedFilter')}
                  onClick={() => { actions.setArchivedFilter('default') }}
                >
                  <span>{archivedFilter === 'only' ? t('archivedFilterOnly') : t('archivedFilterShow')}</span>
                  <IconCloseOutlineRegular size={12} />
                </button>
              )}
            </div>
          )}
        </header>
        <div className={css.scroll}>
          {panelView === 'all'
            ? (
              <AllWorkspacesView
                workspaces={workspaces}
                scopedList={scopedList}
                excludedIds={excludedIds}
                totalWorkspaces={totalWorkspaces}
                markedWorkspaceIds={markedWorkspaceIds}
                sessions={sessions}
                statuses={statuses}
                state={state}
                t={t}
                now={now}
                query={query}
                searching={searching}
                markFilter={markFilter}
                archivedFilter={archivedFilter}
                searchCollapsedIds={searchCollapsedIds}
                onToggleSearchCollapsed={toggleSearchCollapsed}
                expandedIds={expandedIds}
                onToggleExpanded={toggleExpandedId}
                favoriteSet={favoriteSet}
                todoSet={todoSet}
                onOpen={openSession}
                onStartSession={startSession}
                probeGit={probeGit}
                remoteGit={remoteGit}
              />
            )
            : recentsEmptyMessage !== undefined
              ? <div className={css.empty}>{recentsEmptyMessage}</div>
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
                                <StatusChips sessions={node.sessions} t={t} />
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
                            {workspaceId !== undefined && node.workSession === undefined && (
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
