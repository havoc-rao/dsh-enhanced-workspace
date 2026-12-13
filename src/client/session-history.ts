/**
 * Session visit history (back / forward) on the DSH core shortcut registry
 * (`ctx.shortcuts`). This is the capability previously provided by
 * `dsh-hotkey`'s `session.prev` / `session.next` commands: like a browser's
 * back/forward, it walks the sessions the main view actually visited, not
 * adjacent rows in the sidebar tree.
 *
 * The history is per page / per plugin activation and never persisted. It
 * records every main-view session change (including switches made from the
 * sidebar, command palette, or this plugin) so the keys work regardless of
 * how the previous session was opened.
 * @module dsh-enhanced-workspace/client/session-history
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { EnhancedWorkspaceKey } from './locales.ts'
import type { GroupedShortcutCommand, ShortcutGroupId, ShortcutGroupRegistrar } from './shortcut-group.ts'

/** The historical dsh-hotkey ids, kept as the commands' product identity. */
export const SESSION_HISTORY_BACK_ID = 'session.prev' as ShortcutCommandId
export const SESSION_HISTORY_FORWARD_ID = 'session.next' as ShortcutCommandId

/** Translate one of this plugin's copy keys (the owner's locale-bound `t` seat). */
export type SessionHistoryTranslate = (key: EnhancedWorkspaceKey) => string

/** The sessions list face the history observes. */
export interface SessionHistorySource {
  getSnapshot(): SessionListState
  subscribe(listener: () => void): () => void
}

/** Page-local visit history over main-view sessions. */
export interface SessionHistory {
  /**
   * Observe the session list from now on and record the current session.
   * @returns release; idempotent (a second start is a no-op).
   */
  start(): () => void
  /** Record the currently focused main-view session (idempotent for one visit). */
  record(): void
  /** Open the previous visited session; false when there is none. */
  back(): boolean
  /** Open the next visited session; false when there is none. */
  forward(): boolean
  /** True while a previous visit exists. */
  readonly canBack: boolean
  /** True while a later visit exists. */
  readonly canForward: boolean
}

/** The main-view session, excluding subagent children (mirrors dsh-hotkey). */
function currentMainSessionId(list: SessionListState): SessionId | undefined {
  return Object.values(list.byId)
    .find(row => (row.retainedBy.mainView ?? 0) > 0 && row.origin !== 'subagent')?.id
}

/**
 * Create one page's visit history.
 *
 * `pending` bridges the asynchronous `openSession` round-trip: the list may
 * republish the source session before the target lands, which is not a fresh
 * visit and must not truncate the forward branch; the target's own publish
 * clears the pending marker without recording a duplicate entry.
 * @param source - the live session list snapshot/subscribe pair.
 * @param openSession - opens an exact session id (never an adjacent row).
 * @returns the history; call {@link SessionHistory.start} to begin recording.
 */
export function createSessionHistory(
  source: SessionHistorySource,
  openSession: (sessionId: SessionId) => void,
): SessionHistory {
  const entries: SessionId[] = []
  let cursor = -1
  let pending: { target: SessionId; source: SessionId | undefined } | undefined
  let release: (() => void) | undefined

  const record = (): void => {
    const id = currentMainSessionId(source.getSnapshot())
    if (id === undefined) return
    if (pending !== undefined) {
      if (id === pending.target) {
        pending = undefined
        return
      }
      // The async open can republish the source before the target lands; that
      // is not a fresh visit and must not truncate the forward branch.
      if (id === pending.source) return
      pending = undefined
    }
    if (entries[cursor] === id) return
    entries.splice(cursor + 1)
    entries.push(id)
    cursor = entries.length - 1
  }

  const move = (delta: -1 | 1): boolean => {
    record()
    const index = cursor + delta
    if (index < 0 || index >= entries.length) return false
    const previousCursor = cursor
    const previousPending = pending
    const target = entries[index]!
    cursor = index
    pending = { target, source: currentMainSessionId(source.getSnapshot()) }
    try {
      openSession(target)
      return true
    } catch (error) {
      cursor = previousCursor
      pending = previousPending
      throw error
    }
  }

  return {
    start: () => {
      if (release !== undefined) return () => {}
      const off = source.subscribe(record)
      release = off
      record()
      return () => {
        if (release !== off) return
        release = undefined
        off()
      }
    },
    record,
    back: () => move(-1),
    forward: () => move(1),
    get canBack() { return cursor > 0 },
    get canForward() { return cursor >= 0 && cursor < entries.length - 1 },
  }
}

/** One history command; the two directions share every rule but their key. */
export type SessionHistoryDirection = 'back' | 'forward'

/**
 * Build the core command for one direction.
 *
 * Defaults reproduce dsh-hotkey's platform mapping: `primary` + bracket is
 * Cmd+[ / Cmd+] on macOS and Ctrl+[ / Ctrl+] elsewhere. A plain browser
 * reserves that combination for its own back/forward, and the core rejects
 * it as a Web default, so Web mac/windows take the nearest admitted
 * `primary+alt` combination; Web Linux stays unbound (the core admits no
 * practical combination there). The command remains rebindable in Settings.
 * @param direction - which end of the visit history this command moves to.
 * @param t - the owner's locale-bound translate function.
 * @param history - the page's visit history.
 * @param group - the plugin's shortcut-reference section, when the host has one.
 * @returns the command spec handed to `ctx.shortcuts.register`.
 */
export function sessionHistoryCommand(
  direction: SessionHistoryDirection,
  t: SessionHistoryTranslate,
  history: SessionHistory,
  group?: ShortcutGroupId,
): GroupedShortcutCommand {
  const back = direction === 'back'
  const code = back ? 'BracketLeft' : 'BracketRight'
  return {
    id: back ? SESSION_HISTORY_BACK_ID : SESSION_HISTORY_FORWARD_ID,
    ...(group === undefined ? {} : { group }),
    label: () => t(back ? 'shortcutSessionBack' : 'shortcutSessionForward'),
    aliases: back
      ? ['previous session', 'session back', 'history back']
      : ['next session', 'session forward', 'history forward'],
    defaults: {
      'desktop:macos': { code, modifiers: ['primary'] },
      'desktop:windows': { code, modifiers: ['primary'] },
      'desktop:linux': { code, modifiers: ['primary'] },
      'web:macos': { code, modifiers: ['primary', 'alt'] },
      'web:windows': { code, modifiers: ['primary', 'alt'] },
    },
    // dsh-hotkey fired these chords from anywhere, including the terminal.
    regions: ['page', 'editable', 'terminal'],
    modals: [],
    resolve: () => {
      // Re-read the current session at invocation: the list subscription
      // normally did, but a resolve must not depend on that ordering.
      history.record()
      const available = back ? history.canBack : history.canForward
      return available
        ? { status: 'handled', run: () => { if (back) history.back(); else history.forward() } }
        : {
            status: 'blocked',
            reason: t(back ? 'shortcutSessionBackUnavailable' : 'shortcutSessionForwardUnavailable'),
          }
    },
  }
}

/**
 * Register both visit-history commands once the core shortcut service is live.
 * @param ctx - client root context.
 * @param t - the owner's locale-bound translate function.
 * @param history - the page's visit history (already started).
 * @param group - the plugin's shortcut-reference section.
 */
export function installSessionHistoryShortcuts(
  ctx: Context,
  t: SessionHistoryTranslate,
  history: SessionHistory,
  group: ShortcutGroupRegistrar,
): void {
  ctx.inject(['shortcuts'], scope => {
    scope.effect(
      () => group.attach(scope.shortcuts),
      'dsh-enhanced-workspace: shortcut group',
    )
    scope.effect(
      () => scope.shortcuts.register(sessionHistoryCommand('back', t, history, group.id)),
      'dsh-enhanced-workspace: session history back',
    )
    scope.effect(
      () => scope.shortcuts.register(sessionHistoryCommand('forward', t, history, group.id)),
      'dsh-enhanced-workspace: session history forward',
    )
  })
}
