// @vitest-environment jsdom
/**
 * Component spec of the complete recents panel (main slot occupant): real
 * store engine instance, fixture Workspace/Session snapshots, and vi.fn()
 * navigation actions; asserts the user-visible behavior — all Workspaces
 * beyond the five-row sidebar budget, calendar grouping, search, expansion,
 * opening, markers, and closing.
 */
import { useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { RecentsPanel, type RecentsPanelProps } from '../src/client/RecentsPanel.tsx'
import { zh } from '../src/client/locales.ts'
import { ROOT_FOLDER_ID } from '../src/client/model.ts'
import { createEnhancedWorkspaceStore } from '../src/client/store.ts'
import type { EnhancedWorkspaceState } from '../src/client/store.ts'
import { createSharedViewState } from '../src/client/view-state.ts'
import type { GitProbeResultJSON } from '../src/shared/git.ts'

const W = (id: string): WorkspaceId => id as WorkspaceId
const S = (id: string): SessionId => id as SessionId
const NOW = new Date(2026, 11, 17, 12, 0, 0).getTime()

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

const WORKSPACES: WorkspaceView[] = [
  workspace('w-today', '今日项目', ['s-today-1', 's-today-2'], NOW - 10 * 86_400_000),
  workspace('w-yesterday', '昨日项目', ['s-yesterday'], NOW - 11 * 86_400_000),
  workspace('w-week', '本周项目', ['s-week'], NOW - 12 * 86_400_000),
  workspace('w-old-1', '更早项目 A', ['s-arch'], NOW - 20 * 86_400_000),
  workspace('w-old-2', '更早项目 B', [], NOW - 30 * 86_400_000),
  workspace('w-old-3', '更早项目 C', [], NOW - 40 * 86_400_000),
  workspace('w-old-4', '更早项目 D', [], NOW - 50 * 86_400_000),
  workspace('w-old-5', '更早项目 E', [], NOW - 60 * 86_400_000),
]
const SESSIONS: SessionSummary[] = [
  summary('s-today-1', '今日会话', NOW - 5 * 60_000),
  summary('s-today-2', 'Alpha 计划', NOW - 15 * 60_000),
  summary('s-yesterday', '昨日会话', new Date(2026, 11, 16, 9, 0, 0).getTime()),
  summary('s-week', '本周会话', new Date(2026, 11, 14, 9, 0, 0).getTime()),
  summary('s-arch', '归档会话', new Date(2026, 10, 27, 9, 0, 0).getTime()),
]
const WORKSPACES_STATE = {
  items: WORKSPACES,
  archivedSessionIds: ['s-arch'] as SessionId[],
  pinnedSessionIds: [] as SessionId[],
  phase: 'ready',
  state: 'ready',
  baselinesReady: true,
}
const SESSIONS_STATE: SessionListState = {
  ids: SESSIONS.map(session => session.id),
  byId: Object.fromEntries(SESSIONS.map(session => [session.id, session])),
  phase: 'ready',
  projectionsBySession: {},
}
const EMPTY_STATUS: SessionStatusSnapshot = new Map()

const t = ((key: string, params?: Record<string, string | number>): string => {
  const template = zh[key as keyof typeof zh]
  if (template === undefined) return key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (whole, name: string) =>
      params[name] === undefined ? whole : String(params[name]))
}) as unknown as RecentsPanelProps['t']

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let instance: ReturnType<ReturnType<typeof createEnhancedWorkspaceStore>['create']>

function click(target: Element): void {
  act(() => { target.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

function typeText(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function buttonByLabel(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.getAttribute('aria-label') === label)
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes(text) === true)
}

function menuItemByText(text: string): HTMLElement | undefined {
  return [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.textContent?.includes(text) === true)
}

function buttonByTitle(title: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.getAttribute('title') === title)
}

async function renderPanel(options: {
  sessions?: readonly SessionSummary[]
  statuses?: SessionStatusSnapshot
  probe?: GitProbeResultJSON | null
} = {}): Promise<{
  open: ReturnType<typeof vi.fn>
  startSession: ReturnType<typeof vi.fn>
  closeRecents: ReturnType<typeof vi.fn>
  viewState: ReturnType<typeof createSharedViewState>
}> {
  const sessions = options.sessions ?? SESSIONS
  const sessionsState: SessionListState = options.sessions === undefined
    ? SESSIONS_STATE
    : {
      ids: sessions.map(session => session.id),
      byId: Object.fromEntries(sessions.map(session => [session.id, session])),
      phase: 'ready',
      projectionsBySession: {},
    }
  const statuses = options.statuses ?? EMPTY_STATUS
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  instance = createEnhancedWorkspaceStore().create()
  const open = vi.fn()
  const startSession = vi.fn()
  const closeRecents = vi.fn()
  const viewState = createSharedViewState()
  const props = {
    useWorkspaces: (selector: (snapshot: typeof WORKSPACES_STATE) => unknown) => selector(WORKSPACES_STATE),
    useSessions: (selector: (snapshot: SessionListState) => unknown) => selector(sessionsState),
    useSessionStatus: (selector: (snapshot: SessionStatusSnapshot) => unknown) => selector(statuses),
    useStore: (selector: (snapshot: EnhancedWorkspaceState) => unknown) =>
      useSyncExternalStore(instance.store.subscribe, () => selector(instance.store.getSnapshot())),
    actions: instance.actions,
    viewState,
    probeGit: vi.fn(async () => options.probe ?? null),
    remoteGit: {
      fetchMarkers: vi.fn(async () => new Map()),
      refresh: vi.fn(async () => new Map()),
    },
    t,
    open,
    startSession,
    closeRecents,
  } as unknown as RecentsPanelProps
  await act(async () => {
    root.render(<RecentsPanel {...props} />)
  })
  return { open, startSession, closeRecents, viewState }
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
})

afterEach(() => {
  act(() => { root?.unmount() })
  container?.remove()
  vi.restoreAllMocks()
})

describe('RecentsPanel', () => {
  it('renders every active workspace grouped by calendar day, beyond the sidebar budget', async () => {
    await renderPanel()
    for (const name of ['今日项目', '昨日项目', '本周项目', '更早项目 A', '更早项目 B', '更早项目 C', '更早项目 D', '更早项目 E']) {
      expect(container.textContent).toContain(name)
    }
    expect([...container.querySelectorAll('h2')].map(heading => heading.textContent))
      .toEqual(['今天1', '昨天1', '过去 7 天1', '更早5'])
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    expect(input).not.toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('expands/collapses sessions from the workspace row, shows markers, and opens sessions/new sessions', async () => {
    const { open, startSession } = await renderPanel()
    act(() => {
      instance.actions.setSessionFavorite('s-today-1', true)
      instance.actions.setSessionTodo('s-today-2', true)
    })
    click(buttonByLabel('展开「今日项目」的会话')!)
    expect(container.textContent).toContain('今日会话')
    expect(container.textContent).toContain('Alpha 计划')
    expect(container.querySelector('[data-session-favorite="true"]')).not.toBeNull()
    expect(container.querySelector('[data-session-todo="true"]')).not.toBeNull()
    expect(open).not.toHaveBeenCalled()

    click(buttonByLabel('收起「今日项目」的会话')!)
    expect(container.textContent).not.toContain('今日会话')
    expect(open).not.toHaveBeenCalled()

    click(buttonByLabel('展开「今日项目」的会话')!)
    expect(container.textContent).toContain('Alpha 计划')

    click(buttonByText('Alpha 计划')!)
    expect(open).toHaveBeenCalledWith('s-today-2')
    expect(open).toHaveBeenCalledTimes(1)

    click(buttonByLabel('在「今日项目」中新建会话')!)
    expect(startSession).toHaveBeenCalledWith('w-today')

    click(buttonByLabel('展开「更早项目 B」的会话')!)
    expect(container.textContent).toContain('暂无会话')
    expect(open).toHaveBeenCalledTimes(1)
    expect(startSession).toHaveBeenCalledTimes(1)
  })

  it('leads with pinned sessions and shows the workspace pin count and marker', async () => {
    const previous = WORKSPACES_STATE.pinnedSessionIds
    WORKSPACES_STATE.pinnedSessionIds = ['s-today-2'] as SessionId[]
    try {
      await renderPanel()
      const toggle = buttonByLabel('展开「今日项目」的会话')!
      const item = toggle.closest('li')!
      expect(toggle.querySelector('[data-workspace-pin-count]')?.textContent).toContain('1')

      click(toggle)
      const sessionButtons = [...item.querySelectorAll<HTMLButtonElement>(':scope > ul button')]
      expect(sessionButtons.map(button => button.querySelector('[class*="sessionTitle"]')?.textContent))
        .toEqual(['Alpha 计划', '今日会话'])
      expect(sessionButtons[0]!.querySelector('[data-session-pin]')).not.toBeNull()
      expect(sessionButtons[1]!.querySelector('[data-session-pin]')).toBeNull()
    } finally {
      WORKSPACES_STATE.pinnedSessionIds = previous
    }
  })

  it('searches workspace titles/paths and session titles, auto-expanding matches', async () => {
    await renderPanel()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!

    typeText(input, 'Alpha')
    expect(container.textContent).toContain('今日项目')
    expect(container.textContent).toContain('Alpha 计划')
    expect(container.textContent).not.toContain('今日会话')
    expect(container.textContent).not.toContain('昨日项目')

    typeText(input, '昨日项目')
    expect(container.textContent).toContain('昨日项目')
    expect(container.textContent).toContain('昨日会话')
    expect(container.textContent).not.toContain('今日项目')

    typeText(input, '不存在')
    expect(container.textContent).toContain('没有匹配的工作区或会话')

    click(buttonByLabel('清除搜索')!)
    expect(input.value).toBe('')
    expect(container.textContent).toContain('更早项目 E')
  })

  it('closes through the back button and Escape', async () => {
    const { closeRecents } = await renderPanel()
    click(buttonByText('返回对话')!)
    expect(closeRecents).toHaveBeenCalledTimes(1)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(closeRecents).toHaveBeenCalledTimes(2)
  })

  it('renders archived sessions as non-openable rows', async () => {
    const { open } = await renderPanel()
    act(() => { instance.actions.setArchivedFilter('only') })
    click(buttonByLabel('展开「更早项目 A」的会话')!)
    expect(container.textContent).toContain('归档会话')
    const archived = container.querySelector<HTMLElement>('[aria-disabled="true"]')
    expect(archived).not.toBeNull()
    expect(archived?.getAttribute('title')).toBe('已归档的会话暂时无法查看，请取消归档后查看')
    click(archived!)
    expect(open).not.toHaveBeenCalled()
  })

  it('renders nonzero status chips per workspace row, splitting approvals from other pending states', async () => {
    const sessions = SESSIONS.map(session => session.id === S('s-yesterday')
      ? { ...session, running: true }
      : session)
    const statuses: SessionStatusSnapshot = new Map<SessionId, SessionStatus>([
      [S('s-today-1'), {
        running: false,
        pendingInteraction: { key: 'approval:1', kind: 'approval', sessionId: S('s-today-1') },
        completionUnread: false,
        completionFailed: false,
      }],
      [S('s-today-2'), {
        running: false,
        pendingInteraction: undefined,
        completionUnread: true,
        completionFailed: false,
      }],
      [S('s-week'), {
        running: false,
        pendingInteraction: undefined,
        completionUnread: true,
        completionFailed: true,
      }],
      [S('s-arch'), {
        running: false,
        pendingInteraction: undefined,
        completionUnread: true,
        completionFailed: false,
      }],
    ])
    await renderPanel({ sessions, statuses })
    const chipsOf = (name: string): HTMLElement[] => [
      ...buttonByLabel(`展开「${name}」的会话`)!.querySelectorAll<HTMLElement>('[data-status-chip]'),
    ]
    const today = chipsOf('今日项目')
    expect(today.map(chip => chip.dataset.statusChip)).toEqual(['approval', 'done'])
    expect(today.map(chip => chip.textContent)).toEqual(['待审批1', '已完成1'])
    expect(today[0]?.getAttribute('title')).toBe('1 个会话等待审批')
    expect(today[1]?.getAttribute('title')).toBe('1 个会话已完成')
    expect(chipsOf('昨日项目').map(chip => chip.dataset.statusChip)).toEqual(['running'])
    expect(chipsOf('本周项目').map(chip => chip.dataset.statusChip)).toEqual(['error'])
    expect(chipsOf('更早项目 A'), 'archived sessions hidden by the default filter carry no chip').toEqual([])
    expect(chipsOf('更早项目 B'), 'workspaces with no sessions carry no chip').toEqual([])
  })

  it('shares view-option filters with the sidebar and exposes active-filter chips', async () => {
    const { viewState } = await renderPanel()
    act(() => {
      instance.actions.setSessionTodo('s-today-1', true)
      instance.actions.setSessionFavorite('s-yesterday', true)
    })
    expect(buttonByLabel(zh.viewOptionsLabel)?.getAttribute('data-mark-filter')).toBe('all')
    click(buttonByLabel(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.markFilterTodo)!)
    expect(viewState.getSnapshot().markFilter).toBe('todo')
    expect(buttonByLabel(zh.viewOptionsLabel)?.getAttribute('data-mark-filter')).toBe('todo')
    expect(container.textContent).toContain('今日项目')
    expect(container.textContent).not.toContain('昨日项目')
    click(buttonByTitle(zh.recentsPanelClearMarkFilter)!)
    expect(viewState.getSnapshot().markFilter).toBe('all')
    expect(container.textContent).toContain('昨日项目')

    click(buttonByLabel(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.archivedFilterOnly)!)
    expect(instance.getSnapshot().archivedFilter).toBe('only')
    expect(buttonByLabel(zh.viewOptionsLabel)?.getAttribute('data-archived-filter')).toBe('only')
    click(buttonByTitle(zh.recentsPanelClearArchivedFilter)!)
    expect(instance.getSnapshot().archivedFilter).toBe('default')
  })

  it('switches to the all-workspaces view with an independent panel-local folder tree', async () => {
    const { open } = await renderPanel()
    act(() => {
      instance.actions.adoptWorkspace(W('w-today'))
      instance.actions.createFolder(ROOT_FOLDER_ID, '产品组')
      const folder = Object.values(instance.getSnapshot().folders).find(candidate => candidate.name === '产品组')!
      instance.actions.moveWorkspaceIn(W('w-today'), folder.folderId)
      // Sidebar expansion must not seed the panel's own tree.
      instance.actions.setFolderExpanded(folder.folderId, true)
      instance.actions.setGroupExpanded(W('w-today'), true)
    })
    const folderId = Object.values(instance.getSnapshot().folders).find(candidate => candidate.name === '产品组')!.folderId
    const recentsView = buttonByText(zh.recents)!
    const allView = buttonByText(zh.markFilterAll)!
    expect(recentsView.getAttribute('aria-pressed')).toBe('true')
    expect(allView.getAttribute('aria-pressed')).toBe('false')
    click(allView)
    expect(recentsView.getAttribute('aria-pressed')).toBe('false')
    expect(allView.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('h1')?.textContent).toBe(zh.markFilterAll)
    expect(container.textContent).toContain('产品组')
    expect(container.textContent).not.toContain('今日项目')
    expect(container.textContent).not.toContain('今日会话')
    click(buttonByText('产品组')!)
    expect(container.textContent).toContain('今日项目')
    expect(container.textContent).not.toContain('今日会话')
    expect(instance.getSnapshot().folderExpansion[folderId]).toBe(true)
    // Sidebar changes while the panel is open do not affect the panel either.
    act(() => { instance.actions.setFolderExpanded(folderId, false) })
    expect(container.textContent).toContain('今日项目')
    click(buttonByLabel('展开「今日项目」的会话')!)
    expect(container.textContent).toContain('今日会话')
    expect(instance.getSnapshot().groupExpansion[W('w-today')]).toBe(true)
    click(buttonByLabel('收起「今日项目」的会话')!)
    expect(instance.getSnapshot().groupExpansion[W('w-today')]).toBe(true)
    click(buttonByLabel('展开「今日项目」的会话')!)
    click(buttonByText('今日会话')!)
    expect(open).toHaveBeenCalledWith('s-today-1')

    click(buttonByLabel(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.groupByFlat)!)
    expect(instance.getSnapshot().groupBy).toBe('flat')
    expect(container.textContent).toContain('Alpha 计划')
    expect(container.textContent).toContain('本周会话')
  })

  it('groups the all-workspaces view by git repo when the sidebar is in repo mode', async () => {
    const probe: GitProbeResultJSON = {
      trees: {
        '/projects/w-today': {
          root: '/projects/w-today',
          repoKey: '/projects/w-today/.git',
          role: 'main',
          branch: 'main',
        },
      },
      bindings: { '/projects/w-today': '/projects/w-today' },
      scannedAt: 1,
    }
    await renderPanel({ probe })
    act(() => { instance.actions.setGroupBy('repo') })
    click(buttonByText(zh.markFilterAll)!)
    await act(async () => { await Promise.resolve() })
    expect(container.textContent).toContain('w-today')
    expect(container.textContent).toContain(zh.groupByRepo)
    expect(buttonByLabel('展开「今日项目」的会话')).toBeUndefined()
    click(buttonByText(zh.groupByRepo)!)
    expect(buttonByLabel('展开「今日项目」的会话')).toBeDefined()
    expect(buttonByLabel('展开「昨日项目」的会话')).toBeDefined()
  })
})
