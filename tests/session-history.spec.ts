import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ShortcutCommand, Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'
import {
  createSessionHistory,
  installSessionHistoryShortcuts,
  sessionHistoryCommand,
  SESSION_HISTORY_BACK_ID,
  SESSION_HISTORY_FORWARD_ID,
  type SessionHistoryTranslate,
} from '../src/client/session-history.ts'
import { createShortcutGroupRegistrar } from '../src/client/shortcut-group.ts'

const t: SessionHistoryTranslate = key => `copy:${key}`
const sid = (id: string): SessionId => id as SessionId

interface Row {
  id: SessionId
  retainedBy: { mainView: number }
  origin?: 'subagent' | 'side' | 'rewind'
}

/** Mutable session-list fixture: one main-view current session plus extras. */
function fixture(initial: string) {
  const rows = new Map<string, Row>()
  let current: string | undefined = initial
  const listeners = new Set<() => void>()
  const ensure = (id: string, origin?: Row['origin']): Row => {
    let row = rows.get(id)
    if (row === undefined) {
      row = { id: sid(id), retainedBy: { mainView: 0 }, ...(origin === undefined ? {} : { origin }) }
      rows.set(id, row)
    } else if (origin !== undefined) row.origin = origin
    return row
  }
  const sync = (): void => {
    for (const row of rows.values()) row.retainedBy = { mainView: row.id === current ? 1 : 0 }
  }
  ensure(initial)
  sync()
  const notify = (): void => { for (const listener of [...listeners]) listener() }
  return {
    source: {
      getSnapshot: () => ({
        ids: [...rows.keys()].map(sid),
        byId: Object.fromEntries(rows) as unknown as Record<SessionId, Row>,
        phase: 'ready',
        projectionsBySession: {},
      }) as unknown as SessionListState,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    add(id: string, origin?: Row['origin']): void { ensure(id, origin) },
    setCurrent(id: string | undefined): void {
      current = id
      if (id !== undefined) ensure(id)
      sync()
      notify()
    },
  }
}

describe('session visit history', () => {
  it('walks the visited sessions like browser back/forward', () => {
    const f = fixture('a')
    const opened: string[] = []
    const history = createSessionHistory(f.source, id => { opened.push(id) })
    const stop = history.start()
    try {
      expect(history.canBack).toBe(false)
      expect(history.canForward).toBe(false)
      f.setCurrent('b')
      expect(history.canBack).toBe(true)
      expect(history.canForward).toBe(false)
      expect(history.back()).toBe(true)
      expect(opened).toEqual(['a'])
      f.setCurrent('a') // the asynchronous open lands
      expect(history.canBack).toBe(false)
      expect(history.canForward).toBe(true)
      expect(history.back()).toBe(false)
      expect(history.forward()).toBe(true)
      expect(opened).toEqual(['a', 'b'])
      f.setCurrent('b')
      expect(history.canForward).toBe(false)
      expect(history.forward()).toBe(false)
    } finally { stop() }
  })

  it('a new visit truncates the forward branch', () => {
    const f = fixture('a')
    const opened: string[] = []
    const history = createSessionHistory(f.source, id => { opened.push(id) })
    const stop = history.start()
    try {
      f.setCurrent('b')
      f.setCurrent('c')
      expect(history.back()).toBe(true) // -> b
      f.setCurrent('b')
      expect(history.canForward).toBe(true)
      f.setCurrent('d') // a manual switch while a forward branch exists
      expect(history.canForward).toBe(false)
      expect(history.back()).toBe(true) // -> b
      f.setCurrent('b')
      expect(history.forward()).toBe(true) // -> d
      expect(opened).toEqual(['b', 'b', 'd'])
    } finally { stop() }
  })

  it('ignores subagent sessions and snapshots without a main-view session', () => {
    const f = fixture('a')
    const opened: string[] = []
    const history = createSessionHistory(f.source, id => { opened.push(id) })
    const stop = history.start()
    try {
      f.add('child', 'subagent')
      f.setCurrent('child')
      expect(history.canBack).toBe(false)
      f.setCurrent(undefined)
      expect(history.canBack).toBe(false)
      f.setCurrent('b')
      expect(history.canBack).toBe(true)
      expect(history.back()).toBe(true)
      expect(opened).toEqual(['a'])
    } finally { stop() }
  })

  it('a republished source during an async open keeps the forward branch', () => {
    const f = fixture('a')
    const history = createSessionHistory(f.source, () => {})
    const stop = history.start()
    try {
      f.setCurrent('b')
      expect(history.back()).toBe(true) // pending target a, source b
      f.setCurrent('b') // the list republishes the source before the target lands
      expect(history.canForward).toBe(true)
      f.setCurrent('a')
      expect(history.canForward).toBe(true)
    } finally { stop() }
  })
})

describe('session history core shortcut commands', () => {
  it('keeps the historical ids, platform defaults and localized copy', () => {
    const history = createSessionHistory(fixture('a').source, () => {})
    const back = sessionHistoryCommand('back', t, history)
    const forward = sessionHistoryCommand('forward', t, history)
    expect(back.id).toBe(SESSION_HISTORY_BACK_ID)
    expect(forward.id).toBe(SESSION_HISTORY_FORWARD_ID)
    expect(back.id).toBe('session.prev')
    expect(forward.id).toBe('session.next')
    expect(back).toMatchObject({
      defaults: {
        'desktop:macos': { code: 'BracketLeft', modifiers: ['primary'] },
        'desktop:windows': { code: 'BracketLeft', modifiers: ['primary'] },
        'desktop:linux': { code: 'BracketLeft', modifiers: ['primary'] },
        'web:macos': { code: 'BracketLeft', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'BracketLeft', modifiers: ['primary', 'alt'] },
      },
      regions: ['page', 'editable', 'terminal'],
      modals: [],
    })
    expect(back.defaults['web:linux'], 'the core admits no practical web:linux combination').toBeUndefined()
    expect(forward.defaults['desktop:macos']).toMatchObject({ code: 'BracketRight', modifiers: ['primary'] })
    expect(back.label()).toBe('copy:shortcutSessionBack')
    expect(forward.label()).toBe('copy:shortcutSessionForward')
  })

  it('resolves availability at invocation and runs the move', () => {
    const f = fixture('a')
    const opened: string[] = []
    const history = createSessionHistory(f.source, id => { opened.push(id) })
    const stop = history.start()
    try {
      const context = { region: 'page', modal: null, target: null } as const
      const back = sessionHistoryCommand('back', t, history)
      expect(back.resolve(context)).toEqual({ status: 'blocked', reason: 'copy:shortcutSessionBackUnavailable' })
      f.setCurrent('b')
      const resolution = back.resolve(context)
      expect(resolution.status).toBe('handled')
      if (resolution.status !== 'handled') throw new Error('expected a handled resolution')
      resolution.run()
      expect(opened).toEqual(['a'])
      f.setCurrent('a')
      expect(back.resolve(context)).toEqual({ status: 'blocked', reason: 'copy:shortcutSessionBackUnavailable' })
      const forward = sessionHistoryCommand('forward', t, history)
      const forwardResolution = forward.resolve(context)
      expect(forwardResolution.status).toBe('handled')
      if (forwardResolution.status !== 'handled') throw new Error('expected a handled resolution')
      forwardResolution.run()
      expect(opened).toEqual(['a', 'b'])
    } finally { stop() }
  })

  it('registers both commands through ctx.inject([shortcuts]) and disposes them', async () => {
    const ctx = new Context()
    const registered = new Set<ShortcutCommand>()
    const register = vi.fn((command: ShortcutCommand) => {
      registered.add(command)
      return () => { registered.delete(command) }
    })
    const history = createSessionHistory(fixture('a').source, () => {})
    const group = createShortcutGroupRegistrar(t)
    const owner = ctx.plugin(scope => { installSessionHistoryShortcuts(scope, t, history, group) })
    try {
      await owner.await()
      expect(register).not.toHaveBeenCalled()
      const off = ctx.provide('shortcuts', { register } as unknown as Shortcuts)
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      expect(register).toHaveBeenCalledTimes(2)
      expect([...registered].map(command => command.id)).toEqual([
        SESSION_HISTORY_BACK_ID, SESSION_HISTORY_FORWARD_ID,
      ])
      off()
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      expect(registered.size).toBe(0)
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})
