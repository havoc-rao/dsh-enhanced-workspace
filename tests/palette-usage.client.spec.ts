import { describe, expect, it, vi } from 'vitest'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ItemId } from '@deepseek-ai/dsh-client-ui-command-palette/core'
import { createWorkspaceUsage } from '../src/client/command-palette/usage.ts'
import {
  createWorkspacePicker,
  defaultWorkspaceCopy,
  type WorkspaceAdapter,
  type WorkspaceCopy,
  type WorkspaceRecord,
  type WorkspaceUsageSource,
} from '../src/client/command-palette/provider.ts'
import {
  PALETTE_USAGE_LOAD_ENDPOINT,
  PALETTE_USAGE_RECORD_ENDPOINT,
  emptyPaletteUsage,
  recordPaletteUsage,
  type PaletteUsageSnapshot,
} from '../src/shared/palette-usage.ts'

const NOW = Date.UTC(2026, 11, 23, 9, 0, 0)
const handle = (call: unknown): ConnectionHandle => ({ rpc: { call } }) as unknown as ConnectionHandle

function staticUsage(snapshot: PaletteUsageSnapshot): WorkspaceUsageSource {
  return { getSnapshot: () => snapshot, record: () => {}, subscribe: () => () => {} }
}

function pickerFixture(
  items: WorkspaceRecord[],
  usage?: WorkspaceUsageSource,
  copy?: () => WorkspaceCopy,
) {
  let phase = 'ready'
  let connected = true
  let current: string | undefined
  const createNewSession = vi.fn(async (_workspaceId: string, _signal: AbortSignal) => {})
  const adapter: WorkspaceAdapter = {
    getSnapshot: () => ({ phase, items }),
    isConnected: () => connected,
    getCurrentSessionId: () => current,
    subscribe: vi.fn(() => vi.fn()),
    createNewSession,
    openRecentSession: vi.fn(async () => {}),
  }
  const picker = createWorkspacePicker(adapter, copy, usage)
  const signal = new AbortController().signal
  return {
    picker,
    adapter,
    createNewSession,
    setCurrent: (value: string) => { current = value },
    setConnected: (value: boolean) => { connected = value },
    setPhase: (value: string) => { phase = value },
    query: async (query = '', limit = 50) => picker.query({ query, limit, signal, context: undefined }),
    accept: (id: string, nextSignal = signal) => picker.accept(id as ItemId, { signal: nextSignal, context: undefined }),
  }
}

const row = (id: string, title: string, path = `/projects/${id}`, displayTitle = title): WorkspaceRecord => ({
  workspaceId: id, title, displayTitle, path, sessionIds: [id],
})

describe('workspace palette usage store', () => {
  it('loads Host history, records optimistically and keeps ranking frozen until commit', async () => {
    let remote = recordPaletteUsage(emptyPaletteUsage(), 'remote', NOW)
    const call = vi.fn(async (_channel: string, endpoint: string, payload: unknown) => {
      if (endpoint === PALETTE_USAGE_LOAD_ENDPOINT) return { ok: true as const, value: remote }
      if (endpoint === PALETTE_USAGE_RECORD_ENDPOINT) {
        remote = recordPaletteUsage(remote, (payload as { id: string }).id, NOW + 1000)
        return { ok: true as const, value: remote }
      }
      return { ok: false as const, error: { message: 'unknown' } }
    })
    let clock = NOW
    let deferred = false
    const usage = createWorkspaceUsage({
      getConnection: () => handle(call),
      isDeferred: () => deferred,
      now: () => clock,
    })
    await usage.load()
    expect(usage.getSnapshot().entries.map(entry => entry.id)).toEqual(['remote'])
    let notifications = 0
    usage.subscribe(() => { notifications += 1 })
    clock = NOW + 1000
    deferred = true
    usage.record('live')
    expect(usage.getSnapshot().entries.map(entry => entry.id)).toEqual(['remote'])
    expect(notifications).toBe(0)
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith(
      '/enhanced-workspace', PALETTE_USAGE_RECORD_ENDPOINT, { id: 'live' },
    ))
    usage.commit()
    expect(usage.getSnapshot().entries.map(entry => entry.id)).toEqual(['live', 'remote'])
    expect(notifications).toBe(1)
    deferred = false
    clock = NOW + 2000
    usage.record('next')
    expect(usage.getSnapshot().entries.map(entry => entry.id)).toEqual(['next', 'live', 'remote'])
    expect(notifications).toBe(2)
  })

  it('merges operations made before load and flushes them after the Host snapshot arrives', async () => {
    let resolveLoad!: (value: unknown) => void
    const loaded = new Promise(resolve => { resolveLoad = resolve })
    const remote = recordPaletteUsage(emptyPaletteUsage(), 'remote', NOW)
    const call = vi.fn(async (_channel: string, endpoint: string) => {
      if (endpoint === PALETTE_USAGE_LOAD_ENDPOINT) return { ok: true as const, value: await loaded }
      if (endpoint === PALETTE_USAGE_RECORD_ENDPOINT) return { ok: true as const, value: remote }
      return { ok: false as const, error: { message: 'unknown' } }
    })
    const usage = createWorkspaceUsage({ getConnection: () => handle(call), now: () => NOW + 1000 })
    const loading = usage.load()
    usage.record('early')
    expect(usage.getSnapshot().entries.map(entry => entry.id)).toEqual(['early'])
    resolveLoad(remote)
    await loading
    expect(usage.getSnapshot().entries.map(entry => entry.id)).toEqual(['early', 'remote'])
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith(
      '/enhanced-workspace', PALETTE_USAGE_RECORD_ENDPOINT, { id: 'early' },
    ))
  })

  it('stays memory-only without optional RPC and survives persistence failures', async () => {
    const memory = createWorkspaceUsage({ getConnection: () => undefined, now: () => NOW })
    await expect(memory.load()).resolves.toBeUndefined()
    memory.record('a')
    expect(memory.getSnapshot().entries.map(entry => entry.id)).toEqual(['a'])

    const call = vi.fn(async (_channel: string, endpoint: string) => endpoint === PALETTE_USAGE_LOAD_ENDPOINT
      ? { ok: true as const, value: emptyPaletteUsage() }
      : { ok: false as const, error: { message: 'disk full' } })
    const log = vi.fn()
    const usage = createWorkspaceUsage({ getConnection: () => handle(call), log, now: () => NOW })
    await usage.load()
    usage.record('b')
    expect(usage.getSnapshot().entries.map(entry => entry.id)).toEqual(['b'])
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce())
  })
})

describe('workspace picker usage ranking', () => {
  it('puts recent operations first on an empty query, sections them and keeps the current workspace first in the rest', async () => {
    let snapshot = emptyPaletteUsage()
    snapshot = recordPaletteUsage(snapshot, 'b', NOW)
    snapshot = recordPaletteUsage(snapshot, 'a', NOW + 1000)
    const f = pickerFixture([row('a', 'Alpha'), row('b', 'Beta'), row('c', 'Gamma'), row('d', 'Delta'), row('e', 'Epsilon')], staticUsage(snapshot))
    f.setCurrent('c')
    const result = await f.query()
    expect(result.items.map(item => item.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(result.items.map(item => item.section)).toEqual(['最近使用', '最近使用', '工作区结果', '工作区结果', '工作区结果'])
    expect((await pickerFixture([row('a', 'Alpha'), row('b', 'Beta')]).query()).items[0]).not.toHaveProperty('section')
  })

  it('caps the recent section at five and localizes its headings', async () => {
    let snapshot = emptyPaletteUsage()
    for (let index = 0; index < 6; index += 1) snapshot = recordPaletteUsage(snapshot, `u${index}`, NOW + index)
    const f = pickerFixture(
      [row('u0', 'U0'), row('u1', 'U1'), row('u2', 'U2'), row('u3', 'U3'), row('u4', 'U4'), row('u5', 'U5')],
      staticUsage(snapshot),
      () => ({ ...defaultWorkspaceCopy, recentSection: 'Recently Used', resultsSection: 'Workspace Results' }),
    )
    const result = await f.query()
    expect(result.items.map(item => item.id)).toEqual(['u5', 'u4', 'u3', 'u2', 'u1', 'u0'])
    expect(result.items.slice(0, 5).every(item => item.section === 'Recently Used')).toBe(true)
    expect(result.items[5]?.section).toBe('Workspace Results')
  })

  it('shows matching recent operations first during search and keeps relevance order for the rest', async () => {
    let snapshot = emptyPaletteUsage()
    snapshot = recordPaletteUsage(snapshot, 'subsequence', NOW + 3000)
    snapshot = recordPaletteUsage(snapshot, 'tie', NOW + 2000)
    snapshot = recordPaletteUsage(snapshot, 'unrelated', NOW + 4000)
    const f = pickerFixture([
      row('exact', 'alpha'),
      row('prefix', 'alpha-two'),
      row('substring', 'xalpha'),
      row('subsequence', 'a-l-p-h-a'),
      row('tie', 'alpha'),
      row('unrelated', 'omega'),
    ], staticUsage(snapshot))
    f.setCurrent('subsequence')
    const result = await f.query('ALPHA')
    expect(result.items.map(item => item.id)).toEqual(['tie', 'subsequence', 'exact', 'prefix', 'substring'])
    expect(result.items.map(item => item.section)).toEqual([
      '最近使用', '最近使用', '工作区结果', '工作区结果', '工作区结果',
    ])
    const plain = await pickerFixture([row('a', 'alpha'), row('b', 'beta')]).query('alpha')
    expect(plain.items[0]).not.toHaveProperty('section')
  })

  it('does not surface recent workspaces that only match through a path subsequence', async () => {
    let snapshot = emptyPaletteUsage()
    snapshot = recordPaletteUsage(snapshot, 'annotate', NOW)
    const f = pickerFixture([
      row('annotate', 'dsh-annotate', '/Users/havoc/Documents/Projects/tools/dsh-plugins/dsh-annotate'),
      row('deepseek', 'deepseek-harness', '/Users/havoc/Projects/deepseek-harness'),
    ], staticUsage(snapshot))
    const result = await f.query('deep')
    expect(result.items.map(item => item.id)).toEqual(['deepseek'])
    expect(result.items[0]).not.toHaveProperty('section')
  })

  it('records only completed workspace operations and forwards usage invalidations', async () => {
    const record = vi.fn()
    const listeners = new Set<() => void>()
    const usage: WorkspaceUsageSource = {
      getSnapshot: () => emptyPaletteUsage(),
      record,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    const f = pickerFixture([row('a', 'Alpha')], usage)
    expect(await f.accept('a')).toEqual({ kind: 'completed' })
    expect(record).toHaveBeenCalledExactlyOnceWith('a')

    f.createNewSession.mockRejectedValueOnce(new Error('refused'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await f.accept('a')).toMatchObject({ kind: 'failed' })
    } finally { warn.mockRestore() }
    expect(record).toHaveBeenCalledTimes(1)

    f.setConnected(false)
    expect(await f.accept('a')).toMatchObject({ kind: 'failed' })
    f.setConnected(true)
    const cancelled = new AbortController()
    cancelled.abort()
    expect(await f.accept('a', cancelled.signal)).toEqual({ kind: 'cancelled' })
    expect(record).toHaveBeenCalledTimes(1)

    const invalidated = vi.fn()
    const off = f.picker.subscribeInvalidation!(invalidated)
    for (const listener of listeners) listener()
    expect(invalidated).toHaveBeenCalledOnce()
    off()
  })
})
