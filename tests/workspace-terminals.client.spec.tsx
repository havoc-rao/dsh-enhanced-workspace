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

describe('workspace terminal controls', () => {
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
      expect(host.querySelector('button')).not.toBeNull()
      expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
      await act(async () => { await provider.dispose() })
      expect(source.getService()).toBeUndefined()
      expect(host.querySelector('button')).toBeNull()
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
  it('renders upper-corner busy count and opens only scoped panel without row click/drag', async () => {
    const api = service()
    await render({ source: { getService: () => api, subscribe: () => () => {} } })
    const button = host.querySelector('button')!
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
    expect(host.querySelector('button')).not.toBeNull()
    expect(host.querySelector('button span')).toBeNull()
    await render({ source: { getService: () => ({ ...api, features: [] }), subscribe: () => () => {} } })
    expect(host.querySelector('button')).toBeNull()
    await render({})
    expect(host.querySelector('button')).toBeNull()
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
    expect(host.querySelector('button')).not.toBeNull()
    api.getWorkspaceTerminalSummary.mockRejectedValueOnce(new Error('provider unavailable'))
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(2)
    expect(host.querySelector('button')?.getAttribute('aria-label')).toContain('Terminal status unavailable')
    expect(host.querySelector('button span')).toBeNull()
    act(() => host.querySelector('button')!.click())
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
    expect(host.querySelector('button')?.getAttribute('title')).toContain('Terminal status unavailable')
    expect(host.querySelector('button span')).toBeNull()
    api.getWorkspaceTerminalSummary.mockResolvedValue(summary(0, 8))
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(host.querySelector('button')?.getAttribute('title')).toContain('0 busy / 9 running')
    expect(host.querySelector('button span')).toBeNull()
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
    expect(host.querySelector('button')?.getAttribute('aria-label')).toContain('2 busy')
    act(() => host.querySelector('button')!.click())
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
    expect(host.querySelector('button')).toBeNull()
    await act(async () => { live = service(); notify() })
    expect(host.querySelector('button')).not.toBeNull()
  })
  it('does not query workspaces without known sessions or show exited-only terminals', async () => {
    const api = service()
    api.getWorkspaceTerminalSummary.mockResolvedValue({ total: 0, busy: 0, idle: 0, unknown: 0, exited: 4 })
    await render({ source: { getService: () => api, subscribe: () => () => {} }, items: [workspace('a', []), workspace('b')] })
    expect(api.getWorkspaceTerminalSummary).toHaveBeenCalledTimes(1)
    expect(host.querySelector('button')).toBeNull()
  })
})
