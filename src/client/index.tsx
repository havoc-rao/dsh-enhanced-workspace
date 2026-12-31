/**
 * Enhanced workspace browser, client half: shadows the built-in
 * `sidebar.workspaces` region (priority -1 — "lowest renders" wins the
 * single slot cell over ui-workspace's default 0) with the recency module,
 * the folder tree, and the flat list. The registration declares its own
 * store seat, inject face, locale namespace, and plugin-owned child slots:
 * directory flow, search hint, and workspace icon badge. The add entry
 * renders the directory-flow hole when a picker package occupies it (native
 * `pickDirectory` fallback otherwise). It deliberately does NOT re-declare
 * the built-in entry's sub-slots (`directoryFlow` / `workspaceIcon` /
 * `workspaceMenu` / `workspaceHoverIcon`): they stay declared by the built-in
 * entry — which shadows ≠ unloads, so re-declaring them would throw (one
 * declarer per slot key), and a declaration-less entry has no render
 * authorization for them (see the design doc §7).
 * @module dsh-enhanced-workspace/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only (erased — never reaches the purity gate): the client Connection
// handle that carries the generic RPC caller. `ctx.connection` itself is not
// typed on the client Context, so the handle is read like the gateway does —
// `ctx.get('connection')` with this explicit face.
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
// Type-only: pulls ui-sidebar's SlotMap merge — it declares the
// 'sidebar.workspaces' owner share (wide/expandSidebar) into the uislots
// SlotMap that register() constrains its keys against.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: pulls the SlotRegistry service merge (`ctx.slots`).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the Workspace selector share (`useWorkspaces`) into
// GlobalStandardProps.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the Session selector shares (`useSessions`,
// `useSessionPendingInteraction`) into GlobalStandardProps.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// Type-only: pulls ui-workspace's Context merge (`ctx.uiWorkspace`, the
// workspace navigation service carrying startSession/pickDirectory).
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: pulls dsh-client-locale's Context merge — `ctx.locale` (the
// LocaleRuntime registering this plugin's dictionary) is declared there.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { EnhancedWorkspaceBrowser } from './Browser.tsx'
import { RecentsPanel } from './RecentsPanel.tsx'
import installWorkspacePalette from './command-palette/install.ts'
import { createShortcutCatalogSource, installWorkspaceSearchHotkey } from './search-hotkey.ts'
import { createSessionHistory, installSessionHistoryShortcuts } from './session-history.ts'
import { createShortcutGroupRegistrar } from './shortcut-group.ts'
import {
  createApprovalSeatPoller,
  APPROVAL_SEAT_PRECEDENCE,
  type ApprovalSeatEntry,
} from './approval-status.ts'
import {
  DIRECTORY_FLOW_SLOT,
  FILE_TREE_UI_SERVICE,
  FILE_TREE_UI_PROTOCOL_VERSION,
  RECENTS_MORE_SELECTOR,
  RECENTS_PANEL_KEY,
  resolveFileTreeUiServiceV2,
  WORKSPACE_ICON_BADGE_SLOT,
  type EnhancedWorkspaceInjected,
  type EnhancedWorkspacePersistence,
  type RecentsPanelInjected,
} from './contract.ts'
import type { FileTreeUiServiceV2 } from 'dsh-file-tree-ui/client-contract'
import { NS, en, zh, type EnhancedWorkspaceKey } from './locales.ts'
import {
  createAvailabilityProbe,
  createGitProbe,
  createPersistence,
  createWorkSessionDirectoryPreparer,
} from './persistence.ts'
import { createRemoteGitSource } from './remote-git.ts'
import { createEnhancedWorkspaceStore } from './store.ts'
import { createSharedViewState } from './view-state.ts'
import { createWorkspaceTerminalSource } from './workspace-terminals.tsx'
import { relocateWorkspaceThroughService } from './workspace-relocate.ts'
import { createSessionKiller } from './session-kill.ts'

export type { EnhancedWorkspaceBrowserProps, EnhancedWorkspaceInjected } from './contract.ts'
export type { EnhancedWorkspaceKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The enhanced workspace browsing region copy. */
    enhancedWorkspace: EnhancedWorkspaceKey
  }
}

/**
 * Dev-only component → source locator (dsh-code-finder, B 档接入): the
 * tsdown `define` bakes `process.env.NODE_ENV` into a literal, so this block
 * is statically dead (tree-shaken) in production builds, and `setupCodeFinder`
 * is itself a runtime no-op outside development — zero production footprint.
 *
 * Hold Opt+Shift and hover any React element → overlay shows
 * `Component  file:line:col` (via the `codeFinderTsdown()` build-time
 * `data-locatorjs` attributes / dev fiber info); click copies the location.
 */
if (process.env.NODE_ENV === 'development') {
  // Client bundles are CJS module-loader factories — no top-level await.
  void import('@havocrao/dsh-code-finder/runtime').then(({ setupCodeFinder }) => {
    setupCodeFinder({})
  })
}

/** How long the title carry-over waits for the fresh session id to land. */
const CONTINUE_TITLE_WAIT_MS = 3000

/** The consumer-side diagnostic text (provider contract header recipe,
 *  Chinese, one-shot per degraded episode to avoid console spam). */
const FILE_TREE_UI_DIAGNOSTIC = '[dsh-file-tree-ui] 服务缺失或协议不兼容：'
  + `fileTreeUi 应为 v${FILE_TREE_UI_PROTOCOL_VERSION}（renderFileTree/`
  + 'renderRowMenu 均为函数）；当前值将被忽略并回退本地渲染。'

/**
 * Build the snapshot reader for the OPTIONAL fileTreeUi v2 service seat.
 *
 * The service is never declared in this plugin's cordis `inject` array
 * (cordis has no optional inject — a hard injection would fail the whole
 * page for users who upgraded the consumer without the provider). Instead
 * the seat is a snapshot/subscribe pair: the reader re-reads
 * `ctx.get('fileTreeUi')` on every snapshot call (each fiber activation
 * re-reads — no handle is cached across lifecycles; provider unload flips
 * the snapshot back to undefined) and the `internal/service` event tracks
 * provide/unload changes. Missing / protocol-mismatched / unloaded values
 * resolve to undefined and the diagnostic warns exactly once per degraded
 * episode (a later valid read re-arms the warning).
 * @param get - the raw service getter (bound to the live ctx).
 * @param warn - diagnostic sink (console.warn in production).
 * @returns the snapshot reader.
 */
export function createFileTreeUiResolver(
  get: () => unknown,
  warn: (message: string) => void = message => console.warn(message),
): () => FileTreeUiServiceV2 | undefined {
  let degraded = false
  return () => {
    const resolved = resolveFileTreeUiServiceV2(get())
    if (resolved !== undefined) {
      degraded = false
      return resolved
    }
    if (!degraded) {
      degraded = true
      warn(FILE_TREE_UI_DIAGNOSTIC)
    }
    return undefined
  }
}

/**
 * Poll the observable sessions list until an id outside `before` appears.
 * Resolves undefined on timeout (startSession's blank-reuse path yields no
 * new id, and a missing rename is better than renaming someone else's row).
 */
async function waitForNewSessionId(
  list: { getSnapshot: () => { ids: readonly (string & {})[] } },
  before: ReadonlySet<string>,
  timeoutMs: number,
): Promise<SessionId | undefined> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const fresh = list.getSnapshot().ids.find(id => !before.has(id as string))
    if (fresh !== undefined) return fresh as SessionId
    if (Date.now() > deadline) return undefined
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

/**
 * Required services (cordis fiber inject). The target slot is declared by
 * the built-in ui-workspace, whose activation order relative to this one is
 * NOT constrained — `slots.inject()` covers the slot declaration itself, and
 * `uiWorkspace` (the navigation service carrying startSession/pickDirectory)
 * is listed so this fiber waits for it too, the same convention every
 * in-harness consumer of the service follows (ui-sidebar, ui-conversation,
 * ui-directory-picker-browse).
 */
export const inject = ['slots', 'sessions', 'workspaces', 'uiWorkspace', 'locale', 'connection', 'layout']

/** Minimal layout-panel face used for the plugin-owned main panel. The layout
 * package is not a direct dependency (only the live host provides it), so the
 * service is read through `ctx.get('layout')` and narrowed locally. */
interface LayoutPanelService {
  selectPanel(panelId: string | null): void
}

/** The slice of the slot service needed to register a `main` panel key. The
 * `main` slot declaration lives in the host's layout package, which is not a
 * local dependency; the runtime contract is the same `register`/`inject` pair
 * every keyed slot uses. */
interface MainSlotService {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: {
      name: 'main'
      key: string
      store: ReturnType<typeof createEnhancedWorkspaceStore>
      inject: () => RecentsPanelInjected
      locale: typeof NS
      registrant: string
    },
    component: typeof RecentsPanel,
  ): () => void
  entries(key: string): readonly { options: { key?: string } }[]
}

/**
 * Register the enhanced browser once the slot declaration is on the ledger
 * (the inject call waits for it). The inject factory returns plain callbacks
 * bound to the runtime services; data reads use the framework hooks.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  installWorkspacePalette(ctx)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-enhanced-workspace: dictionaries')
  const t = ctx.locale.bind(NS)
  // One plugin-owned section in the DSH shortcut reference; the registrar
  // detects the newer `registerGroup` API and is shared by both installers.
  const shortcutGroup = createShortcutGroupRegistrar(t)
  // One late-bound catalog view feeds both the command registration and the
  // browser's in-field hint; the core service may arrive after this apply.
  const shortcutCatalog = createShortcutCatalogSource()
  // Register after the dictionary: the core resolves a command's label when
  // it is registered (and refreshes on locale change), so `t` must find copy.
  installWorkspaceSearchHotkey(ctx, t, shortcutCatalog, shortcutGroup)
  // Page-local session visit history (dsh-hotkey's session.prev/next): record
  // every main-view switch for this activation, and expose back/forward as
  // core commands. Not persisted; a reload starts a fresh history.
  const sessionHistory = createSessionHistory(
    {
      getSnapshot: () => ctx.sessions.list.getSnapshot(),
      subscribe: listener => ctx.sessions.list.subscribe(listener),
    },
    sessionId => { ctx.uiWorkspace.openSession(sessionId) },
  )
  ctx.effect(() => sessionHistory.start(), 'dsh-enhanced-workspace: session visit history')
  installSessionHistoryShortcuts(ctx, t, sessionHistory, shortcutGroup)

  // Approval-status fallback seat (see approval-status.ts): publish the
  // session's open-approval state into the ui-session pending-interaction
  // map off the HOST's durable `approval/asked` → `approval/decided` audit
  // trail, so the sidebar's amber waiting dot ("hook 状态 / 黄点事件") is
  // stable on EVERY approval — the `approval/request` remote-event leg that
  // drives ui-approval's own entry can hiccup (agent-context resolution
  // miss, stream gap), and then only this seat keeps the row from staying
  // blue. Precedence sits BELOW ui-approval's seat, so the interactive
  // entry (which also powers the composer approval panel) is never
  // shadowed; without the uiSession service the effect is a no-op.
  ctx.effect(() => {
    const uiSession = ctx.get('uiSession')
    if (uiSession === undefined) return () => undefined
    const publish = uiSession.registerPendingInteraction<ApprovalSeatEntry>(
      () => APPROVAL_SEAT_PRECEDENCE,
    )
    const poller = createApprovalSeatPoller({
      getConnection: () => ctx.get('connection') as ConnectionHandle | undefined,
      publish,
    })
    poller.start()
    return () => { poller.stop() }
  }, 'dsh-enhanced-workspace: approval status seat')

  // Resolve the service at call time; a captured absent handle must not
  // permanently disable persistence after the connection becomes available.
  const buildPersistence = (): EnhancedWorkspacePersistence => createPersistence(
    () => ctx.get('connection') as ConnectionHandle | undefined,
  )
  const probeGit = createGitProbe(
    () => ctx.get('connection') as ConnectionHandle | undefined,
  )
  // Workspace availability: a directory that vanished auto-archives its row
  // instead of letting every consumer (terminal watch, git probe) fail on it.
  const probeWorkspaceAvailability = createAvailabilityProbe(
    () => ctx.get('connection') as ConnectionHandle | undefined,
  )
  const prepareWorkSessionDirectory = createWorkSessionDirectoryPreparer(
    () => ctx.get('connection') as ConnectionHandle | undefined,
  )
  const killSessions = createSessionKiller(
    () => ctx.get('connection') as ConnectionHandle | undefined,
  )
  // Remote-mirror git markers: the browser half fetches the dsh-remote
  // endpoint directly (same origin); the source owns the per-path memo/TTL
  // and the silent-degrade posture.
  const remoteGit = createRemoteGitSource()
  // Public Connection event: a new host generation may restore the route.
  // This does not reconnect/start any SSH carrier or Dev Tunnel.
  ctx.on('connection/reset', () => { remoteGit.resetUnavailable?.() })

  // Optional fileTreeUi v2 service seat: one per apply() (per fiber
  // lifecycle), so the warn-once state survives repeated snapshot reads
  // while the reader itself never caches a service handle across
  // activations — getSnapshot re-reads ctx.get every call.
  const readFileTreeUi = createFileTreeUiResolver(() => ctx.get(FILE_TREE_UI_SERVICE))

  const workspaceTerminals = createWorkspaceTerminalSource(ctx)
  // Transient view state shared by the sidebar browser and the complete
  // recents panel: the mark filter stays session-scoped (never persisted)
  // while both seats read and write the same selection, and the panel's
  // list mode survives close/reopen until reload.
  const viewState = createSharedViewState()

  // One store instance per plugin lifecycle, shared by the sidebar browser
  // and the complete recents panel (both root-scope seats). Hydration and
  // persistence remain owned by the browser; the panel reads the same live
  // state (archive filters, recency touches, favorite/TODO sets).
  const store = createEnhancedWorkspaceStore()
  const mainSlots = ctx.slots as unknown as MainSlotService
  const layoutOf = (): LayoutPanelService | undefined =>
    ctx.get('layout') as unknown as LayoutPanelService | undefined

  const openRecents = (): void => {
    const layout = layoutOf()
    if (layout === undefined) return
    if (!mainSlots.entries('main').some(entry => entry.options.key === RECENTS_PANEL_KEY)) return
    try {
      layout.selectPanel(RECENTS_PANEL_KEY)
    } catch (error) {
      console.warn('dsh-enhanced-workspace: open recents panel failed', error)
    }
  }

  const closeRecents = (): void => {
    const layout = layoutOf()
    if (layout !== undefined) {
      try {
        layout.selectPanel(null)
      } catch (error) {
        console.warn('dsh-enhanced-workspace: close recents panel failed', error)
      }
    }
    // Best-effort focus restoration to the sidebar trigger after the panel
    // unmounts. A session open reveals the Conversation instead and skips
    // this path.
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(RECENTS_MORE_SELECTOR)?.focus({ preventScroll: true })
      })
    }
  }

  const injected = (): EnhancedWorkspaceInjected => ({
    workspaceTerminals,
    viewState,
    // Picking-share hooks compartment: the renderer binds `directoryFlow`
    // into the `useDirectoryFlow` selector hook on the browser props, so the
    // add entry reacts to the hole's occupancy (hide nothing, but switch
    // between the occupant's picking interaction and the native fallback).
    hooks: {
      directoryFlow: {
        getSnapshot: () => ctx.slots.entries(DIRECTORY_FLOW_SLOT).length > 0,
        subscribe: listener => ctx.slots.subscribe(DIRECTORY_FLOW_SLOT, listener),
      },
      // The optional fileTreeUi v2 service seat (see createFileTreeUiResolver
      // above): a snapshot/subscribe pair. The readonly `internal/service`
      // bus fires on every provide/unload change; the snapshot re-reads the
      // live value each time, so a late provider arrival lights up the rows
      // without a remount and an unload falls back to the local rendering.
      fileTreeUi: {
        getSnapshot: () => readFileTreeUi(),
        subscribe: listener => ctx.on('internal/service', listener),
      },
      // The core shortcut catalog, attached by the command installer's
      // `ctx.inject(['shortcuts'])`. The browser selects the search command's
      // row and draws its effective keycaps; unbound reads as an empty hint.
      shortcuts: shortcutCatalog,
    },
    startSession: (workspaceId) => { ctx.uiWorkspace.startSession(workspaceId) },
    createSession: input => ctx.sessions.create(input),
    open: (sessionId) => { ctx.uiWorkspace.openSession(sessionId) },
    ...(layoutOf() === undefined ? {} : { openRecents }),
    renameSession: async (sessionId, title) => {
      const session = ctx.sessions.binding(sessionId)?.session
      if (session === undefined) throw new Error(`unknown session "${sessionId}"`)
      const result = await session.rename(title)
      if (!result.ok) throw new Error(result.error.message)
    },
    forkSession: (sessionId) => {
      ctx.sessions.fork({ sessionId, increaseTitle: true })
        .then((childId) => { ctx.uiWorkspace.openSession(childId) })
        .catch(() => {
          // Fork or child-rename failure keeps the current selection.
        })
    },
    renameWorkspace: async (workspaceId, title) => { await ctx.workspaces.rename(workspaceId, title) },
    relocateWorkspace: async (workspaceId, path, title) => {
      await relocateWorkspaceThroughService(ctx.workspaces, workspaceId, path, title)
    },
    killSessions: async (sessionIds) => {
      await killSessions(sessionIds)
      // Reconcile the session list after the Host released Agents. The public
      // switch path suppresses the removal frame, so this is normally a no-op;
      // a compatibility Host that emitted one needs a second refresh to clear
      // the recorded removal mutation.
      await ctx.sessions.refresh()
      if (sessionIds.some(sessionId => ctx.sessions.list.getSnapshot().byId[sessionId] === undefined)) {
        await ctx.sessions.refresh()
      }
    },
    deleteWorkspace: async (workspaceId) => { await ctx.workspaces.delete(workspaceId) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await ctx.workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    archiveSession: async (sessionId) => { await ctx.workspaces.archiveSession(sessionId) },
    unarchiveSession: async (sessionId) => { await ctx.workspaces.unarchiveSession(sessionId) },
    pinSession: async (sessionId) => {
      const pin = ctx.workspaces.pinSession
      if (typeof pin !== 'function') throw new Error('session pinning is unavailable in this DSH version')
      await pin.call(ctx.workspaces, sessionId)
    },
    unpinSession: async (sessionId) => {
      const unpin = ctx.workspaces.unpinSession
      if (typeof unpin !== 'function') throw new Error('session unpinning is unavailable in this DSH version')
      await unpin.call(ctx.workspaces, sessionId)
    },
    insertSessionBefore: async (workspaceId, sessionId, beforeSessionId) => {
      await ctx.workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
    },
    createWorkspace: input => ctx.workspaces.create(input),
    pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
    prepareWorkSessionDirectory,
    initializeDefault: signal => {
      const initialize = ctx.workspaces.initializeDefault
      // Older hosts predate the first-use default Workspace API: resolve
      // undefined so the browser falls back to its own add-workspace entry.
      if (typeof initialize !== 'function') return Promise.resolve(undefined)
      return initialize.call(ctx.workspaces, signal)
    },
    probeGit,
    probeWorkspaceAvailability,
    remoteGit,
    // The client sessions face is read-only (+ open); starting a session in
    // a workspace is the workspaces service verb — the same call the row's
    // plus button and Cmd/Ctrl+N use.
    continueInWorkspace: async (workspaceId, title) => {
      // The client sessions face is read-only and startSession returns void,
      // so the fresh session is located by diffing the observable list ids.
      // A reused blank session (startSession's reuse path) produces no new
      // id: the carry-over is then skipped rather than renaming a stranger.
      const list = ctx.sessions.list
      const before = new Set<string>(list.getSnapshot().ids.map(id => id as string))
      ctx.uiWorkspace.startSession(workspaceId)
      if (title === undefined || title.trim() === '') return
      const fresh = await waitForNewSessionId(list, before, CONTINUE_TITLE_WAIT_MS)
      if (fresh === undefined) return
      const session = ctx.sessions.binding(fresh)?.session
      if (session !== undefined) await session.rename(title)
    },
    persistence: buildPersistence(),
  })

  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces',
      priority: -1,
      // The enhanced browser declares its OWN directory-flow hole (plugin
      // namespace). The official `sidebar.workspaces.directoryFlow` key is
      // declared by the built-in entry, which stays on the ledger under
      // shadowing — re-declaring it throws (one declarer per slot key) and a
      // declaration-less entry has no render authorization for it; the logo
      // sub-slots share the same fate (design doc §7.1).
      //
      children: {
        [DIRECTORY_FLOW_SLOT]: { kind: 'single', scope: 'root' },
        [WORKSPACE_ICON_BADGE_SLOT]: { kind: 'single', scope: 'root' },
      },
      store,
      inject: injected,
      locale: NS,
      registrant: 'dsh-enhanced-workspace',
    },
    EnhancedWorkspaceBrowser,
  ))

  // Complete recency list in the central (chat) area. Opening a Session or
  // Workspace from it uses uiWorkspace, which itself reveals the Conversation
  // panel (selectPanel(null)); closing returns to the preserved current
  // Session. Registered under a plugin-namespaced key so it cannot shadow a
  // global panel owned by another plugin.
  mainSlots.inject('main', () => mainSlots.register(
    {
      name: 'main',
      key: RECENTS_PANEL_KEY,
      store,
      inject: (): RecentsPanelInjected => ({
        open: (sessionId) => { ctx.uiWorkspace.openSession(sessionId) },
        startSession: (workspaceId) => { ctx.uiWorkspace.startSession(workspaceId) },
        closeRecents,
        viewState,
        probeGit,
        remoteGit,
      }),
      locale: NS,
      registrant: 'dsh-enhanced-workspace',
    },
    RecentsPanel,
  ))
}
