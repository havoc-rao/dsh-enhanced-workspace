/**
 * The complete recents panel's "all workspaces" view: the sidebar's "All"
 * workspace list (folder tree / repo groups / flat sessions) rendered in the
 * central area with the same persisted view options (grouping, ordering,
 * archived-session filter) and the shared transient mark filter. Rows support
 * expand/collapse, opening sessions, and starting new sessions; drag/drop,
 * row menus and hover cards stay sidebar-owned.
 * @module dsh-enhanced-workspace/client/AllWorkspacesView
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconFolderOpenRegular,
  IconPlusOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GitProbeResultJSON } from '../shared/git.ts'
import {
  activeWorkspaces,
  archivedWorkspaceIdSet,
  excludeArchivedWorkspaces,
  scopeFlatRows,
  scopedWorkspaces,
} from './archive.ts'
import type { EnhancedWorkspaceBrowserProps, RecentsPanelInjected } from './contract.ts'
import { basename, collectRegisteredGitPaths, deriveRepoGroups, treeOfCwd, type GitRepoGroupDerived } from './git-model.ts'
import { deriveMarkedWorkspaceIds, filterForestByWorkspaceIds, type MarkFilter } from './mark-filter.ts'
import {
  UNGROUPED_KEY,
  REPO_GROUP_KEY_PREFIX,
  currentSessionIdOf,
  deriveFlat,
  deriveFolderForest,
  deriveWorkspaceLeaf,
  filterFlatByQuery,
  filterForestByQuery,
  sessionVisible,
  type ArchivedFilter,
  type FolderNode,
  type FolderRowNode,
  type SessionNode,
  type SessionStatusTable,
  type WorkspaceLeaf,
} from './model.ts'
import { overlayRemoteMarkers, type WorkspaceMachineMarkers } from './remote-git.ts'
import { SessionItem, StatusChips, type RecentsTranslate } from './RecentsRows.tsx'
import { SessionTodoMark } from './SessionMarks.tsx'
import type { EnhancedWorkspaceState } from './store.ts'
import css from './RecentsPanel.module.css'

/** Props of the all-workspaces view. */
export interface AllWorkspacesViewProps {
  workspaces: WorkspaceSnapshot
  sessions: SessionListState
  statuses: SessionStatusTable
  state: EnhancedWorkspaceState
  actions: EnhancedWorkspaceBrowserProps['actions']
  t: RecentsTranslate
  now: number
  query: string
  searching: boolean
  markFilter: MarkFilter
  archivedFilter: ArchivedFilter
  searchCollapsedIds: ReadonlySet<string>
  onToggleSearchCollapsed: (key: string) => void
  favoriteSet: ReadonlySet<string>
  todoSet: ReadonlySet<string>
  onOpen: (session: SessionNode) => void
  onStartSession: (workspaceId: WorkspaceId) => void
  probeGit: RecentsPanelInjected['probeGit']
  remoteGit: RecentsPanelInjected['remoteGit']
}

/** Search-collapse key of a folder row. */
const folderSearchKey = (folderId: string): string => `folder:${folderId}`
/** Search-collapse key of a workspace row. */
const workspaceSearchKey = (workspaceId: WorkspaceId | undefined): string => `workspace:${workspaceId ?? UNGROUPED_KEY}`
/** Search-collapse key of a repo group row. */
const repoSearchKey = (repoKey: string): string => `repo:${repoKey}`

/** Match one workspace against the panel query (title, path, basename, session titles, branch names). */
function workspaceMatchesQuery(
  workspace: WorkspaceView,
  sessions: SessionListState,
  gitIndex: GitProbeResultJSON | null,
  current: ReturnType<typeof currentSessionIdOf>,
  archived: ReadonlySet<SessionId>,
  archivedFilter: ArchivedFilter,
  q: string,
  defaultWorkspaceLabel: string,
): boolean {
  if (q === '') return true
  if (workspace.title.toLowerCase().includes(q) || workspace.path.toLowerCase().includes(q)) return true
  if (workspaceDisplayTitle(workspace.title, defaultWorkspaceLabel).toLowerCase().includes(q)) return true
  if (basename(workspace.path).toLowerCase().includes(q)) return true
  for (const id of workspace.sessionIds) {
    const summary = sessions.byId[id]
    if (summary === undefined || summary.blank || !sessionVisible(summary, current, archived, archivedFilter)) continue
    if (summary.displayTitle.toLowerCase().includes(q)) return true
    if (gitIndex !== null) {
      const tree = treeOfCwd(gitIndex, summary.cwd)
      if (tree?.branch?.toLowerCase().includes(q) === true || tree?.detached?.toLowerCase().includes(q) === true) return true
    }
  }
  return false
}

/** Session rows of one workspace leaf after applying the active query. */
function sessionsForDisplay(
  leaf: WorkspaceLeaf,
  query: string,
  searching: boolean,
  gitIndex: GitProbeResultJSON | null,
): readonly SessionNode[] {
  if (!searching) return leaf.sessions
  const q = query.trim().toLowerCase()
  if (q === '') return leaf.sessions
  const selfMatches = leaf.label.toLowerCase().includes(q)
    || (leaf.cwd ?? '').toLowerCase().includes(q)
    || basename(leaf.cwd ?? '').toLowerCase().includes(q)
  if (selfMatches) return leaf.sessions
  return leaf.sessions.filter((session) => {
    if (session.blank) return false
    if (session.title.toLowerCase().includes(q)) return true
    if (gitIndex === null) return false
    const tree = treeOfCwd(gitIndex, session.cwd)
    return tree?.branch?.toLowerCase().includes(q) === true || tree?.detached?.toLowerCase().includes(q) === true
  })
}

/** One expandable workspace row with its status chips and session list. */
function WorkspaceRow(props: {
  leaf: WorkspaceLeaf
  expanded: boolean
  onToggle: () => void
  sessions: readonly SessionNode[]
  favoriteSet: ReadonlySet<string>
  todoSet: ReadonlySet<string>
  now: number
  t: RecentsTranslate
  onOpen: (session: SessionNode) => void
  onStartSession: (workspaceId: WorkspaceId) => void
}): ReactNode {
  const { leaf, expanded, onToggle, sessions, favoriteSet, todoSet, now, t, onOpen, onStartSession } = props
  const label = leaf.workspaceId === undefined ? t('ungrouped') : leaf.label
  const workspaceId = leaf.workspaceId
  const hasTodo = leaf.sessions.some(session => todoSet.has(session.id))
  return (
    <li className={css.workspaceItem}>
      <div className={`${css.workspaceRow} ${leaf.containsCurrent ? css.current : ''}`}>
        <button
          type="button"
          className={css.workspaceToggle}
          aria-expanded={expanded}
          aria-label={t(expanded ? 'recentsPanelCollapse' : 'recentsPanelExpand', { name: label })}
          onClick={onToggle}
        >
          <span className={css.toggleChevron} aria-hidden="true">
            {expanded
              ? <IconChevronDownOutlineRegular size={14} />
              : <IconChevronRightOutlineRegular size={14} />}
          </span>
          <IconFolderOpenRegular size={16} className={css.folderIcon} />
          <span className={css.workspaceName}>{label}</span>
          {leaf.cwd !== undefined && (
            <span className={css.workspacePath}>{leaf.cwd}</span>
          )}
          <span className={css.workspaceMeta}>
            {hasTodo && <SessionTodoMark label={t('sessionTodo')} />}
            <StatusChips sessions={leaf.sessions} t={t} />
            <span className={css.sessionCount}>
              {t('recentsPanelSessionCount', { n: leaf.sessionCount })}
            </span>
          </span>
        </button>
        {workspaceId !== undefined && leaf.workSession === undefined && (
          <Tooltip label={t('newSessionAria', { name: label })} side="bottom" delayMs={500}>
            <button
              type="button"
              className={css.rowAction}
              aria-label={t('newSessionAria', { name: label })}
              onClick={() => { onStartSession(workspaceId) }}
            >
              <IconPlusOutlineRegular size={14} />
            </button>
          </Tooltip>
        )}
      </div>
      {expanded && (
        <ul className={css.sessionList}>
          {sessions.length === 0
            ? <li className={css.sessionEmpty}>{t('recentsPanelNoSessions')}</li>
            : sessions.map(session => (
              <SessionItem
                key={session.id}
                session={session}
                favorite={favoriteSet.has(session.id)}
                todo={todoSet.has(session.id)}
                now={now}
                t={t}
                onOpen={onOpen}
              />
            ))}
        </ul>
      )}
    </li>
  )
}

/** One expandable folder row wrapping its nested workspace/folder rows. */
function FolderRow(props: {
  node: FolderNode
  expanded: boolean
  onToggle: () => void
  t: RecentsTranslate
  children?: ReactNode
}): ReactNode {
  const { node, expanded, onToggle, t, children } = props
  return (
    <li className={css.folderItem}>
      <button
        type="button"
        className={css.folderRow}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className={css.toggleChevron} aria-hidden="true">
          {expanded
            ? <IconChevronDownOutlineRegular size={14} />
            : <IconChevronRightOutlineRegular size={14} />}
        </span>
        <IconFolderOpenRegular size={16} className={css.folderIcon} />
        <span className={css.folderName}>{node.name}</span>
        <span className={css.sessionCount}>{node.sessionCount}</span>
      </button>
      {expanded && children !== undefined && (
        <ul className={css.nestedList}>{children}</ul>
      )}
    </li>
  )
}

/** One expandable repo group row wrapping its member workspace rows. */
function RepoRow(props: {
  repo: GitRepoGroupDerived
  expanded: boolean
  onToggle: () => void
  t: RecentsTranslate
  children?: ReactNode
}): ReactNode {
  const { repo, expanded, onToggle, t, children } = props
  return (
    <li className={css.folderItem}>
      <button
        type="button"
        className={css.folderRow}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className={css.toggleChevron} aria-hidden="true">
          {expanded
            ? <IconChevronDownOutlineRegular size={14} />
            : <IconChevronRightOutlineRegular size={14} />}
        </span>
        <IconFolderOpenRegular size={16} className={css.folderIcon} />
        <span className={css.folderName}>{repo.name}</span>
        <span className={css.sessionCount}>{repo.workspaceIds.length}</span>
        <span className={css.repoBadge}>{t('groupByRepo')}</span>
      </button>
      {expanded && children !== undefined && (
        <ul className={css.nestedList}>{children}</ul>
      )}
    </li>
  )
}

/**
 * Render the all-workspaces list in the panel's central area.
 */
export function AllWorkspacesView(props: AllWorkspacesViewProps): ReactNode {
  const {
    workspaces, sessions, statuses, state, actions, t, now, query, searching,
    markFilter, archivedFilter, searchCollapsedIds, onToggleSearchCollapsed,
    favoriteSet, todoSet, onOpen, onStartSession, probeGit, remoteGit,
  } = props
  const archivedIds = useMemo(() => archivedWorkspaceIdSet(state), [state.archivedWorkspaceIds, state.missingWorkspaceIds])
  const activeList = useMemo(() => activeWorkspaces(workspaces.items, archivedIds), [workspaces.items, archivedIds])
  const archivedList = useMemo(
    () => scopedWorkspaces(workspaces.items, archivedIds, 'archived'),
    [workspaces.items, archivedIds],
  )
  const scopedList = markFilter === 'archived' ? archivedList : activeList
  const markedWorkspaceIds = useMemo(
    () => deriveMarkedWorkspaceIds(markFilter, scopedList, sessions, workspaces.archivedSessionIds, state),
    [markFilter, scopedList, sessions, workspaces.archivedSessionIds, state.todoSessionIds, state.favoriteSessionIds],
  )
  // Pre-expand every workspace in the derived view so each leaf carries its
  // visible sessions (status chips, search, and expansion share that list);
  // the rendered expansion reads the store or the search override below.
  const view = useMemo(() => ({
    folderExpansion: state.folderExpansion,
    groupExpansion: {
      ...Object.fromEntries(scopedList.map(workspace => [workspace.workspaceId, true])),
      [UNGROUPED_KEY]: true,
    },
    archivedFilter,
    orderBy: state.orderBy,
    sessionOrderBy: state.sessionOrderByAccount,
    ungroupedLabel: t('ungrouped'),
    defaultWorkspaceLabel: t('defaultWorkspaceName'),
    ...(state.workRoot === undefined ? {} : { workRoot: state.workRoot }),
  }), [state.folderExpansion, state.orderBy, state.sessionOrderByAccount, scopedList, archivedFilter, state.workRoot, t])
  const forest = useMemo(
    () => deriveFolderForest(sessions, workspaces.items, state.folders, workspaces.archivedSessionIds, view, statuses),
    [sessions, workspaces.items, state.folders, workspaces.archivedSessionIds, view, statuses],
  )
  const scopedIds = useMemo(
    () => new Set<string>(scopedList.map(workspace => workspace.workspaceId)),
    [scopedList],
  )
  const scopedForest = useMemo(
    () => markFilter === 'archived'
      ? filterForestByWorkspaceIds(forest, scopedIds)
      : excludeArchivedWorkspaces(forest, archivedIds),
    [forest, scopedIds, archivedIds, markFilter],
  )
  const markedForest = useMemo(
    () => filterForestByWorkspaceIds(scopedForest, markedWorkspaceIds),
    [scopedForest, markedWorkspaceIds],
  )
  const filteredForest = useMemo(
    () => searching
      ? filterForestByQuery(markedForest, sessions, workspaces.items, query, workspaces.archivedSessionIds, archivedFilter)
      : markedForest,
    [searching, markedForest, sessions, workspaces.items, query, workspaces.archivedSessionIds, archivedFilter],
  )
  const archivedWorkspaceSessionIds = useMemo(
    () => new Set<string>(archivedList.flatMap(workspace => workspace.sessionIds)),
    [archivedList],
  )
  const flat = useMemo(
    () => scopeFlatRows(
      deriveFlat(sessions, workspaces.archivedSessionIds, statuses, archivedFilter),
      archivedWorkspaceSessionIds,
      markFilter === 'archived',
    ),
    [sessions, workspaces.archivedSessionIds, statuses, archivedFilter, archivedWorkspaceSessionIds, markFilter],
  )
  const markedFlat = useMemo(() => {
    if (markedWorkspaceIds === undefined) return flat
    const sessionIds = new Set(
      scopedList.filter(workspace => markedWorkspaceIds.has(workspace.workspaceId))
        .flatMap(workspace => workspace.sessionIds),
    )
    return flat.filter(session => sessionIds.has(session.id))
  }, [flat, markedWorkspaceIds, scopedList])
  const filteredFlat = useMemo(
    () => searching ? filterFlatByQuery(markedFlat, query) : markedFlat,
    [searching, markedFlat, query],
  )

  // Git probe for the repo-grouped view (local probe + remote-mirror markers).
  const repoMode = state.groupBy === 'repo'
  const [gitProbe, setGitProbe] = useState<GitProbeResultJSON | null>(null)
  const [gitMarkers, setGitMarkers] = useState<WorkspaceMachineMarkers>(() => new Map())
  const gitPathsKey = useMemo(
    () => JSON.stringify(collectRegisteredGitPaths(scopedList, sessions.byId).sort()),
    [scopedList, sessions.byId],
  )
  const gitPaths = useMemo<string[]>(() => JSON.parse(gitPathsKey), [gitPathsKey])
  useEffect(() => {
    if (!repoMode) return
    const request = new AbortController()
    if (gitPaths.length === 0) {
      setGitProbe(null)
      setGitMarkers(new Map())
      return () => { request.abort() }
    }
    void probeGit(gitPaths).then((result) => {
      if (!request.signal.aborted) setGitProbe(result)
    })
    void remoteGit.fetchMarkers(gitPaths, request.signal).then((result) => {
      if (!request.signal.aborted) setGitMarkers(result)
    }, () => undefined)
    return () => { request.abort() }
  }, [repoMode, gitPaths, probeGit, remoteGit])
  const gitIndex = useMemo(
    () => overlayRemoteMarkers(gitProbe, gitMarkers, gitPaths),
    [gitProbe, gitMarkers, gitPaths],
  )

  const current = currentSessionIdOf(sessions)
  const archivedSessionSet = useMemo(
    () => new Set<SessionId>(workspaces.archivedSessionIds),
    [workspaces.archivedSessionIds],
  )
  const archivedOnlyIds = useMemo(() => archivedFilter === 'only'
    ? new Set(workspaces.items
      .filter(workspace => workspace.sessionIds.some(id => {
        const summary = sessions.byId[id]
        return summary !== undefined && sessionVisible(summary, current, archivedSessionSet, archivedFilter)
      }))
      .map(workspace => workspace.workspaceId))
    : undefined, [archivedFilter, workspaces.items, sessions, current, archivedSessionSet])
  const workspaceById = useMemo(
    () => new Map(workspaces.items.map(workspace => [workspace.workspaceId, workspace])),
    [workspaces.items],
  )
  const repoView = useMemo(() => {
    if (!repoMode) return undefined
    const q = query.trim().toLowerCase()
    const candidates = scopedList.filter(workspace =>
      (markedWorkspaceIds === undefined || markedWorkspaceIds.has(workspace.workspaceId))
      && (archivedOnlyIds === undefined || archivedOnlyIds.has(workspace.workspaceId)))
    const matches = (workspace: WorkspaceView): boolean =>
      workspaceMatchesQuery(workspace, sessions, gitIndex, current, archivedSessionSet, archivedFilter, q, t('defaultWorkspaceName'))
    if (gitIndex === null) {
      return {
        repos: [] as GitRepoGroupDerived[],
        nogit: candidates.filter(matches).map(workspace => workspace.workspaceId),
      }
    }
    const { repos, nogit } = deriveRepoGroups(gitIndex, candidates)
    const visibleRepos = repos
      .map(repo => {
        const repoMatches = q === '' || repo.name.toLowerCase().includes(q)
        return {
          ...repo,
          workspaceIds: repo.workspaceIds.filter((id) => {
            if (repoMatches) return true
            const workspace = workspaceById.get(id)
            return workspace !== undefined && matches(workspace)
          }),
        }
      })
      .filter(repo => repo.workspaceIds.length > 0 || (q !== '' && repo.name.toLowerCase().includes(q)))
    return { repos: visibleRepos, nogit: nogit.filter((id) => {
      const workspace = workspaceById.get(id)
      return workspace !== undefined && matches(workspace)
    }) }
  }, [
    repoMode, query, scopedList, markedWorkspaceIds, archivedOnlyIds, sessions, gitIndex,
    current, archivedSessionSet, archivedFilter, workspaceById,
  ])

  const displayExpanded = (searchKey: string, fallback: boolean): boolean =>
    searching ? !searchCollapsedIds.has(searchKey) : fallback
  const toggleSearchOr = (searchKey: string, fallback: boolean, toggle: () => void): void => {
    if (searching) onToggleSearchCollapsed(searchKey)
    else toggle()
  }

  const renderWorkspace = (
    leaf: WorkspaceLeaf,
    searchKey: string,
    fallbackExpanded: boolean,
    showAllSessions = false,
  ): ReactNode => {
    const expanded = displayExpanded(searchKey, fallbackExpanded)
    return (
      <WorkspaceRow
        key={leaf.key}
        leaf={leaf}
        expanded={expanded}
        onToggle={() => {
          toggleSearchOr(searchKey, fallbackExpanded, () => {
            if (leaf.workspaceId === undefined) actions.setGroupExpanded(UNGROUPED_KEY, !fallbackExpanded)
            else actions.setGroupExpanded(leaf.workspaceId, !fallbackExpanded)
          })
        }}
        sessions={showAllSessions ? leaf.sessions : sessionsForDisplay(leaf, query, searching, gitIndex)}
        favoriteSet={favoriteSet}
        todoSet={todoSet}
        now={now}
        t={t}
        onOpen={onOpen}
        onStartSession={onStartSession}
      />
    )
  }

  const renderRows = (rows: readonly FolderRowNode[]): ReactNode => rows.map((row) => {
    if (row.kind === 'folder') {
      const node = row.node
      const searchKey = folderSearchKey(node.folderId)
      const expanded = displayExpanded(searchKey, node.expanded)
      return (
        <FolderRow
          key={node.folderId}
          node={node}
          expanded={expanded}
          onToggle={() => {
            toggleSearchOr(searchKey, node.expanded, () => {
              actions.setFolderExpanded(node.folderId, !node.expanded)
            })
          }}
          t={t}
        >
          {renderRows(node.rows)}
        </FolderRow>
      )
    }
    const leaf = row.leaf
    const searchKey = workspaceSearchKey(leaf.workspaceId)
    return renderWorkspace(leaf, searchKey, leaf.workspaceId !== undefined && state.groupExpansion[leaf.workspaceId] === true)
  })

  const renderRepoWorkspace = (workspaceId: WorkspaceId, showAllSessions = false): ReactNode => {
    const workspace = workspaceById.get(workspaceId)
    if (workspace === undefined) return null
    const leaf = deriveWorkspaceLeaf(sessions, workspace, workspaces.archivedSessionIds, view, statuses)
    const searchKey = workspaceSearchKey(workspaceId)
    return renderWorkspace(leaf, searchKey, state.groupExpansion[workspaceId] === true, showAllSessions)
  }

  const totalWorkspaces = activeList.length + archivedList.length
  const treeEmpty = filteredForest.topRows.length === 0 && filteredForest.ungrouped === undefined
  const repoEmpty = repoView !== undefined && repoView.repos.length === 0 && repoView.nogit.length === 0
  const flatEmpty = filteredFlat.length === 0
  const empty = state.groupBy === 'flat'
    ? flatEmpty
    : state.groupBy === 'repo'
      ? repoEmpty
      : treeEmpty
  if (empty) {
    const message = totalWorkspaces === 0
      ? t('recentsPanelEmpty')
      : searching
        ? t('recentsPanelNoResults')
        : markFilter === 'archived'
          ? t('archivedEmpty')
          : archivedFilter === 'only'
            ? t('archivedSessionsEmpty')
            : t('recentsPanelFilterEmpty')
    return <div className={css.empty}>{message}</div>
  }

  if (state.groupBy === 'flat') {
    return (
      <ul className={css.flatList}>
        {filteredFlat.map(session => (
          <SessionItem
            key={session.id}
            session={session}
            favorite={favoriteSet.has(session.id)}
            todo={todoSet.has(session.id)}
            now={now}
            t={t}
            onOpen={onOpen}
          />
        ))}
      </ul>
    )
  }

  if (repoView !== undefined) {
    return (
      <ul className={css.treeList}>
        {repoView.repos.map((repo) => {
          const repoKey = `${REPO_GROUP_KEY_PREFIX}${repo.repoKey}`
          const searchKey = repoSearchKey(repo.repoKey)
          const expanded = displayExpanded(searchKey, state.groupExpansion[repoKey] === true)
          return (
            <RepoRow
              key={repo.repoKey}
              repo={repo}
              expanded={expanded}
              onToggle={() => {
                toggleSearchOr(searchKey, state.groupExpansion[repoKey] === true, () => {
                  actions.setGroupExpanded(repoKey, !(state.groupExpansion[repoKey] === true))
                })
              }}
              t={t}
            >
              {repo.workspaceIds.map(workspaceId => renderRepoWorkspace(
                workspaceId,
                query.trim() !== '' && repo.name.toLowerCase().includes(query.trim().toLowerCase()),
              ))}
            </RepoRow>
          )
        })}
        {repoView.nogit.map(workspaceId => renderRepoWorkspace(workspaceId))}
      </ul>
    )
  }

  return (
    <ul className={css.treeList}>
      {renderRows(filteredForest.topRows)}
      {filteredForest.ungrouped !== undefined
        && renderWorkspace(
          filteredForest.ungrouped,
          workspaceSearchKey(undefined),
          state.groupExpansion[UNGROUPED_KEY] === true,
        )}
    </ul>
  )
}
