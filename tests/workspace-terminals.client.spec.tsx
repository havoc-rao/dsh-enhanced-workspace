// @vitest-environment jsdom
import { useState } from 'react'
import { Context } from '@deepseek-ai/cordis'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  WorkspaceTerminalButton, WorkspaceTerminalsContext, useWorkspaceTerminals,
  resolveWorkspaceTerminalService, isWorkspaceTerminalSummary, createWorkspaceTerminalSource,
  isWorkspaceTerminalDisconnected, isWorkspaceTerminalPolicyError, isWorkspaceTerminalUnavailable,
  type WorkspaceTerminalSource, type WorkspaceTerminalSummary,
} from '../src/client/workspace-terminals.tsx'
import type { EnhancedWorkspaceBrowserProps } from '../src/client/contract.ts'
import { WorkspaceHoverContent } from '../src/client/HoverCards.tsx'
import { en } from '../src/client/locales.ts'

const t = ((key: keyof typeof en, params: Record<string, unknown> = {}) => en[key].replace(/\{(\w+)\}/g, (_, key) => String(params[key]))) as EnhancedWorkspaceBrowserProps['t']
const workspace = (id: string, sessionIds = [id + '-1', id + '-2']) => ({ workspaceId: id, title: id, path: '/' + id, sessionIds, createdAt: '', updatedAt: '' }) as unknown as WorkspaceView
const summary = (busy = 2, unknown = 1): WorkspaceTerminalSummary => ({ total: busy + unknown + 1, busy, unknown, idle: 1, exited: 5 })
const service = () => ({
  features: ['workspaceTerminalSummary'],
  getWorkspaceTerminalSummary: vi.fn(async () => summary()),
  openTab: vi.fn(),
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
let host: HTMLDivElement
let root: Root
const rowClick = vi.fn()
const rowDrag = vi.fn()
function Fixture({ source, items = [workspace('a')], visible = true }: {
  source?: WorkspaceTerminalSource; items?: WorkspaceView[]; visible?: boolean
}) {
  const entries = useWorkspaceTerminals(source, items, visible)
  const [revision] = useState(0)
  return <WorkspaceTerminalsContext.Provider value={entries}>
    <div data-revision={revision} onClick={rowClick} onDragStart={rowDrag}>
      {items.map(item => <WorkspaceTerminalButton key={item.workspaceId} workspaceId={item.workspaceId} t={t} />)}
      <WorkspaceHoverContent workspaceId={items[0]?.workspaceId} label="workspace" cwd="/a" createdAt={0} t={t} />
      {/* A duplicate recent row shares the same workspace account. */}
      <WorkspaceTerminalButton workspaceId={items[0]?.workspaceId} t={t} />
    </div>
  </WorkspaceTerminalsContext.Provider>
}
async function render(props: Parameters<typeof Fixture>[0]) {
  await act(async () => { root.render(<Fixture {...props} />) })
}
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  rowClick.mockClear(); rowDrag.mockClear()
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks() })

function streamingService() {
  const listeners: { scope: { sessionId: string; cwd?: string }; emit: (value: WorkspaceTerminalSummary) => void; fail: (error: unknown) => void; off: ReturnType<typeof vi.fn> }[] = []
  const api = {
    ...service(),
    features: ['workspaceTerminalSummary', 'workspaceTerminalSummarySubscription'],
    subscribeWorkspaceTerminalSummary: vi.fn((scope: { sessionId: string; cwd?: string }, emit: (value: WorkspaceTerminalSummary) => void, fail?: (error: unknown) => void) => {
      const off = vi.fn()
      listeners.push({ scope, emit, fail: fail!, off })
      return off
    }),
  }
  return { api, listeners }
}

describe('workspace terminal controls', () => {
  it('never flashes icons for unconfirmed or confirmed-empty workspaces during error/recovery cycles', async () => {
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    const buttons = () => host.querySelectorAll('button:not([aria-label^="Copy "])')
    const empty = { total: 0, busy: 0, idle: 0, unknown: 0, exited: 4 }
    await render({ source, items: [workspace('a'), workspace('b'), workspace('c')] })
    expect(buttons()).toHaveLength(0)
    act(() => { for (const listener of listeners) listener.fail({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1006 }) })
    expect(buttons()).toHaveLength(0)
    act(() => { for (const listener of listeners) listener.emit(empty) })
    act(() => { for (const listener of listeners) listener.fail({ code: 'RETRIES_EXHAUSTED' }) })
    expect(buttons()).toHaveLength(0)
    act(() => listeners[1]!.emit(summary(2)))
    expect(buttons()).toHaveLength(1)
    act(() => listeners[1]!.fail({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1006 }))
    expect(buttons()).toHaveLength(1)
    expect(buttons()[0]!.querySelector('span')).toBeNull()
    act(() => listeners[1]!.emit(empty))
    expect(buttons()).toHaveLength(0)
    act(() => listeners[1]!.fail({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1006 }))
    expect(buttons()).toHaveLength(0)
  })
  it.each(['management', 'provider'])('silences unavailable %s without hiding real failures or blocking recovery', async kind => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    act(() => listeners[0]!.emit(summary(7)))
    const absent = new Error(`Workspace terminal ${kind} unavailable: dsh-remote:term`)
    act(() => { listeners[0]!.fail(absent); listeners[0]!.fail(absent) })
    expect(warn).not.toHaveBeenCalled()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    act(() => listeners[0]!.emit(summary(3)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('3')
    expect(api.subscribeWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    const denied = Object.assign(new Error(absent.message), { status: 403, retryable: false })
    act(() => listeners[0]!.fail(denied))
    expect(warn).toHaveBeenCalledTimes(1)
    act(() => listeners[0]!.emit(summary()))
    act(() => listeners[0]!.fail(new Error('unexpected')))
    expect(warn).toHaveBeenCalledTimes(2)
  })
  it.each([
    { code: 'WORKSPACE_TERMINAL_UNAVAILABLE', status: 400, retryable: false },
    { status: 400 },
    { statusCode: 400, retryable: false },
  ])('treats a non-auth workspace-unavailable state as quiet and recoverable: %j', async error => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    act(() => listeners[0]!.fail(error))
    expect(warn).not.toHaveBeenCalled()
    // Not an auth verdict: the live subscription survives, so a directory that
    // comes back (or a provider that rebinds) still reaches the row.
    expect(listeners[0]!.off).not.toHaveBeenCalled()
    act(() => listeners[0]!.emit(summary(3)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('3')
    // A real auth refusal stays diagnostic.
    act(() => listeners[0]!.fail({ code: 'FORBIDDEN', status: 403, retryable: false }))
    expect(warn).toHaveBeenCalledTimes(1)
  })
  it('keeps polling a scope that reported workspace-unavailable instead of blocking it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = service()
    api.getWorkspaceTerminalSummary.mockRejectedValue({ code: 'WORKSPACE_TERMINAL_UNAVAILABLE', status: 400, retryable: false })
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    expect(warn).not.toHaveBeenCalled()
    // retryable=false alone would have blocked this legacy scope for good.
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(warn).not.toHaveBeenCalled()
    api.getWorkspaceTerminalSummary.mockResolvedValue(summary(2))
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('2')
  })
  it('keeps passive exhaustion quiet, preserves panel access, and accepts push recovery without retries', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source, items: [workspace('a'), workspace('b')] })
    act(() => {
      listeners[0]!.emit(summary(8))
      for (const listener of listeners) listener.fail({ code: 'RETRIES_EXHAUSTED', retryable: false })
    })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')?.title).toBe(en.workspaceTerminalsRetriesExhausted)
    expect(host.textContent).toContain(en.workspaceTerminalsRetriesExhaustedCommands)
    act(() => host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')!.click())
    expect(api.openTab).toHaveBeenCalledWith({ type: 'workspace-terminals', target: 'bottom' }, { sessionId: 'a-1', cwd: '/a' })
    expect(warn).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1_000))
    expect(warn).not.toHaveBeenCalled()
    act(() => { listeners[0]!.fail({ code: 'RETRIES_EXHAUSTED' }); vi.advanceTimersByTime(30_000) })
    expect(warn).not.toHaveBeenCalled()
    expect(api.subscribeWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(api.getWorkspaceTerminalSummary).not.toHaveBeenCalled()
    act(() => { listeners[0]!.emit(summary(3)); listeners[0]!.fail({ code: 'RETRIES_EXHAUSTED' }); vi.advanceTimersByTime(1_000) })
    expect(warn).not.toHaveBeenCalled()
    act(() => listeners[0]!.fail(new Error('unexpected')))
    expect(warn).toHaveBeenCalledTimes(1)
  })
  it('never warns for idle exhaustion across visibility, long intervals and removal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    act(() => { listeners[0]!.fail({ code: 'RETRIES_EXHAUSTED' }); vi.advanceTimersByTime(1_000) })
    await render({ source, visible: false })
    await render({ source })
    act(() => { listeners[1]!.fail({ code: 'RETRIES_EXHAUSTED' }); vi.advanceTimersByTime(1_000) })
    expect(warn).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(600_000); listeners[1]!.fail({ code: 'RETRIES_EXHAUSTED' }); vi.advanceTimersByTime(1_000) })
    expect(warn).not.toHaveBeenCalled()
    act(() => { listeners[1]!.emit(summary()); listeners[1]!.fail({ code: 'RETRIES_EXHAUSTED' }) })
    await render({ source, items: [] })
    act(() => vi.advanceTimersByTime(1_000))
    expect(warn).not.toHaveBeenCalled()
  })
  it('preserves exhausted legacy state while respecting non-retryable errors', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = service()
    api.getWorkspaceTerminalSummary.mockRejectedValue({ code: 'RETRIES_EXHAUSTED', retryable: false })
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    await act(async () => vi.advanceTimersByTime(30_000))
    await render({ source, visible: false })
    await render({ source })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
  })
  it('reconciles workspace additions, reordering, removal and rebinding without restarting unaffected streams', async () => {
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source, items: [workspace('a'), workspace('b')] })
    act(() => listeners[0]!.emit(summary(4)))
    await render({ source, items: [workspace('b'), workspace('a'), workspace('c')] })
    expect(listeners).toHaveLength(3)
    expect(listeners[0]!.off).not.toHaveBeenCalled()
    expect(listeners[1]!.off).not.toHaveBeenCalled()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')!.textContent).toContain('4')
    await render({ source, items: [workspace('a', ['new-a']), workspace('c')] })
    expect(listeners).toHaveLength(4)
    expect(listeners[0]!.off).toHaveBeenCalledTimes(1)
    expect(listeners[1]!.off).toHaveBeenCalledTimes(1)
    expect(listeners[2]!.off).not.toHaveBeenCalled()
    act(() => { listeners[0]!.emit(summary(9)); listeners[0]!.fail(new Error('late')) })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    act(() => listeners[3]!.emit(summary(2)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('2')
    expect(api.getWorkspaceTerminalSummary).not.toHaveBeenCalled()
  })
  it('keeps push listeners through provider registration instead of cancelling fresh handshakes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    let providers: unknown[] = [{}]
    let registry = () => {}
    const pushApi = { ...api, getTerminalProviders: () => providers,
      subscribe: (fn: () => void) => { registry = fn; return () => {} } }
    const source = { getService: () => pushApi, subscribe: () => () => {} }
    await render({ source, items: [workspace('a'), workspace('b')] })
    act(() => listeners[0]!.emit(summary(4)))
    // The service reconciles the affected backend before notifying consumers.
    // Its newly opened socket may still be CONNECTING when registry fires.
    act(() => { providers = [...providers, {}]; registry() })
    expect(api.subscribeWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(listeners.every(listener => listener.off.mock.calls.length === 0)).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('4')
    act(() => listeners[1]!.emit(summary(1)))
    expect(host.querySelectorAll<HTMLButtonElement>('button:not([aria-label^="Copy "])')[1]!.textContent).toContain('1')
    await act(async () => { vi.advanceTimersByTime(30_000); registry() })
    expect(api.getWorkspaceTerminalSummary).not.toHaveBeenCalled()
    expect(api.subscribeWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    await render({ source, visible: false })
    expect(listeners.every(listener => listener.off.mock.calls.length === 1)).toBe(true)
  })
  it('accepts producer-authorized push recovery after policy failure without resubscribing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    let providers: unknown[] = [{}]
    let registry = () => {}
    const pushApi = { ...api, getTerminalProviders: () => providers,
      subscribe: (fn: () => void) => { registry = fn; return () => {} } }
    await render({ source: { getService: () => pushApi, subscribe: () => () => {} } })
    act(() => listeners[0]!.fail({ status: 403, retryable: false }))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    act(() => {
      providers = [{}]
      // Production services may synchronously publish while reconciling,
      // before notify() reaches the consumer.
      listeners[0]!.emit(summary(5))
      registry()
    })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('5')
    expect(listeners[0]!.off).not.toHaveBeenCalled()
    expect(api.subscribeWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
  })
  it('shows disconnected push state quietly, clears stale badges, and accepts recovery', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    act(() => listeners[0]!.emit(summary(7)))
    act(() => listeners[0]!.fail(Object.assign(new Error('Remote terminal unavailable'), {
      code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1006,
    })))
    expect(warn).not.toHaveBeenCalled()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')?.title).toBe(en.workspaceTerminalsDisconnected)
    expect(host.textContent).toContain(en.workspaceTerminalsDisconnectedCommands)
    act(() => host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')!.click())
    expect(api.openTab).toHaveBeenCalledWith({ type: 'workspace-terminals', target: 'bottom' }, { sessionId: 'a-1', cwd: '/a' })
    await act(async () => { vi.advanceTimersByTime(30_000) })
    expect(api.subscribeWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    expect(api.getWorkspaceTerminalSummary).not.toHaveBeenCalled()
    act(() => listeners[0]!.emit(summary(3)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('3')
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')?.title).not.toContain('disconnected')
  })
  it('does not let disconnected state suppress a later real failure or its diagnostics', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { api, listeners } = streamingService()
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    act(() => listeners[0]!.fail({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1006 }))
    const error = Object.assign(new Error('Remote terminal unavailable'), { code: 'UNAVAILABLE', status: 503, retryable: true })
    act(() => { listeners[0]!.fail(error); listeners[0]!.fail(error) })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      workspaceId: 'a', code: 'UNAVAILABLE', status: 503, retryable: true,
    }), error)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
  })
  it('retries legacy disconnected reads and recovers without fabricating zero terminals', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = service()
    api.getWorkspaceTerminalSummary.mockRejectedValueOnce({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1006 })
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('2')
    expect(warn).not.toHaveBeenCalled()
  })
  it.each([
    { code: 'DISCONNECTED', status: 403, retryable: true },
    { code: 'DISCONNECTED', retryable: false },
    { code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', status: 403 },
    { code: 'TERMINAL_SUBSCRIPTION_ERROR', retryable: false },
    { code: 'CLOSED', status: 503 },
    { code: 'RETRIES_EXHAUSTED', status: 403, retryable: false },
    new Error('Remote terminal unavailable'),
  ])('keeps policy and unclassified failures diagnostic: %j', async error => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = service()
    api.getWorkspaceTerminalSummary.mockRejectedValue(error)
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
  })
  it('consumes pushed summaries without one-shot reads and releases hidden/closed observers', async () => {
    const { api, listeners } = streamingService()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source, items: [workspace('a'), workspace('b')] })
    expect(listeners.map(item => item.scope)).toEqual([{ sessionId: 'a-1', cwd: '/a' }, { sessionId: 'b-1', cwd: '/b' }])
    await act(async () => { listeners[0]!.emit(summary()); vi.advanceTimersByTime(30_000) })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('2')
    expect(api.getWorkspaceTerminalSummary).not.toHaveBeenCalled()
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(listeners[0]!.off).toHaveBeenCalledTimes(1)
    expect(listeners[1]!.off).toHaveBeenCalledTimes(1)
    act(() => listeners[0]!.emit(summary(9)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(listeners).toHaveLength(4)
    await render({ source, visible: false })
    expect(listeners[2]!.off).toHaveBeenCalledTimes(1)
    await render({ source })
    expect(listeners).toHaveLength(5)
  })
  it('gates subscriptions on both feature and method', async () => {
    const { api } = streamingService()
    api.features = ['workspaceTerminalSummary']
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    expect(api.subscribeWorkspaceTerminalSummary).not.toHaveBeenCalled()
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
  })
  it.each([{ status: 403 }, { statusCode: 401 }, { code: 'FORBIDDEN' }, { code: 'UNAUTHORIZED' }, { retryable: false }])('pauses legacy policy errors across ticks, notifications and visibility: %j', async error => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let notify = () => {}
    let registry = () => {}
    let providers: unknown[] = [{}]
    const api = { ...service(), subscribe: (fn: () => void) => { registry = fn; return () => {} }, getTerminalProviders: () => providers }
    api.getWorkspaceTerminalSummary.mockRejectedValue(error)
    const source = { getService: () => api, subscribe: (fn: () => void) => { notify = fn; return () => {} } }
    await render({ source })
    await act(async () => { vi.advanceTimersByTime(60_000); notify(); registry() })
    await render({ source, visible: false })
    await render({ source })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    // New effect resubscribes; unrelated store/registry notifications cannot resume policy reads.
    await act(async () => { registry(); vi.advanceTimersByTime(20_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    api.getWorkspaceTerminalSummary.mockResolvedValue(summary())
    await act(async () => { providers = [{}]; registry() })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('2')
  })
  it('keeps polling permitted scopes and ignores a legacy read completed while hidden', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = service()
    const pending = deferred<WorkspaceTerminalSummary>()
    api.getWorkspaceTerminalSummary.mockRejectedValueOnce({ status: 403 }).mockReturnValueOnce(pending.promise)
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source, items: [workspace('a'), workspace('b')] })
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => pending.resolve(summary(9)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {})
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(3)
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(4)
    expect(api.getWorkspaceTerminalSummary.mock.calls.slice(2)).toEqual([
      [{ sessionId: 'b-1', cwd: '/b' }], [{ sessionId: 'b-1', cwd: '/b' }],
    ])
  })
  it('clears pushed stale summaries on errors and ignores old service and binding callbacks', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const first = streamingService()
    const second = streamingService()
    let live = first.api
    let notify = () => {}
    const source = { getService: () => live, subscribe: (fn: () => void) => { notify = fn; return () => {} } }
    await render({ source })
    act(() => first.listeners[0]!.emit(summary()))
    act(() => first.listeners[0]!.fail({ status: 403 }))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')?.title).toContain('Terminal status unavailable')
    await act(async () => { vi.advanceTimersByTime(60_000); notify() })
    expect(first.listeners).toHaveLength(1)
    act(() => { live = second.api; notify(); first.listeners[0]!.emit(summary(9)); first.listeners[0]!.fail(new Error('late')) })
    expect(first.listeners[0]!.off).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    act(() => second.listeners[0]!.emit(summary(1)))
    await render({ source, items: [workspace('a', ['rebound'])] })
    act(() => second.listeners[0]!.emit(summary(9)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    act(() => second.listeners[1]!.emit(summary(3)))
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')?.textContent).toBe('3')
    expect(second.api.getWorkspaceTerminalSummary).not.toHaveBeenCalled()
  })
  it('uses public optional lookup in a real Cordis fiber without hard injection', async () => {
    const ctx = new Context()
    const api = service()
    const provider = ctx.plugin((providerCtx: Context) => { providerCtx.provide('betterSidebar', api) })
    let consumer!: Context
    const consumerFiber = ctx.plugin((child: Context) => { consumer = child })
    await provider.await()
    await consumerFiber.await()
    try {
      expect(() => (consumer as unknown as { betterSidebar: unknown }).betterSidebar).toThrow(/without inject/)
      const source = createWorkspaceTerminalSource(consumer)
      await render({ source })
      expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).not.toBeNull()
      expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
      await act(async () => { await provider.dispose() })
      expect(source.getService()).toBeUndefined()
      expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    } finally {
      await consumerFiber.dispose()
      await provider.dispose()
    }
  })
  it('shares identified CLI names with the hover card, without extra requests', async () => {
    const api = service()
    api.getWorkspaceTerminalSummary.mockResolvedValue({ ...summary(), runningCommands: [{ name: 'codex', count: 2 }, { name: 'claude', count: 1 }] } as WorkspaceTerminalSummary)
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    expect(host.textContent).toContain('Running CLIscodex ×2 · claude · Unknown (not yet identified)')
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
  })
  it('degrades older/invalid CLI metadata to unknown without exposing arguments', async () => {
    const api = service()
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    expect(host.textContent).toContain('Unknown (not yet identified)')
    api.getWorkspaceTerminalSummary.mockResolvedValue({ ...summary(), runningCommands: [{ name: 'node --token=secret', count: 1 }] } as WorkspaceTerminalSummary)
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(host.textContent).not.toContain('secret')
    expect(host.textContent).toContain('Unknown (not yet identified)')
    api.getWorkspaceTerminalSummary.mockResolvedValue({ ...summary(0, 0), runningCommands: [] } as WorkspaceTerminalSummary)
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(host.textContent).not.toContain('Running CLIs')
  })
  it('requires advertised capability and valid counts, unknown never counts as busy', () => {
    expect(resolveWorkspaceTerminalService(undefined)).toBeUndefined()
    expect(resolveWorkspaceTerminalService({ ...service(), features: [] })).toBeUndefined()
    expect(resolveWorkspaceTerminalService({ ...service(), getWorkspaceTerminalSummary: null })).toBeUndefined()
    expect(isWorkspaceTerminalSummary(summary(0, 8))).toBe(true)
    expect(isWorkspaceTerminalSummary({ ...summary(), total: 99 })).toBe(false)
    expect(isWorkspaceTerminalSummary({ ...summary(), busy: -1 })).toBe(false)
  })
  it('classifies only producer-typed transport disconnects as the expected offline state', () => {
    expect(isWorkspaceTerminalDisconnected({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1006 })).toBe(true)
    expect(isWorkspaceTerminalDisconnected({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', retryable: true, closeCode: 1013 })).toBe(true)
    expect(isWorkspaceTerminalDisconnected({ code: 'DISCONNECTED' })).toBe(true)
    // Policy refusals and real source failures stay diagnostic.
    expect(isWorkspaceTerminalDisconnected({ code: 'TERMINAL_SUBSCRIPTION_DISCONNECTED', status: 403 })).toBe(false)
    expect(isWorkspaceTerminalDisconnected({ code: 'FORBIDDEN', status: 403, retryable: false })).toBe(false)
    expect(isWorkspaceTerminalDisconnected({ code: 'TERMINAL_SUBSCRIPTION_ERROR', retryable: false })).toBe(false)
    expect(isWorkspaceTerminalDisconnected({ code: 'CLOSED', status: 503 })).toBe(false)
    expect(isWorkspaceTerminalDisconnected({ code: 'UNAVAILABLE', status: 503, retryable: true })).toBe(false)
    // Wording alone never proves a transport state.
    expect(isWorkspaceTerminalDisconnected(new Error('Workspace terminal subscription disconnected (1006); reconnecting'))).toBe(false)
    expect(isWorkspaceTerminalDisconnected(undefined)).toBe(false)
  })
  it('separates non-auth workspace unavailability from the auth policy verdict', () => {
    expect(isWorkspaceTerminalUnavailable({ code: 'WORKSPACE_TERMINAL_UNAVAILABLE', status: 400, retryable: false })).toBe(true)
    expect(isWorkspaceTerminalUnavailable({ status: 400 })).toBe(true)
    expect(isWorkspaceTerminalUnavailable({ statusCode: 400 })).toBe(true)
    expect(isWorkspaceTerminalUnavailable({ status: 403, code: 'FORBIDDEN', retryable: false })).toBe(false)
    expect(isWorkspaceTerminalUnavailable(new Error('Workspace terminal unavailable'))).toBe(false)
    expect(isWorkspaceTerminalUnavailable(undefined)).toBe(false)
    // Auth verdicts keep their existing meaning...
    expect(isWorkspaceTerminalPolicyError({ status: 403 })).toBe(true)
    expect(isWorkspaceTerminalPolicyError({ statusCode: 401 })).toBe(true)
    expect(isWorkspaceTerminalPolicyError({ code: 'FORBIDDEN' })).toBe(true)
    expect(isWorkspaceTerminalPolicyError({ retryable: false })).toBe(true)
    // ...while the recoverable unavailable state never blocks a scope.
    expect(isWorkspaceTerminalPolicyError({ code: 'WORKSPACE_TERMINAL_UNAVAILABLE', status: 400, retryable: false })).toBe(false)
    expect(isWorkspaceTerminalPolicyError({ status: 400 })).toBe(false)
  })
  it('renders upper-corner busy count and opens only scoped panel without row click/drag', async () => {
    const api = service()
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    const button = host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')!
    expect(button.getAttribute('aria-label')).toContain('2 busy / 4 running (1 activity unknown)')
    expect(button.querySelector('span')?.textContent).toBe('2')
    act(() => { button.click() })
    expect(api.openTab).toHaveBeenCalledWith({ type: 'workspace-terminals', target: 'bottom' }, { sessionId: 'a-1', cwd: '/a' })
    expect(rowClick).not.toHaveBeenCalled()
    act(() => { button.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true })) })
    expect(rowDrag).not.toHaveBeenCalled()
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
  })
  it('shows unknown/idle terminals without a busy badge, and hides absent capability', async () => {
    const api = service()
    api.getWorkspaceTerminalSummary.mockResolvedValue(summary(0, 3))
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).not.toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    await render({ source: { getService: () => ({ ...api, features: [] }), subscribe: () => () => {} } })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    await render({})
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
  })
  it('deduplicates slow requests, polls and keeps a diagnostic entry on read failures', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = service()
    const pending = deferred<WorkspaceTerminalSummary>()
    api.getWorkspaceTerminalSummary.mockReturnValueOnce(pending.promise)
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    await act(async () => { vi.advanceTimersByTime(30_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve(summary()) })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).not.toBeNull()
    api.getWorkspaceTerminalSummary.mockRejectedValueOnce(new Error('provider unavailable'))
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')?.getAttribute('aria-label')).toContain('Terminal status unavailable')
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')!.click())
    expect(api.openTab).toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    await render({ source, visible: false })
    await act(async () => { vi.advanceTimersByTime(20_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
  })
  it('diagnoses invalid summaries once per failure episode and recovers without stale badges', async () => {
    const api = service()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    api.getWorkspaceTerminalSummary.mockResolvedValue({ ...summary(), total: 99 })
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    api.getWorkspaceTerminalSummary.mockResolvedValue(summary(0, 8))
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')?.getAttribute('title')).toContain('0 busy / 9 running')
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "]) span')).toBeNull()
    api.getWorkspaceTerminalSummary.mockRejectedValue(new Error('down again'))
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(warn).toHaveBeenCalledTimes(2)
  })
  it('diagnoses optional lookup exceptions instead of swallowing them', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await render({ source: { getService: () => { throw new Error('without inject') }, subscribe: () => () => {} } })
    await act(async () => { vi.advanceTimersByTime(20_000) })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('Cannot read optional betterSidebar service')
  })
  it('ignores late results across workspace reassignment even when workspace ID is unchanged', async () => {
    const api = service()
    const pending = deferred<WorkspaceTerminalSummary>()
    api.getWorkspaceTerminalSummary.mockReturnValueOnce(pending.promise)
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source })
    await render({ source, items: [workspace('a', ['new-session'])] })
    await act(async () => { pending.resolve(summary(9, 0)) })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')?.getAttribute('aria-label')).toContain('2 busy')
    act(() => host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')!.click())
    expect(api.openTab.mock.calls[0]?.[1]).toEqual({ sessionId: 'new-session', cwd: '/a' })
  })
  it('responds to service lifecycle and rejects late results from an unloaded provider', async () => {
    const api = service()
    const pending = deferred<WorkspaceTerminalSummary>()
    api.getWorkspaceTerminalSummary.mockReturnValueOnce(pending.promise)
    let live: unknown = api
    let notify = () => {}
    const source = { getService: () => live, subscribe: (listener: () => void) => { notify = listener; return () => {} } }
    await render({ source })
    await act(async () => { live = undefined; notify(); pending.resolve(summary()) })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
    await act(async () => { live = service(); notify() })
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).not.toBeNull()
  })
  it('preserves each remote workspace session and mirror cwd without substituting the active session', async () => {
    const api = service()
    const remote = [
      { ...workspace('remote-a', ['session-remote-a']), path: '/Users/test/.dsh/remote-workspaces/ssh-carrier-a/project' },
      { ...workspace('remote-b', ['session-remote-b']), path: '/Users/test/.dsh/remote-workspaces/ssh-carrier-b/project' },
    ]
    const source = { getService: () => api, subscribe: () => () => {} }
    await render({ source, items: remote })
    expect(api.getWorkspaceTerminalSummary.mock.calls).toEqual([
      [{ sessionId: 'session-remote-a', cwd: remote[0]!.path }],
      [{ sessionId: 'session-remote-b', cwd: remote[1]!.path }],
    ])
    act(() => host.querySelectorAll<HTMLButtonElement>('button:not([aria-label^="Copy "])')[1]!.click())
    expect(api.openTab).toHaveBeenCalledWith(
      { type: 'workspace-terminals', target: 'bottom' },
      { sessionId: 'session-remote-b', cwd: remote[1]!.path },
    )
  })
  it('does not query workspaces without known sessions or show exited-only terminals', async () => {
    const api = service()
    api.getWorkspaceTerminalSummary.mockResolvedValue({ total: 0, busy: 0, idle: 0, unknown: 0, exited: 4 })
    await render({ source: { getService: () => api, subscribe: () => () => {} }, items: [workspace('a', []), workspace('b')] })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    expect(host.querySelector<HTMLButtonElement>('button:not([aria-label^="Copy "])')).toBeNull()
  })
})
