// @vitest-environment jsdom
/**
 * Component spec of the enhanced workspace browser (shadow occupant of
 * `sidebar.workspaces`): real store engine instance, fixture session /
 * workspace snapshots, vi.fn() injected actions; asserts user-visible
 * behavior — the original workspace-collects-sessions interaction and the
 * multi-level folder management on top of it.
 */
import { readFileSync } from 'node:fs'
import { StrictMode, useSyncExternalStore } from 'react'
import css from '../src/client/Browser.module.css'
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
// Type-only: the service fixture seat is typed against the provider's v1
// contract (runtime fixtures are constructed from the real components below
// in file-tree-ui.client.spec.tsx).
import type { FileTreeUiServiceV2 } from 'dsh-file-tree-ui/client-contract'
import { EnhancedWorkspaceBrowser, GUIDE_STROKE_HOVER, guideBackground } from '../src/client/Browser.tsx'
import { StaleWorkspaceRevisionError } from '../src/client/persistence.ts'
import { SessionHoverContent, WorkspaceHoverContent, HoverCardSurfaceSync, HoverRowAnchorSync } from '../src/client/HoverCards.tsx'
import {
  DIRECTORY_FLOW_SLOT,
  SEARCH_GLOBAL_KEY,
  SEARCH_INPUT_SELECTOR,
  SEARCH_RAIL_BUTTON_SELECTOR,
  WORKSPACE_ICON_BADGE_SLOT,
  commitSearchQueryFromDom,
  searchHandle,
  type EnhancedDirectoryFlowOwnerProps,
  type EnhancedWorkspaceBrowserProps,
  type EnhancedWorkspaceGlobal,
} from '../src/client/contract.ts'
import {
  ROOT_FOLDER_ID,
  recentGroupKey,
  workAreaDateFolderId,
  workAreaFolderId,
  workspaceChild,
  type FolderId,
  type FolderRecord,
  type SessionNode,
} from '../src/client/model.ts'
import { archivedWorkspaceIdSet } from '../src/client/archive.ts'
import { zh } from '../src/client/locales.ts'
import type { EnhancedWorkspaceState } from '../src/client/store.ts'
import { createEnhancedWorkspaceStore } from '../src/client/store.ts'
import { createSharedViewState } from '../src/client/view-state.ts'
import { sessionMention, workspaceMention } from '../src/client/reference.ts'
import { WORKSPACE_SEARCH_COMMAND_ID, workspaceSearchCommand } from '../src/client/search-hotkey.ts'
import { expectStablePinnedDragLayout } from './pinned-drag-layout.ts'
import { revealPaletteSession } from '../src/client/command-palette/navigation.ts'
import { SessionKillError } from '../src/client/session-kill.ts'

const W = (id: string): WorkspaceId => id as WorkspaceId

/** A record's folder-kind children, in account order. */
const folderIdsOf = (record: FolderRecord | undefined): FolderId[] =>
  (record?.children ?? []).filter(child => child.kind === 'folder').map(child => child.id as FolderId)

/** A record's workspace-kind children, in account order. */
const workspaceIdsOf = (record: FolderRecord | undefined): WorkspaceId[] =>
  (record?.children ?? []).filter(child => child.kind === 'workspace').map(child => child.id as WorkspaceId)

/** Fixed "now" for deterministic relative-time labels. */
const NOW = Date.now()

/** One fixture session row (all ordinary user-origin, non-blank). */
function session(id: string, title: string, ageMs: number): SessionSummary {
  return {
    id: id as SessionId,
    displayTitle: title,
    blank: false,
    running: false,
    retainedBy: {},
    updatedAt: NOW - ageMs,
  }
}

/** One fixture workspace view. */
function workspace(id: string, title: string, sessionIds: string[]): WorkspaceView {
  return {
    workspaceId: id as WorkspaceId,
    path: `/projects/${id}`,
    title,
    sessionIds: sessionIds as SessionId[],
    createdAt: new Date(NOW - 86_400_000).toISOString(),
    updatedAt: new Date(NOW - 60_000).toISOString(),
  }
}

/** The drawing-collection workspace with six sessions (overflow control) and one docs workspace. */
const WORKSPACES = [
  workspace('w-art', '绘画收集', ['s1', 's2', 's3', 's4', 's5', 's6']),
  workspace('w-docs', '文档', ['s7']),
]
const SESSIONS_BY_ID: Record<string, SessionSummary> = {
  s1: session('s1', '画布草图', 1000),
  s2: session('s2', '配色研究', 2000),
  s3: session('s3', '构图笔记', 3000),
  s4: session('s4', '笔刷测试', 4000),
  s5: session('s5', '参考图收集', 5000),
  s6: session('s6', '导出脚本', 6000),
  s7: session('s7', 'README 整理', 7000),
}
const SESSIONS_STATE = {
  ids: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'],
  byId: SESSIONS_BY_ID,
  current: undefined as SessionId | undefined,
  phase: 'ready',
  subagentsByParent: {},
}
const WORKSPACES_STATE = {
  items: WORKSPACES,
  archivedSessionIds: [],
  pinnedSessionIds: [] as SessionId[],
  state: 'ready',
  phase: 'ready',
  baselinesReady: true,
}

/**
 * Mutable fixture seats: re-bound before each test and read by the
 * `useWorkspaces` / `useSessions` closures, so a test can swap in a NEW
 * snapshot (immutable update) and re-render to simulate a runtime update —
 * e.g. a session stamp advancing when a new query lands.
 */
let workspacesState: typeof WORKSPACES_STATE = WORKSPACES_STATE
let sessionsState: typeof SESSIONS_STATE = SESSIONS_STATE
/** ui-session status seat: re-bound before each test and read by the
 *  `useSessionStatus` closure; tests swap in a NEW status snapshot (unread
 *  completion reminders, pending approvals) and re-render to flip the dots. */
let statusState: SessionStatusSnapshot = new Map()

/** The snapshot with one session carrying the main-view retention (the
 *  list state no longer exposes a selection field — retention is the fact). */
function withCurrent(state: typeof SESSIONS_STATE, currentId: string): typeof SESSIONS_STATE {
  return {
    ...state,
    byId: {
      ...state.byId,
      [currentId]: { ...state.byId[currentId as SessionId]!, retainedBy: { mainView: 1 } },
    },
  } as typeof SESSIONS_STATE
}

/** Directory-flow hole fixture: occupancy of the plugin-owned slot key plus
 *  the recorded owner conversation of every `renderSlot` call. */
let directoryFlowOccupied = false
let flowOwners: EnhancedDirectoryFlowOwnerProps[] = []

/** fileTreeUi v2 service seat fixture: undefined by default (the missing
 *  provider posture → built-in session rows); a spec flips it to a service
 *  fixture and re-renders to exercise the service path. */
let fileTreeUiSeat: FileTreeUiServiceV2 | undefined = undefined

/** Core shortcut catalog fixture: empty = the shipped unbound command. */
let shortcutEntries: readonly ShortcutCatalogEntry[] = []

/** One bound catalog row for the search command. */
function searchShortcutRow(keys: readonly string[]): ShortcutCatalogEntry {
  return {
    id: WORKSPACE_SEARCH_COMMAND_ID, label: zh.shortcutFocusWorkspaceSearch, aliases: [],
    keys, aria: 'Control+Shift+F', binding: null, modified: false, conflicts: [], issue: null,
  }
}

/** Minimal locale seat over the zh dictionary (the en translation shares the key union). */
const t = ((key: string, params?: Record<string, string | number>): string => {
  const template = zh[key as keyof typeof zh]
  if (template === undefined) return key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (whole, name: string) =>
      params[name] === undefined ? whole : String(params[name]))
}) as unknown as EnhancedWorkspaceBrowserProps['t']

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let instance: ReturnType<ReturnType<typeof createEnhancedWorkspaceStore>['create']>
/** The props of the latest render (re-render with overrides to flip the
 *  shell's fold state, like the real host does). */
let latestProps: EnhancedWorkspaceBrowserProps

/** Render the browser over a fresh real store engine instance. */
async function renderBrowser(
  persistence: EnhancedWorkspaceBrowserProps['persistence'] = defaultPersistence(),
  strict = false,
  wide = true,
  overrides: Partial<EnhancedWorkspaceBrowserProps> = {},
): Promise<EnhancedWorkspaceBrowserProps> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  instance = createEnhancedWorkspaceStore().create()
  latestProps = {
    wide,
    expandSidebar: vi.fn(),
    useWorkspaces: (selector: (snapshot: typeof WORKSPACES_STATE) => unknown) => selector(workspacesState),
    useSessions: (selector: (snapshot: typeof SESSIONS_STATE) => unknown) => selector(sessionsState),
    // The status seat: no fixture session carries a pending interaction or an
    // unread completion by default — the empty snapshot (all rows idle).
    useSessionStatus: (selector: (snapshot: SessionStatusSnapshot) => unknown) => selector(statusState),
    useStore: (selector: (snapshot: EnhancedWorkspaceState) => unknown) =>
      useSyncExternalStore(instance.store.subscribe, () => selector(instance.store.getSnapshot())),
    actions: instance.actions,
    viewState: createSharedViewState(),
    t,
    useDirectoryFlow: (selector: (occupied: boolean) => unknown) => selector(directoryFlowOccupied),
    useFileTreeUi: (selector: (value: FileTreeUiServiceV2 | undefined) => unknown) => selector(fileTreeUiSeat),
    useShortcuts: (selector: (entries: readonly ShortcutCatalogEntry[]) => unknown) => selector(shortcutEntries),
    renderSlot: ((key: string, owner: unknown) => {
      expect([DIRECTORY_FLOW_SLOT, WORKSPACE_ICON_BADGE_SLOT]).toContain(key)
      if (key === WORKSPACE_ICON_BADGE_SLOT) return null
      const flowOwner = owner as EnhancedDirectoryFlowOwnerProps
      flowOwners.push(flowOwner)
      // A visible occupant only while the owner requests the interaction —
      // mirroring the real occupant's `if (!open) return null` posture.
      return flowOwner.open ? <div data-testid="flow-marker" /> : null
    }) as unknown as EnhancedWorkspaceBrowserProps['renderSlot'],
    startSession: vi.fn(),
    open: vi.fn(),
    renameSession: vi.fn(async () => undefined),
    forkSession: vi.fn(),
    archiveSession: vi.fn(async () => undefined),
    unarchiveSession: vi.fn(async () => undefined),
    pinSession: vi.fn(async () => undefined),
    unpinSession: vi.fn(async () => undefined),
    renameWorkspace: vi.fn(async () => undefined),
    relocateWorkspace: vi.fn(async () => undefined),
    killSessions: vi.fn(async () => undefined),
    deleteWorkspace: vi.fn(async () => undefined),
    insertWorkspaceBefore: vi.fn(async () => undefined),
    createWorkspace: vi.fn(async () => {
      throw new Error('unused in this spec')
    }),
    pickDirectory: vi.fn(async () => null),
    initializeDefault: vi.fn(async () => undefined),
    createSession: vi.fn(async () => 'session-new' as SessionId),
    prepareWorkSessionDirectory: vi.fn(async ({ root, sessionId }: { root: string; sessionId: string }) => ({
      root,
      path: `${root}/2026-12-22/${sessionId}`,
      date: '2026-12-22',
      title: '15:00',
    })),
    // Git probe: this spec renders the no-git world (probe unavailable →
    // every git-derived surface falls back to the built-in shape). Git-layer
    // behavior lives in tests/git-model.spec.ts + the git browser spec.
    probeGit: vi.fn(async () => null),
    // Remote markers: absent in this spec (no dsh-remote mirror in the
    // fixture) — the fetch source resolves an empty map.
    remoteGit: {
      fetchMarkers: vi.fn(async () => new Map()),
      refresh: vi.fn(async () => new Map()),
    },
    continueInWorkspace: vi.fn(async () => undefined),
    persistence,
    ...overrides,
  } as unknown as EnhancedWorkspaceBrowserProps
  await act(async () => {
    const browser = <EnhancedWorkspaceBrowser {...latestProps} />
    root.render(strict ? <StrictMode>{browser}</StrictMode> : browser)
  })
  return latestProps
}

describe('workspace icon badge integration', () => {
  it('renders row-local badges in main and recent rows without replacing the folder', async () => {
    await renderBrowser()
    const owners: Array<{ path: string; size: number }> = []
    const previous = latestProps.renderSlot
    await rerenderWith({ renderSlot: ((key: string, owner: unknown) => {
      if (key !== WORKSPACE_ICON_BADGE_SLOT) return previous(key as never, owner as never)
      const badge = owner as { path: string; size: number }
      owners.push(badge)
      return <svg data-workspace-badge={badge.path} />
    }) as EnhancedWorkspaceBrowserProps['renderSlot'] })
    const badges = container.querySelectorAll('[data-workspace-badge="/projects/w-art"]')
    expect(badges.length).toBeGreaterThanOrEqual(2)
    expect(owners.every(owner => owner.size === 10)).toBe(true)
    const row = badges[0]!.closest('[role="treeitem"]')!
    expect(row.querySelectorAll('svg').length).toBeGreaterThan(1)
    expect(row.querySelector('[data-workspace-badge] button')).toBeNull()
  })
})

describe('workspace terminal integration', () => {
  it('shares one summary per workspace across main and recent rows and isolates clicks', async () => {
    await renderBrowser()
    const getWorkspaceTerminalSummary = vi.fn(async () => ({ total: 4, busy: 2, idle: 1, unknown: 1, exited: 7, runningCommands: [{ name: 'claude', count: 2 }] }))
    const openTab = vi.fn()
    await rerenderWith({ workspaceTerminals: {
      getService: () => ({ features: ['workspaceTerminalSummary'], getWorkspaceTerminalSummary, openTab }),
      subscribe: () => () => {},
    } })
    expect(getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(getWorkspaceTerminalSummary).toHaveBeenCalledWith({ sessionId: 's1', cwd: '/projects/w-art' })
    const buttons = container.querySelectorAll<HTMLButtonElement>('button[aria-label^="工作区终端"]')
    expect(buttons.length).toBeGreaterThanOrEqual(2)
    const button = buttons[0]!
    const row = button.closest('[role="treeitem"]')!
    const expanded = row.getAttribute('aria-expanded')
    click(button)
    expect(row.getAttribute('aria-expanded')).toBe(expanded)
    expect(openTab).toHaveBeenCalledTimes(1)
    expect(latestProps.startSession).not.toHaveBeenCalled()
    expect(latestProps.open).not.toHaveBeenCalled()
    act(() => { row.dispatchEvent(new Event('pointerover', { bubbles: true })) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
    expect(document.body.textContent).toContain('运行中的 CLI')
    expect(document.body.textContent).toContain('claude ×2')
    expect(getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
  })
})

/** Re-render the mounted browser with overridden props (shell fold flip). */
async function rerenderWith(overrides: Partial<EnhancedWorkspaceBrowserProps>): Promise<void> {
  await act(async () => {
    root.render(<EnhancedWorkspaceBrowser {...latestProps} {...overrides} />)
  })
}

/** Inert persistence face: nothing durable stored, saves no-op. */
function defaultPersistence(): EnhancedWorkspaceBrowserProps['persistence'] {
  return { load: vi.fn(async () => null), save: vi.fn(async () => undefined) }
}

/** Push terminal service: one subscription per watched Workspace scope. */
function pushTerminals() {
  const subscribeWorkspaceTerminalSummary = vi.fn((_scope: { sessionId: string; cwd?: string }) => () => {})
  const getWorkspaceTerminalSummary = vi.fn(async () => ({ total: 0, busy: 0, idle: 0, unknown: 0, exited: 0 }))
  return {
    subscribeWorkspaceTerminalSummary,
    getWorkspaceTerminalSummary,
    source: {
      getService: () => ({
        features: ['workspaceTerminalSummary', 'workspaceTerminalSummarySubscription'],
        getWorkspaceTerminalSummary,
        subscribeWorkspaceTerminalSummary,
        openTab: vi.fn(),
      }),
      subscribe: () => () => {},
    },
  }
}

/** One row (treeitem) whose text contains `text`, or undefined. */
function rowByText(text: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    .find(row => row.textContent?.includes(text))
}

/** One workspace/folder row OUTSIDE the recency section (the folder tree). */
function treeRowByText(text: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    .find(row => row.textContent?.includes(text)
      && row.closest('section')?.querySelector('h3')?.textContent !== zh.recents)
}

/** One session row under the workspace tree (not the recency section). */
function sessionRowByText(text: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('[class*="sessionRow"]')]
    .find(row => row.closest('section')?.querySelector('h3')?.textContent !== zh.recents
      && row.textContent?.includes(text))
}

/** Session rows inside the ordinary "all" tree section (no recents copies). */
function allSectionSessionRows(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[class*="sessionRow"]')]
    .filter(row => row.closest('section')?.querySelector('h3')?.textContent === zh.all)
}

/** Session rows inside the recency section (the compact three-row budget). */
function recentsSectionSessionRows(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[class*="sessionRow"]')]
    .filter(row => row.closest('section')?.querySelector('h3')?.textContent === zh.recents)
}

/** One menu item (portal seat) whose text contains `text`, or undefined. */
function menuItemByText(text: string): HTMLElement | undefined {
  return [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.textContent?.includes(text))
}

/** A button (anywhere, including portals) matching its aria-label. */
function buttonByAria(label: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.getAttribute('aria-label') === label)
}

/** A button (anywhere, including portals) whose exact text matches. */
function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === text)
}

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

/** Let the relocation dialog's 100% beat settle into the done panel. */
async function waitForRelocateDone(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
}

/** A native drag event (jsdom ships no DragEvent/DataTransfer; the row
 *  handlers read `clientY` and guard the null dataTransfer). */
function dragEvent(type: string, clientY: number): DragEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as DragEvent
  Object.defineProperty(event, 'clientY', { value: clientY })
  Object.defineProperty(event, 'dataTransfer', { value: null })
  return event
}

/** Stub one row's bounding rect so drop-zone math is deterministic. */
function stubRect(row: HTMLElement, top: number, height: number): void {
  row.getBoundingClientRect = (): DOMRect => ({
    top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top,
    toJSON: () => ({}),
  }) as DOMRect
}

/** Start a drag on a row. */
function dragStart(row: HTMLElement): void {
  act(() => { row.dispatchEvent(dragEvent('dragstart', 0)) })
}

/** Move the pointer over a target row (computes the drop zone). */
function dragOver(row: HTMLElement, clientY: number): void {
  act(() => { row.dispatchEvent(dragEvent('dragover', clientY)) })
}

/** Release the drag over the target row. */
function dropOn(row: HTMLElement, clientY: number): void {
  act(() => { row.dispatchEvent(dragEvent('drop', clientY)) })
}

/** Move the pointer onto a band (React's onMouseEnter derives from mouseover). */
function hover(target: Element): void {
  act(() => { target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
}

function treeitemRows(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
}

describe('pinned Spaces', () => {
  it('collapses pinned sessions independently and includes them in the global collapse', async () => {
    await renderBrowser()
    act(() => { instance.actions.setWorkspacePinned(W('w-art'), true) })
    const section = (name: string): HTMLElement => container.querySelector(`[data-workspace-section="${name}"]`)!
    const workspace = (name: string): HTMLElement => [...section(name).querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.textContent?.includes('绘画收集'))!
    const collapse = (name: string): HTMLButtonElement => section(name).querySelector(`button[aria-label="${zh.collapseAll}"]`)!
    const sessionVisible = (name: string): boolean => [...section(name).querySelectorAll('[role="treeitem"]')]
      .some(row => row.textContent?.includes('画布草图') && !row.textContent?.includes('绘画收集'))

    click(workspace('pinned'))
    click(workspace('recents'))
    click(workspace('all'))
    expect(sessionVisible('pinned')).toBe(true)
    expect(sessionVisible('recents')).toBe(true)
    expect(sessionVisible('all')).toBe(true)
    click(collapse('pinned'))
    expect(sessionVisible('pinned')).toBe(false)
    expect(sessionVisible('recents')).toBe(true)
    expect(sessionVisible('all')).toBe(true)
    click(workspace('pinned'))
    click(collapse('all'))
    click(collapse('recents'))
    expect(sessionVisible('pinned')).toBe(true)
    expect(sessionVisible('all')).toBe(false)
    expect(sessionVisible('recents')).toBe(false)
    click([...container.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.getAttribute('aria-label') === zh.collapseEverything)!)
    expect(sessionVisible('pinned')).toBe(false)
    expect(instance.getSnapshot().groupExpansion).toEqual({})
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([W('w-art')])
  })

  it('compacts pinned sessions to three rows plus status-bearing ones, like recents', async () => {
    await renderBrowser()
    act(() => { instance.actions.setWorkspacePinned(W('w-art'), true) })
    const pinned = container.querySelector('section[aria-label="顶置"]')!
    click([...pinned.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.textContent?.includes('绘画收集'))!)
    const titles = () => [...pinned.querySelectorAll<HTMLElement>('[class*="sessionRow"]')].map(row => row.textContent)
    expect(titles()).toHaveLength(3)
    const more = pinned.querySelector<HTMLButtonElement>('[class*="overflowButton"]')!
    expect(more.textContent).toBe(t('sessionsExpand', { n: 3 }))
    statusState = new Map([
      ['s5' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
      ['s6' as SessionId, { running: false, pendingInteraction: { key: 'approval:s6', kind: 'approval', sessionId: 's6' as SessionId }, completionUnread: false, completionFailed: false }],
    ])
    await rerenderWith({})
    expect(titles()).toHaveLength(5)
    expect(titles().some(title => title?.includes('参考图收集'))).toBe(true)
    expect(titles().some(title => title?.includes('导出脚本'))).toBe(true)
    expect(pinned.querySelector<HTMLButtonElement>('[class*="overflowButton"]')!.textContent)
      .toBe(t('sessionsExpand', { n: 1 }))
    click(pinned.querySelector<HTMLButtonElement>('[class*="overflowButton"]')!)
    expect(titles()).toHaveLength(6)
  })

  it('pins from the more menu above recents, preserves the tree, and unpins', async () => {
    await renderBrowser()
    expect(container.querySelector('section[aria-label="顶置"]')).toBeNull()
    const before = JSON.stringify(instance.store.getSnapshot().folders)
    openRowMenu('文档')
    click(menuItemByText('顶置')!)
    expect(instance.store.getSnapshot().pinnedWorkspaceIds).toEqual([W('w-docs')])
    const pinned = container.querySelector('section[aria-label="顶置"]')!
    expect(container.querySelector('section')).toBe(pinned)
    expect(pinned.textContent).toContain('文档')
    expect(JSON.stringify(instance.store.getSnapshot().folders)).toBe(before)
    expect([...container.querySelectorAll('section')].find(section => section.querySelector('h3')?.textContent === zh.all)?.textContent).toContain('文档')
    click(pinned.querySelector(`[role="treeitem"] button[aria-label="${zh.rowMenuAria.replace('{name}', '文档')}"]`)!)
    click(menuItemByText('取消顶置')!)
    expect(container.querySelector('section[aria-label="顶置"]')).toBeNull()
    expect(instance.store.getSnapshot().pinnedWorkspaceIds).toEqual([])
  })

  it('shows pins from collapsed folders and filters them by workspace or session text', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '收藏目录') })
    const folder = folderIdsOf(instance.store.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => {
      instance.actions.moveWorkspaceIn(W('w-docs'), folder)
      instance.actions.setWorkspacePinned(W('w-docs'), true)
    })
    const pinned = () => container.querySelector('section[aria-label="顶置"]')
    expect(pinned()?.textContent).toContain('文档')
    const search = container.querySelector<HTMLInputElement>('input')!
    typeText(search, 'README')
    expect(pinned()?.textContent).toContain('文档')
    typeText(search, 'no-such-space')
    expect(pinned()).toBeNull()
    typeText(search, '')
    expect(pinned()?.textContent).toContain('文档')
  })
})

describe('Space cross-section drag (built-in rows)', () => {
  const section = (name: 'pinned' | 'recents' | 'all'): HTMLElement | null =>
    container.querySelector(`[data-workspace-section="${name}"]`)
  const row = (name: 'pinned' | 'recents' | 'all', text: string): HTMLElement =>
    [...section(name)!.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(item => item.textContent?.includes(text))!

  it('reorders pins before or after a row and only previews in the pinned section', async () => {
    await renderBrowser()
    act(() => {
      instance.actions.setWorkspacePinned(W('w-art'), true)
      instance.actions.setWorkspacePinned(W('w-docs'), true)
    })
    const before = instance.getSnapshot().folders
    const art = row('pinned', '绘画收集')
    const docs = row('pinned', '文档')
    stubRect(art, 0, 48)
    dragStart(docs)
    dragOver(art, 8)
    expect(art.matches('[class*="dropBefore"]')).toBe(true)
    expect(row('recents', '绘画收集').matches('[class*="dropBefore"]')).toBe(false)
    expect(row('all', '绘画收集').matches('[class*="dropBefore"]')).toBe(false)

    const heading = section('pinned')!.querySelector('h3')!
    dragOver(heading, 8)
    expect(art.matches('[class*="dropBefore"]')).toBe(false)
    dropOn(heading, 8)
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([W('w-art'), W('w-docs')])

    dragStart(docs)
    dropOn(art, 8)
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([W('w-docs'), W('w-art')])
    expect(section('pinned')!.querySelector('[role="treeitem"]')).toBe(docs)

    dragStart(docs)
    dragOver(art, 40)
    expect(art.matches('[class*="dropAfter"]')).toBe(true)
    dropOn(art, 40)
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([W('w-art'), W('w-docs')])
    expect(instance.getSnapshot().folders).toBe(before)
  })

  it.each(['recents', 'all'] as const)('keeps the %s native source mounted and layout stable with empty and populated pins', async (sourceSection) => {
    await renderBrowser()
    for (const populated of [false, true]) {
      if (populated) act(() => { instance.actions.setWorkspacePinned(W('w-docs'), true) })
      const source = row(sourceSection, '绘画收集')
      expectStablePinnedDragLayout(source, () => dragStart(source), () => {
        act(() => { source.dispatchEvent(dragEvent('dragend', 0)) })
      })
      expect(section('pinned') !== null).toBe(populated)
    }
  })

  it.each(['folder', 'workspace', 'background'] as const)('does not reorganize folders when a recent Space drops on an all-section %s', async (targetKind) => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '拖放目录') })
    const before = instance.getSnapshot().folders
    const target = targetKind === 'background' ? section('all')!
      : row('all', targetKind === 'folder' ? '拖放目录' : '文档')
    stubRect(target, 0, 48)
    dragStart(row('recents', '绘画收集'))
    dragOver(target, 24)
    dropOn(target, 24)
    expect(instance.getSnapshot().folders).toEqual(before)
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([])
    expect(section('pinned'), 'a completed no-op clears the temporary pin target').toBeNull()
  })

  it.each(['recents', 'all'] as const)('pins a Space from %s onto the temporary empty pinned section without moving its folder', async (source) => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '原目录') })
    const folder = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => {
      instance.actions.moveWorkspaceIn(W('w-art'), folder)
      instance.actions.setFolderExpanded(folder, true)
    })
    const before = instance.getSnapshot().folders
    expect(section('pinned')).toBeNull()
    dragStart(row(source, '绘画收集'))
    const target = section('pinned')!
    expect(target, 'workspace drag exposes the empty pinned target').not.toBeNull()
    expect(container.querySelector('section')).toBe(target)
    dragOver(target, 24)
    dropOn(target, 24)
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([W('w-art')])
    expect(instance.getSnapshot().folders).toEqual(before)
    expect(row('pinned', '绘画收集')).toBeDefined()
    expect(row('all', '绘画收集')).toBeDefined()
  })

  it.each(['recents', 'all'] as const)('unpins onto a %s row without moving the Space out of its original folder', async (destination) => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '原目录') })
    const folder = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => {
      instance.actions.moveWorkspaceIn(W('w-art'), folder)
      instance.actions.setWorkspacePinned(W('w-art'), true)
    })
    const before = instance.getSnapshot().folders
    const target = row(destination, destination === 'all' ? '原目录' : '文档')
    stubRect(target, 0, 48)
    dragStart(row('pinned', '绘画收集'))
    dragOver(target, 24)
    dropOn(target, 24)
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([])
    expect(instance.getSnapshot().folders).toEqual(before)
    expect(workspaceIdsOf(instance.getSnapshot().folders[folder])).toEqual([W('w-art')])
    expect(section('pinned')).toBeNull()
  })

  it('only exposes an empty pinned section during a workspace drag and hides it on cancellation', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '拖放目录') })
    const folder = row('all', '拖放目录')
    dragStart(folder)
    expect(section('pinned'), 'folder drags must not offer pinning').toBeNull()
    act(() => { folder.dispatchEvent(dragEvent('dragend', 0)) })
    const workspace = row('recents', '绘画收集')
    dragStart(workspace)
    expect(section('pinned')).not.toBeNull()
    act(() => { workspace.dispatchEvent(dragEvent('dragend', 0)) })
    expect(section('pinned')).toBeNull()
    expect(instance.getSnapshot().pinnedWorkspaceIds).toEqual([])
  })
})

/** Open the ellipsis menu of a tree row whose label matches `rowText`. */
function openRowMenu(rowText: string): void {
  const row = treeRowByText(rowText)
  expect(row).toBeDefined()
  const menuButton = row!.querySelector<HTMLButtonElement>('button[aria-label]')
  expect(menuButton, `row "${rowText}" should expose its menu button`).toBeDefined()
  click(menuButton!)
}

beforeEach(() => {
  localStorage.clear()
  workspacesState = WORKSPACES_STATE
  sessionsState = SESSIONS_STATE
  statusState = new Map()
  directoryFlowOccupied = false
  flowOwners = []
  // Default posture: the search command is unbound (empty catalog row set).
  shortcutEntries = []
  // Default posture: no fileTreeUi provider (missing service) — the browser
  // renders its built-in session rows.
  fileTreeUiSeat = undefined
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => { root?.unmount() })
  container?.remove()
  document.body.querySelectorAll('[data-testid]').forEach(node => node.remove())
  // Portal seats (menus/dialogs) mount on document.body; drop them between tests.
  for (const node of [...document.body.children]) {
    if (node !== container) node.remove()
  }
})

describe('completion acknowledgement bulk actions', () => {
  function seedUnread(ids: string[] = ['s1', 's6', 's7']): void {
    // Keep the API's readonly-array archive contract; do not mask .has() misuse.
    workspacesState = WORKSPACES_STATE
    statusState = new Map<SessionId, SessionStatus>(ids.map(id => [id as SessionId, {
      running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false,
    }]))
  }

  it('marks all eligible sessions in one collapsed workspace, saves immediately, and restores new revisions', async () => {
    seedUnread()
    const persistence = defaultPersistence()
    await renderBrowser(persistence)
    const expansion = instance.getSnapshot().groupExpansion
    const folders = instance.getSnapshot().folders
    openRowMenu('绘画收集')
    const mark = menuItemByText(zh.markWorkspaceRead)!
    expect(mark).toBeDefined()
    expect((mark as HTMLButtonElement).disabled).toBe(false)
    click(mark)
    expect(instance.getSnapshot().completionReadAtById).toEqual({
      s1: SESSIONS_BY_ID.s1!.updatedAt, s6: SESSIONS_BY_ID.s6!.updatedAt,
    })
    expect(instance.getSnapshot().groupExpansion).toBe(expansion)
    expect(instance.getSnapshot().folders).toBe(folders)
    expect(latestProps.open).not.toHaveBeenCalled()
    expect(latestProps.startSession).not.toHaveBeenCalled()
    await act(async () => {})
    expect(persistence.save).toHaveBeenCalledWith(expect.objectContaining({
      completionReadAtById: { s1: SESSIONS_BY_ID.s1!.updatedAt, s6: SESSIONS_BY_ID.s6!.updatedAt },
    }), expect.any(Number))
    openRowMenu('绘画收集')
    expect((menuItemByText(zh.markWorkspaceRead) as HTMLButtonElement).disabled).toBe(true)
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    sessionsState = {
      ...sessionsState,
      byId: { ...sessionsState.byId, s1: { ...SESSIONS_BY_ID.s1!, updatedAt: SESSIONS_BY_ID.s1!.updatedAt + 1 } },
    }
    await rerenderWith({})
    openRowMenu('绘画收集')
    expect((menuItemByText(zh.markWorkspaceRead) as HTMLButtonElement).disabled).toBe(false)
  })

  it('marks recent Spaces without opening sessions and disables the button after acknowledgement', async () => {
    seedUnread()
    await renderBrowser()
    const button = buttonByAria(zh.markRecentSpacesRead)!
    expect(button).toBeDefined()
    expect(button.disabled).toBe(false)
    click(button)
    expect(instance.getSnapshot().completionReadAtById).toEqual({
      s1: SESSIONS_BY_ID.s1!.updatedAt, s6: SESSIONS_BY_ID.s6!.updatedAt, s7: SESSIONS_BY_ID.s7!.updatedAt,
    })
    expect(buttonByAria(zh.markRecentSpacesRead)?.disabled).toBe(true)
    expect(latestProps.open).not.toHaveBeenCalled()
    expect(latestProps.startSession).not.toHaveBeenCalled()
  })

  it('does not acknowledge running, pending, archived, blank, or subagent sessions', async () => {
    seedUnread(['s1', 's2', 's3', 's4', 's5', 's6'])
    workspacesState = {
      ...workspacesState, archivedSessionIds: ['s3' as SessionId],
    } as unknown as typeof WORKSPACES_STATE
    sessionsState = {
      ...sessionsState, byId: {
        ...sessionsState.byId,
        s1: { ...SESSIONS_BY_ID.s1!, running: true },
        s4: { ...SESSIONS_BY_ID.s4!, blank: true },
        s5: { ...SESSIONS_BY_ID.s5!, origin: 'subagent' },
      },
    }
    statusState = new Map(statusState).set('s2' as SessionId, {
      running: false, completionUnread: true, completionFailed: false,
      pendingInteraction: { key: 'approval:s2', kind: 'approval', sessionId: 's2' as SessionId },
    })
    await renderBrowser()
    click(buttonByAria(zh.markRecentSpacesRead)!)
    expect(instance.getSnapshot().completionReadAtById).toEqual({ s6: SESSIONS_BY_ID.s6!.updatedAt })
  })
})

describe('single-child directory expansion', () => {
  it('opens through a lone workspace to sessions, but stops at a branching folder', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '父目录') })
    const parent = folderIdsOf(instance.getSnapshot().folders.root)[0]!
    act(() => { instance.actions.createFolder(parent, '子目录') })
    const child = folderIdsOf(instance.getSnapshot().folders[parent])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-art'), child) })
    click(treeRowByText('父目录')!)
    expect(instance.getSnapshot().folderExpansion[child]).toBe(true)
    expect(instance.getSnapshot().groupExpansion['w-art']).toBe(true)
    expect(sessionRowByText('画布草图')).toBeDefined()
    click(treeRowByText('父目录')!)
    expect(treeRowByText('子目录')).toBeUndefined()
    act(() => {
      instance.actions.moveWorkspaceIn(W('w-docs'), child)
      instance.actions.setFolderExpanded(child, false)
      instance.actions.setGroupExpanded('w-art', false)
    })
    click(treeRowByText('父目录')!)
    expect(instance.getSnapshot().folderExpansion[child]).toBe(true)
    expect(instance.getSnapshot().groupExpansion['w-art']).toBe(false)
    expect(sessionRowByText('画布草图')).toBeUndefined()
  })
})

describe('global mark filter', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  it('gives every mark-filter row a leading icon', async () => {
    await renderBrowser()
    click(buttonByAria(zh.viewOptionsLabel)!)
    for (const label of [zh.markFilterAll, zh.markFilterTodo, zh.markFilterFavorite, zh.markFilterArchived]) {
      expect(menuItemByText(label)?.querySelector('svg'), `${label} has a leading glyph`).not.toBeNull()
    }
  })

  it('filters workspaces from view options, composes search, and updates when marks clear', async () => {
    const props = await renderBrowser()
    act(() => { instance.actions.setSessionTodo('s1', true); instance.actions.setSessionFavorite('s7', true) })
    const choose = (label: string) => {
      click(buttonByAria(zh.viewOptionsLabel)!)
      click(menuItemByText(label)!)
    }
    choose(zh.markFilterTodo)
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(treeRowByText('文档')).toBeUndefined()
    expect(buttonByAria(zh.viewOptionsLabel)?.getAttribute('data-mark-filter')).toBe('todo')
    choose(zh.markFilterFavorite)
    expect(treeRowByText('绘画收集')).toBeUndefined()
    expect(treeRowByText('文档')).toBeDefined()
    choose(zh.markFilterTodo)
    act(() => { instance.actions.setSessionTodo('s1', false) })
    expect(container.querySelector('[role="status"]')?.textContent).toBe(zh.searchNoMatches)
    choose(zh.markFilterAll)
    expect(treeRowByText('文档')).toBeDefined()
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(props.open).not.toHaveBeenCalled()
  })

  it('keeps all sessions of matching workspaces in flat mode', async () => {
    await renderBrowser()
    act(() => { instance.actions.setSessionTodo('s1', true); instance.actions.setGroupBy('flat') })
    click(buttonByAria(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.markFilterTodo)!)
    expect(sessionRowByText('画布草图')).toBeDefined()
    expect(sessionRowByText('配色研究')).toBeDefined()
    expect(sessionRowByText('README 整理')).toBeUndefined()
  })

  it('follows the shared mark filter changed by the complete recents panel', async () => {
    const props = await renderBrowser()
    act(() => { instance.actions.setSessionTodo('s1', true) })
    act(() => { props.viewState.setMarkFilter('todo') })
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(treeRowByText('文档')).toBeUndefined()
    expect(buttonByAria(zh.viewOptionsLabel)?.getAttribute('data-mark-filter')).toBe('todo')
    act(() => { props.viewState.setMarkFilter('all') })
    expect(treeRowByText('文档')).toBeDefined()
  })
})

describe('session TODO tags', () => {
  it('summarizes hidden TODO sessions on collapsed workspace rows only', async () => {
    await renderBrowser()
    const row = () => treeRowByText('绘画收集')!
    expect(row().querySelector('[data-session-todo]')).toBeNull()
    act(() => { instance.actions.setSessionTodo('s6', true) })
    expect(row().querySelector('[data-session-todo]')?.getAttribute('aria-label')).toBe(zh.sessionTodo)
    expect(treeRowByText('文档')!.querySelector('[data-session-todo]')).toBeNull()
    click(row())
    expect(row().querySelector('[data-session-todo]')).toBeNull()
    click(row())
    expect(row().querySelector('[data-session-todo]')).not.toBeNull()
    act(() => { instance.actions.setSessionTodo('s6', false) })
    expect(row().querySelector('[data-session-todo]')).toBeNull()
  })

  for (const mode of ['workspace', 'flat'] as const) {
    it(`double-clicks the TODO icon to acknowledge without opening the session (${mode})`, async () => {
      const persistence = defaultPersistence()
      const props = await renderBrowser(persistence)
      click(treeRowByText('绘画收集')!)
      act(() => {
        instance.actions.setGroupBy(mode)
        instance.actions.setSessionTodo('s1', true)
        instance.actions.setSessionFavorite('s1', true)
      })
      const row = () => sessionRowByText('画布草图')!
      const icon = row().querySelector('[data-session-todo]')!
      const confirm = () => icon.querySelector('[data-session-todo-confirm]')!
      expect(icon.hasAttribute('data-session-todo-armed')).toBe(false)
      expect(confirm().getAttribute('aria-hidden')).toBe('true')
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      act(() => { icon.dispatchEvent(down) })
      expect(down.defaultPrevented).toBe(true)
      act(() => { icon.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
      expect(icon.getAttribute('data-session-todo-armed')).toBe('true')
      expect(confirm().getAttribute('aria-hidden')).toBe('false')
      expect(confirm().querySelectorAll('path')[1].getAttribute('stroke')).toContain('state-success-primary')
      expect(confirm().querySelectorAll('path')[1].getAttribute('pathLength')).toBe('1')
      act(() => { icon.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
      expect(icon.hasAttribute('data-session-todo-armed')).toBe(false)
      expect(confirm().getAttribute('aria-hidden')).toBe('true')
      act(() => { icon.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
      expect(instance.getSnapshot().todoSessionIds).toEqual(['s1'])
      expect(props.open).not.toHaveBeenCalled()
      act(() => {
        icon.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
        icon.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
      })
      expect(instance.getSnapshot().todoSessionIds).toEqual([])
      expect(row().querySelector('[data-session-todo]')).toBeNull()
      expect(row().querySelector('[data-session-favorite]')).not.toBeNull()
      expect(props.open).not.toHaveBeenCalled()
      await act(async () => {})
      expect(persistence.save).toHaveBeenCalledWith(expect.objectContaining({ todoSessionIds: [] }), expect.any(Number))
    })
  }

  it('draws the green confirmation check in one stroke and respects reduced motion', () => {
    const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
    expect(stylesheet).toMatch(/\.sessionTodoConfirm\s*\{\s*opacity: 0;\s*transition: opacity 1ms linear 160ms;/)
    expect(stylesheet).toMatch(/\.sessionTodoCheckHalo,\s*\.sessionTodoCheck\s*\{[^}]*stroke-dasharray: 1;\s*stroke-dashoffset: 1;\s*transition: stroke-dashoffset 160ms ease-out;/)
    expect(stylesheet).toMatch(/\.sessionTodoMark\[data-session-todo-armed='true'\] \.sessionTodoCheckHalo,\s*\.sessionTodoMark\[data-session-todo-armed='true'\] \.sessionTodoCheck\s*\{\s*stroke-dashoffset: 0;/)
    expect(stylesheet).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.sessionTodoCheck \{\s*transition: none;/)
  })

  it('marks TODO, keeps it when opening or switching views, and explicitly acknowledges it without affecting favorites', async () => {
    const persistence = defaultPersistence()
    const props = await renderBrowser(persistence)
    click(treeRowByText('绘画收集')!)
    const row = () => sessionRowByText('画布草图')!
    act(() => { instance.actions.setSessionFavorite('s1', true) })
    expect(row().querySelector('[data-session-todo]')).toBeNull()
    click(row().querySelector('button')!)
    click(menuItemByText(zh.sessionMarkTodo)!)
    expect(instance.getSnapshot().todoSessionIds).toEqual(['s1'])
    expect(row().querySelector('[data-session-todo]')?.getAttribute('aria-label')).toBe(zh.sessionTodoReadHint)
    expect(props.open).not.toHaveBeenCalled()
    await act(async () => {})
    expect(persistence.save).toHaveBeenCalledWith(expect.objectContaining({ todoSessionIds: ['s1'] }), expect.any(Number))
    click(row())
    expect(props.open).toHaveBeenCalledWith('s1')
    expect(instance.getSnapshot().todoSessionIds).toEqual(['s1'])
    vi.mocked(props.open).mockClear()
    act(() => { instance.actions.setGroupBy('flat') })
    expect(row().querySelector('[data-session-todo]')).not.toBeNull()
    click(row().querySelector('button')!)
    click(menuItemByText(zh.sessionTodoRead)!)
    expect(instance.getSnapshot().todoSessionIds).toEqual([])
    expect(row().querySelector('[data-session-todo]')).toBeNull()
    expect(row().querySelector('[data-session-favorite]')).not.toBeNull()
    expect(props.open).not.toHaveBeenCalled()
    await act(async () => {})
    expect(persistence.save).toHaveBeenCalledWith(expect.objectContaining({ todoSessionIds: [] }), expect.any(Number))
  })

  it('restores TODO tags after a fresh mount and reports failed saves', async () => {
    let disk: EnhancedWorkspaceState | null = null
    const persistence = {
      load: vi.fn(async () => structuredClone(disk)),
      save: vi.fn(async (state: EnhancedWorkspaceState) => { disk = structuredClone(state) }),
    }
    await renderBrowser(persistence)
    click(treeRowByText('绘画收集')!)
    click(sessionRowByText('画布草图')!.querySelector('button')!)
    click(menuItemByText(zh.sessionMarkTodo)!)
    await act(async () => {})
    expect((disk as EnhancedWorkspaceState | null)?.todoSessionIds).toEqual(['s1'])
    act(() => { root.unmount() })
    container.remove()
    await renderBrowser(persistence)
    expect(sessionRowByText('画布草图')!.querySelector('[data-session-todo]')).not.toBeNull()
    persistence.save.mockRejectedValueOnce(new Error('disk unavailable'))
    click(sessionRowByText('画布草图')!.querySelector('button')!)
    click(menuItemByText(zh.sessionTodoRead)!)
    await act(async () => {})
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(zh.persistenceSaveFailed)
  })
})

describe('session favorites', () => {
  it('toggles the current session through the star command using the sidebar store', async () => {
    const { registerStarCommand } = await import('../src/client/command-palette/star.ts')
    sessionsState = withCurrent(SESSIONS_STATE, 's1')
    const persistence = defaultPersistence()
    await renderBrowser(persistence)
    let command!: import('@deepseek-ai/dsh-client-ui-command-palette/core').Command
    const off = registerStarCommand({ registerCommand: value => { command = value; return () => {} }, refresh: vi.fn() })
    try {
      const run = () => { act(() => { if (command.target.kind === 'action') command.target.execute({ context: undefined, signal: new AbortController().signal }) }) }
      run()
      expect(instance.getSnapshot().favoriteSessionIds).toEqual(['s1'])
      expect(sessionRowByText('画布草图')!.querySelector('[data-session-favorite]')).not.toBeNull()
      expect(command.describe(undefined).localizedTitles?.en).toBe('Unstar Current Session')
      run()
      expect(instance.getSnapshot().favoriteSessionIds).toEqual([])
      await act(async () => {})
      expect(persistence.save).toHaveBeenCalledWith(expect.objectContaining({ favoriteSessionIds: [] }), expect.any(Number))
    } finally { off() }
  })

  it('saves favorites immediately to host and restores them after a fresh mount', async () => {
    let disk: EnhancedWorkspaceState | null = null
    const persistence = {
      load: vi.fn(async () => structuredClone(disk)),
      save: vi.fn(async (state: EnhancedWorkspaceState) => { disk = structuredClone(state) }),
    }
    await renderBrowser(persistence)
    click(treeRowByText('绘画收集')!)
    click(sessionRowByText('画布草图')!.querySelector('button')!)
    click(menuItemByText(zh.sessionFavorite)!)
    await act(async () => {})
    expect((disk as EnhancedWorkspaceState | null)?.favoriteSessionIds).toEqual(['s1'])
    act(() => { root.unmount() })
    container.remove()
    await renderBrowser(persistence)
    expect(instance.getSnapshot().favoriteSessionIds).toEqual(['s1'])
    expect(sessionRowByText('画布草图')!.querySelector('[data-session-favorite]')).not.toBeNull()
  })

  it('shows failed durable saves rather than silently losing favorites on refresh', async () => {
    const persistence = defaultPersistence()
    vi.mocked(persistence.save).mockRejectedValue(new Error('disk unavailable'))
    await renderBrowser(persistence)
    act(() => { instance.actions.setSessionFavorite('s1', true) })
    await act(async () => {})
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(zh.persistenceSaveFailed)
  })

  it('favorites from the menu, shares the star with flat view, and unfavorites without opening the session', async () => {
    const props = await renderBrowser()
    click(treeRowByText('绘画收集')!)
    const row = () => sessionRowByText('画布草图')!
    expect(row().querySelector('[data-session-favorite]')).toBeNull()
    click(row().querySelector('button')!)
    click(menuItemByText(zh.sessionFavorite)!)
    expect(instance.getSnapshot().favoriteSessionIds).toEqual(['s1'])
    expect(row().querySelector('[data-session-favorite]')?.getAttribute('aria-label')).toBe(zh.sessionFavorited)
    expect(props.open).not.toHaveBeenCalled()

    act(() => { instance.actions.setGroupBy('flat') })
    expect(row().querySelector('[data-session-favorite]')).not.toBeNull()
    click(row().querySelector('button')!)
    click(menuItemByText(zh.sessionUnfavorite)!)
    expect(instance.getSnapshot().favoriteSessionIds).toEqual([])
    expect(row().querySelector('[data-session-favorite]')).toBeNull()
    expect(props.open).not.toHaveBeenCalled()
  })
})

describe('session pinning', () => {
  it('leads with pinned sessions, shows the workspace count, and keeps them outside the five-row budget', async () => {
    workspacesState = { ...WORKSPACES_STATE, pinnedSessionIds: ['s6', 's5'] as SessionId[] }
    const props = await renderBrowser()

    const workspaceRow = () => treeRowByText('绘画收集')!
    expect(workspaceRow().querySelector('[data-workspace-pin-count]')?.textContent).toContain('2')

    click(workspaceRow())
    expect(allSectionSessionRows().map(row => row.textContent?.trim())).toEqual([
      '导出脚本', '参考图收集', '画布草图', '配色研究', '构图笔记', '笔刷测试',
    ])
    expect(allSectionSessionRows()[0]!.querySelector('[data-session-pin]')).not.toBeNull()
    expect(allSectionSessionRows()[1]!.querySelector('[data-session-pin]')).not.toBeNull()
    expect(allSectionSessionRows()[2]!.querySelector('[data-session-pin]')).toBeNull()
    expect(container.querySelector('[class*="overflowButton"]')).toBeNull()

    const collapse = buttonByAria(zh.collapsePinnedSessions)!
    expect(collapse.getAttribute('aria-expanded')).toBe('true')
    click(collapse)
    expect(allSectionSessionRows().map(row => row.textContent?.trim())).toEqual([
      '画布草图', '配色研究', '构图笔记', '笔刷测试',
    ])
    expect(buttonByAria(zh.expandPinnedSessions)?.getAttribute('aria-expanded')).toBe('false')
    click(buttonByAria(zh.expandPinnedSessions)!)
    expect(allSectionSessionRows()).toHaveLength(6)
    expect(props.open).not.toHaveBeenCalled()
  })

  it('keeps the compact recency section at three recent rows plus the pinned rows', async () => {
    workspacesState = { ...WORKSPACES_STATE, pinnedSessionIds: ['s6', 's5'] as SessionId[] }
    await renderBrowser()

    const recentsWorkspace = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.textContent?.includes('绘画收集')
        && row.closest('section')?.querySelector('h3')?.textContent === zh.recents)!
    click(recentsWorkspace)

    expect(recentsSectionSessionRows().map(row => row.textContent?.trim())).toEqual([
      '导出脚本', '参考图收集', '画布草图', '配色研究', '构图笔记',
    ])
    expect(recentsSectionSessionRows()[0]!.querySelector('[data-session-pin]')).not.toBeNull()
    expect(recentsSectionSessionRows()[1]!.querySelector('[data-session-pin]')).not.toBeNull()
    expect(recentsSectionSessionRows()[2]!.querySelector('[data-session-pin]')).toBeNull()
    expect(container.querySelector('[class*="overflowButton"]')?.textContent)
      .toBe(zh.sessionsExpand.replace('{n}', '1'))

    click(buttonByAria(zh.collapsePinnedSessions)!)
    expect(recentsSectionSessionRows().map(row => row.textContent?.trim())).toEqual([
      '画布草图', '配色研究', '构图笔记',
    ])
    expect(container.querySelector('[class*="overflowButton"]')?.textContent)
      .toBe(zh.sessionsExpand.replace('{n}', '1'))
  })

  it('pins and unpins through the session menu using the host pin actions', async () => {
    const props = await renderBrowser()
    click(treeRowByText('绘画收集')!)
    const row = () => sessionRowByText('画布草图')!

    click(row().querySelector('button')!)
    expect(menuItemByText(zh.sessionPin)).toBeDefined()
    click(menuItemByText(zh.sessionPin)!)
    expect(props.pinSession).toHaveBeenCalledWith('s1')
    expect(props.open).not.toHaveBeenCalled()

    workspacesState = { ...WORKSPACES_STATE, pinnedSessionIds: ['s1'] as SessionId[] }
    await rerenderWith({})
    expect(row().querySelector('[data-session-pin]')?.getAttribute('aria-label')).toBe(zh.sessionPinned)
    expect(treeRowByText('绘画收集')!.querySelector('[data-workspace-pin-count]')?.textContent).toContain('1')

    click(row().querySelector('button')!)
    expect(menuItemByText(zh.sessionUnpin)).toBeDefined()
    click(menuItemByText(zh.sessionUnpin)!)
    expect(props.unpinSession).toHaveBeenCalledWith('s1')
    expect(props.open).not.toHaveBeenCalled()
  })

  it('shares the pin order and marker with the flat list', async () => {
    workspacesState = { ...WORKSPACES_STATE, pinnedSessionIds: ['s6'] as SessionId[] }
    await renderBrowser()
    act(() => { instance.actions.setGroupBy('flat') })

    const rows = [...container.querySelectorAll<HTMLElement>('[class*="sessionRow"]')]
    expect(rows.map(row => row.textContent?.trim())).toEqual([
      '导出脚本', '画布草图', '配色研究', '构图笔记', '笔刷测试', '参考图收集', 'README 整理',
    ])
    expect(rows[0]!.querySelector('[data-session-pin]')).not.toBeNull()
    expect(rows[1]!.querySelector('[data-session-pin]')).toBeNull()
  })
})

describe('enhanced workspace browser', () => {
  it('keeps the built-in workspace behavior: the row collects its sessions (click toggles, plus starts a session, overflow bounds the list)', async () => {
    const props = await renderBrowser()
    // Baseline adoption puts every workspace at the root account.
    expect(treeitemRows().map(row => row.textContent?.trim())).toEqual(
      expect.arrayContaining([expect.stringContaining('绘画收集'), expect.stringContaining('文档')]),
    )
    // Collapsed: no session rows.
    expect(rowByText('画布草图')).toBeUndefined()

    // Clicking the workspace row in the tree expands the collected sessions —
    // it does NOT start a new session (the previous wrong effect), and the
    // recency row for the same workspace keeps its own expansion state.
    click(treeRowByText('绘画收集')!)
    expect(rowByText('画布草图')).toBeDefined()
    expect(rowByText('导出脚本')).toBeUndefined()
    expect(props.startSession).not.toHaveBeenCalled()

    // The overflow control bounds the list at five rows and expands on demand.
    const overflowMore = [...container.querySelectorAll<HTMLElement>('.overflowButton, [class*="overflowButton"]')]
      .find(node => node.textContent?.includes('1'))
    expect(overflowMore, 'overflow row should offer the remaining 1 session').toBeDefined()
    // The session title's text edge aligns with the overflow button's text
    // edge: the row has no leading status slot, so its padding equals the
    // overflow button's margin + 8px text padding.
    const sessionRow = sessionRowByText('画布草图')!
    expect(sessionRow.style.paddingLeft).toBe('30px')
    expect(overflowMore!.style.marginLeft).toBe('22px')
    expect(parseFloat(sessionRow.style.paddingLeft))
      .toBe(parseFloat(overflowMore!.style.marginLeft) + 8)
    click(overflowMore!)
    expect(rowByText('导出脚本')).toBeDefined()
    const overflowLess = [...container.querySelectorAll<HTMLElement>('[class*="overflowButton"]')]
      .find(node => node.textContent?.includes('收起'))
    click(overflowLess!)
    expect(rowByText('导出脚本')).toBeUndefined()

    // Collapse again: the list hides entirely.
    click(treeRowByText('绘画收集')!)
    expect(rowByText('画布草图')).toBeUndefined()

    // The plus button starts a session in that workspace and opens the row.
    const plus = buttonByAria('在「绘画收集」中新建会话')
    expect(plus).toBeDefined()
    click(plus!)
    expect(props.startSession).toHaveBeenCalledWith('w-art')
    expect(rowByText('画布草图')).toBeDefined()
  })

  it('Cmd/Ctrl+N is the plus-button effect, keyboarded: new session in the current workspace (then the recent workspace, then the plain New Session view) and the group opens', async () => {
    sessionsState = withCurrent(SESSIONS_STATE, 's2')
    const props = await renderBrowser()

    // s2 属「绘画收集」；先收起该组再按 Cmd+N —— 与行内 + 按钮完全同效：
    // 会话组被展开、startSession 显式带上当前会话所在的工作区。
    click(treeRowByText('绘画收集')!)
    expect(rowByText('画布草图')).toBeUndefined()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }))
    })
    expect(props.startSession).toHaveBeenCalledWith('w-art')
    expect(rowByText('画布草图'), 'Cmd+N opens the workspace group like the plus button').toBeDefined()

    // 没有当前会话时落到第一个列出的工作区（0.1.5-rc.2 起快照不再暴露
    // recentWorkspaceId，Host 顺序的第一个工作区即最近语义；Ctrl+N 同义）——
    // 目标是它的行，同样展开其会话组。
    vi.mocked(props.startSession).mockClear()
    act(() => {
      sessionsState = SESSIONS_STATE
      workspacesState = {
        ...WORKSPACES_STATE,
        items: [WORKSPACES[1]!, WORKSPACES[0]!], // 文档 排到最前
      } as typeof WORKSPACES_STATE
      root.render(<EnhancedWorkspaceBrowser {...props} />)
    })
    expect(rowByText('README 整理')).toBeUndefined()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }))
    })
    expect(props.startSession).toHaveBeenCalledWith('w-docs')
    expect(rowByText('README 整理'), 'the recent workspace group opens too').toBeDefined()

    // 既无当前会话也无工作区：无参 startSession（内置 New Session 视图）。
    vi.mocked(props.startSession).mockClear()
    act(() => {
      sessionsState = SESSIONS_STATE
      workspacesState = { ...WORKSPACES_STATE, items: [] } as typeof WORKSPACES_STATE
      root.render(<EnhancedWorkspaceBrowser {...props} />)
    })
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }))
    })
    expect(props.startSession).toHaveBeenCalledWith()

    // 变体与噪声键不触发：裸 n、Cmd+Shift+N、Cmd+Alt+N、Cmd+J、按键重复。
    vi.mocked(props.startSession).mockClear()
    for (const init of [
      { key: 'n' },
      { key: 'n', metaKey: true, shiftKey: true },
      { key: 'n', metaKey: true, altKey: true },
      { key: 'j', metaKey: true },
    ]) {
      act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true })) })
    }
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, repeat: true, bubbles: true }))
    })
    expect(props.startSession).not.toHaveBeenCalled()
  })

  it('wraps workspaces into multi-level directories: root folder, subfolder, and a move into the folder', async () => {
    await renderBrowser()

    // Root-level "New folder" icon button (tooltip-seated) opens the input dialog.
    click(buttonByAria('新建目录')!)
    const [dialogInput] = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(input => input.getAttribute('aria-label') === '目录名称')
    expect(dialogInput).toBeDefined()
    typeText(dialogInput!, '产品组')
    click(buttonByAria('确认') ?? [...document.body.querySelectorAll('button')]
      .find(button => button.textContent === '确认')!)

    // The folder row appears at depth 1.
    const folderRow = rowByText('产品组')
    expect(folderRow).toBeDefined()

    // Folder menu → New subfolder nests a second level.
    openRowMenu('产品组')
    expect(menuItemByText(zh.relocateWorkspace), 'folder menu must not offer workspace relocate').toBeUndefined()
    click(menuItemByText('新建子目录')!)
    const subInput = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(input => input.getAttribute('aria-label') === '目录名称').at(-1)
    typeText(subInput!, '客户端')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)

    // The subfolder hides under the collapsed parent and appears once expanded.
    expect(rowByText('客户端')).toBeUndefined()
    click(folderRow!)
    expect(rowByText('客户端')).toBeDefined()

    // Move the docs workspace into 产品组 (menu → move-to picker).
    openRowMenu('文档')
    click(menuItemByText('移动到…')!)
    const topLevelOption = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(option => option.textContent?.includes('产品组'))
    expect(topLevelOption).toBeDefined()
    click(topLevelOption!)
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)

    // The workspace now renders inside the folder branch, not at the root.
    const nestedDocs = treeRowByText('文档')
    expect(nestedDocs).toBeDefined()
    const folderBranch = nestedDocs!.closest('[class*="folderBranch"]')
    expect(folderBranch, 'docs workspace should live inside the folder branch').toBeDefined()
    expect(folderBranch!.textContent).toContain('产品组')
  })

  it('creates a subfolder straight from the folder-row plus, without toggling the row', async () => {
    await renderBrowser()

    // A collapsed root-level folder to host the subfolder.
    click(buttonByAria('新建目录')!)
    let input = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(field => field.getAttribute('aria-label') === '目录名称').at(-1)
    typeText(input!, '产品组')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)
    const folderRow = rowByText('产品组')
    expect(folderRow, 'the folder row appears').toBeDefined()
    expect(folderRow!.getAttribute('aria-expanded'), 'new folders start collapsed').toBe('false')

    // The plus sits in the folder row's own action group, tagged for the folder.
    const plus = folderRow!.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.newSubfolderAria.replace('{name}', '产品组')}"]`,
    )
    expect(plus, 'the folder row exposes the new-subfolder plus').toBeDefined()
    click(plus!)

    // The same in-place dialog the menu's "新建子目录" opens: folder-name input.
    input = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(field => field.getAttribute('aria-label') === '目录名称').at(-1)
    expect(input, 'the row plus opens the create-subfolder dialog').toBeDefined()
    typeText(input!, '客户端')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)

    // The plus click stops propagation: the collapsed folder stays collapsed,
    // and its new child hides under it until expanded.
    expect(folderRow!.getAttribute('aria-expanded'), 'clicking the plus does not fold the row').toBe('false')
    expect(rowByText('客户端'), 'the subfolder hides under the collapsed parent').toBeUndefined()
    click(folderRow!)
    expect(rowByText('客户端'), 'the subfolder lands inside the folder').toBeDefined()
  })

  it('deleting a folder promotes its workspaces back to the top level', async () => {
    const props = await renderBrowser()
    // Create 归档 at the root, move 绘画收集 into it.
    click(buttonByAria('新建目录')!)
    const input = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(field => field.getAttribute('aria-label') === '目录名称').at(-1)
    typeText(input!, '归档')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)

    openRowMenu('绘画收集')
    click(menuItemByText('移动到…')!)
    click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(option => option.textContent?.includes('归档'))!)
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)
    // The leaf hides under the collapsed folder; expand to verify the move.
    click(rowByText('归档')!)
    expect(treeRowByText('绘画收集')!.closest('[class*="folderBranch"]')?.textContent).toContain('归档')

    // Delete the folder: the confirmation dialog names the promotion parent.
    openRowMenu('归档')
    click(menuItemByText('删除目录')!)
    const dialogText = document.body.textContent ?? ''
    expect(dialogText).toContain('其中的工作区与子目录将上移到「（顶层）」')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '删除')!)

    // Promoted: the workspace is a root leaf again, the folder is gone.
    expect(rowByText('归档')).toBeUndefined()
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(treeRowByText('绘画收集')!.closest('[class*="folderBranch"]')).toBeNull()
  })

  it('workspace delete confirm commits the host delete and closes the dialog (regression: dead confirm button)', async () => {
    const props = await renderBrowser()

    // Row menu → 删除工作区 opens the browser's confirm dialog.
    openRowMenu('绘画收集')
    click(menuItemByText('删除工作区')!)
    const dialog = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)
    expect(dialog, 'confirm dialog should open').toBeDefined()

    // Confirm via the footer's danger button. Before the fix, the seat's
    // confirm closure captured the PRE-dialog `deleteWorkspaceTarget` (null)
    // forever, so this click silently did nothing: no host call, no busy
    // latch, no error, dialog stayed open — the reported "删除不了" hang.
    const confirmButton = [...dialog!.querySelectorAll('button')]
      .find(button => button.textContent === '删除工作区')
    expect(confirmButton, 'danger confirm button').toBeDefined()
    click(confirmButton!)

    // The host delete fires exactly once, for the row's workspace id.
    expect(props.deleteWorkspace).toHaveBeenCalledTimes(1)
    expect(props.deleteWorkspace).toHaveBeenCalledWith(W('w-art'))

    // The resolved delete closes the dialog (microtask flush inside act).
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector('[role="dialog"]'), 'dialog closes after the committed delete').toBeNull()
  })

  it('relocates a workspace from the row menu: path input, derived name, and localized failures', async () => {
    const props = await renderBrowser()
    const relocateInput = (): HTMLInputElement | undefined =>
      [...document.body.querySelectorAll<HTMLInputElement>('input')]
        .find(field => field.getAttribute('aria-label') === zh.relocatePathLabel)
    const relocateStart = (): HTMLButtonElement | undefined => buttonByText(zh.relocateStart)

    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    const input = relocateInput()
    expect(input, 'relocate dialog should open with the target-path input').toBeDefined()
    expect(input!.value).toBe('/projects/w-docs')

    // Relative paths are blocked with the localized warning.
    typeText(input!, 'new-docs')
    expect(document.body.textContent).toContain(zh.relocatePathInvalid)
    expect(relocateStart()!.disabled).toBe(true)

    // A fully qualified path shows the derived name and submits path + name.
    typeText(input!, '/Users/havoc/projects/new-docs/')
    expect(document.body.textContent).toContain(zh.relocateNameHint.replace('{name}', 'new-docs'))
    expect(relocateStart()!.disabled).toBe(false)
    click(relocateStart()!)
    expect(props.relocateWorkspace).toHaveBeenCalledWith(
      W('w-docs'), '/Users/havoc/projects/new-docs/', 'new-docs',
    )
    await act(async () => { await Promise.resolve() })
    // The same window now shows the staged progress bar.
    expect(document.body.querySelector('[role="progressbar"]'), 'progress bar while in flight').not.toBeNull()
    expect(document.body.textContent).toContain(zh.relocateProgressFooter)
    await waitForRelocateDone()
    expect(document.body.textContent).toContain(zh.relocateDoneTitle)
    click(buttonByText(zh.relocateDoneClose)!)
    expect(document.querySelector('[role="dialog"]'), 'dialog closes after Done').toBeNull()

    // A Host refusal without active-session details keeps the window open and
    // maps the stable RPC code in the error panel.
    vi.mocked(props.relocateWorkspace).mockRejectedValueOnce(Object.assign(new Error('busy'), {
      rpcError: { code: 'workspace/relocation-active' },
    }))
    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    typeText(relocateInput()!, '/Users/havoc/projects/other-docs')
    click(relocateStart()!)
    await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).toContain(zh.relocateErrorActive)
    expect(document.body.textContent).toContain(zh.relocateErrorTitle)
    expect(document.querySelector('[role="dialog"]'), 'error keeps the window open').not.toBeNull()
  })

  it('opens a strong terminate confirmation for an active-session relocation refusal in the same window', async () => {
    const props = await renderBrowser()
    const activeError = Object.assign(new Error('busy'), {
      rpcError: {
        code: 'workspace/relocation-active',
        details: {
          workspaceId: W('w-docs'),
          sessions: [{ sessionId: 's7', live: true, activity: [{ kind: 'turn' }] }],
        },
      },
    })
    vi.mocked(props.relocateWorkspace).mockRejectedValueOnce(activeError)
    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    const relocateInput = (): HTMLInputElement | undefined =>
      [...document.body.querySelectorAll<HTMLInputElement>('input')]
        .find(field => field.getAttribute('aria-label') === zh.relocatePathLabel)
    typeText(relocateInput()!, '/Users/havoc/projects/other-docs')
    click(buttonByText(zh.relocateStart)!)
    await act(async () => { await Promise.resolve() })

    // The warning step replaces the path content inside the same window.
    expect(document.body.textContent).toContain(zh.relocateWarningTitle.replace('{n}', '1'))
    expect(document.body.textContent).toContain(zh.relocateWarningDesc)
    expect(document.body.textContent).toContain(zh.relocateWarningNote)
    expect(document.body.textContent).toContain('README 整理')
    expect(document.body.textContent).toContain(zh.relocateActivityLive)
    expect(document.body.textContent).toContain(zh.relocateActivityTurn)
    expect(relocateInput(), 'path input hidden in the warning step').toBeUndefined()
    expect(props.killSessions).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)

    // Cancel aborts the single window.
    click(buttonByText(zh.cancel)!)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(props.killSessions).not.toHaveBeenCalled()
  })

  it('terminates the named sessions on confirmation and completes the relocation in the same window', async () => {
    const props = await renderBrowser()
    const activeError = Object.assign(new Error('busy'), {
      rpcError: {
        code: 'workspace/relocation-active',
        details: {
          workspaceId: W('w-docs'),
          sessions: [{ sessionId: 's7', live: true, activity: [{ kind: 'job' }] }],
        },
      },
    })
    vi.mocked(props.relocateWorkspace).mockRejectedValueOnce(activeError)
    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    const relocateInput = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .find(field => field.getAttribute('aria-label') === zh.relocatePathLabel)
    typeText(relocateInput!, '/Users/havoc/projects/other-docs')
    click(buttonByText(zh.relocateStart)!)
    await act(async () => { await Promise.resolve() })

    const killConfirm = buttonByText(zh.relocateKillConfirm)
    expect(killConfirm, 'destructive confirm button').toBeDefined()
    click(killConfirm!)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

    expect(props.killSessions).toHaveBeenCalledTimes(1)
    expect(props.killSessions).toHaveBeenCalledWith(['s7'])
    expect(props.relocateWorkspace).toHaveBeenCalledTimes(2)
    expect(props.relocateWorkspace).toHaveBeenLastCalledWith(
      W('w-docs'), '/Users/havoc/projects/other-docs', 'other-docs',
    )
    await waitForRelocateDone()
    expect(document.body.textContent).toContain(zh.relocateDoneTitle)
    expect(document.body.textContent).toContain(zh.relocateDoneTerminated.replace('{n}', '1'))
    click(buttonByText(zh.relocateDoneClose)!)
    expect(document.querySelector('[role="dialog"]'), 'dialog closes after Done').toBeNull()
  })

  it('shows a retryable error when sessions could not be terminated', async () => {
    const props = await renderBrowser()
    vi.mocked(props.relocateWorkspace).mockRejectedValueOnce(Object.assign(new Error('busy'), {
      rpcError: {
        code: 'workspace/relocation-active',
        details: {
          workspaceId: W('w-docs'),
          sessions: [{ sessionId: 's7', live: true, activity: [] }],
        },
      },
    }))
    vi.mocked(props.killSessions).mockRejectedValueOnce(new SessionKillError([
      { sessionId: 's7', reason: 'live' },
    ]))
    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    const relocateInput = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .find(field => field.getAttribute('aria-label') === zh.relocatePathLabel)
    typeText(relocateInput!, '/Users/havoc/projects/other-docs')
    click(buttonByText(zh.relocateStart)!)
    await act(async () => { await Promise.resolve() })
    click(buttonByText(zh.relocateKillConfirm)!)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

    expect(document.body.textContent).toContain(zh.relocateErrorTitle)
    expect(document.body.textContent).toContain(zh.relocateKillFailed.replace('{names}', 'README 整理'))
    expect(document.body.textContent).toContain(zh.relocateErrorNoteKill)
    expect(props.relocateWorkspace).toHaveBeenCalledTimes(1)
    const retry = buttonByText(zh.relocateRetry)
    expect(retry, 'retry action').toBeDefined()

    // The default kill mock resolves on retry; the same window reaches done.
    click(retry!)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(props.killSessions).toHaveBeenCalledTimes(2)
    expect(props.relocateWorkspace).toHaveBeenCalledTimes(2)
    await waitForRelocateDone()
    expect(document.body.textContent).toContain(zh.relocateDoneTitle)
  })

  it('reveals the relocated workspace from the done panel', async () => {
    const props = await renderBrowser()
    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    const relocateInput = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .find(field => field.getAttribute('aria-label') === zh.relocatePathLabel)
    typeText(relocateInput!, '/Users/havoc/projects/other-docs')
    click(buttonByText(zh.relocateStart)!)
    await act(async () => { await Promise.resolve() })
    await waitForRelocateDone()
    expect(document.body.textContent).toContain(zh.relocateDoneTitle)

    click(buttonByText(zh.relocateDoneOpen)!)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(instance.store.getSnapshot().groupExpansion[W('w-docs')]).toBe(true)
    expect(instance.store.getSnapshot().groupExpansion[recentGroupKey(W('w-docs'))]).toBe(true)
    expect(props.relocateWorkspace).toHaveBeenCalledTimes(1)
  })

  it('renders the staged progress bar while relocation is in flight', async () => {
    const props = await renderBrowser()
    let resolveRelocate: (() => void) | undefined
    vi.mocked(props.relocateWorkspace).mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveRelocate = resolve
    }))
    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    const relocateInput = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .find(field => field.getAttribute('aria-label') === zh.relocatePathLabel)
    typeText(relocateInput!, '/Users/havoc/projects/other-docs')
    click(buttonByText(zh.relocateStart)!)

    expect(document.body.querySelector('[role="progressbar"]'), 'progress bar shown').not.toBeNull()
    expect(document.body.textContent).toContain(zh.relocateProgressChecking)
    expect(document.body.textContent).toContain(zh.relocateProgressFooter)
    expect(buttonByText(zh.relocateProgressButton)?.disabled).toBe(true)
    expect(document.body.textContent).not.toContain(zh.relocateDoneTitle)

    await act(async () => { resolveRelocate?.() })
    await waitForRelocateDone()
    expect(document.body.textContent).toContain(zh.relocateDoneTitle)
  })

  it('returns to the path step with the draft after a non-active relocation failure', async () => {
    const props = await renderBrowser()
    vi.mocked(props.relocateWorkspace).mockRejectedValueOnce(Object.assign(new Error('exists'), {
      rpcError: { code: 'workspace/relocation-target-exists' },
    }))
    openRowMenu('文档')
    click(menuItemByText(zh.relocateWorkspace)!)
    const relocateInput = (): HTMLInputElement | undefined =>
      [...document.body.querySelectorAll<HTMLInputElement>('input')]
        .find(field => field.getAttribute('aria-label') === zh.relocatePathLabel)
    typeText(relocateInput()!, '/Users/havoc/projects/existing')
    click(buttonByText(zh.relocateStart)!)
    await act(async () => { await Promise.resolve() })

    expect(document.body.textContent).toContain(zh.relocateErrorTitle)
    expect(document.body.textContent).toContain(zh.relocateErrorTargetExists)
    expect(document.body.textContent).toContain(zh.relocateErrorNoteOriginal)
    expect(relocateInput(), 'path input replaced by the error panel').toBeUndefined()

    click(buttonByText(zh.relocateBackToPath)!)
    expect(relocateInput()?.value).toBe('/Users/havoc/projects/existing')
    expect(document.body.textContent).not.toContain(zh.relocateErrorTitle)
  })

  it('renders five ordinary recent workspace rows with a section total, expandable and without per-row counts', async () => {
    // Six dirs total — the recency section must show exactly the five most
    // recent ones; the sixth stays in the tree below the bottom border.
    workspacesState = {
      ...WORKSPACES_STATE,
      items: [
        ...WORKSPACES,
        workspace('w-x1', '甲组', []),
        workspace('w-x2', '乙组', []),
        workspace('w-x3', '丙组', []),
        workspace('w-x4', '丁组', []),
      ],
    }
    await renderBrowser()
    const section = container.querySelector('section')
    expect(section, 'recency section should render with workspaces present').toBeDefined()
    const recentRows = [...section!.querySelectorAll<HTMLElement>('[class*="workspaceRow"]')]
    expect(recentRows.length).toBe(5)
    expect(section!.querySelector('[class*="sectionCount"]')?.textContent).toBe('5')
    expect(recentRows[0]!.textContent).toContain('绘画收集')
    expect(section!.querySelector('[role="treeitem"]')!.getAttribute('aria-expanded')).toBe('false')
    expect(section!.querySelector('[class*="rowCount"]'), 'recency rows carry no session-count badge').toBeNull()
    expect(section!.querySelector('[class*="rowTime"]'), 'recency rows show no relative time either (stamps stay in the store)').toBeNull()

    // A recency row expands its session list exactly like an original
    // workspace row — but with its OWN expansion memory: the tree row for
    // the same workspace stays collapsed (no open/close linkage).
    expect(section!.querySelector('[class*="sessionRow"]')).toBeNull()
    click(recentRows[0]!)
    const expandedSession = [...section!.querySelectorAll<HTMLElement>('[class*="sessionRow"]')]
      .find(row => row.textContent?.includes('画布草图'))
    expect(expandedSession, 'recency row expands the workspace session list').toBeDefined()
    expect(treeRowByText('绘画收集')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows three recent session names plus every status-bearing session and counts only genuinely hidden rows', async () => {
    await renderBrowser()
    const section = container.querySelector('section')!
    click([...section.querySelectorAll<HTMLElement>('[class*="workspaceRow"]')][0]!)
    const titles = () => [...section.querySelectorAll<HTMLElement>('[class*="sessionRow"]')].map(row => row.textContent)
    expect(titles()).toHaveLength(3)
    statusState = new Map([
      ['s5' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
      ['s6' as SessionId, { running: false, pendingInteraction: { key: 'approval:s6', kind: 'approval', sessionId: 's6' as SessionId }, completionUnread: false, completionFailed: false }],
    ])
    await rerenderWith({})
    expect(titles()).toHaveLength(5)
    expect(titles().some(title => title?.includes('参考图收集'))).toBe(true)
    expect(titles().some(title => title?.includes('导出脚本'))).toBe(true)
    const more = section.querySelector<HTMLButtonElement>('[class*="overflowButton"]')!
    expect(more.textContent).toBe(t('sessionsExpand', { n: 1 }))
    click(more)
    expect(titles()).toHaveLength(6)
    click(section.querySelector<HTMLButtonElement>('[class*="overflowButton"]')!)
    expect(titles()).toHaveLength(5)
  })

  it('keeps an overflow workspace for ten minutes after its last status clears and expires without another event', async () => {
    vi.useFakeTimers()
    try {
      const extra = {
        ...workspace('w-old', '缓退工作区', ['old']),
        createdAt: new Date(NOW - 172_800_000).toISOString(),
      }
      workspacesState = {
        ...WORKSPACES_STATE,
        items: [...WORKSPACES, ...['a', 'b', 'c'].map(id => workspace(id, id, [])), extra],
      }
      sessionsState = {
        ...SESSIONS_STATE,
        ids: [...SESSIONS_STATE.ids, 'old'],
        byId: { ...SESSIONS_BY_ID, old: session('old', '旧任务', 172_800_000) },
      }
      statusState = new Map([['old' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }]])
      await renderBrowser()
      const recentCount = () => container.querySelector('section [class*="sectionCount"]')?.textContent
      expect(recentCount()).toBe('6')
      statusState = new Map()
      await rerenderWith({})
      expect(recentCount()).toBe('6')
      await act(async () => { await vi.advanceTimersByTimeAsync(9 * 60_000) })
      await rerenderWith({}) // Unrelated renders must not extend the deadline.
      expect(recentCount()).toBe('6')
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(recentCount()).toBe('5')
    } finally {
      vi.useRealTimers()
    }
  })

  it('collapses each section from its own header: the all-button folds folders and tree rows only, the recents-button only the recency rows', async () => {
    await renderBrowser()
    // A folder holding the art workspace.
    click(buttonByAria('新建目录')!)
    const input = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(field => field.getAttribute('aria-label') === '目录名称').at(-1)
    typeText(input!, '产品组')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)
    openRowMenu('绘画收集')
    click(menuItemByText('移动到…')!)
    click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(option => option.textContent?.includes('产品组'))!)
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)

    // Expand everything: the folder (reveals the nested workspace), the tree
    // workspace's session list, and the recency row's own session list.
    click(rowByText('产品组')!)
    expect(treeRowByText('绘画收集'), 'nested workspace reveals once the folder opens').toBeDefined()
    expect(sessionRowByText('画布草图'), 'single-child folder automatically opens the workspace session list').toBeDefined()
    const recencySection = [...container.querySelectorAll('section')]
      .find(section => section.querySelector('h3')?.textContent === zh.recents)!
    click([...recencySection.querySelectorAll<HTMLElement>('[class*="workspaceRow"]')][0]!)
    expect(recencySection.querySelector('[class*="sessionRow"]')).not.toBeNull()

    // The collapse icon button sits in BOTH section headers.
    const allSection = [...container.querySelectorAll('section')]
      .find(section => section.querySelector('h3')?.textContent === zh.all)!
    const allCollapse = [...allSection.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.getAttribute('aria-label') === zh.collapseAll)
    expect(allCollapse, 'collapse-all button sits beside the new-folder action').toBeDefined()
    const recentsCollapse = [...recencySection.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.getAttribute('aria-label') === zh.collapseAll)
    expect(recentsCollapse, 'collapse-all button sits in the recents header too').toBeDefined()

    // The "all" header's button folds only its own section: the folder and
    // the tree session rows collapse, while the recency rows stay open.
    click(allCollapse!)
    expect(sessionRowByText('画布草图'), 'tree session rows fold back').toBeUndefined()
    expect(rowByText('产品组')!.getAttribute('aria-expanded')).toBe('false')
    // The nested workspace row is hidden again under the collapsed folder;
    // the tree itself keeps the membership intact.
    expect(treeRowByText('绘画收集'), 'workspace hides with its collapsed folder').toBeUndefined()
    expect(recencySection.querySelector('[class*="sessionRow"]'), 'recency rows keep their expansion').not.toBeNull()
    const folderId = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    expect(workspaceIdsOf(instance.getSnapshot().folders[folderId])).toContain(W('w-art'))
    expect(instance.getSnapshot().folderExpansion).toEqual({})
    expect(instance.getSnapshot().groupExpansion).toEqual({ [recentGroupKey(W('w-art'))]: true })

    // The recents header's button then folds only the recency rows; the
    // already-collapsed tree stays untouched.
    click(recentsCollapse!)
    expect(recencySection.querySelector('[class*="sessionRow"]'), 'recency rows fold on their own button').toBeNull()
    expect(instance.getSnapshot().groupExpansion).toEqual({})
  })

  it('collapses both modules from the browser header button: recency rows and the workspace list fold together', async () => {
    await renderBrowser()
    // A folder holding the art workspace.
    click(buttonByAria('新建目录')!)
    const input = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(field => field.getAttribute('aria-label') === '目录名称').at(-1)
    typeText(input!, '产品组')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)
    openRowMenu('绘画收集')
    click(menuItemByText('移动到…')!)
    click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(option => option.textContent?.includes('产品组'))!)
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)

    // Expand everything: the folder (reveals the nested workspace), the tree
    // workspace's session list, and the recency row's own session list.
    click(rowByText('产品组')!)
    expect(treeRowByText('绘画收集'), 'nested workspace reveals once the folder opens').toBeDefined()
    expect(sessionRowByText('画布草图'), 'single-child folder automatically opens the workspace session list').toBeDefined()
    const recencySection = [...container.querySelectorAll('section')]
      .find(section => section.querySelector('h3')?.textContent === zh.recents)!
    click([...recencySection.querySelectorAll<HTMLElement>('[class*="workspaceRow"]')][0]!)
    expect(recencySection.querySelector('[class*="sessionRow"]')).not.toBeNull()

    // The browser header carries its own collapse-all button (beside the
    // view-options and add actions).
    const headerCollapse = buttonByAria(zh.collapseEverything)
    expect(headerCollapse, 'collapse-all button sits in the browser header').toBeDefined()

    // One click folds BOTH modules: recency rows and the workspace list.
    click(headerCollapse!)
    expect(recencySection.querySelector('[class*="sessionRow"]'), 'recency rows fold with the header button').toBeNull()
    expect(sessionRowByText('画布草图'), 'tree session rows fold too').toBeUndefined()
    expect(rowByText('产品组')!.getAttribute('aria-expanded')).toBe('false')
    expect(treeRowByText('绘画收集'), 'workspace hides with its collapsed folder').toBeUndefined()
    expect(instance.getSnapshot().folderExpansion).toEqual({})
    expect(instance.getSnapshot().groupExpansion).toEqual({})
  })

  it('opens palette navigation ancestors with ordinary compact lists and promotes the workspace in recents', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '父目录') })
    const parent = folderIdsOf(instance.getSnapshot().folders.root)[0]!
    act(() => { instance.actions.createFolder(parent, '子目录') })
    const child = folderIdsOf(instance.getSnapshot().folders[parent])[0]!
    act(() => {
      instance.actions.moveWorkspaceIn(W('w-art'), child)
      instance.actions.setGroupExpanded('w-art', false)
      instance.actions.setGroupExpanded(recentGroupKey(W('w-art')), false)
    })
    expect(treeRowByText('绘画收集')).toBeUndefined()
    act(() => { revealPaletteSession('w-art', 's6') })
    expect(instance.getSnapshot().folderExpansion[parent]).toBe(true)
    expect(instance.getSnapshot().folderExpansion[child]).toBe(true)
    expect(treeRowByText('绘画收集')!.getAttribute('aria-expanded')).toBe('true')
    expect(sessionRowByText('画布草图')).toBeDefined()
    expect(sessionRowByText('导出脚本')).toBeUndefined()
    expect(instance.getSnapshot().recentTouchById['w-art']).toBeGreaterThan(0)
    const recents = container.querySelector('[data-workspace-section="recents"]')!
    const recentRow = recents.querySelector('[class*="workspaceRow"]')!
    expect(recentRow.textContent).toContain('绘画收集')
    expect(recentRow.getAttribute('aria-expanded')).toBe('true')
    expect(recents.querySelectorAll('[class*="sessionRow"]')).toHaveLength(3)
    expect([...recents.querySelectorAll('[class*="sessionRow"]')].some(row => row.textContent?.includes('导出脚本'))).toBe(false)
    // Ordinary collapse remains possible; the navigation is a one-shot request.
    click(treeRowByText('父目录')!)
    expect(treeRowByText('绘画收集')).toBeUndefined()
  })

  it('replays a palette jump after sidebar hydration, including a folded sidebar', async () => {
    revealPaletteSession('w-docs', 's7')
    const props = await renderBrowser(defaultPersistence(), false, false)
    expect(instance.getSnapshot().recentTouchById['w-docs']).toBeGreaterThan(0)
    expect(instance.getSnapshot().groupExpansion['w-docs']).toBe(true)
    expect(props.expandSidebar).toHaveBeenCalled()
  })

  it('refreshes the recency stamp only when a new query lands; browsing gestures never touch', async () => {
    const props = await renderBrowser()
    // Mount baseline-seeds the observer: no query has been sent, no stamps.
    expect(instance.getSnapshot().recentTouchById).toEqual({})

    // Browsing gestures — expanding a row, starting a session, opening a
    // session — never refresh the recency stamp.
    click(treeRowByText('绘画收集')!)
    click(buttonByAria('在「绘画收集」中新建会话')!)
    const artSessionRow = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.textContent?.includes('画布草图'))
    click(artSessionRow!)
    expect(props.open).toHaveBeenCalledWith('s1')
    expect(instance.getSnapshot().recentTouchById).toEqual({})

    // A new query in w-art: the session stamp advances → the workspace gets
    // its recency stamp (w-docs, untouched by the query, stays unstamped).
    act(() => {
      sessionsState = {
        ...sessionsState,
        byId: {
          ...sessionsState.byId,
          s1: { ...sessionsState.byId['s1']!, updatedAt: NOW },
        },
      }
      root.render(<EnhancedWorkspaceBrowser {...props} />)
    })
    expect(instance.getSnapshot().recentTouchById['w-art']).toBeGreaterThan(0)
    expect(instance.getSnapshot().recentTouchById['w-docs']).toBeUndefined()
  })

  it('renders failed unread completions red and removes the dot once read', async () => {
    const failure = { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: true }
    statusState = new Map([['s2' as SessionId, failure]])
    sessionsState = {
      ...SESSIONS_STATE,
      byId: { ...SESSIONS_BY_ID, s1: { ...SESSIONS_BY_ID['s1']!, retainedBy: { mainView: 1 } } },
    }
    const props = await renderBrowser()
    const failedRow = (): HTMLElement => [...container.querySelectorAll<HTMLElement>('[class*="sessionRow"]')]
      .find(row => row.textContent?.includes('配色研究'))!
    expect(failedRow().querySelector('[data-state="error"]')).not.toBeNull()
    expect(failedRow().querySelector('[data-state="done"]')).toBeNull()
    expect(failedRow().textContent).toContain(zh.sessionStatusFailed)
    await act(async () => {
      statusState = new Map([['s2' as SessionId, { ...failure, completionUnread: false }]])
      root.render(<EnhancedWorkspaceBrowser {...props} />)
    })
    expect(failedRow().querySelector('[data-state]')).toBeNull()
  })

  it('renders the built-in status presentation: the loading dot on the running session and dir-level sync on its workspace', async () => {
    // 本会话 = s1（绘画收集 工作区的会话）且正在运行；s2 完成未读；s8 空闲。
    const byId = {
      ...SESSIONS_BY_ID,
      s1: { ...SESSIONS_BY_ID['s1']!, running: true, retainedBy: { mainView: 1 } },
      s8: { ...SESSIONS_BY_ID['s1']!, id: 's8' as SessionId, displayTitle: '空闲会话', running: false },
    }
    sessionsState = {
      ...SESSIONS_STATE,
      ids: [...SESSIONS_STATE.ids, 's8' as SessionId],
      byId,
    } as typeof SESSIONS_STATE
    // s2's observed stop outside the main view still needs acknowledgement:
    // the completion reminder — the ONLY green-dot fact (idle s8 carries none).
    statusState = new Map<SessionId, SessionStatus>([
      ['s2' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ])
    // 空闲会话挂进 w-art，才能与树行一起渲染。
    workspacesState = {
      ...WORKSPACES_STATE,
      items: [
        { ...WORKSPACES[0]!, sessionIds: [...WORKSPACES[0]!.sessionIds, 's8' as SessionId] },
        WORKSPACES[1]!,
      ],
    } as typeof WORKSPACES_STATE
    await renderBrowser()

    // 本会话正 loading：s1 行显示 ongoing 像素追逐点 + 屏幕阅读器文案；
    // dir 级同步：含本会话的「绘画收集」行图标点亮（最近行虽未展开，同样
    // 点亮——收起不熄灭，踪迹靠逐层标记读出）。
    const artRow = treeRowByText('绘画收集')!
    expect(artRow.getAttribute('aria-expanded')).toBe('true') // first-encounter expansion
    expect(artRow.querySelector('[class*="folderActive"]'), 'workspace holding the current session lights its glyph').not.toBeNull()
    expect(artRow.className, 'the workspace holding the current session carries the current-session wash').toContain('workspaceRowCurrent')
    const recencySection = [...container.querySelectorAll('section')]
      .find(section => section.querySelector('h3')?.textContent === zh.recents)
    expect(recencySection?.querySelector('[class*="folderActive"]'), 'the collapsed recency row holding the current session keeps its glyph lit').not.toBeNull()
    expect(recencySection?.querySelector('[class*="workspaceRowCurrent"]'), 'the collapsed recency row keeps its wash on').not.toBeNull()
    expect(recencySection?.querySelector<HTMLElement>('[class*="workspaceRowCurrent"]')?.style.getPropertyValue('--ew-current-wash'), 'recents keep the normal full wash').toBe('')
    expect(artRow.style.getPropertyValue('--ew-current-wash'), 'All keeps depth grading').toBe('4.2%')
    const sessionRowOf = (text: string): HTMLElement =>
      [...container.querySelectorAll<HTMLElement>('[class*="sessionRow"]')]
        .find(row => row.closest('section')?.querySelector('h3')?.textContent !== zh.recents
          && row.textContent?.includes(text))!
    const runningRow = sessionRowOf('画布草图') // s1
    expect(runningRow.querySelector('[data-state="ongoing"]'), 'running session shows the loading dot').not.toBeNull()
    expect(runningRow.querySelector('[class*="sessionStatusSlot"]'), 'session rows carry no leading status slot').toBeNull()
    expect(runningRow.className, 'the viewer-open session row carries the wash').toContain('sessionRowCurrent')
    expect(runningRow.textContent).toContain('运行中')
    expect(sessionRowOf('配色研究').querySelector('[data-state="done"]'), 'completed session shows the done dot').not.toBeNull()
    expect(sessionRowOf('配色研究').className, 'other session rows keep their plain surface').not.toContain('sessionRowCurrent')
    expect(sessionRowOf('空闲会话').querySelector('[data-state]'), 'idle sessions show no dot').toBeNull()
    // Trailing icon priority: TODO, favorite, escalation, loading (highest /
    // rightmost), then the hover-revealed row menu.
    act(() => {
      instance.actions.setSessionFavorite('s1', true)
      instance.actions.setSessionTodo('s1', true)
    })
    const markedRow = sessionRowOf('画布草图')
    const trailingIcons = [...markedRow.querySelectorAll('[data-session-todo], [data-session-favorite], [data-state="ongoing"]')]
    expect(trailingIcons.map(icon => icon.hasAttribute('data-session-todo')
      ? 'todo'
      : icon.hasAttribute('data-session-favorite') ? 'favorite' : 'loading'))
      .toEqual(['todo', 'favorite', 'loading'])
    const marks = markedRow.querySelector<HTMLElement>('[class*="sessionMarks"]')
    expect(marks, 'the resting icons ride one trailing group at the row edge').not.toBeNull()
    expect(marks!.parentElement, 'the marks group is a direct row child').toBe(markedRow)
    expect(marks!.querySelectorAll('[data-session-todo], [data-session-favorite], [data-state="ongoing"]')).toHaveLength(3)
    const loadingMark = markedRow.querySelector('[data-state="ongoing"]')!
    const rowActions = markedRow.querySelector('[class*="rowActions"]')!
    expect(loadingMark.compareDocumentPosition(rowActions) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the loading ring stays rightmost among the resting icons, before the hover actions').toBeTruthy()
    expect(marks!.compareDocumentPosition(rowActions) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the hover actions follow the resting group as a separate slot').toBeTruthy()
  })

  it('annotates a sandbox-escalation approval on the session row: amber dot + shield mark + its own status text; plain approvals keep the unadorned row', async () => {
    // s1 的待批审批是提权审批（approveEscalation 的 reason 前缀），s2 是普通
    // 审批 —— DSH 行模型对两者只给同一个 amber 等待点，提权标注是本浏览器的
    // 增强：盾牌 + 专属状态文案，落在行与 hover 卡上。
    await renderBrowser()
    const statusSnapshot: SessionStatusSnapshot = new Map<SessionId, SessionStatus>([
      ['s1' as SessionId, { running: false, pendingInteraction: { key: 'approval:1', kind: 'approval', sessionId: 's1' as SessionId, reason: 'escalate sandbox to workspace-write: 测试' }, completionUnread: false, completionFailed: false }],
      ['s2' as SessionId, { running: false, pendingInteraction: { key: 'approval:2', kind: 'approval', sessionId: 's2' as SessionId }, completionUnread: false, completionFailed: false }],
    ])
    act(() => {
      root.render(
        <EnhancedWorkspaceBrowser {...latestProps} useSessionStatus={selector => selector(statusSnapshot)} />,
      )
    })
    // 无当前会话时工作区行默认收起：先展开「绘画收集」，会话行才进 DOM。
    const artRow = treeRowByText('绘画收集')
    expect(artRow).toBeDefined()
    click(artRow!)

    const escalated = sessionRowByText('画布草图')! // s1
    expect(escalated.querySelector('[data-state="warning"]'), 'the elevation waits on the same amber dot as any approval').not.toBeNull()
    const mark = escalated.querySelector('[class*="escalationMark"]')
    expect(mark, 'the row carries the dedicated shield mark').not.toBeNull()
    expect(mark!.getAttribute('title'), 'the mark tooltip names the elevation').toBe(zh.sessionStatusEscalation)
    expect(escalated.textContent, 'the row status text names the elevation, not the generic wait').toContain(zh.sessionStatusEscalation)

    const plain = sessionRowByText('配色研究')! // s2
    expect(plain.querySelector('[data-state="warning"]'), 'a plain approval keeps the built-in amber dot').not.toBeNull()
    expect(plain.querySelector('[class*="escalationMark"]'), 'plain approvals carry no shield').toBeNull()
    expect(plain.textContent, 'the plain approval keeps the generic waiting-status text').toContain('等待处理')

    // hover 卡：提权审批列出专属状态行（同款 amber 点）。
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    const hoverRoot = createRoot(holder)
    await act(async () => {
      hoverRoot.render(
        <SessionHoverContent
          node={{
            id: 's1' as SessionId,
            current: false,
            title: '画布草图',
            blank: false,
            archived: false,
            pinned: false,
            pendingInteraction: 'escalation',
            running: false,
            runningSubagentCount: 0,
            completed: false,
            updatedAt: NOW,
            recentInputs: [],
            recentOutputs: [],
          }}
          now={NOW}
          t={t}
        />,
      )
    })
    expect(holder.textContent).toContain(zh.sessionStatusEscalation)
    expect(holder.querySelector('[data-state="warning"]'), 'the card status line carries the amber dot').not.toBeNull()
    await act(async () => { hoverRoot.unmount() })
    holder.remove()
  })

  it('marks a collapsed workspace with its hidden sessions\' top status dot: working loading / completed green; the hover card spells every count', async () => {
    // s1（绘画收集 的会话）正在运行；s7 完成未读（文档）。
    // 无「当前会话」——这个标记与 current 无关，只跟「收起 && 内部有会话
    // 状态」挂钩；idle 会话（s2..s6）一律不出点。
    sessionsState = {
      ...SESSIONS_STATE,
      byId: {
        ...SESSIONS_BY_ID,
        s1: { ...SESSIONS_BY_ID['s1']!, running: true },
      },
    } as typeof SESSIONS_STATE
    statusState = new Map<SessionId, SessionStatus>([
      ['s7' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ])
    await renderBrowser()

    // 收起（无当前会话时是默认态）即显示标记点——不依赖 hover，占操作
    // 按钮槽位的尾端。
    let artRow = treeRowByText('绘画收集')!
    expect(artRow.getAttribute('aria-expanded')).toBe('false')
    let busy = artRow.querySelector('[class*="rowBusy"]')
    expect(busy, 'collapsed dir with a working session carries the loading dot').not.toBeNull()
    expect(busy!.querySelector('[data-state="ongoing"]'), 'it is the session rows\' own pixel-chase loading dot').not.toBeNull()
    expect(busy!.getAttribute('title'), 'the dot carries the working-count label').toBe('1 个会话正在工作')
    expect(busy!.textContent, 'screen-reader copy matches the title').toContain('1 个会话正在工作')
    // 只有已完成会话的工作区（文档，s7 已完成）收起时带绿点。
    const docsBusy = treeRowByText('文档')!.querySelector('[class*="rowBusy"]')
    expect(docsBusy, 'collapsed workspace with only completed sessions carries the green done dot').not.toBeNull()
    expect(docsBusy!.querySelector('[data-state="done"]'), 'completed sub-sessions reflect the green dot').not.toBeNull()
    expect(docsBusy!.getAttribute('title')).toBe('1 个会话已完成')

    // 展开会话列表：标记点退场（会话行自己的点在场）。
    click(artRow)
    artRow = treeRowByText('绘画收集')!
    expect(artRow.getAttribute('aria-expanded')).toBe('true')
    expect(artRow.querySelector('[class*="rowBusy"]'), 'expanded dir: the session rows carry the dots').toBeNull()

    // 再收起：点回来，且一直跟着状态走。
    click(artRow)
    artRow = treeRowByText('绘画收集')!
    expect(artRow.getAttribute('aria-expanded')).toBe('false')
    expect(artRow.querySelector('[class*="rowBusy"]'), 'recollapsed dir regains the dot').not.toBeNull()

    // hover 二选一：点让位给操作按钮（菜单 + 新建），点直接消失。
    hover(artRow)
    artRow = treeRowByText('绘画收集')!
    expect(artRow.querySelector('[class*="rowBusy"]'), 'hover swaps the dot out for the action buttons').toBeNull()
    expect(artRow.querySelectorAll('button[aria-label*="绘画收集"]').length, 'the revealed row actions occupy the freed slot').toBeGreaterThan(0)
    // 离开后点回来。
    act(() => {
      artRow.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })
    expect(treeRowByText('绘画收集')!.querySelector('[class*="rowBusy"]'), 'leaving the row restores the dot').not.toBeNull()

    // s1 也完成未读：工作态的点换成绿色完成点（w-art 全体完成）。
    act(() => {
      sessionsState = {
        ...sessionsState,
        byId: {
          ...sessionsState.byId,
          s1: { ...SESSIONS_BY_ID['s1']!, running: false },
        },
      } as typeof SESSIONS_STATE
      statusState = new Map<SessionId, SessionStatus>([
        ['s7' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        // Every w-art member stopped outside the main view unread: the folder
        // carries the full green count (idle entries never count).
        ['s1' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        ['s2' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        ['s3' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        ['s4' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        ['s5' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        ['s6' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
      ])
      root.render(<EnhancedWorkspaceBrowser {...latestProps} />)
    })
    const doneBusy = treeRowByText('绘画收集')!.querySelector('[class*="rowBusy"]')
    expect(doneBusy, 'an all-completed collapsed dir keeps the done dot').not.toBeNull()
    expect(doneBusy!.querySelector('[data-state="ongoing"]'), 'no loading dot once nothing works').toBeNull()
    expect(doneBusy!.querySelector('[data-state="done"]'), 'the green done dot takes over').not.toBeNull()
    expect(doneBusy!.getAttribute('title')).toBe('6 个会话已完成')

    // 工作区 hover 卡（卡片组件级，HoverCard 壳是 ui-primitives 行为）：
    // 每个非零计数一条状态行 + 对应颜色的点。
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    const hoverRoot = createRoot(holder)
    await act(async () => {
      hoverRoot.render(
        <WorkspaceHoverContent label="绘画收集" cwd="/projects/w-art" createdAt={0} t={t} status={{ ongoing: 1 }} />,
      )
    })
    expect(holder.textContent).toContain('1 个会话正在工作')
    expect(holder.querySelector('[data-state="ongoing"]'), 'the card status line carries the loading dot').not.toBeNull()
    // 完成 + 工作并存：绿点状态行一起列出（工作优先在前）。
    await act(async () => {
      hoverRoot.render(
        <WorkspaceHoverContent label="绘画收集" cwd="/projects/w-art" createdAt={0} t={t} status={{ ongoing: 1, done: 2 }} />,
      )
    })
    expect(holder.textContent).toContain('2 个会话已完成')
    expect(holder.querySelector('[data-state="done"]'), 'the card status line carries the green done dot').not.toBeNull()
    await act(async () => { hoverRoot.unmount() })
    holder.remove()
  })

  it('marks each collapsed folder with its descendant workspaces\' aggregate top status dot, level by level', async () => {
    // 树：根 → 产品组 → [绘画收集(w-art, s1 正在运行), 子组 → 文档(w-docs,
    // s7 完成未读)]。收起的产品组行必须带「子树聚合点」（ongoing 优先于
    // done），子组行带自己的子树点——father dir 链逐层同步，与工作区行的
    // 折叠标记同一套 either/or 语义。
    sessionsState = {
      ...SESSIONS_STATE,
      byId: {
        ...SESSIONS_BY_ID,
        s1: { ...SESSIONS_BY_ID['s1']!, running: true },
      },
    } as typeof SESSIONS_STATE
    statusState = new Map<SessionId, SessionStatus>([
      ['s7' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ])
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '产品组') })
    const team = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-art'), team) })
    act(() => { instance.actions.createFolder(team, '子组') })
    const sub = folderIdsOf(instance.getSnapshot().folders[team])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-docs'), sub) })

    // 收起的产品组：唯一可见的父级行携带子树聚合点（working 优先 done）。
    let teamRow = treeRowByText('产品组')!
    expect(teamRow.getAttribute('aria-expanded')).toBe('false')
    let busy = teamRow.querySelector('[class*="rowBusy"]')
    expect(busy, 'the collapsed father dir carries the aggregate working dot').not.toBeNull()
    expect(busy!.querySelector('[data-state="ongoing"]'), 'working outranks the done count below').not.toBeNull()
    expect(busy!.getAttribute('title')).toBe('1 个会话正在工作')
    expect(busy!.textContent, 'screen-reader copy matches the title').toContain('1 个会话正在工作')

    // 展开产品组：父行点退场，暴露出的子行各自带点（工作区行 + 孙目录行）。
    click(teamRow)
    teamRow = treeRowByText('产品组')!
    expect(teamRow.getAttribute('aria-expanded')).toBe('true')
    expect(teamRow.querySelector('[class*="rowBusy"]'), 'an expanded father dir carries no aggregate dot').toBeNull()
    const artRow = treeRowByText('绘画收集')!
    expect(artRow.getAttribute('aria-expanded')).toBe('false')
    expect(artRow.querySelector('[class*="rowBusy"]'), 'the collapsed workspace row keeps its own dot').not.toBeNull()
    const subRow = treeRowByText('子组')!
    expect(subRow.getAttribute('aria-expanded')).toBe('false')
    const subBusy = subRow.querySelector('[class*="rowBusy"]')
    expect(subBusy, 'the collapsed subfolder carries its own subtree dot').not.toBeNull()
    expect(subBusy!.querySelector('[data-state="done"]'), 'the subfolder\'s only count is the completed session').not.toBeNull()
    expect(subBusy!.getAttribute('title')).toBe('1 个会话已完成')

    // 收起产品组后 hover：either/or——点让位给操作按钮，离开后回来。
    click(teamRow)
    teamRow = treeRowByText('产品组')!
    expect(teamRow.querySelector('[class*="rowBusy"]'), 'recollapsed father dir regains the dot').not.toBeNull()
    hover(teamRow)
    teamRow = treeRowByText('产品组')!
    expect(teamRow.querySelector('[class*="rowBusy"]'), 'hover swaps the aggregate dot out for the action buttons').toBeNull()
    act(() => {
      teamRow.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
    })
    expect(treeRowByText('产品组')!.querySelector('[class*="rowBusy"]'), 'leaving the row restores the aggregate dot').not.toBeNull()

    // 状态翻转：s1 停止且完成未读——整个子树全绿，父行聚合为 done 计数。
    act(() => {
      sessionsState = {
        ...sessionsState,
        byId: {
          ...sessionsState.byId,
          s1: { ...SESSIONS_BY_ID['s1']!, running: false },
        },
      } as typeof SESSIONS_STATE
      statusState = new Map<SessionId, SessionStatus>([
        ['s7' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
        ['s1' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
      ])
      root.render(<EnhancedWorkspaceBrowser {...latestProps} />)
    })
    const doneBusy = treeRowByText('产品组')!.querySelector('[class*="rowBusy"]')
    expect(doneBusy, 'an all-completed subtree keeps the done dot').not.toBeNull()
    expect(doneBusy!.querySelector('[data-state="done"]'), 'the green done dot takes over').not.toBeNull()
    expect(doneBusy!.getAttribute('title'), 'the aggregate counts every descendant session').toBe('2 个会话已完成')
  })

  it('leaves a non-card parent alone (spec harnesses mount the bodies directly)', async () => {
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    const hoverRoot = createRoot(holder)
    await act(async () => {
      hoverRoot.render(
        <HoverCardSurfaceSync>
          <WorkspaceHoverContent label="绘画收集" cwd="/projects/w-art" createdAt={0} t={t} status={{ ongoing: 1 }} />,
        </HoverCardSurfaceSync>,
      )
    })
    expect(holder.textContent).toContain('1 个会话正在工作')
    expect(holder.hasAttribute('data-dsw-enh-hover-surface')).toBe(false)
    await act(async () => { hoverRoot.unmount() })
    holder.remove()
  })

  it('re-anchors the hover card to the row box in fileTreeUi rows (negative margins + pinned label + hit-test hole)', async () => {
    // The framework's row DOM: row (treeitem) > rowLabel fragment > the
    // primitive's root span (the card anchor) > our sync wrapper (the
    // HoverCard's anchor content lives inside it).
    const row = document.createElement('div')
    row.setAttribute('role', 'treeitem')
    const bed = document.createElement('span')
    const root = document.createElement('span')
    row.appendChild(bed)
    bed.appendChild(root)
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    holder.appendChild(row)
    // jsdom has no layout: stub the measured boxes — the values recorded by
    // e2e measurement of a real fileTreeUi row (first indent).
    const rowRect = { left: 12, top: 293, right: 268, bottom: 323, width: 256, height: 30 } as DOMRect
    const bedRect = { left: 60, top: 300, right: 212, bottom: 316, width: 152, height: 16 } as DOMRect
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(rowRect)
    vi.spyOn(bed, 'getBoundingClientRect').mockReturnValue(bedRect)
    const hoverRoot = createRoot(root)
    await act(async () => {
      hoverRoot.render(
        <HoverRowAnchorSync><span>标签</span></HoverRowAnchorSync>,
      )
    })
    // The primitive's compact card math reads only anchor.top / anchor.right:
    expect(root.style.marginTop, 'anchor top extends to the row top').toBe('-7px')
    expect(root.style.marginLeft).toBe('-48px')
    expect(root.style.marginRight).toBe('-56px')
    // The label text stays at its visual spot (content box pinned back).
    expect(root.style.paddingLeft).toBe('48px')
    expect(root.style.paddingTop).toBe('7px')
    expect(root.style.paddingRight, 'text stays within the label slot, not the extended anchor').toBe('56px')
    const label = root.querySelector<HTMLElement>('[data-dsw-enh-hover-anchor]')!
    expect(label.className, 'the block text owns its ellipsis instead of relying on its parent').toContain('hoverRowLabel')
    expect(label.style.pointerEvents).toBe('auto')
    // The extension covers the row's chevron/actions: hit-test hole, with
    // pointer events re-enabled on the label content (the wrapper).
    expect(root.style.pointerEvents).toBe('none')
    await act(async () => { hoverRoot.unmount() })
    holder.remove()
  })

  it('leaves fallback rows untouched (the anchor is the row itself, no nested treeitem)', async () => {
    // Fallback shape: the primitive's root span's parent IS the treeitem
    // (the anchored row); its parent is a plain container — the guard finds
    // no nested treeitem and must not touch the anchor even with nonzero
    // measured boxes.
    const treeitem = document.createElement('div')
    treeitem.setAttribute('role', 'treeitem')
    const root = document.createElement('span')
    treeitem.appendChild(root)
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    holder.appendChild(treeitem)
    vi.spyOn(treeitem, 'getBoundingClientRect').mockReturnValue({ left: 12, top: 293, right: 268, bottom: 323, width: 256, height: 30 } as DOMRect)
    const hoverRoot = createRoot(root)
    await act(async () => {
      hoverRoot.render(
        <HoverRowAnchorSync><span>回退行</span></HoverRowAnchorSync>,
      )
    })
    expect(root.style.marginLeft, 'no margin extension').toBe('')
    expect(root.style.paddingLeft).toBe('')
    expect(root.style.pointerEvents, 'pointer surface unchanged').toBe('')
    await act(async () => { hoverRoot.unmount() })
    holder.remove()
  })

  it('re-syncs the row anchor extension on window resize', async () => {
    const row = document.createElement('div')
    row.setAttribute('role', 'treeitem')
    const bed = document.createElement('span')
    const root = document.createElement('span')
    row.appendChild(bed)
    bed.appendChild(root)
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    holder.appendChild(row)
    const rowRect = { left: 12, top: 293, right: 268, bottom: 323, width: 256, height: 30 } as DOMRect
    // Plain object (not a DOMRect): the test mutates the measured box to
    // simulate the sidebar widening between mounts.
    const bedRect: { left: number; top: number; right: number; bottom: number; width: number; height: number } = { left: 60, top: 300, right: 212, bottom: 316, width: 152, height: 16 }
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(rowRect)
    const bedSpy = vi.spyOn(bed, 'getBoundingClientRect').mockReturnValue(bedRect as DOMRect)
    const hoverRoot = createRoot(root)
    await act(async () => {
      hoverRoot.render(
        <HoverRowAnchorSync><span>标签</span></HoverRowAnchorSync>,
      )
    })
    expect(root.style.marginLeft).toBe('-48px')
    // Sidebar widens: the label fragment shifts right inside the row.
    bedRect.left = 90
    bedRect.right = 242
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(bedSpy).toHaveBeenCalledTimes(2)
    expect(root.style.marginLeft, 'extension re-measured on resize').toBe('-78px')
    expect(root.style.marginRight).toBe('-26px')
    await act(async () => { hoverRoot.unmount() })
    holder.remove()
  })

  it('re-syncs the row anchor extension when the label slot resizes or the pointer enters the row', async () => {
    const callbacks: Array<() => void> = []
    const observed: Element[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { callbacks.push(callback) }
      observe(target: Element) { observed.push(target) }
      unobserve() {}
      disconnect() {}
    })
    const row = document.createElement('div')
    row.setAttribute('role', 'treeitem')
    const bed = document.createElement('span')
    const root = document.createElement('span')
    row.appendChild(bed)
    bed.appendChild(root)
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    holder.appendChild(row)
    const rowRect = { left: 12, top: 293, right: 268, bottom: 323, width: 256, height: 30 } as DOMRect
    // Plain mutable object: the test moves the label slot between syncs
    // (trailing badge added, resting indicator hidden on hover, etc.).
    const bedRect: { left: number; top: number; right: number; bottom: number; width: number; height: number } = { left: 60, top: 300, right: 212, bottom: 316, width: 152, height: 16 }
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(rowRect)
    vi.spyOn(bed, 'getBoundingClientRect').mockReturnValue(bedRect as DOMRect)
    const hoverRoot = createRoot(root)
    try {
      await act(async () => {
        hoverRoot.render(
          <HoverRowAnchorSync><span>标签</span></HoverRowAnchorSync>,
        )
      })
      expect(root.style.marginRight).toBe('-56px')
      expect(observed, 'observes both the row and the label slot').toContain(row)
      expect(observed).toContain(bed)
      // The label slot widens (e.g. a trailing badge disappears / the
      // resting indicator is hidden on hover): the anchor extension must
      // shrink with it, otherwise the card's left edge drifts.
      bedRect.right = 228
      bedRect.width = 168
      await act(async () => { callbacks.forEach(callback => { callback() }) })
      expect(root.style.marginRight, 'right extension follows the resized label slot').toBe('-40px')
      expect(root.style.paddingRight).toBe('40px')
      // The pointer enters the row before the next observer delivery:
      // sync synchronously so a warm-group open uses the current box.
      bedRect.right = 212
      bedRect.width = 152
      await act(async () => {
        row.dispatchEvent(new Event('pointerover', { bubbles: true }))
      })
      expect(root.style.marginRight, 'pointerover syncs the anchor before the card opens').toBe('-56px')
    } finally {
      await act(async () => { hoverRoot.unmount() })
      holder.remove()
      vi.unstubAllGlobals()
    }
  })

  it('marks every collapsed ancestor dir on the path to the current session, level by level', async () => {
    // 本会话 = s1（绘画收集 的会话）；把工作区挪进根目录「产品组」。
    sessionsState = withCurrent(SESSIONS_STATE, 's1')
    await renderBrowser()
    click(buttonByAria('新建目录')!)
    const input = [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .filter(field => field.getAttribute('aria-label') === '目录名称').at(-1)
    typeText(input!, '产品组')
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)
    openRowMenu('绘画收集')
    click(menuItemByText('移动到…')!)
    click([...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(option => option.textContent?.includes('产品组'))!)
    click([...document.body.querySelectorAll('button')].find(button => button.textContent === '确认')!)

    // 目录收起：工作区行连同会话行全部隐藏，但目录行本身仍带当前会话标记
    // （wash + 图标点亮）——会话被收起时，father dir 逐层标记不熄灭。
    const folderRow = treeRowByText('产品组')!
    expect(folderRow.getAttribute('aria-expanded')).toBe('false')
    expect(treeRowByText('绘画收集'), 'workspace hides under the collapsed folder').toBeUndefined()
    expect(sessionRowByText('画布草图'), 'the session hides with the workspace').toBeUndefined()
    expect(folderRow.className, 'the collapsed ancestor folder keeps the current-session wash').toContain('folderRowCurrent')
    expect(folderRow.style.getPropertyValue('--ew-current-wash')).toBe('4.2%')
    expect(folderRow.querySelector('[class*="folderActive"]'), 'the collapsed ancestor folder keeps its glyph lit').not.toBeNull()

    // 展开目录，再收起工作区自己的会话列表：工作区行现身但会话行隐藏，该行
    // 仍带着标记——收起的是「会话」本身，标记留在父亲行上。
    click(folderRow)
    click(treeRowByText('绘画收集')!)
    expect(rowByText('画布草图'), 'collapsed session list hides the rows').toBeUndefined()
    const artRow = treeRowByText('绘画收集')!
    expect(artRow.getAttribute('aria-expanded')).toBe('false')
    expect(artRow.className, 'the collapsed workspace row keeps the current-session wash').toContain('workspaceRowCurrent')
    expect(artRow.style.getPropertyValue('--ew-current-wash')).toBe('9.1%')
    expect(artRow.querySelector('[class*="folderActive"]'), 'the collapsed workspace row keeps its glyph lit').not.toBeNull()

    // 展开会话列表：当前会话行才现身，带着自己的 wash。
    click(artRow)
    expect(sessionRowByText('画布草图')!.className, 'the viewer-open session row carries the wash').toContain('sessionRowCurrent')
  })

  it('exports typed workspace and session references for the chat composer', async () => {
    await renderBrowser()
    const workspaceRow = treeRowByText('绘画收集')!
    if (workspaceRow.getAttribute('aria-expanded') !== 'true') click(workspaceRow)
    const sessionRow = sessionRowByText('画布草图')!
    // Workspace drag targets the workspace; only session drag references history.
    const expected: Record<string, Record<string, unknown>> = {
      workspace: {
        version: 1, kind: 'workspace', id: 'w-art', label: '绘画收集',
        mention: workspaceMention('w-art', '绘画收集'),
      },
      session: {
        version: 1, kind: 'session', id: 's1', label: '画布草图',
        mention: sessionMention('s1', '画布草图'),
      },
    }
    for (const [row, kind, id, effect] of [[workspaceRow, 'workspace', 'w-art', 'copyMove'], [sessionRow, 'session', 's1', 'copy']] as const) {
      const data = new Map<string, string>()
      const transfer = { effectAllowed: '', setData: (key: string, value: string) => data.set(key, value) }
      const event = new Event('dragstart', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: transfer })
      act(() => { row.dispatchEvent(event) })
      expect(row.draggable).toBe(true)
      expect(JSON.parse(data.get('application/x-dsh-reference+json')!)).toEqual(expected[kind])
      expect(data.get('text/plain'), 'the drop payload is the canonical mention, never a raw id').toBe(expected[kind].mention as string)
      expect(transfer.effectAllowed).toBe(effect)
      act(() => { row.dispatchEvent(dragEvent('dragend', 0)) })
    }
  })

  it('exports an empty collapsed workspace as a workspace target without selecting history', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [workspace('w-empty', '空工作区', [])] }
    const props = await renderBrowser()
    const row = treeRowByText('空工作区')!
    const data = new Map<string, string>()
    const event = new Event('dragstart', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: '', setData: (key: string, value: string) => data.set(key, value) } })
    act(() => { row.dispatchEvent(event) })
    expect(JSON.parse(data.get('application/x-dsh-reference+json')!)).toEqual({
      version: 1, kind: 'workspace', id: 'w-empty', label: '空工作区', mention: workspaceMention('w-empty', '空工作区'),
    })
    expect(data.get('text/plain')).toBe(workspaceMention('w-empty', '空工作区'))
    expect(props.open).not.toHaveBeenCalled()
    act(() => { row.dispatchEvent(dragEvent('dragend', 0)) })
  })

  it('paints the move-into drop state with the same accent strength as the insert border', () => {
    const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
    const ruleFor = (selector: string): string => {
      const start = stylesheet.indexOf(selector)
      expect(start, `${selector} rule exists`).toBeGreaterThanOrEqual(0)
      return stylesheet.slice(start, stylesheet.indexOf('}', start) + 1)
    }
    const builtIn = ruleFor('.folderRow.dropOn,')
    expect(builtIn, 'hover must not swallow the drop state').toContain('.folderRow.dropOn:hover')
    expect(builtIn, 'selected rows keep the drop state').toContain('.folderRow.rowSelected.dropOn:hover')
    expect(builtIn).toContain('background-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4c8dff)')
    expect(builtIn).toContain('box-shadow: inset 0 0 0 1.5px')
    expect(builtIn, 'the plain hover fill would wash out the target').not.toContain('interactive-bg-hover-accent')

    const framework = ruleFor(".region [role='treeitem'][class*='rowDropOn'],")
    expect(framework, 'selected+current framework rows keep the drop state').toContain(
      ".region [role='treeitem'][class*='rowDropOn'][class*='rowSelected'][class*='rowCurrent']:hover",
    )
    expect(framework).toContain('background-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4c8dff)')
    expect(framework).toContain('box-shadow: inset 0 0 0 1.5px')
  })

  it('drags a workspace onto a folder row: the drop moves it into that folder (appended)', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '产品组') })
    const folderRow = treeRowByText('产品组')!
    const sourceRow = treeRowByText('绘画收集')!
    stubRect(folderRow, 0, 48)

    dragStart(sourceRow)
    dragOver(folderRow, 24) // mid band → 'on'
    expect(folderRow.matches('[class*="dropOn"]'), 'folder target shows the move-into highlight').toBe(true)
    dropOn(folderRow, 24)

    const team = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    expect(workspaceIdsOf(instance.getSnapshot().folders[team])).toEqual([W('w-art')])
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([W('w-docs')])
  })

  it('drags a workspace to a folder row\'s TOP EDGE: the drop interleaves it before that row at the parent level', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '产品组') })
    const team = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-art'), team) })
    act(() => { instance.actions.setFolderExpanded(team, true) }) // reveal the nested workspace row
    const folderRow = treeRowByText('产品组')!
    const sourceRow = treeRowByText('绘画收集')!
    stubRect(folderRow, 0, 48)

    dragStart(sourceRow)
    dragOver(folderRow, 8) // above the mid band → 'before' (the gap above the folder row)
    expect(folderRow.matches('[class*="dropBefore"]'), 'the edge zone previews on the folder row itself').toBe(true)
    expect(container.querySelector('[role="status"]'), 'no parent-end append hint for an edge drop').toBeNull()
    dropOn(folderRow, 8)

    // The workspace lands at the folder row's OWN slot in the parent account —
    // the unified children list interleaves it directly before the folder
    // (w-docs keeps its earlier slot).
    expect(instance.getSnapshot().folders[ROOT_FOLDER_ID]?.children).toEqual([
      workspaceChild(W('w-docs')),
      workspaceChild(W('w-art')),
      { kind: 'folder', id: team },
    ])
    expect(workspaceIdsOf(instance.getSnapshot().folders[team]), 'the folder itself stays empty').toEqual([])
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it.each([false, true])('previews the before-folder-row drop AT the row (empty: %s)', async (empty) => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '父目录') })
    const parent = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => {
      instance.actions.createFolder(parent, '子目录')
      instance.actions.setFolderExpanded(parent, true)
      if (!empty) instance.actions.moveWorkspaceIn(W('w-docs'), parent)
    })
    const childRow = treeRowByText('子目录')!
    const subId = folderIdsOf(instance.getSnapshot().folders[parent])[0]!
    const source = treeRowByText('绘画收集')!
    stubRect(childRow, 0, 48)
    dragStart(source)
    dragOver(childRow, 8)
    expect(childRow.matches('[class*="dropBefore"]'), 'the folder row previews the interleave slot').toBe(true)
    expect(container.querySelector('[role="status"]'), 'no parent-end append hint for an edge drop').toBeNull()
    dropOn(childRow, 8)
    // The workspace lands in the folder's OWN level, directly before 子目录
    // (w-docs keeps its slot after the folder when it already lived there).
    expect(instance.getSnapshot().folders[parent]?.children).toEqual(
      empty
        ? [workspaceChild(W('w-art')), { kind: 'folder', id: subId }]
        : [workspaceChild(W('w-art')), { kind: 'folder', id: subId }, workspaceChild(W('w-docs'))],
    )
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual(empty ? [W('w-docs')] : [])
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('clears the edge-drop preview on drag end and keeps folder reorder lines', async () => {
    await renderBrowser()
    act(() => {
      instance.actions.createFolder(ROOT_FOLDER_ID, '甲目录')
      instance.actions.createFolder(ROOT_FOLDER_ID, '乙目录')
    })
    const target = treeRowByText('乙目录')!
    const source = treeRowByText('绘画收集')!
    stubRect(target, 0, 48)
    dragStart(source)
    dragOver(target, 8)
    expect(target.matches('[class*="dropBefore"]'), 'the workspace edges preview on the folder row').toBe(true)
    expect(container.querySelector('[role="status"]')).toBeNull()
    act(() => { source.dispatchEvent(dragEvent('dragend', 0)) })
    expect(target.matches('[class*="dropBefore"]')).toBe(false)
    dragStart(treeRowByText('甲目录')!)
    dragOver(target, 8)
    expect(target.matches('[class*="dropBefore"]')).toBe(true)
    expect(container.querySelector('[role="status"]')).toBeNull()
  })

  it('drags a workspace before another workspace row: anchored insert inside the same folder', async () => {
    const props = await renderBrowser()
    const docs = treeRowByText('文档')!
    const art = treeRowByText('绘画收集')!
    stubRect(art, 0, 48)

    dragStart(docs)
    dragOver(art, 10) // above the midpoint → 'before'
    expect(art.matches('[class*="dropBefore"]'), 'workspace target shows the anchor line').toBe(true)
    dropOn(art, 10)

    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([W('w-docs'), W('w-art')])
    expect(props.startSession).not.toHaveBeenCalled()
  })

  it('guards folder drops: a cycle into its own descendant is a clean no-op and the tree stays', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, 'alpha') })
    const alpha = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.createFolder(alpha, 'beta') })
    click(treeRowByText('alpha')!) // expand alpha so beta renders
    const alphaRow = treeRowByText('alpha')!
    const betaRow = treeRowByText('beta')!
    stubRect(betaRow, 0, 48)

    dragStart(alphaRow)
    dragOver(betaRow, 24) // 'on' → alpha into its own descendant: pre-skipped
    dropOn(betaRow, 24)

    const after = instance.getSnapshot().folders
    expect(folderIdsOf(after[alpha])).toHaveLength(1) // beta still under alpha
    expect(folderIdsOf(after[ROOT_FOLDER_ID])).toEqual([alpha])
    expect(warn, 'the group resolver pre-skips instead of warning').not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('multi-select (⌘/Ctrl+click) and group drag', () => {
  /** A ⌘/Ctrl+click on a row (the multi-select gesture). */
  const cmdClick = (row: HTMLElement): void => {
    act(() => { row.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })) })
  }

  it('cmd+click toggles selection without toggling expansion; plain clicks keep or clear it', async () => {
    await renderBrowser()
    const art = treeRowByText('绘画收集')!
    const docs = treeRowByText('文档')!
    expect(art.getAttribute('aria-selected')).toBe('false')
    cmdClick(art)
    expect(art.getAttribute('aria-selected')).toBe('true')
    expect(art.matches('[class*="rowSelected"]'), 'the selection tint class lands on the row').toBe(true)
    expect(art.getAttribute('aria-expanded'), 'the select gesture never expands the session list').toBe('false')
    expect(sessionRowByText('画布草图')).toBeUndefined()
    cmdClick(docs)
    expect(docs.getAttribute('aria-selected')).toBe('true')
    cmdClick(art) // toggle off
    expect(art.getAttribute('aria-selected')).toBe('false')
    expect(docs.getAttribute('aria-selected')).toBe('true')
    // A plain click on an UNSELECTED row clears the whole selection.
    click(art)
    expect(art.getAttribute('aria-selected')).toBe('false')
    expect(docs.getAttribute('aria-selected')).toBe('false')
  })

  it('a plain click on a selected row keeps the selection and still toggles the row', async () => {
    await renderBrowser()
    const art = treeRowByText('绘画收集')!
    cmdClick(art)
    click(art)
    expect(art.getAttribute('aria-selected'), 'the selected row stays selected').toBe('true')
    expect(sessionRowByText('画布草图'), 'the plain click still expands').toBeDefined()
  })

  it('dragging a selected row carries the whole group: drop "on" a folder moves every member in display order', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '团队') })
    const teamId = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    const art = treeRowByText('绘画收集')!
    const docs = treeRowByText('文档')!
    const team = treeRowByText('团队')!
    stubRect(team, 0, 48)
    cmdClick(art)
    cmdClick(docs)
    dragStart(art) // the grab row is part of the selection
    dragOver(team, 24) // mid band → 'on' → into the folder, appended
    dropOn(team, 24)
    expect(workspaceIdsOf(instance.getSnapshot().folders[teamId])).toEqual([W('w-art'), W('w-docs')])
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([])
  })

  it('dragging an UNSELECTED row while a selection exists drags it alone and retargets the selection', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '团队') })
    const teamId = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    const art = treeRowByText('绘画收集')!
    const docs = treeRowByText('文档')!
    const team = treeRowByText('团队')!
    stubRect(team, 0, 48)
    cmdClick(art)
    dragStart(docs) // unselected grab → the drag carries only this row
    expect(art.getAttribute('aria-selected'), 'the old selection is replaced by the grab row').toBe('false')
    expect(docs.getAttribute('aria-selected')).toBe('true')
    dragOver(team, 24)
    dropOn(team, 24)
    expect(workspaceIdsOf(instance.getSnapshot().folders[teamId])).toEqual([W('w-docs')])
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([W('w-art')])
  })

  it('a group [folder, workspace] dropped "on" a folder inside the dragged folder moves only the workspace', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, 'alpha') })
    const alpha = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.createFolder(alpha, 'beta') })
    const beta = folderIdsOf(instance.getSnapshot().folders[alpha])[0]!
    click(treeRowByText('alpha')!) // expand so beta renders
    const alphaRow = treeRowByText('alpha')!
    const betaRow = treeRowByText('beta')!
    stubRect(betaRow, 0, 48)
    cmdClick(alphaRow)
    cmdClick(treeRowByText('绘画收集')!)
    dragStart(alphaRow)
    dragOver(betaRow, 24)
    dropOn(betaRow, 24)
    const after = instance.getSnapshot().folders
    // alpha could not move into its own subtree: its member no-ops cleanly…
    expect(folderIdsOf(after[alpha])).toEqual([beta])
    expect(workspaceIdsOf(after[beta]), '…while the workspace member moves in').toEqual([W('w-art')])
    expect(workspaceIdsOf(after[ROOT_FOLDER_ID])).toEqual([W('w-docs')])
    expect(warn, 'the cycle member pre-skips without warnings').not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('prunes the selection when its rows fold away (and nothing returns on re-expand)', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '团队') })
    const teamId = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-art'), teamId, undefined) })
    const team = treeRowByText('团队')!
    click(team) // expand: w-art renders inside
    const art = treeRowByText('绘画收集')!
    cmdClick(art)
    expect(art.getAttribute('aria-selected')).toBe('true')
    click(team) // collapse → the w-art row unmounts
    expect(treeRowByText('绘画收集')).toBeUndefined()
    click(team) // re-expand
    const artAgain = treeRowByText('绘画收集')!
    expect(artAgain.getAttribute('aria-selected'), 'the hidden selection was pruned').toBe('false')
  })
})

describe('search: in-place filter of the original dirs list', () => {
  // jsdom has no layout observer; focusing the real tooltip trigger needs it.
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('starts as a header icon, opens and focuses on demand, and Escape clears and folds it', async () => {
    vi.useFakeTimers()
    try {
      await renderBrowser()
      const button = buttonByAria(zh.searchAria)!
      const input = container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)!
      const bar = input.closest<HTMLElement>('[class*="searchBar"]')!
      expect(button.closest('header')).not.toBeNull()
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(bar.hidden).toBe(true)
      click(button)
      expect(bar.hidden).toBe(false)
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(input)
      typeText(input, '文档')
      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
      expect(input.value).toBe('')
      expect(bar.hidden).toBe(true)
      expect(document.activeElement).toBe(button)
      expect(treeRowByText('绘画收集')).toBeDefined()
    } finally { vi.useRealTimers() }
  })

  it('folds an empty field on blur but keeps an active filter visible', async () => {
    vi.useFakeTimers()
    try {
      await renderBrowser()
      const button = buttonByAria(zh.searchAria)!
      const input = container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)!
      const bar = input.closest<HTMLElement>('[class*="searchBar"]')!
      click(button)
      act(() => { vi.advanceTimersByTime(300) })
      act(() => { buttonByAria(zh.addWorkspace)!.focus() })
      expect(bar.hidden).toBe(true)
      click(button)
      act(() => { vi.advanceTimersByTime(300) })
      typeText(input, '文档')
      act(() => { buttonByAria(zh.addWorkspace)!.focus() })
      expect(bar.hidden).toBe(false)
      click(button)
      expect(bar.hidden).toBe(true)
      expect(input.value).toBe('')
    } finally { vi.useRealTimers() }
  })

  /** The region's `type="search"` input. */
  const searchInput = (): HTMLInputElement =>
    [...document.body.querySelectorAll<HTMLInputElement>('input')]
      .find(input => input.type === 'search')!

  /** The region's section blocks (recents + all), in render order. */
  const sections = (): HTMLElement[] => [...container.querySelectorAll('section')]

  it('dir-level match: the tree filters in place, the recency section hides, and clearing restores everything', async () => {
    const props = await renderBrowser()
    const input = searchInput()
    expect(input.placeholder).toBe(zh.searchPlaceholder)
    expect(sections()).toHaveLength(2) // recents + all (seeded workspaces are recent by creation)

    typeText(input, '文档')
    // No results surface: the SAME tree renders, filtered — recency is gone,
    // the non-matching dir hides, the matching dir stays.
    expect(sections()).toHaveLength(1)
    expect(sections()[0]!.querySelector('h3')?.textContent).toBe(zh.all)
    expect(treeRowByText('绘画收集')).toBeUndefined()
    expect(treeRowByText('文档')).toBeDefined()

    // Clearing the query restores the full list including the recency module.
    typeText(input, '')
    expect(sections()).toHaveLength(2)
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(treeRowByText('文档')).toBeDefined()
  })

  it('session-level match keeps the owning dir visible, and the row still expands to its sessions', async () => {
    await renderBrowser()
    typeText(searchInput(), '构图')
    expect(treeRowByText('绘画收集'), 'the dir holding the matching session stays').toBeDefined()
    expect(treeRowByText('文档'), 'non-matching dirs hide').toBeUndefined()
    // The kept row behaves like the original: clicking expands its sessions.
    click(treeRowByText('绘画收集')!)
    expect(sessionRowByText('构图笔记')).toBeDefined()
    expect(sessionRowByText('配色研究')).toBeDefined()
    expect(treeRowByText('绘画收集')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('a match inside a subfolder keeps the folder path and opens it', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '产品组') })
    const team = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-art'), team) })
    typeText(searchInput(), '画布草图') // session title inside w-art
    const folderRow = treeRowByText('产品组')
    expect(folderRow, 'the folder path of a match stays').toBeDefined()
    expect(folderRow!.getAttribute('aria-expanded'), 'folders holding a match open').toBe('true')
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(treeRowByText('文档'), 'sibling dirs hide').toBeUndefined()
    expect(sessionRowByText('README 整理'), 'the sibling dir‘s sessions are gone too').toBeUndefined()
  })

  it('a query matching nothing shows the no-match hint instead of a blank area', async () => {
    await renderBrowser()
    typeText(searchInput(), '不存在的关键词')
    const emptyState = container.querySelector('[class*="emptyState"]')
    expect(emptyState?.textContent).toContain(zh.searchNoMatches)
    expect(emptyState?.querySelector('svg'), 'the hint carries its glyph').not.toBeNull()
    expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(0)
  })

  it('flat mode filters the session rows by title', async () => {
    await renderBrowser()
    act(() => { instance.actions.setGroupBy('flat') })
    typeText(searchInput(), '构图')
    expect(sessionRowByText('构图笔记')).toBeDefined()
    expect(sessionRowByText('配色研究'), 'non-matching flat rows hide').toBeUndefined()
    expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(1)
    typeText(searchInput(), '')
    expect(sessionRowByText('配色研究'), 'clearing restores the flat list').toBeDefined()
  })

  it('the clear button follows the query and empties the field in one click, restoring the list', async () => {
    await renderBrowser()
    const input = searchInput()
    const clearButton = (): HTMLButtonElement | undefined =>
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.getAttribute('aria-label') === zh.clearSearch)
    expect(clearButton()).toBeDefined() // always mounted for a stable field width

    typeText(input, '文档')
    expect(clearButton()!.getAttribute('class'), 'the affordance arms with a query').toContain('searchClear')
    expect(clearButton()!.getAttribute('class')).not.toContain('searchClearHidden')
    click(clearButton()!)
    expect(input.value, 'one click empties the query').toBe('')
    expect(sections()).toHaveLength(2) // recency + all restore
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(document.activeElement, 'focus returns to the field').toBe(input)

    // Empty again: the seat stays but turns inert.
    expect(clearButton()!.getAttribute('class')).toContain('searchClearHidden')
  })
})

describe('rail fold (shell collapse parity)', () => {
  it('collapsed: only the two rail controls render — no header, input, or tree, and the list seat stays', async () => {
    await renderBrowser(defaultPersistence(), false, false)
    expect(buttonByAria(zh.addWorkspace), 'rail add control').toBeDefined()
    expect(buttonByAria(zh.searchAria), 'rail search control').toBeDefined()
    expect(container.querySelector('header'), 'wide title header is gone').toBeNull()
    expect(container.querySelector('input'), 'wide search input is gone').toBeNull()
    expect(container.querySelectorAll('[role="treeitem"]'), 'the tree is gone').toHaveLength(0)
    expect(container.querySelectorAll('section'), 'the recency/tree sections are gone').toHaveLength(0)
    expect(container.querySelector('[class*="scroll"]'), 'the list seat stays mounted').not.toBeNull()
  })

  it('rail add opens the directory picker directly', async () => {
    const props = await renderBrowser(defaultPersistence(), false, false)
    click(buttonByAria(zh.addWorkspace)!)
    expect(props.pickDirectory).toHaveBeenCalled()
  })

  it('rail search requests the shell expansion (built-in gesture)', async () => {
    const props = await renderBrowser(defaultPersistence(), false, false)
    click(buttonByAria(zh.searchAria)!)
    expect(props.expandSidebar).toHaveBeenCalled()
  })

  it('rail search lands focus in the input once the shell flips wide, after the slide', async () => {
    vi.useFakeTimers()
    try {
      const props = await renderBrowser(defaultPersistence(), false, false)
      click(buttonByAria(zh.searchAria)!)
      expect(props.expandSidebar).toHaveBeenCalled()
      await rerenderWith({ wide: true })
      expect(container.querySelector('input'), 'the input mounted with the wide flip').not.toBeNull()
      expect(document.activeElement, 'focus waits for the slide').not.toBe(container.querySelector('input'))
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement, 'focus lands after the shell slide').toBe(container.querySelector('input'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('the search query outlives the fold: collapsing clears the chrome, expanding restores the same filter', async () => {
    await renderBrowser(defaultPersistence(), false, true)
    typeText(container.querySelector<HTMLInputElement>('input[type="search"]')!, '画布草图')
    expect(treeRowByText('绘画收集'), 'the dir holding the match stays').toBeDefined()
    expect(treeRowByText('文档'), 'non-matching dirs hide').toBeUndefined()

    // Collapse: the wide chrome unmounts, the rail takes over.
    await rerenderWith({ wide: false })
    expect(container.querySelector('input'), 'the input is wide-only').toBeNull()
    expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(0)

    // Expand: the SAME filter comes back — no silent query drop.
    await rerenderWith({ wide: true })
    expect(treeRowByText('绘画收集'), 'the in-progress filter survives the fold').toBeDefined()
    expect(treeRowByText('文档')).toBeUndefined()
    expect(container.querySelector('[class*="emptyState"]'), 'a blank query is not forced').toBeNull()

    // Clearing the restored input restores the whole tree.
    typeText(container.querySelector<HTMLInputElement>('input[type="search"]')!, '')
    expect(treeRowByText('文档'), 'clearing restores the full list').toBeDefined()
  })
})

describe('external search trigger surface (owner handle + global mirror + DOM fallback)', () => {
  it('owner action expands once, focuses the real input, and becomes unavailable on unmount', async () => {
    vi.useFakeTimers()
    try {
      const props = await renderBrowser(defaultPersistence(), false, false)
      const event = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, shiftKey: true, bubbles: true })
      const command = workspaceSearchCommand(key => key)
      const context = { region: 'page', modal: null, target: null } as const
      const run = (): boolean => {
        const resolution = command.resolve(context)
        if (resolution.status !== 'handled') return false
        resolution.run()
        return true
      }
      expect(command.resolve(context).status).toBe('handled')
      // No second workspace-search listener is installed by the owner.
      act(() => { window.dispatchEvent(event) })
      expect(props.expandSidebar).not.toHaveBeenCalled()
      act(() => { expect(run()).toBe(true) })
      expect(props.expandSidebar).toHaveBeenCalledOnce()
      await rerenderWith({ wide: true })
      act(() => { vi.advanceTimersByTime(300) })
      const input = container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)!
      expect(document.activeElement).toBe(input)
      input.blur()
      act(() => { expect(run()).toBe(true) })
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(input)
      act(() => { root.unmount() })
      expect(command.resolve(context).status).toBe('blocked')
      expect(run()).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('wide: the shared handle seed + focus drives the real input and filter, and the global mirror exposes it', async () => {
    vi.useFakeTimers()
    try {
      await renderBrowser()
      const input = container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)
      expect(input, 'the DOM fallback marker addresses the input').not.toBeNull()
      expect(input!.getAttribute('aria-label'), 'the localized aria label is the second DOM anchor').toBe(zh.searchAria)
      // The shipped default is unbound: no catalog row renders a keycap seat.
      expect(input!.parentElement!.lastElementChild, 'unbound: no hint seat').toBe(buttonByAria(zh.clearSearch))
      expect(searchHandle.available, 'the mounted region publishes a live handle').toBe(true)
      expect(searchHandle.input()).toBe(input)

      act(() => { searchHandle.setQuery('文档') })
      expect(input!.value, 'the handle writes React state, not DOM value').toBe('文档')
      expect(treeRowByText('文档'), 'the seeded query filters the tree').toBeDefined()
      expect(treeRowByText('绘画收集')).toBeUndefined()

      input!.blur()
      act(() => { searchHandle.focus() })
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement, 'focus lands in the search input').toBe(input)

      act(() => { searchHandle.setQuery('') })
      expect(treeRowByText('绘画收集'), 'clearing through the handle restores the list').toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the global mirror delegates to the same handle and publishes the DOM selector constants', async () => {
    vi.useFakeTimers()
    try {
      await renderBrowser()
      const host = window as unknown as Record<string, EnhancedWorkspaceGlobal | undefined>
      const mirror = host[SEARCH_GLOBAL_KEY]
      expect(mirror, 'the mounted browser installs the imperative mirror').toBeDefined()
      expect(mirror!.searchAvailable()).toBe(true)
      expect(mirror!.querySelector).toBe(SEARCH_INPUT_SELECTOR)
      expect(mirror!.railButtonSelector).toBe(SEARCH_RAIL_BUTTON_SELECTOR)
      act(() => { mirror!.setSearchQuery('文档') })
      expect(treeRowByText('文档')).toBeDefined()
      act(() => { mirror!.focusSearch() })
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement).toBe(container.querySelector(SEARCH_INPUT_SELECTOR))
    } finally {
      vi.useRealTimers()
    }
  })

  it('collapsed: the handle arms the built-in expand gesture and lands focus after the fold', async () => {
    vi.useFakeTimers()
    try {
      const props = await renderBrowser(defaultPersistence(), false, false)
      expect(container.querySelector(SEARCH_INPUT_SELECTOR), 'no input while collapsed').toBeNull()
      act(() => { searchHandle.setQuery('文档') })
      act(() => { searchHandle.focus() })
      expect(props.expandSidebar, 'focus requests the shell expansion').toHaveBeenCalled()

      await rerenderWith({ wide: true })
      expect(document.activeElement, 'focus waits for the slide').not.toBe(container.querySelector(SEARCH_INPUT_SELECTOR))
      act(() => { vi.advanceTimersByTime(300) })
      expect(document.activeElement, 'the collapsed trigger lands in the input').toBe(container.querySelector(SEARCH_INPUT_SELECTOR))
      expect(treeRowByText('文档'), 'the query seeded while collapsed survived the fold').toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('DOM fallback: commitSearchQueryFromDom writes through React and the rail button expands the shell', async () => {
    vi.useFakeTimers()
    try {
      const props = await renderBrowser(defaultPersistence(), false, false)
      expect(commitSearchQueryFromDom('文档'), 'no input while collapsed: the caller expands first').toBe(false)
      const rail = container.querySelector<HTMLButtonElement>(SEARCH_RAIL_BUTTON_SELECTOR)
      expect(rail, 'the rail button carries its stable marker').not.toBeNull()
      click(rail!)
      expect(props.expandSidebar).toHaveBeenCalled()

      await rerenderWith({ wide: true })
      act(() => { vi.advanceTimersByTime(300) })
      expect(commitSearchQueryFromDom('文档'), 'the mounted input accepted the DOM commit').toBe(true)
      expect(container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)!.value).toBe('文档')
      expect(treeRowByText('文档'), 'the DOM-committed query filters the tree').toBeDefined()
      expect(treeRowByText('绘画收集')).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a bound shortcut renders host keycaps inside the field without taking focus', async () => {
    shortcutEntries = [searchShortcutRow(['⇧', '⌘', 'F'])]
    await renderBrowser()
    const input = container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)!
    const field = input.parentElement!
    const hint = field.lastElementChild!
    expect(hint.className).toBe(css.searchHint)
    expect(hint.previousElementSibling).toBe(buttonByAria(zh.clearSearch))
    // The host ShortcutKeys primitive owns the keycap markup and ink.
    expect([...hint.querySelectorAll('kbd')].map(key => key.textContent)).toEqual(['⇧', '⌘', 'F'])
    expect(hint.querySelector('button, input, [tabindex]')).toBeNull()
    expect(input.getAttribute('aria-keyshortcuts'), 'the effective combination reaches assistive tech').toBe('Control+Shift+F')
    expect(document.activeElement).not.toBe(input)
    act(() => { input.focus() })
    expect(document.activeElement).toBe(input)
  })

  it('a populated query hides the bound hint even while blurred and clears on the first pointer click', async () => {
    shortcutEntries = [searchShortcutRow(['⇧', '⌘', 'F'])]
    await renderBrowser()
    const input = container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)!
    const hint = input.parentElement!.lastElementChild!
    const clear = buttonByAria(zh.clearSearch)!

    act(() => { searchHandle.setQuery('文档') })
    expect(document.activeElement).not.toBe(input)
    expect(hint.classList.contains(css.searchHintHidden)).toBe(true)
    expect(hint.querySelectorAll('kbd')).toHaveLength(3)

    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => { clear.dispatchEvent(press) })
    expect(press.defaultPrevented, 'pointer press must not shift focus before click').toBe(true)
    click(clear)
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(hint.classList.contains(css.searchHintHidden)).toBe(false)

    act(() => { searchHandle.setQuery(' ') })
    expect(hint.classList.contains(css.searchHintHidden), 'any content hides the hint').toBe(true)
  })

  it('an unbound command renders no hint seat, and binding it later adds one', async () => {
    await renderBrowser()
    const field = container.querySelector(SEARCH_INPUT_SELECTOR)!.parentElement!
    expect(field.querySelector(`.${css.searchHint}`), 'unbound: no empty seat or gap').toBeNull()
    expect(field.lastElementChild).toBe(buttonByAria(zh.clearSearch))
    expect(container.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)!.hasAttribute('aria-keyshortcuts')).toBe(false)

    shortcutEntries = [searchShortcutRow(['⇧', '⌘', 'F'])]
    await rerenderWith({})
    expect(field.querySelectorAll(`.${css.searchHint} kbd`), 'a catalog edit lights up the hint').toHaveLength(3)

    shortcutEntries = []
    await rerenderWith({})
    expect(field.querySelector(`.${css.searchHint}`), 'clearing the binding removes the hint again').toBeNull()
  })

  it('hint CSS keeps the seat inert, hides it on focus/query, and leaves keycap ink to the primitive', () => {
    // jsdom cannot evaluate :focus-within layout: assert the CSS contract,
    // separately from the DOM placement and actual focus transitions above.
    const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
    const rule = (selector: string): string => {
      const start = stylesheet.indexOf(`${selector} {`)
      expect(start).toBeGreaterThanOrEqual(0)
      return stylesheet.slice(start, stylesheet.indexOf('}', start) + 1)
    }
    const hint = rule('.searchHint')
    expect(hint).toContain('display: inline-flex;')
    expect(hint).toContain('align-items: center;')
    expect(hint).toContain('flex: none;')
    expect(hint).toContain('white-space: nowrap;')
    expect(hint).toContain('pointer-events: none;')
    expect(hint).toContain('user-select: none;')
    expect(hint).toContain('cursor: default;')
    // Keycap typography/ink belongs to the host primitive, not this seat.
    expect(hint).not.toMatch(/font-size|line-height|color\s*:/)
    expect(stylesheet).toMatch(/\.searchHintHidden,\s*\.searchField:focus-within \.searchHint\s*\{\s*display: none;/)
    expect(stylesheet, 'no slot anchor selectors remain').not.toMatch(/:empty|\[data-slot\]/)
    expect(stylesheet).toMatch(/\.searchInput\s*\{\s*flex: 1;\s*min-width: 0;/)
  })

  it('unmount withdraws the handle and the global mirror (no dead external trigger)', async () => {
    await renderBrowser()
    expect(searchHandle.available).toBe(true)
    act(() => { root.unmount() })
    expect(searchHandle.available, 'the region owns the handle lifecycle').toBe(false)
    expect(searchHandle.input(), 'no live input after unmount').toBeNull()
    expect((window as unknown as Record<string, unknown>)[SEARCH_GLOBAL_KEY], 'the mirror is withdrawn').toBeUndefined()
    expect(() => { searchHandle.focus(); searchHandle.setQuery('x') }, 'externally calling a dead handle is a no-op').not.toThrow()
  })
})

describe('the add entry and the plugin-owned directory-flow hole', () => {
  it('unoccupied hole: the add entry opens the native directory picker (self-owned fallback)', async () => {
    const props = await renderBrowser()
    click(buttonByAria(zh.addWorkspace)!)
    expect(flowOwners, 'the hole stays unrendered while unoccupied').toHaveLength(0)
    expect(props.pickDirectory).toHaveBeenCalled()
    expect(props.createWorkspace).not.toHaveBeenCalled()
  })

  it('unoccupied hole: picker failures log the original error and do not create a workspace', async () => {
    const props = await renderBrowser()
    const error = new Error('native directory picker unavailable')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const pickDirectory = vi.fn(async () => { throw error })
      await rerenderWith({ pickDirectory })
      await act(async () => { click(buttonByAria(zh.addWorkspace)!) })
      expect(warn).toHaveBeenCalledExactlyOnceWith('dsh-enhanced-workspace: pick directory failed', error)
      expect(props.createWorkspace).not.toHaveBeenCalled()
    } finally { warn.mockRestore() }
  })

  it('occupied hole: clicking add renders the occupant with the flow owner conversation', async () => {
    directoryFlowOccupied = true
    const props = await renderBrowser()
    // The hole stays mounted from the first render (the built-in posture);
    // every owner published before the click is closed.
    expect(flowOwners.length, 'the occupant mounts with the browser').toBeGreaterThan(0)
    expect(flowOwners.every(owner => !owner.open)).toBe(true)
    expect(container.querySelector('[data-testid="flow-marker"]'), 'closed occupants hide themselves').toBeNull()

    click(buttonByAria(zh.addWorkspace)!)
    const opened = flowOwners.at(-1)!
    expect(opened.open).toBe(true)
    expect(container.querySelector('[data-testid="flow-marker"]'), 'the occupant renders').not.toBeNull()
    expect(props.pickDirectory, 'occupied hole never falls back to the native picker').not.toHaveBeenCalled()

    // Cancel withdraws the request: the SAME conversation flips `open` off.
    act(() => { opened.onCancel() })
    expect(flowOwners.at(-1)!.open).toBe(false)
    expect(container.querySelector('[data-testid="flow-marker"]'), 'the occupant hides again').toBeNull()
  })

  it('occupied hole: a picked path is adopted through createWorkspace and lands in the tree', async () => {
    directoryFlowOccupied = true
    await renderBrowser(defaultPersistence(), false, true)
    // The Host baseline gains the picked workspace (the adoption only re-homes
    // registry ids; the tree renders the Host list).
    workspacesState = { ...WORKSPACES_STATE, items: [...WORKSPACES, workspace('w-new', '远程镜像', [])] }
    const createWorkspace = vi.fn(async () => workspace('w-new', '远程镜像', []))
    await rerenderWith({ createWorkspace })

    click(buttonByAria(zh.addWorkspace)!)
    act(() => { flowOwners.at(-1)!.onPicked('/mirror/remote-project') })
    expect(createWorkspace).toHaveBeenCalledWith({ path: '/mirror/remote-project' })
    expect(flowOwners.at(-1)!.open, 'the flow closes once the path is picked').toBe(false)
    expect(treeRowByText('远程镜像'), 'the adopted workspace joins the tree').toBeDefined()
  })

  it('the occupant unloads while the flow is open: the request is withdrawn, not leaked to the next occupant', async () => {
    directoryFlowOccupied = true
    await renderBrowser()
    click(buttonByAria(zh.addWorkspace)!)
    expect(flowOwners.at(-1)!.open).toBe(true)
    // The occupant goes away — the hole unmounts entirely; a stale `open`
    // must not resurface when a new occupant arrives later.
    directoryFlowOccupied = false
    await rerenderWith({})
    expect(container.querySelector('[data-testid="flow-marker"]'), 'the flow unmounts with its occupant').toBeNull()
    directoryFlowOccupied = true
    await rerenderWith({})
    expect(flowOwners.at(-1)!.open, 'the next occupant starts closed').toBe(false)
  })

  it('rail add uses the same entry: an occupied hole opens the flow from the rail', async () => {
    directoryFlowOccupied = true
    const props = await renderBrowser(defaultPersistence(), false, false)
    click(buttonByAria(zh.addWorkspace)!)
    expect(flowOwners.at(-1)!.open).toBe(true)
    expect(container.querySelector('[data-testid="flow-marker"]')).not.toBeNull()
    expect(props.pickDirectory).not.toHaveBeenCalled()
  })
})

describe('indent guides (better-sidebar FileTree parity)', () => {
  it('paints one 1px stroke per ancestor-folder column, a corner on expanded folder rows, and the bright 2px hover stroke', async () => {
    // No ancestors → no guide layers at all.
    expect(guideBackground(0, false)).toEqual({})
    expect(guideBackground(0, true)).toEqual({})
    // One ancestor: a single faint stroke at the 8px base column.
    const single = guideBackground(1, false)
    expect(single.backgroundImage).toContain('transparent 8px')
    expect(single.backgroundImage).not.toContain('transparent 16px')
    expect(single.backgroundImage).not.toContain(GUIDE_STROKE_HOVER)
    // Deep open row: one stroke per ancestor column (8, 16, 24) — never at
    // the row's own content column (32) — plus the 8px corner across the
    // deepest indent column (x=24 → ends at the row content start).
    const deep = guideBackground(3, true)
    expect(deep.backgroundImage).toContain('transparent 8px')
    expect(deep.backgroundImage).toContain('transparent 16px')
    expect(deep.backgroundImage).toContain('transparent 24px')
    expect(deep.backgroundImage).not.toContain('transparent 32px')
    expect(deep.backgroundSize).toContain('8px 100%')
    expect(deep.backgroundPosition).toContain('24px 0')
    // The corner carries its OWN trunk below: a 1px vertical at the row's
    // icon column (one indent step right of the corner) from the corner
    // down to the row bottom, so the first child-row segment starts flush
    // with the "├─" joint instead of leaving a gap under it.
    expect(deep.backgroundImage).toContain('transparent 100%)')
    expect(deep.backgroundSize).toContain('1px 100%')
    expect(deep.backgroundPosition).toContain('32px 0')
    // Collapsed deep row: the corner AND its trunk are gone, the verticals
    // stay.
    const collapsed = guideBackground(3, false)
    expect(collapsed.backgroundImage).not.toContain('linear-gradient(0deg')
    expect(collapsed.backgroundImage).not.toContain('transparent 100%)')
    // The hovered column swaps to the bright, 2px-wide stroke; the other
    // columns keep the faint 1px stroke.
    const highlighted = guideBackground(2, false, 1)
    expect(highlighted.backgroundImage).toContain(GUIDE_STROKE_HOVER)
    expect(highlighted.backgroundImage).toContain('transparent 15.5px')
    expect(highlighted.backgroundImage).toContain('transparent 17.5px')
    expect(highlighted.backgroundImage).toContain('transparent 8px')
    expect(highlighted.backgroundImage).not.toContain('transparent 17px')
  })

  it('quick-collapse from any descendant row: hovering a band lights the ancestor line, clicking folds the folder', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, 'alpha') })
    const alpha = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.createFolder(alpha, 'beta') })
    const beta = folderIdsOf(instance.getSnapshot().folders[alpha])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-art'), beta) })
    act(() => { instance.actions.setFolderExpanded(alpha, true) })
    act(() => { instance.actions.setFolderExpanded(beta, true) })

    const alphaRow = treeRowByText('alpha')!
    const betaRow = treeRowByText('beta')!
    const artRow = treeRowByText('绘画收集')!

    // Column alignment: a top-level folder carries no guides at all; the
    // row directly under it paints one stroke at its icon column (8); the
    // leaf under beta paints two — one per ancestor, exactly at the
    // ancestors' icon columns.
    expect(alphaRow.querySelectorAll('[class*="guideHit"]'), 'top-level rows get no bands').toHaveLength(0)
    expect(alphaRow.style.backgroundImage).toBe('')
    expect(betaRow.querySelectorAll('[class*="guideHit"]')).toHaveLength(1)
    expect(artRow.querySelectorAll('[class*="guideHit"]')).toHaveLength(2)
    const bands = artRow.querySelectorAll<HTMLElement>('[class*="guideHit"]')
    expect(bands[0]!.style.left, 'column 0 sits at the 8px base').toBe('4.5px')
    expect(bands[1]!.style.left, 'column 1 sits one 8px step in').toBe('12.5px')
    expect(artRow.style.backgroundImage).toContain('transparent 8px')
    expect(artRow.style.backgroundImage).toContain('transparent 16px')

    // Hover the deepest band (beta's column): beta's whole vertical line
    // lights up on every descendant row of its subtree — the leaf repaints
    // that stroke bright; beta's own row (shallower) stays faint.
    hover(bands[1]!)
    expect(artRow.style.backgroundImage).toContain(GUIDE_STROKE_HOVER)
    expect(betaRow.style.backgroundImage).not.toContain(GUIDE_STROKE_HOVER)

    // Click the band: beta collapses from the leaf row, folding its subtree
    // (beta's own row stays — only its children unmount).
    click(bands[1]!)
    expect(instance.getSnapshot().folderExpansion[beta]).toBe(false)
    expect(treeRowByText('beta')!.getAttribute('aria-expanded')).toBe('false')
    expect(treeRowByText('绘画收集')).toBeUndefined()
    expect(treeRowByText('alpha'), 'alpha stays open').toBeDefined()
    expect(instance.getSnapshot().groupExpansion['w-art'], 'the band click never toggles the leaf row itself').toBeUndefined()

    // Re-open beta; the band directly under it (column 0) folds alpha from
    // the leaf row — one level per click, all the way up the chain, and the
    // collapse never touches the leaf's own expansion.
    click(treeRowByText('beta')!)
    const artRowAgain = treeRowByText('绘画收集')!
    const bandsAgain = artRowAgain.querySelectorAll<HTMLElement>('[class*="guideHit"]')
    expect(bandsAgain.length, 'the leaf keeps one band per ancestor after reopen').toBe(2)
    hover(bandsAgain[0]!)
    expect(artRowAgain.style.backgroundImage).toContain(GUIDE_STROKE_HOVER)
    click(bandsAgain[0]!)
    expect(instance.getSnapshot().folderExpansion[alpha]).toBe(false)
    expect(instance.getSnapshot().folderExpansion[beta]).toBe(true)
    expect(treeRowByText('beta')).toBeUndefined()
  })

  it('hangs session rows off their workspace column: aligned strokes through the folder levels, hover lights the whole line, and the deepest band collapses the session list', async () => {
    await renderBrowser()
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, 'alpha') })
    const alpha = folderIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    act(() => { instance.actions.moveWorkspaceIn(W('w-art'), alpha) })
    act(() => { instance.actions.setFolderExpanded(alpha, true) })
    click(treeRowByText('绘画收集')!) // open the session list

    const artRow = treeRowByText('绘画收集')!
    const sessionRow = sessionRowByText('画布草图')!
    // Session rows carry every ancestor stroke — the folder column (8) plus
    // the workspace's OWN column (16, at the workspace row's icon column).
    const bands = sessionRow.querySelectorAll<HTMLElement>('[class*="guideHit"]')
    expect(bands.length).toBe(2)
    expect(bands[0]!.style.left).toBe('4.5px')
    expect(bands[1]!.style.left).toBe('12.5px')
    expect(sessionRow.style.backgroundImage).toContain('transparent 8px')
    expect(sessionRow.style.backgroundImage).toContain('transparent 16px')
    // The workspace row paints the corner (joins alpha's stroke to its icon)
    // while its session list is open — like an expanded folder row — and the
    // corner carries its own trunk down to the row bottom, so the workspace
    // column starts flush with the corner (not detached at the first row).
    expect(artRow.style.backgroundImage).toContain('linear-gradient(0deg')
    expect(artRow.style.backgroundImage).toContain('transparent 100%)')
    // The session-LIST container paints the full stroke set on its box, so
    // the lines read continuous across the 1px hairline row gaps (and any
    // in-list separator rows); each row's own layer keeps the highlight.
    // (The session row's immediate parents are the HoverCard anchor span
    // plus the HoverRowAnchorSync wrapper — the list box is above them.)
    const sessionList = sessionRow.closest('[class*="sessionList"]') as HTMLElement
    expect(sessionList.className).toContain('sessionList')
    expect(sessionList.style.backgroundImage).toContain('transparent 8px')
    expect(sessionList.style.backgroundImage).toContain('transparent 16px')

    // Hover the workspace's band: the whole line lights up across EVERY
    // session row of the list; the workspace row itself stays unlit.
    hover(bands[1]!)
    expect(sessionRow.style.backgroundImage).toContain(GUIDE_STROKE_HOVER)
    expect(sessionRowByText('配色研究')!.style.backgroundImage).toContain(GUIDE_STROKE_HOVER)
    expect(artRow.style.backgroundImage).not.toContain(GUIDE_STROKE_HOVER)

    // Click the deepest band: collapses the session list from the deepest
    // row — the workspace row stays, only its sessions fold.
    click(bands[1]!)
    expect(instance.getSnapshot().groupExpansion['w-art']).toBe(false)
    expect(rowByText('画布草图')).toBeUndefined()
    expect(treeRowByText('绘画收集'), 'the workspace row stays').toBeDefined()
  })
})
describe('durable envelope persistence', () => {
  /** A durable envelope built through a real store engine (models a previous session). */
  function envelopeFor(folderName: string): EnhancedWorkspaceState {
    const seed = createEnhancedWorkspaceStore().create()
    seed.actions.adoptWorkspace(W('w-art'))
    seed.actions.createFolder(ROOT_FOLDER_ID, folderName)
    const team = folderIdsOf(seed.getSnapshot().folders[ROOT_FOLDER_ID])[0]!
    seed.actions.moveWorkspaceIn(W('w-art'), team)
    seed.actions.setFolderExpanded(team, true)
    seed.actions.setGroupExpanded(W('w-art'), true)
    return structuredClone(seed.getSnapshot())
  }

  const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

  it('restores the saved directory tree when the store is pristine, then saves it back', async () => {
    const persistence = defaultPersistence()
    vi.mocked(persistence.load).mockResolvedValue(envelopeFor('团队'))
    await renderBrowser(persistence)
    await act(async () => {}) // flush the load promise
    expect(persistence.load).toHaveBeenCalledTimes(1)
    expect(treeRowByText('团队'), 'the folder row restores').toBeDefined()
    expect(treeRowByText('绘画收集'), 'the folder member restores').toBeDefined()
    const teamId = Object.keys(instance.getSnapshot().folders).find(id => id !== ROOT_FOLDER_ID)
    expect(instance.getSnapshot().folderExpansion[teamId!]).toBe(true)
    // Live workspaces the envelope lacks (w-docs) are adopted at the root.
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([W('w-docs')])

    // Once the first load settled, the state writes back debounced.
    await act(async () => { await sleep(400) })
    expect(persistence.save).toHaveBeenCalledTimes(1)
    expect(persistence.save).toHaveBeenCalledWith(expect.objectContaining({
      groupBy: 'workspace',
      folders: expect.objectContaining({}),
    }), expect.any(Number))
  })

  it('never restores over a tree the current session already built', async () => {
    let resolveLoad!: (value: EnhancedWorkspaceState | null) => void
    const persistence = {
      load: vi.fn(() => new Promise<EnhancedWorkspaceState | null>(resolved => { resolveLoad = resolved })),
      save: vi.fn(async () => undefined),
    }
    await renderBrowser(persistence)
    // The session creates a folder before the durable envelope lands.
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '会话组') })
    await act(async () => { resolveLoad(envelopeFor('团队')) })
    expect(treeRowByText('会话组')).toBeDefined()
    expect(treeRowByText('团队'), 'the stale envelope stays out').toBeUndefined()
    await act(async () => { await sleep(400) })
    expect(persistence.save).not.toHaveBeenCalled()
  })

  it.each(['load-first', 'baseline-first'])('preserves folder membership across refresh when %s', async arrival => {
    // 基线未到达：0.1.5-rc.2 起快照以 phase 表达到达节拍（baselinesReady 已
    // 从契约移除）——pending 期间恢复、收养、同步、保存全部禁止。
    workspacesState = { ...WORKSPACES_STATE, phase: 'pending', items: [] }
    let resolveLoad!: (value: EnhancedWorkspaceState | null) => void
    const persistence = {
      load: vi.fn(() => new Promise<EnhancedWorkspaceState | null>(resolve => { resolveLoad = resolve })),
      save: vi.fn(async () => undefined),
    }
    const envelope = envelopeFor('团队')
    const team = folderIdsOf(envelope.folders[ROOT_FOLDER_ID])[0]!
    const props = await renderBrowser(persistence)
    const baseline = async (): Promise<void> => {
      workspacesState = WORKSPACES_STATE
      await act(async () => { root.render(<EnhancedWorkspaceBrowser {...props} />) })
    }
    if (arrival === 'load-first') await act(async () => { resolveLoad(envelope) })
    else await baseline()
    await act(async () => { await sleep(400) })
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([])
    expect(persistence.save).not.toHaveBeenCalled()
    expect(props.insertWorkspaceBefore).not.toHaveBeenCalled()
    if (arrival === 'load-first') await baseline()
    else await act(async () => { resolveLoad(envelope) })
    expect(workspaceIdsOf(instance.getSnapshot().folders[team])).toEqual([W('w-art')])
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([W('w-docs')])
    await act(async () => { await sleep(400) })
    expect(persistence.load).toHaveBeenCalledTimes(1)
    expect(persistence.save).toHaveBeenLastCalledWith(expect.objectContaining({
      folders: expect.objectContaining({ [team]: expect.objectContaining({ children: [workspaceChild(W('w-art'))] }) }),
    }), expect.any(Number))
  })

  it('keeps writes and host reconciliation disabled after load fails, even after edits', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const persistence = {
      load: vi.fn(async () => { throw new Error('RPC unavailable') }),
      save: vi.fn(async () => undefined),
    }
    const props = await renderBrowser(persistence)
    act(() => { instance.actions.createFolder(ROOT_FOLDER_ID, '本地目录') })
    await act(async () => { await sleep(400) })
    expect(persistence.save).not.toHaveBeenCalled()
    expect(props.insertWorkspaceBefore).not.toHaveBeenCalled()
    expect(workspaceIdsOf(instance.getSnapshot().folders[ROOT_FOLDER_ID])).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('writes disabled'), expect.any(Error))
    warn.mockRestore()
  })

  it('restores once under StrictMode effect replay', async () => {
    const saved = envelopeFor('团队')
    const team = folderIdsOf(saved.folders[ROOT_FOLDER_ID])[0]!
    const persistence = { load: vi.fn(async () => saved), save: vi.fn(async () => undefined) }
    await renderBrowser(persistence, true)
    expect(persistence.load).toHaveBeenCalledTimes(1)
    expect(workspaceIdsOf(instance.getSnapshot().folders[team])).toEqual([W('w-art')])
    await act(async () => { await sleep(400) })
    expect(persistence.save).toHaveBeenCalledTimes(1)
  })

  it('keeps an already hydrated store writable after the sidebar remounts', async () => {
    const saved = envelopeFor('团队')
    const team = folderIdsOf(saved.folders[ROOT_FOLDER_ID])[0]!
    const persistence = { load: vi.fn(async () => saved), save: vi.fn(async () => undefined) }
    const props = await renderBrowser(persistence)
    act(() => { root.render(null) })
    await act(async () => { root.render(<EnhancedWorkspaceBrowser {...props} />) })
    act(() => { instance.actions.renameFolder(team, '重命名') })
    await act(async () => { await sleep(400) })
    expect(persistence.load).toHaveBeenCalledTimes(1)
    expect(persistence.save).toHaveBeenLastCalledWith(expect.objectContaining({
      folders: expect.objectContaining({ [team]: expect.objectContaining({ name: '重命名', children: [workspaceChild(W('w-art'))] }) }),
    }), expect.any(Number))
  })

  it('ignores a load that settles after the browser unmounts', async () => {
    let resolveLoad!: (value: EnhancedWorkspaceState | null) => void
    const persistence = {
      load: vi.fn(() => new Promise<EnhancedWorkspaceState | null>(resolve => { resolveLoad = resolve })),
      save: vi.fn(async () => undefined),
    }
    await renderBrowser(persistence)
    const initial = instance.getSnapshot()
    act(() => { root.render(null) })
    await act(async () => { resolveLoad(envelopeFor('团队')); await sleep(400) })
    expect(instance.getSnapshot()).toBe(initial)
    expect(persistence.save).not.toHaveBeenCalled()
  })

  it('uses a confirmed empty baseline to prune genuinely deleted workspaces', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [] }
    const envelope = envelopeFor('团队')
    const team = folderIdsOf(envelope.folders[ROOT_FOLDER_ID])[0]!
    const persistence = { load: vi.fn(async () => envelope), save: vi.fn(async () => undefined) }
    await renderBrowser(persistence)
    expect(workspaceIdsOf(instance.getSnapshot().folders[team])).toEqual([])
    await act(async () => { await sleep(400) })
    expect(persistence.save).toHaveBeenCalledTimes(1)
  })

  it('holds writes until the first load settles, then writes the tree', async () => {
    let resolveLoad!: (value: EnhancedWorkspaceState | null) => void
    const persistence = {
      load: vi.fn(() => new Promise<EnhancedWorkspaceState | null>(resolved => { resolveLoad = resolved })),
      save: vi.fn(async () => undefined),
    }
    await renderBrowser(persistence)
    // No durable value yet: however long we wait, nothing is written.
    await act(async () => { await sleep(400) })
    expect(persistence.save).not.toHaveBeenCalled()
    // The first load settles (nothing durable): the write gate opens.
    await act(async () => { resolveLoad(null) })
    await act(async () => { await sleep(400) })
    expect(persistence.save).toHaveBeenCalledTimes(1)
    // A steady state writes ONCE — the debounce coalesces.
    await act(async () => { await sleep(400) })
    expect(persistence.save).toHaveBeenCalledTimes(1)
  })

  it('refreshes the authoritative tree when a save loses the revision race', async () => {
    const first = envelopeFor('团队')
    const team = folderIdsOf(first.folders[ROOT_FOLDER_ID])[0]!
    first.folders[ROOT_FOLDER_ID]!.children.unshift({ kind: 'workspace', id: W('w-docs') })
    const host = structuredClone(first)
    host.folders[team]!.name = 'Host 改名'
    let staleArmed = false
    const persistence = {
      load: vi.fn(async () => ({ revision: 1, envelope: first })),
      save: vi.fn(async (state: EnhancedWorkspaceState) => {
        if (staleArmed) {
          staleArmed = false
          throw new StaleWorkspaceRevisionError(4, host)
        }
        return { revision: 3, envelope: state }
      }),
    }
    await renderBrowser(persistence)
    await act(async () => { await sleep(400) })
    staleArmed = true
    act(() => { instance.actions.renameFolder(team, '本地改名') })
    await act(async () => { await sleep(400) })
    expect(instance.getSnapshot().folders[team]?.name).toBe('Host 改名')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('reloads when the host revision advances while the sidebar is open', async () => {
    const initial = envelopeFor('团队')
    const team = folderIdsOf(initial.folders[ROOT_FOLDER_ID])[0]!
    const updated = structuredClone(initial)
    updated.folders[team]!.name = '远端改名'
    let resolveWait!: (value: { revision: number; envelope: EnhancedWorkspaceState }) => void
    const persistence = {
      load: vi.fn(async () => ({ revision: 1, envelope: initial })),
      save: vi.fn(async (state: EnhancedWorkspaceState) => ({ revision: 1, envelope: state })),
      wait: vi.fn(() => new Promise<{ revision: number; envelope: EnhancedWorkspaceState }>(resolve => { resolveWait = resolve })),
    }
    await renderBrowser(persistence)
    await act(async () => { await sleep(10) })
    expect(resolveWait).toBeDefined()
    await act(async () => { resolveWait({ revision: 2, envelope: updated }) })
    expect(instance.getSnapshot().folders[team]?.name).toBe('远端改名')
  })
})

describe('hover cards (built-in ui-workspace parity)', () => {
  /** Point into an element (React onPointerEnter derives from pointerover). */
  function pointerEnter(target: Element): void {
    act(() => { target.dispatchEvent(new Event('pointerover', { bubbles: true })) })
  }

  /** Point out of an element (React onPointerLeave derives from pointerout). */
  function pointerLeave(target: Element): void {
    act(() => { target.dispatchEvent(new Event('pointerout', { bubbles: true })) })
  }

  /** The open hover card's body (portaled to document.body), or undefined. */
  function cardContent(): HTMLElement | undefined {
    return [...document.body.querySelectorAll<HTMLElement>('[class*="hoverContent"]')].at(-1)
  }

  /** The hover card anchor wrapper of a row (HoverCard wraps the row itself). */
  function cardAnchor(row: HTMLElement): HTMLElement {
    return row.parentElement as HTMLElement
  }

  /** A role="button" element (the copyable card is a div, not a button tag). */
  function roleButtonByAria(label: string): HTMLElement | undefined {
    return [...document.body.querySelectorAll<HTMLElement>('[role="button"]')]
      .find(element => element.getAttribute('aria-label') === label)
  }

  /** Install the async browser clipboard and restore its prior host shape. */
  function installClipboard(writeText: (text: string) => Promise<void>): () => void {
    const prior = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    return () => {
      if (prior === undefined) Reflect.deleteProperty(navigator, 'clipboard')
      else Object.defineProperty(navigator, 'clipboard', prior)
    }
  }

  it('workspace hover card shows the directory and creation time and copies the full path', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(async () => {})
    const restoreClipboard = installClipboard(writeText)
    // Vitest stubs the primitive's CSS module; restore the compact portal's
    // positioning rule so the test exercises the real surface marker guard.
    const style = document.createElement('style')
    style.textContent = 'div[role="button"][aria-label="复制: /projects/w-art"] { position: fixed; }'
    document.head.append(style)
    try {
      await renderBrowser()
      const row = treeRowByText('绘画收集')!
      pointerEnter(cardAnchor(row))
      act(() => { vi.advanceTimersByTime(500) })
      // Card body: full title + cwd + absolute creation time.
      const card = cardContent()
      expect(card).toBeDefined()
      expect(card!.textContent).toContain('绘画收集')
      expect(card!.textContent).toContain('/projects/w-art')
      expect(card!.textContent).toMatch(/创建于 \d+年\d+月\d+日 \d{2}:\d{2}/)
      // The whole card is a copy target for the full path.
      const copyButton = roleButtonByAria('复制: /projects/w-art')
      expect(copyButton?.hasAttribute('data-dsw-enh-hover-surface')).toBe(true)
      click(copyButton!)
      await act(async () => {})
      expect(writeText).toHaveBeenCalledWith('/projects/w-art')
      // The copied label replaces the card body and the wrapper's visually
      // hidden status seat reports it (both live on document.body).
      expect(document.querySelector('[role="status"]')?.textContent).toBe('已复制')
      expect(copyButton!.querySelector(':scope > span[aria-hidden="true"]')?.textContent).toBe('已复制')
      expect(copyButton!.hasAttribute('data-dsw-enh-hover-surface')).toBe(true)
      expect(cardContent()).toBeUndefined()
    } finally {
      style.remove()
      restoreClipboard()
      vi.useRealTimers()
    }
  })

  it('session hover card shows title, relative time, and the live status line after the dwell', async () => {
    vi.useFakeTimers()
    try {
      // The fixture session carries an unread completion: the green done line.
      statusState = new Map<SessionId, SessionStatus>([
        ['s1' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
      ])
      await renderBrowser()
      click(treeRowByText('绘画收集')!)
      const row = sessionRowByText('画布草图')!
      pointerEnter(cardAnchor(row))
      act(() => { vi.advanceTimersByTime(500) })
      const card = cardContent()
      expect(card).toBeDefined()
      expect(card!.textContent).toContain('画布草图')
      // The activity stamp is 1s old: the now bucket, bare (no "前").
      expect(card!.textContent).toContain('现在')
      // The fixture session is completed: the green done line reads.
      expect(card!.textContent).toContain('已完成')
    } finally {
      vi.useRealTimers()
    }
  })

  it('suppresses the session hover card while the row menu is open', async () => {
    vi.useFakeTimers()
    try {
      await renderBrowser()
      click(treeRowByText('绘画收集')!)
      const row = sessionRowByText('画布草图')!
      const anchor = cardAnchor(row)
      pointerEnter(anchor)
      act(() => { vi.advanceTimersByTime(500) })
      expect(cardContent()).toBeDefined()
      pointerLeave(anchor)
      // Menu open (disabled) suppresses the card for the same dwell.
      openRowMenu('画布草图')
      pointerEnter(anchor)
      act(() => { vi.advanceTimersByTime(1000) })
      expect(cardContent()).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the session file domain as a flat name | path list, switchable to the directory tree with clickable marks', async () => {
    vi.useFakeTimers()
    try {
      sessionsState = {
        ...SESSIONS_STATE,
        byId: {
          ...SESSIONS_BY_ID,
          s7: {
            ...SESSIONS_BY_ID.s7,
            projectionValues: {
              sessionStats: {
                recentInputs: ['docs/readme.md'],
                recentOutputs: ['docs/notes.md', 'docs/plan.md'],
              },
            },
          } as SessionSummary,
        },
      }
      await renderBrowser()
      click(treeRowByText('文档')!)
      const row = sessionRowByText('README 整理')!
      pointerEnter(cardAnchor(row))
      act(() => { vi.advanceTimersByTime(500) })
      const card = cardContent()!
      // Default list mode: every file as one `name | path` row, laid out flat
      // (the flex gap is visual — no spaces around the divider).
      expect(card.querySelector('[data-hover-files-scroll]')).toBeTruthy()
      expect(card.textContent).toContain('输入源')
      expect(card.textContent).toContain('输出源')
      expect(card.textContent).toContain('readme.md|docs/readme.md')
      expect(card.textContent).toContain('notes.md|docs/notes.md')
      expect(card.textContent).toContain('plan.md|docs/plan.md')
      // The toolbar toggle switches to the merged directory tree.
      click(buttonByAria('树形')!)
      expect(cardContent()!.textContent).toContain('docs/')
      expect(card.textContent).toContain('readme.md')
      // File rows are clickable observation targets: clicking marks the row
      // (the aria-label carries the full path; the row text the basename).
      const fileButton = buttonByAria('docs/readme.md')
      expect(fileButton).toBeDefined()
      click(fileButton!)
      expect(buttonByAria('docs/readme.md')?.getAttribute('aria-pressed')).toBe('true')
      // Clicking the marked row clears the mark.
      click(buttonByAria('docs/readme.md')!)
      expect(buttonByAria('docs/readme.md')?.getAttribute('aria-pressed')).toBe('false')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('default workspace compatibility', () => {
  const defaultWorkspace = (sessionIds: string[] = []): WorkspaceView => workspace('w-default', 'default-workspace', sessionIds)

  it('slides the shared header indicator to the active tab', async () => {
    await renderBrowser()
    const title = container.querySelector<HTMLElement>(`.${css.title}`)!
    const [workspacesTab, chatsTab] = [...title.querySelectorAll<HTMLButtonElement>('button')]
    Object.defineProperty(workspacesTab, 'offsetLeft', { configurable: true, value: 0 })
    Object.defineProperty(workspacesTab, 'offsetWidth', { configurable: true, value: 42 })
    Object.defineProperty(chatsTab, 'offsetLeft', { configurable: true, value: 52 })
    Object.defineProperty(chatsTab, 'offsetWidth', { configurable: true, value: 28 })
    const indicator = () => title.querySelector<HTMLElement>('[data-dsh-enhanced-workspace="scope-indicator"]')!
    // jsdom has no layout, so the mount measurement was 0×0; the tab switch
    // re-measures against the stubbed boxes.
    click(chatsTab!)
    expect(indicator().getAttribute('aria-hidden')).toBe('true')
    expect(indicator().style.transform).toBe('translateX(52px)')
    expect(indicator().style.width).toBe('28px')
    click(workspacesTab!)
    expect(indicator().style.transform).toBe('translateX(0px)')
    expect(indicator().style.width).toBe('42px')
  })

  it('keeps the shared indicator on the tab label when status pips are present', async () => {
    workspacesState = {
      ...WORKSPACES_STATE,
      items: [workspace('w-art', '绘画收集', ['s1']), defaultWorkspace(['s2'])],
    }
    sessionsState = {
      ...SESSIONS_STATE,
      ids: ['s1', 's2'],
      byId: {
        s1: { ...SESSIONS_BY_ID.s1!, running: true },
        s2: SESSIONS_BY_ID.s2!,
      },
    }
    statusState = new Map<SessionId, SessionStatus>([
      ['s2' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ])
    await renderBrowser()
    const title = container.querySelector<HTMLElement>(`.${css.title}`)!
    const [workspacesTab, chatsTab] = [...title.querySelectorAll<HTMLButtonElement>('button')]
    const workspacesLabel = workspacesTab!.querySelector<HTMLElement>('[data-tab-label]')!
    const chatsLabel = chatsTab!.querySelector<HTMLElement>('[data-tab-label]')!
    Object.defineProperty(workspacesTab!, 'offsetLeft', { configurable: true, value: 0 })
    Object.defineProperty(workspacesTab!, 'offsetWidth', { configurable: true, value: 80 })
    Object.defineProperty(workspacesLabel, 'offsetLeft', { configurable: true, value: 0 })
    Object.defineProperty(workspacesLabel, 'offsetWidth', { configurable: true, value: 39 })
    Object.defineProperty(chatsTab!, 'offsetLeft', { configurable: true, value: 86 })
    Object.defineProperty(chatsTab!, 'offsetWidth', { configurable: true, value: 62 })
    Object.defineProperty(chatsLabel, 'offsetLeft', { configurable: true, value: 0 })
    Object.defineProperty(chatsLabel, 'offsetWidth', { configurable: true, value: 26 })
    const indicator = () => title.querySelector<HTMLElement>('[data-dsh-enhanced-workspace="scope-indicator"]')!

    click(chatsTab!)
    expect(indicator().style.transform).toBe('translateX(86px)')
    expect(indicator().style.width).toBe('26px')
    click(workspacesTab!)
    expect(indicator().style.transform).toBe('translateX(0px)')
    expect(indicator().style.width).toBe('39px')
  })

  it('shows a status summary on both tabs and exposes each breakdown on hover/focus', async () => {
    workspacesState = {
      ...WORKSPACES_STATE,
      items: [workspace('w-art', '绘画收集', ['s1', 's2', 's3']), defaultWorkspace(['s5', 's6'])],
    }
    sessionsState = {
      ...SESSIONS_STATE,
      ids: ['s1', 's2', 's3', 's5', 's6'],
      byId: {
        s1: { ...SESSIONS_BY_ID.s1!, running: true },
        s2: SESSIONS_BY_ID.s2!,
        s3: SESSIONS_BY_ID.s3!,
        s5: { ...session('s5', '共享对话', 5000), running: true },
        s6: session('s6', '工作会话', 6000),
      },
    }
    statusState = new Map<SessionId, SessionStatus>([
      ['s2' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
      ['s3' as SessionId, {
        running: false,
        pendingInteraction: { key: 'approval:s3', kind: 'approval', sessionId: 's3' as SessionId },
        completionUnread: false,
        completionFailed: false,
      }],
      ['s6' as SessionId, { running: false, pendingInteraction: undefined, completionUnread: true, completionFailed: false }],
    ])
    await renderBrowser()
    const tabButtons = () => [...container.querySelectorAll<HTMLButtonElement>(`.${css.title} button`)]

    // Both tabs summarize their own tasks, including the active workspace tab.
    let [workspacesTab, chatsTab] = tabButtons()
    const workspacePips = workspacesTab!.querySelector<HTMLElement>('[data-dsh-enhanced-workspace="tab-status"]')!
    expect(workspacePips.dataset.scope).toBe('workspace')
    expect([...workspacePips.querySelectorAll<HTMLElement>('[data-tab-status-pip]')]
      .map(el => [el.dataset.tabStatusPip, el.textContent]))
      .toEqual([['warning', '1'], ['ongoing', '1'], ['done', '1']])
    expect(workspacesTab!.getAttribute('aria-label')).toBe('工作区，待处理 1，运行中 1，已完成 1')
    const workspacePopover = workspacesTab!.querySelector<HTMLElement>('[data-dsh-enhanced-workspace="tab-status-popover"]')!
    expect(workspacePopover.textContent).toContain('3 项任务')
    expect(workspacePopover.querySelectorAll('[data-tab-status-row]')).toHaveLength(3)

    const chatPips = chatsTab!.querySelector<HTMLElement>('[data-dsh-enhanced-workspace="tab-status"]')!
    expect(chatPips.dataset.scope).toBe('chat')
    expect([...chatPips.querySelectorAll<HTMLElement>('[data-tab-status-pip]')]
      .map(el => [el.dataset.tabStatusPip, el.textContent]))
      .toEqual([['ongoing', '1'], ['done', '1']])
    expect(chatsTab!.getAttribute('aria-label')).toBe('对话，运行中 1，已完成 1')
    const chatPopover = chatsTab!.querySelector<HTMLElement>('[data-dsh-enhanced-workspace="tab-status-popover"]')!
    expect(chatPopover.textContent).toContain('2 项任务')
    expect(chatPopover.querySelectorAll('[data-tab-status-row]')).toHaveLength(2)
    expect(chatPopover.textContent).toContain(zh.tabStatusFootnote)

    // Switching tabs leaves both summaries in place.
    click(chatsTab!)
    ;[workspacesTab, chatsTab] = tabButtons()
    expect(workspacesTab!.querySelector('[data-dsh-enhanced-workspace="tab-status"]')).not.toBeNull()
    expect(chatsTab!.querySelector('[data-dsh-enhanced-workspace="tab-status"]')).not.toBeNull()
    expect([...workspacesTab!.querySelectorAll<HTMLElement>('[data-tab-status-pip]')]
      .map(el => [el.dataset.tabStatusPip, el.textContent]))
      .toEqual([['warning', '1'], ['ongoing', '1'], ['done', '1']])
    expect(workspacesTab!.getAttribute('aria-label')).toBe('工作区，待处理 1，运行中 1，已完成 1')
    expect([...chatsTab!.querySelectorAll<HTMLElement>('[data-tab-status-pip]')]
      .map(el => [el.dataset.tabStatusPip, el.textContent]))
      .toEqual([['ongoing', '1'], ['done', '1']])
    expect(chatsTab!.getAttribute('aria-label')).toBe('对话，运行中 1，已完成 1')

    // The breakdown card is exposed by both hover and keyboard focus.
    const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
    expect(stylesheet).toMatch(/\.title button:hover > \.tabStatusPop,\s*\.title button:focus-visible > \.tabStatusPop/)
  })

  it('keeps the title row unchanged when both tabs have no live tasks', async () => {
    workspacesState = {
      ...WORKSPACES_STATE,
      items: [workspace('w-art', '绘画收集', ['s1']), defaultWorkspace(['s2'])],
    }
    sessionsState = {
      ...SESSIONS_STATE,
      ids: ['s1', 's2'],
      byId: { s1: SESSIONS_BY_ID.s1!, s2: SESSIONS_BY_ID.s2! },
    }
    statusState = new Map()
    await renderBrowser()
    const tabButtons = [...container.querySelectorAll<HTMLButtonElement>(`.${css.title} button`)]
    expect(tabButtons).toHaveLength(2)
    for (const button of tabButtons) {
      expect(button.querySelector('[data-dsh-enhanced-workspace="tab-status"]')).toBeNull()
      expect(button.querySelector('[data-dsh-enhanced-workspace="tab-status-popover"]')).toBeNull()
    }
    expect(tabButtons.map(button => button.getAttribute('aria-label'))).toEqual([zh.workspaces, zh.chats])
  })

  it('uses the existing default workspace for chats even before a work root is saved', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [defaultWorkspace(['s1'])] }
    sessionsState = { ...SESSIONS_STATE, ids: ['s1'], byId: { s1: SESSIONS_BY_ID.s1 } }
    await renderBrowser()
    expect(container.textContent).not.toContain('默认工作区')
    expect(container.textContent).not.toContain('default-workspace')
    click(container.querySelector('[data-dsh-enhanced-workspace="chats"]')!)
    expect(container.querySelector(`span[title="${zh.sharedChat}"]`)).not.toBeNull()
    click([...container.querySelectorAll('button')].find(button => button.textContent === zh.newChat)!)
    await act(async () => { await Promise.resolve() })
    expect(latestProps.startSession).toHaveBeenCalledWith('w-default')
  })

  it('aligns chat history rows with the date labels instead of the tree indent gutter', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [defaultWorkspace(['s1'])] }
    sessionsState = { ...SESSIONS_STATE, ids: ['s1'], byId: { s1: SESSIONS_BY_ID.s1 } }
    await renderBrowser()
    click(container.querySelector('[data-dsh-enhanced-workspace="chats"]')!)
    expect(container.querySelector(`.${css.chatList}`)).not.toBeNull()
    expect(sessionRowByText('画布草图')).toBeDefined()
    // jsdom does not resolve module CSS: assert the alignment contract directly.
    const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
    expect(stylesheet).toMatch(/\.chatList \.sessionRow\s*\{\s*padding-left:\s*6px;\s*\}/)
  })

  it('groups chat history into today, yesterday, last 7 days, last 30 days, and earlier', async () => {
    const DAY = 86_400_000
    const aged = {
      s1: session('s1', '今日对话', 0),
      s2: session('s2', '昨日对话', DAY),
      s3: session('s3', '七天内对话', 3 * DAY),
      s4: session('s4', '三十天内对话', 10 * DAY),
      s5: session('s5', '更早对话', 40 * DAY),
    }
    workspacesState = { ...WORKSPACES_STATE, items: [defaultWorkspace(['s1', 's2', 's3', 's4', 's5'])] }
    sessionsState = {
      ...SESSIONS_STATE,
      ids: ['s1', 's2', 's3', 's4', 's5'],
      byId: aged,
    }
    await renderBrowser()
    click(container.querySelector('[data-dsh-enhanced-workspace="chats"]')!)
    expect([...container.querySelectorAll(`.${css.chatDate}`)].map(label => label.textContent))
      .toEqual([zh.chatDateToday, zh.chatDateYesterday, zh.chatDateLast7, zh.chatDateLast30, zh.chatDateEarlier])
  })

  it('isolates chat search and routes Cmd+N to shared chat, not the active project', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [workspace('project', 'Example', ['s1']), defaultWorkspace(['s2'])] }
    await renderBrowser()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    typeText(input, 'Example')
    click(container.querySelector('[data-dsh-enhanced-workspace="chats"]')!)
    expect(input.value).toBe('')
    typeText(input, 'missing')
    click(buttonByAria(zh.clearSearch)!)
    expect(input.value).toBe('')
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true })) })
    expect(latestProps.startSession).toHaveBeenCalledWith('w-default')
    click([...container.querySelectorAll('button')].find(button => button.textContent === zh.workspaces)!)
    expect(input.value).toBe('Example')
  })

  it('adopts a default Workspace created outside the browser without showing a project row', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [] }
    sessionsState = { ...SESSIONS_STATE, ids: [], byId: {} }
    await renderBrowser()
    expect(treeRowByText('默认工作区')).toBeUndefined()
    workspacesState = { ...WORKSPACES_STATE, items: [defaultWorkspace()] }
    await act(async () => { await rerenderWith({}) })
    expect(treeRowByText('默认工作区')).toBeUndefined()
    expect(instance.store.getSnapshot().folders[ROOT_FOLDER_ID]?.children.some(child => child.id === 'w-default')).toBe(true)
  })

  it('starts a session in the default Workspace from the ungrouped bucket plus button', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [] }
    sessionsState = { ...SESSIONS_STATE, ids: ['s1'], byId: { s1: SESSIONS_BY_ID.s1 } }
    const initializeDefault = vi.fn(async () => defaultWorkspace())
    await renderBrowser(defaultPersistence(), false, true, { initializeDefault })
    const row = treeRowByText('未分类会话')
    expect(row).toBeDefined()
    // The bucket carries the light-session plus and the work-session menu.
    expect(row!.querySelector(`button[aria-label="${zh.rowMenuAria.replace('{name}', '未分类会话')}"]`)).not.toBeNull()
    const plus = row!.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.newSessionAria.replace('{name}', '未分类会话')}"]`,
    )!
    expect(plus).toBeDefined()
    click(plus)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(initializeDefault).toHaveBeenCalledTimes(1)
    expect(latestProps.startSession).toHaveBeenCalledWith('w-default')
    // The Host's workspace projection publishes the newly registered row
    // after the action resolves; adoption + expansion follow that baseline.
    workspacesState = { ...WORKSPACES_STATE, items: [defaultWorkspace()] }
    await act(async () => { await rerenderWith({}) })
    expect(instance.store.getSnapshot().folders[ROOT_FOLDER_ID]?.children
      .some(child => child.kind === 'workspace' && child.id === 'w-default')).toBe(true)
    expect(instance.store.getSnapshot().groupExpansion['w-default']).toBe(true)
  })

  it('falls back to the add-workspace entry when default initialization is ineligible', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [] }
    sessionsState = { ...SESSIONS_STATE, ids: ['s1'], byId: { s1: SESSIONS_BY_ID.s1 } }
    const initializeDefault = vi.fn(async () => undefined)
    const pickDirectory = vi.fn(async () => null)
    await renderBrowser(defaultPersistence(), false, true, { initializeDefault, pickDirectory })
    const plus = treeRowByText('未分类会话')!.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.newSessionAria.replace('{name}', '未分类会话')}"]`,
    )!
    click(plus)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(initializeDefault).toHaveBeenCalledTimes(1)
    expect(pickDirectory).toHaveBeenCalledTimes(1)
    expect(latestProps.startSession).not.toHaveBeenCalled()
  })

  it('warns and shows a transient notice when default initialization rejects', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [] }
    sessionsState = { ...SESSIONS_STATE, ids: ['s1'], byId: { s1: SESSIONS_BY_ID.s1 } }
    const initializeDefault = vi.fn(async () => { throw new Error('denied') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await renderBrowser(defaultPersistence(), false, true, { initializeDefault })
      click(treeRowByText('未分类会话')!.querySelector<HTMLButtonElement>(
        `button[aria-label="${zh.newSessionAria.replace('{name}', '未分类会话')}"]`,
      )!)
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
      expect(warn).toHaveBeenCalledWith(
        'dsh-enhanced-workspace: default workspace initialization failed',
        expect.any(Error),
      )
      expect(document.body.textContent).toContain(zh.defaultWorkspaceFailed)
      expect(latestProps.startSession).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('work sessions', () => {
  const chatWorkspace = (): WorkspaceView => ({
    ...workspace('w-chat', 'default-workspace', ['s1']),
    path: '/projects/w-chat',
  })

  it('creates a dated workspace and session from Chats', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [chatWorkspace()] }
    sessionsState = { ...SESSIONS_STATE, ids: ['s1'], byId: { s1: SESSIONS_BY_ID.s1 } }
    const initializeDefault = vi.fn(async () => chatWorkspace())
    const prepareWorkSessionDirectory = vi.fn(async ({ root, sessionId }: { root: string; sessionId: string }) => ({
      root,
      path: `${root}/2026-12-22/${sessionId}`,
      date: '2026-12-22',
      title: '15:00',
    }))
    const created: WorkspaceView = {
      ...workspace('w-work', '15:00', []),
      path: '/projects/w-chat/2026-12-22/session-new',
    }
    const createWorkspace = vi.fn(async () => created)
    const createSession = vi.fn(async (input: { sessionId?: SessionId }) => input.sessionId as SessionId)
    const renameWorkspace = vi.fn(async () => undefined)
    const open = vi.fn()
    await renderBrowser(defaultPersistence(), false, true, {
      initializeDefault,
      prepareWorkSessionDirectory,
      createWorkspace,
      createSession,
      renameWorkspace,
      open,
    })
    click(container.querySelector('[data-dsh-enhanced-workspace="chats"]')!)
    click([...container.querySelectorAll('button')].find(button => button.textContent === zh.newWorkSession)!)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(initializeDefault).not.toHaveBeenCalled()
    const request = prepareWorkSessionDirectory.mock.calls[0]![0] as { root: string; sessionId: string }
    expect(request.root).toBe('/projects/w-chat')
    expect(request.sessionId).toMatch(/^session-/)
    expect(createWorkspace).toHaveBeenCalledWith({
      path: `/projects/w-chat/2026-12-22/${request.sessionId}`,
    })
    expect(renameWorkspace).toHaveBeenCalledWith('w-work', '15:00')
    expect(createSession).toHaveBeenCalledWith({ workspaceId: 'w-work', sessionId: request.sessionId })
    expect(open).toHaveBeenCalledWith(request.sessionId)
    expect(instance.store.getSnapshot().workRoot).toBe('/projects/w-chat')
    expect(container.querySelector('[data-dsh-enhanced-workspace="chats"]')?.getAttribute('aria-pressed')).toBe('true')
    workspacesState = { ...WORKSPACES_STATE, items: [chatWorkspace(), created] }
    await act(async () => { await rerenderWith({}) })
    expect(treeRowByText('2026-12-22')).toBeUndefined()
    expect(treeRowByText('15:00')).toBeUndefined()
  })

  it('falls back to a picked work root from the ungrouped bucket menu', async () => {
    workspacesState = { ...WORKSPACES_STATE, items: [] }
    sessionsState = { ...SESSIONS_STATE, ids: ['s1'], byId: { s1: SESSIONS_BY_ID.s1 } }
    const initializeDefault = vi.fn(async () => undefined)
    const pickDirectory = vi.fn(async () => '/picked-root')
    const prepareWorkSessionDirectory = vi.fn(async ({ root, sessionId }: { root: string; sessionId: string }) => ({
      root,
      path: `${root}/2026-12-22/${sessionId}`,
      date: '2026-12-22',
      title: '15:00',
    }))
    const created: WorkspaceView = {
      ...workspace('w-work', '15:00', []),
      path: '/picked-root/2026-12-22/session-new',
    }
    const rootWorkspace: WorkspaceView = {
      ...workspace('w-root', 'picked-root', []),
      path: '/picked-root',
    }
    const createWorkspace = vi.fn()
      .mockResolvedValueOnce(rootWorkspace)
      .mockResolvedValueOnce(created)
    const createSession = vi.fn(async (input: { sessionId?: SessionId }) => input.sessionId as SessionId)
    const open = vi.fn()
    await renderBrowser(defaultPersistence(), false, true, {
      initializeDefault,
      pickDirectory,
      prepareWorkSessionDirectory,
      createWorkspace,
      createSession,
      open,
    })
    const row = treeRowByText('未分类会话')!
    click(row.querySelector(`button[aria-label="${zh.rowMenuAria.replace('{name}', '未分类会话')}"]`)!)
    click(menuItemByText(zh.newWorkSession)!)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(initializeDefault).toHaveBeenCalledTimes(1)
    expect(pickDirectory).toHaveBeenCalledTimes(1)
    expect(createWorkspace).toHaveBeenNthCalledWith(1, { path: '/picked-root' })
    expect(prepareWorkSessionDirectory.mock.calls[0]![0]).toMatchObject({ root: '/picked-root' })
    expect(instance.store.getSnapshot().workRoot).toBe('/picked-root')
    expect(open).toHaveBeenCalled()
  })

  it('separates default and dated sessions from project trees, recents and flat lists', async () => {
    const chat = chatWorkspace()
    const work: WorkspaceView = {
      ...workspace('w-work', '15:00', ['s2']),
      path: '/projects/w-chat/2026-12-22/session-abc',
    }
    const other = workspace('w-other', 'Other', ['s3'])
    workspacesState = { ...WORKSPACES_STATE, items: [chat, work, other] }
    sessionsState = {
      ...SESSIONS_STATE,
      ids: ['s1', 's2', 's3'],
      byId: {
        s1: SESSIONS_BY_ID.s1,
        s2: session('s2', '工作内容', 2000),
        s3: session('s3', '其他内容', 3000),
      },
    }
    await renderBrowser()
    act(() => {
      instance.actions.setWorkRoot('/projects/w-chat')
      instance.actions.setFolderExpanded(workAreaFolderId(), true)
      instance.actions.setFolderExpanded(workAreaDateFolderId('2026-12-22'), true)
    })
    expect(container.textContent).not.toContain('默认工作区')
    expect(container.textContent).not.toContain('2026-12-22')
    expect(container.textContent).not.toContain('15:00')
    expect(treeRowByText('Other')).toBeDefined()
    click(container.querySelector('[data-dsh-enhanced-workspace="chats"]')!)
    expect(container.textContent).toContain('工作内容')
    expect(container.textContent).not.toContain('其他内容')
    expect(container.querySelector(`span[title="${zh.separateChat}"]`)).not.toBeNull()
    click([...container.querySelectorAll('button')].find(button => button.textContent === zh.workspaces)!)
    expect(treeRowByText('Other')).toBeDefined()
    act(() => { instance.actions.setGroupBy('flat') })
    expect(container.textContent).toContain('其他内容')
    expect(container.textContent).not.toContain('工作内容')
  })

  it('adopts the session title once for a placeholder-titled work-session workspace', async () => {
    const work: WorkspaceView = {
      ...workspace('w-work', '15:00', ['s2']),
      path: '/projects/w-chat/2026-12-22/session-abc',
    }
    workspacesState = { ...WORKSPACES_STATE, items: [work] }
    sessionsState = {
      ...SESSIONS_STATE,
      ids: ['s2'],
      byId: { s2: session('s2', '会话标题', 2000) },
    }
    const renameWorkspace = vi.fn(async () => undefined)
    await renderBrowser(defaultPersistence(), false, true, { renameWorkspace })
    act(() => { instance.actions.setWorkRoot('/projects/w-chat') })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(renameWorkspace).toHaveBeenCalledWith('w-work', '会话标题')
  })
})

describe('workspace archive', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const rowMenu = (name: string) =>
    treeRowByText(name)!.querySelector<HTMLButtonElement>(`button[aria-label="${zh.rowMenuAria.replace('{name}', name)}"]`)!

  it('auto-archives a Workspace whose directory is missing and restores it when the directory returns', async () => {
    await renderBrowser()
    expect(treeRowByText('文档')).toBeDefined()
    let missing: readonly string[] = ['/projects/w-docs']
    await rerenderWith({ probeWorkspaceAvailability: vi.fn(async () => missing) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual(['w-docs'])
    expect(treeRowByText('文档')).toBeUndefined()
    expect(treeRowByText('绘画收集')).toBeDefined()
    // The probe is the only writer of the automatic account: a restored
    // directory lifts the archive without touching the explicit one.
    missing = []
    await rerenderWith({ probeWorkspaceAvailability: vi.fn(async () => missing) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual([])
    expect(treeRowByText('文档')).toBeDefined()
  })

  it('archives from the row menu, lists archived rows under the view-options filter, and unarchives', async () => {
    await renderBrowser()
    click(rowMenu('文档'))
    click(menuItemByText(zh.archiveWorkspace)!)
    expect(instance.store.getSnapshot().archivedWorkspaceIds).toEqual(['w-docs'])
    expect(treeRowByText('文档')).toBeUndefined()

    click(buttonByAria(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.markFilterArchived)!)
    expect(buttonByAria(zh.viewOptionsLabel)?.getAttribute('data-mark-filter')).toBe('archived')
    expect(treeRowByText('文档')).toBeDefined()
    expect(treeRowByText('绘画收集')).toBeUndefined()

    click(rowMenu('文档'))
    click(menuItemByText(zh.unarchiveWorkspace)!)
    expect(instance.store.getSnapshot().archivedWorkspaceIds).toEqual([])
    const archivedEmpty = container.querySelector('[role="status"]')
    expect(archivedEmpty?.textContent).toBe(zh.archivedEmpty)
    expect(archivedEmpty?.querySelector('svg'), 'the archive empty state carries its glyph').not.toBeNull()

    click(buttonByAria(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.markFilterAll)!)
    expect(treeRowByText('文档')).toBeDefined()
  })

  it('names the search, not the archive, when a query empties the archived view', async () => {
    await renderBrowser()
    act(() => { instance.actions.setWorkspaceArchived(W('w-docs'), true) })
    click(buttonByAria(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.markFilterArchived)!)
    typeText(container.querySelector<HTMLInputElement>('input[type="search"]')!, '不存在的关键词')
    expect(container.querySelector('[role="status"]')?.textContent).toBe(zh.searchNoMatches)
  })

  it('never watches terminals or probes git for an archived Workspace', async () => {
    await renderBrowser()
    act(() => { instance.actions.setWorkspaceArchived(W('w-docs'), true) })
    const getWorkspaceTerminalSummary = vi.fn(async (_scope: { sessionId: string; cwd?: string }) => ({ total: 0, busy: 0, idle: 0, unknown: 0, exited: 0 }))
    await rerenderWith({ workspaceTerminals: {
      getService: () => ({ features: ['workspaceTerminalSummary'], getWorkspaceTerminalSummary, openTab: vi.fn() }),
      subscribe: () => () => {},
    } })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const scopes = getWorkspaceTerminalSummary.mock.calls
      .map(call => (call[0] as { sessionId: string }).sessionId)
    expect(scopes).toContain('s1')
    expect(scopes).not.toContain('s7')
    const probed = (latestProps.probeGit as unknown as { mock: { calls: [readonly string[]][] } }).mock.calls
    expect(probed.at(-1)?.[0] ?? []).not.toContain('/projects/w-docs')
  })

  it('disables unarchive while the directory is missing (the next probe would re-archive)', async () => {
    await renderBrowser()
    await rerenderWith({ probeWorkspaceAvailability: vi.fn(async () => ['/projects/w-docs']) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    click(buttonByAria(zh.viewOptionsLabel)!)
    click(menuItemByText(zh.markFilterArchived)!)
    click(rowMenu('文档'))
    const entry = menuItemByText(zh.unarchiveWorkspaceMissing) as HTMLButtonElement | undefined
    expect(entry?.disabled).toBe(true)
  })
})

describe('workspace availability cold-load gate', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('holds the watch until the first probe settles, then skips the vanished directory', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const terminals = pushTerminals()
    let resolveProbe!: (missing: readonly string[] | null) => void
    const probe = vi.fn(() => new Promise<readonly string[] | null>((resolve) => { resolveProbe = resolve }))
    await renderBrowser(defaultPersistence(), false, true, {
      probeWorkspaceAvailability: probe,
      workspaceTerminals: terminals.source,
    })
    // Cold load: the automatic archive account is runtime-only, so the vanished
    // directory is still listed — it must not be watched, and nothing else may
    // be watched either before the probe has spoken.
    expect(probe).toHaveBeenCalledTimes(1)
    expect(terminals.subscribeWorkspaceTerminalSummary).not.toHaveBeenCalled()
    expect(vi.mocked(latestProps.probeGit)).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()

    await act(async () => { resolveProbe(['/projects/w-docs']) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .toEqual([{ sessionId: 's1', cwd: '/projects/w-art' }])
    expect(terminals.getWorkspaceTerminalSummary).not.toHaveBeenCalled()
    expect(vi.mocked(latestProps.probeGit).mock.calls.at(-1)?.[0]).toEqual(['/projects/w-art'])
    expect(treeRowByText('文档')).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()

    // Directory restored: the next probe lifts the automatic archive and the
    // watch resumes without a reload.
    await rerenderWith({ probeWorkspaceAvailability: vi.fn(async () => []) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .toContainEqual({ sessionId: 's7', cwd: '/projects/w-docs' })
    expect(treeRowByText('文档')).toBeDefined()
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'an unknown result', probe: async () => null },
    { label: 'a rejected probe', probe: async (): Promise<readonly string[] | null> => { throw new Error('probe down') } },
  ])('opens the gate on $label so a dead probe never freezes the other rows', async ({ probe: implementation }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const terminals = pushTerminals()
    await renderBrowser(defaultPersistence(), false, true, {
      probeWorkspaceAvailability: vi.fn(implementation),
      workspaceTerminals: terminals.source,
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    // A failed probe keeps the previous (empty) archive account, so both
    // Workspaces stay listed and both are watched — exactly the pre-existing
    // posture, just not frozen by the gate.
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .toEqual([
        { sessionId: 's1', cwd: '/projects/w-art' },
        { sessionId: 's7', cwd: '/projects/w-docs' },
      ])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('workspace availability across persistence hydration', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** A durable envelope exactly as the persistence layer writes it: the
   *  runtime directory-missing account is stripped before the save. */
  function durableEnvelope(): EnhancedWorkspaceState {
    const seed = createEnhancedWorkspaceStore().create()
    const envelope = structuredClone(seed.getSnapshot())
    delete envelope.missingWorkspaceIds
    return envelope
  }

  const flush = async (): Promise<void> => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }

  it('keeps the automatic archive when the envelope lands after the probe settled', async () => {
    let resolveLoad!: (value: EnhancedWorkspaceState | null) => void
    const persistence = {
      load: vi.fn(() => new Promise<EnhancedWorkspaceState | null>(resolve => { resolveLoad = resolve })),
      save: vi.fn(async () => undefined),
    }
    const terminals = pushTerminals()
    const probe = vi.fn(async () => ['/projects/w-docs'] as readonly string[])
    await renderBrowser(persistence, false, true, {
      probeWorkspaceAvailability: probe,
      workspaceTerminals: terminals.source,
    })
    await flush()
    // The probe settled first: the vanished Workspace is auto-archived and the
    // terminal watch skips it.
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual([W('w-docs')])
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .not.toContainEqual({ sessionId: 's7', cwd: '/projects/w-docs' })

    // Hydration replaces the durable fields and must keep the runtime account
    // instead of clearing it back to the active list.
    await act(async () => { resolveLoad(durableEnvelope()) })
    await flush()
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual([W('w-docs')])
    expect(archivedWorkspaceIdSet(instance.store.getSnapshot()).has('w-docs')).toBe(true)
    expect(treeRowByText('文档')).toBeUndefined()
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .not.toContainEqual({ sessionId: 's7', cwd: '/projects/w-docs' })
    // Hydration re-ran the probe once; the verdict matched, so nothing churns.
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('archives correctly when hydration lands before the probe settles', async () => {
    const terminals = pushTerminals()
    const resolvers: Array<(missing: readonly string[] | null) => void> = []
    const probe = vi.fn(() => new Promise<readonly string[] | null>(resolve => { resolvers.push(resolve) }))
    const persistence = { load: vi.fn(async () => durableEnvelope()), save: vi.fn(async () => undefined) }
    await renderBrowser(persistence, false, true, {
      probeWorkspaceAvailability: probe,
      workspaceTerminals: terminals.source,
    })
    await flush()
    // Hydration completed while the probe was still in flight: the mount call
    // was superseded by the post-hydration refresh, and no stale verdict may
    // land from the cancelled one.
    expect(probe).toHaveBeenCalledTimes(2)
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual([])
    await act(async () => { for (const resolve of resolvers) resolve(['/projects/w-docs']) })
    await flush()
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual([W('w-docs')])
    expect(archivedWorkspaceIdSet(instance.store.getSnapshot()).has('w-docs')).toBe(true)
    expect(treeRowByText('文档')).toBeUndefined()
    expect(treeRowByText('绘画收集')).toBeDefined()
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .not.toContainEqual({ sessionId: 's7', cwd: '/projects/w-docs' })
  })

  it('re-probes exactly once after hydration without forming a loop', async () => {
    const probe = vi.fn(async () => [] as readonly string[])
    const persistence = { load: vi.fn(async () => durableEnvelope()), save: vi.fn(async () => undefined) }
    await renderBrowser(persistence, false, true, { probeWorkspaceAvailability: probe })
    await flush()
    // One mount probe + one refresh after hydration.
    expect(probe).toHaveBeenCalledTimes(2)
    await flush()
    await flush()
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('lifts the automatic archive and resumes the watch when the post-hydration probe finds the directory', async () => {
    let resolveLoad!: (value: EnhancedWorkspaceState | null) => void
    let missing: readonly string[] = ['/projects/w-docs']
    const terminals = pushTerminals()
    const probe = vi.fn(async () => missing)
    const persistence = {
      load: vi.fn(() => new Promise<EnhancedWorkspaceState | null>(resolve => { resolveLoad = resolve })),
      save: vi.fn(async () => undefined),
    }
    await renderBrowser(persistence, false, true, {
      probeWorkspaceAvailability: probe,
      workspaceTerminals: terminals.source,
    })
    await flush()
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual([W('w-docs')])
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .not.toContainEqual({ sessionId: 's7', cwd: '/projects/w-docs' })

    // The directory came back while the envelope was loading: the refresh
    // triggered by hydration clears the automatic archive and resumes watching.
    missing = []
    await act(async () => { resolveLoad(durableEnvelope()) })
    await flush()
    expect(probe).toHaveBeenCalledTimes(2)
    expect(instance.store.getSnapshot().missingWorkspaceIds).toEqual([])
    expect(treeRowByText('文档')).toBeDefined()
    expect(terminals.subscribeWorkspaceTerminalSummary.mock.calls.map(call => call[0]))
      .toContainEqual({ sessionId: 's7', cwd: '/projects/w-docs' })
  })
})

describe('archived session filter (native three-way)', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  /** Rebind the fixture archive set before rendering. */
  const archiveSessions = (ids: readonly string[]): void => {
    workspacesState = { ...WORKSPACES_STATE, archivedSessionIds: ids } as unknown as typeof WORKSPACES_STATE
  }
  const chooseArchived = (label: string): void => {
    click(buttonByAria(zh.viewOptionsLabel)!)
    click(menuItemByText(label)!)
  }
  const rowMenu = (name: string) =>
    sessionRowByText(name)!.querySelector<HTMLButtonElement>(`button[aria-label="${zh.rowMenuAria.replace('{name}', name)}"]`)!

  it('offers the native 隐藏 / 全部对话 / 仅显示 choices with leading glyphs', async () => {
    await renderBrowser()
    click(buttonByAria(zh.viewOptionsLabel)!)
    for (const label of [zh.archivedFilterHide, zh.archivedFilterShow, zh.archivedFilterOnly]) {
      expect(menuItemByText(label)?.querySelector('svg'), `${label} has a leading glyph`).not.toBeNull()
    }
  })

  it('defaults to hiding archived rows and shows them muted under 全部对话', async () => {
    archiveSessions(['s2'])
    const props = await renderBrowser()
    click(treeRowByText('绘画收集')!)
    expect(sessionRowByText('配色研究'), 'the default view hides the archived session').toBeUndefined()
    expect(buttonByAria(zh.viewOptionsLabel)?.getAttribute('data-archived-filter')).toBe('default')

    chooseArchived(zh.archivedFilterShow)
    expect(instance.getSnapshot().archivedFilter).toBe('show')
    expect(buttonByAria(zh.viewOptionsLabel)?.getAttribute('data-archived-filter')).toBe('show')
    const archived = sessionRowByText('配色研究')!
    expect(archived, 'the archived row joins the list').toBeDefined()
    expect(archived.className, 'the archived row carries the muted class').toContain('sessionRowArchived')
    expect(archived.getAttribute('aria-description')).toBe(zh.archivedSessionNotOpenable)
    expect(archived.getAttribute('draggable'), 'archived rows are not draggable').toBe('false')

    click(archived)
    expect(props.open, 'clicking an archived row never navigates').not.toHaveBeenCalled()

    click(rowMenu('配色研究'))
    click(menuItemByText(zh.sessionUnarchive)!)
    expect(props.unarchiveSession).toHaveBeenCalledWith('s2')
  })

  it('lists only archived sessions under 仅显示已归档, drops workspace rows without one, and offers the way back', async () => {
    archiveSessions(['s2'])
    await renderBrowser()
    click(treeRowByText('绘画收集')!)
    chooseArchived(zh.archivedFilterOnly)
    expect(instance.getSnapshot().archivedFilter).toBe('only')
    expect(sessionRowByText('配色研究')).toBeDefined()
    expect(sessionRowByText('画布草图'), 'live sessions leave the archived-only view').toBeUndefined()
    expect(treeRowByText('文档'), 'a workspace without an archived session drops out').toBeUndefined()

    // Once the archive empties, the placeholder names the filter and offers a
    // one-click return to the live conversations.
    archiveSessions([])
    await rerenderWith({})
    expect(container.querySelector('[role="status"]')?.textContent).toContain(zh.archivedSessionsEmpty)
    const back = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === zh.archivedSessionsViewOthers)
    expect(back).toBeDefined()
    click(back!)
    expect(instance.getSnapshot().archivedFilter).toBe('default')
    expect(treeRowByText('文档')).toBeDefined()
  })
})

describe('row action hover chips', () => {
  it('uses the solid hover token so the chip stays distinct from the row and the floating pill', () => {
    // jsdom does not resolve :hover: assert the CSS contract directly, the
    // same posture as the search-hint style contract above.
    const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
    const start = stylesheet.indexOf('.rowActions .iconButton:hover,')
    expect(start).toBeGreaterThanOrEqual(0)
    const rule = stylesheet.slice(start, stylesheet.indexOf('}', start) + 1)
    expect(rule).toContain(".region [role='treeitem'] [class*='rowActions'] [class*='iconButton']:hover")
    expect(rule).toContain('background: var(--dsw-alias-interactive-bg-hover-solid,')
    expect(rule, 'the row hover token would merge into the surface underneath').not.toMatch(/background:\s*var\(--dsw-alias-interactive-bg-hover,/)
  })

  it('floats session actions like workspace actions and keeps resting marks at the right edge', () => {
    const stylesheet = readFileSync('src/client/Browser.module.css', 'utf8')
    const blockAt = (selector: string): string => {
      const start = stylesheet.indexOf(selector)
      expect(start, `${selector} rule exists`).toBeGreaterThanOrEqual(0)
      return stylesheet.slice(start, stylesheet.indexOf('}', start) + 1)
    }
    const actions = blockAt('.sessionRow > .rowActions,')
    expect(actions).toContain(".region [role='treeitem'][class*='rowCompact'] > [class*='rowActions']")
    expect(actions).toContain('position: absolute;')
    expect(actions).toContain('right: 6px;')
    expect(actions).toContain('pointer-events: none;')
    const actionsHover = blockAt('.sessionRow:hover > .rowActions,')
    expect(actionsHover).toContain(".region [role='treeitem'][class*='rowCompact']:hover > [class*='rowActions']")
    expect(actionsHover).toContain('pointer-events: auto;')
    const marks = blockAt('.sessionMarks {')
    expect(marks).toContain('margin-right: 6px;')
    const marksHover = blockAt('.sessionRow:hover > .sessionMarks,')
    expect(marksHover).toContain(".region [role='treeitem'][class*='rowCompact']:hover > [class*='sessionMarks']")
    expect(marksHover).toContain('margin-right: 36px;')
    const labelHover = blockAt('.sessionRow:not(:has(> .sessionMarks)):hover > .rowLabel,')
    expect(labelHover).toContain('padding-right: 36px;')
  })
})

describe('complete recents entry', () => {
  const manyWorkspaces = Array.from({ length: 7 }, (_, index) =>
    workspace(`w-many-${index}`, `项目 ${index}`, []))
  const manyState = { ...WORKSPACES_STATE, items: manyWorkspaces }
  const emptySessions = { ...SESSIONS_STATE, ids: [], byId: {} }
  const useManyWorkspaces = ((selector: (snapshot: unknown) => unknown) => selector(manyState)) as unknown as EnhancedWorkspaceBrowserProps['useWorkspaces']
  const useEmptySessions = ((selector: (snapshot: unknown) => unknown) => selector(emptySessions)) as unknown as EnhancedWorkspaceBrowserProps['useSessions']

  it('shows the show-all button only when older workspaces are hidden and opens the panel', async () => {
    const openRecents = vi.fn()
    await renderBrowser(defaultPersistence(), false, true, {
      openRecents,
      useWorkspaces: useManyWorkspaces,
      useSessions: useEmptySessions,
    })
    const button = container.querySelector<HTMLButtonElement>('[data-dsh-enhanced-workspace="recents-more"]')
    expect(button).not.toBeNull()
    expect(button?.getAttribute('aria-label')).toBe(zh.recentsShowAll.replace('{n}', '7'))
    click(button!)
    expect(openRecents).toHaveBeenCalledTimes(1)
  })

  it('hides the button when there are no hidden recents', async () => {
    await renderBrowser(defaultPersistence(), false, true, { openRecents: vi.fn() })
    expect(container.querySelector('[data-dsh-enhanced-workspace="recents-more"]')).toBeNull()
  })

  it('hides the button when no panel action is provided', async () => {
    await renderBrowser(defaultPersistence(), false, true, {
      useWorkspaces: useManyWorkspaces,
      useSessions: useEmptySessions,
    })
    expect(container.querySelector('[data-dsh-enhanced-workspace="recents-more"]')).toBeNull()
  })
})
