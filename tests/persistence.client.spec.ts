// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { createPersistence, LayoutProtocolUnavailableError, StaleWorkspaceRevisionError } from '../src/client/persistence.ts'
import { createEnhancedWorkspaceStore } from '../src/client/store.ts'
import { PERSISTENCE_LOCAL_FALLBACK_KEY } from '../src/shared/persistence.ts'

const envelope = () => structuredClone(createEnhancedWorkspaceStore().create().getSnapshot())
const handle = (call: ReturnType<typeof vi.fn>) => ({ rpc: { call } }) as unknown as ConnectionHandle
type Snapshot = { revision: number; envelope: ReturnType<typeof envelope> | null }
type SaveResult = { revision: number; envelope: ReturnType<typeof envelope> }
const snapshot = (value: ReturnType<typeof envelope>, revision = 3): Snapshot => ({ revision, envelope: value })

beforeEach(() => { localStorage.clear() })

describe('revisioned host layout reads', () => {
  it('returns the host snapshot revision and envelope', async () => {
    const saved = envelope()
    saved.favoriteSessionIds = ['session:one', 'session/two']
    const call = vi.fn(async () => ({ ok: true, value: snapshot(saved, 7) }))
    const loaded = await createPersistence(() => handle(call)).load() as Snapshot
    expect(loaded.revision).toBe(7)
    expect(loaded.envelope?.favoriteSessionIds).toEqual(saved.favoriteSessionIds)
    expect(call).toHaveBeenCalledWith('/enhanced-workspace', 'layout/load', {})
  })

  it('falls back to the legacy load endpoint for an older host half', async () => {
    const saved = envelope()
    const call = vi.fn(async (_channel: string, endpoint: string) => {
      if (endpoint === 'layout/load') return { ok: false, error: { message: 'unknown endpoint' } }
      if (endpoint === 'load') return { ok: true, value: saved }
      return { ok: false, error: { message: 'unexpected' } }
    })
    const loaded = await createPersistence(() => handle(call)).load() as Snapshot
    expect(loaded.revision).toBe(0)
    expect(loaded.envelope).toEqual(saved)
  })

  it('migrates legacy local data only after a confirmed empty host', async () => {
    const saved = envelope()
    delete saved.favoriteSessionIds
    delete saved.todoSessionIds
    saved.groupExpansion = {
      '__enhanced_workspace_session_favorite__:favorite': true,
      '__enhanced_workspace_session_todo__:todo': true,
      '__enhanced_workspace_archived_filter__:show': true,
      w1: true,
    }
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, JSON.stringify(saved))
    const call = vi.fn(async () => ({ ok: true, value: { revision: 0, envelope: null } }))
    const loaded = await createPersistence(() => handle(call)).load() as Snapshot
    expect(loaded.revision).toBe(0)
    expect(loaded.envelope?.favoriteSessionIds).toEqual(['favorite'])
    expect(loaded.envelope?.todoSessionIds).toEqual(['todo'])
    expect(loaded.envelope?.archivedFilter).toBe('show')
    expect(loaded.envelope?.groupExpansion).toEqual({ w1: true })
  })

  it('rejects read failures instead of falling back to older local data', async () => {
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, JSON.stringify(envelope()))
    const call = vi.fn(async () => ({ ok: false, error: { message: 'unavailable' } }))
    await expect(createPersistence(() => handle(call)).load()).rejects.toThrow()
  })

  it('rejects malformed snapshots and malformed local fallbacks', async () => {
    const malformed = createPersistence(() => handle(vi.fn(async () => ({ ok: true, value: { revision: 1, envelope: {} } }))))
    await expect(malformed.load()).rejects.toThrow('Invalid host layout snapshot')
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, '{broken')
    const empty = createPersistence(() => handle(vi.fn(async () => ({ ok: true, value: { revision: 0, envelope: null } }))))
    await expect(empty.load()).rejects.toThrow()
  })
})

describe('revision-checked saves', () => {
  it('sends the expected revision and strips the runtime-only missing-workspace cache', async () => {
    const saved = envelope()
    saved.missingWorkspaceIds = ['gone' as never]
    saved.favoriteSessionIds = ['favorite']
    const call = vi.fn(async (_channel: string, _endpoint: string, payload: { state: ReturnType<typeof envelope>; expectedRevision: number }) => ({ ok: true, value: { applied: true, revision: 4, envelope: saved } }))
    const result = await createPersistence(() => handle(call)).save(saved, 3) as SaveResult
    expect(result.revision).toBe(4)
    expect(call).toHaveBeenCalledWith('/enhanced-workspace', 'layout/save', {
      state: expect.not.objectContaining({ missingWorkspaceIds: expect.anything() }),
      expectedRevision: 3,
    })
    expect(call.mock.calls[0]![2].state.favoriteSessionIds).toEqual(['favorite'])
  })

  it('raises a stale-revision error carrying the authoritative snapshot', async () => {
    const saved = envelope()
    const call = vi.fn(async () => ({ ok: true, value: { applied: false, revision: 9, envelope: saved } }))
    const error = await createPersistence(() => handle(call)).save(envelope(), 3).catch(caught => caught)
    expect(error).toBeInstanceOf(StaleWorkspaceRevisionError)
    expect((error as StaleWorkspaceRevisionError).revision).toBe(9)
    expect((error as StaleWorkspaceRevisionError).envelope).toEqual(saved)
  })

  it('rejects invalid state before any RPC and rejects transport failures', async () => {
    const call = vi.fn()
    const state = envelope() as unknown as Record<string, unknown>
    state.favoriteSessionIds = ['s1', 's1']
    await expect(createPersistence(() => handle(call)).save(state as unknown as ReturnType<typeof envelope>, 0))
      .rejects.toThrow('Invalid workspace envelope save')
    expect(call).not.toHaveBeenCalled()
    const failed = createPersistence(() => handle(vi.fn(async () => ({ ok: false, error: { message: 'disk read-only' } }))))
    await expect(failed.save(envelope(), 0)).rejects.toThrow('disk read-only')
  })

  it('rejects malformed save replies', async () => {
    const call = vi.fn(async () => ({ ok: true, value: { applied: true, revision: 'x', envelope: envelope() } }))
    await expect(createPersistence(() => handle(call)).save(envelope(), 0)).rejects.toThrow('Invalid host layout save reply')
  })
})

describe('layout wait', () => {
  it('passes sinceRevision and returns the next snapshot', async () => {
    const saved = envelope()
    const call = vi.fn(async () => ({ ok: true, value: snapshot(saved, 5) }))
    const result = await createPersistence(() => handle(call)).wait!(3, 1234)
    expect(call).toHaveBeenCalledWith('/enhanced-workspace', 'layout/wait', { sinceRevision: 3, timeoutMs: 1234 })
    expect(result.revision).toBe(5)
    expect(result.envelope).toEqual(saved)
  })

  it('rejects malformed wait replies', async () => {
    const call = vi.fn(async () => ({ ok: true, value: { revision: 1 } }))
    await expect(createPersistence(() => handle(call)).wait!(0)).rejects.toThrow('Invalid host layout wait reply')
  })

  it('identifies an older Host half that has no layout/wait endpoint', async () => {
    const call = vi.fn(async () => ({ ok: false, error: { message: 'dsh-enhanced-workspace: unknown endpoint "layout/wait"' } }))
    const error = await createPersistence(() => handle(call)).wait!(0).catch(caught => caught)
    expect(error).toBeInstanceOf(LayoutProtocolUnavailableError)
    expect((error as LayoutProtocolUnavailableError).endpoint).toBe('layout/wait')
  })

  it('identifies an older Host half on save as well', async () => {
    const call = vi.fn(async () => ({ ok: false, error: { message: 'dsh-enhanced-workspace: unknown endpoint "layout/save"' } }))
    const error = await createPersistence(() => handle(call)).save(envelope(), 0).catch(caught => caught)
    expect(error).toBeInstanceOf(LayoutProtocolUnavailableError)
    expect((error as LayoutProtocolUnavailableError).endpoint).toBe('layout/save')
  })
})

describe('legacy compatibility decoding on read', () => {
  it('decodes favorite, TODO, archived filter and work root wire keys', async () => {
    const saved = envelope()
    delete saved.favoriteSessionIds
    delete saved.todoSessionIds
    saved.workRoot = '/tmp/work'
    saved.groupExpansion = {
      '__enhanced_workspace_session_favorite__:favorite': true,
      '__enhanced_workspace_session_todo__:todo': true,
      '__enhanced_workspace_archived_filter__:show': true,
      w1: true,
    }
    const call = vi.fn(async () => ({ ok: true, value: snapshot(saved, 2) }))
    const loaded = await createPersistence(() => handle(call)).load() as Snapshot
    expect(loaded.envelope?.favoriteSessionIds).toEqual(['favorite'])
    expect(loaded.envelope?.todoSessionIds).toEqual(['todo'])
    expect(loaded.envelope?.archivedFilter).toBe('show')
    expect(loaded.envelope?.groupExpansion).toEqual({ w1: true })
    expect(loaded.envelope?.workRoot).toBe('/tmp/work')
  })
})
