// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { createPersistence } from '../src/client/persistence.ts'
import { createEnhancedWorkspaceStore } from '../src/client/store.ts'
import { PERSISTENCE_LOCAL_FALLBACK_KEY } from '../src/shared/persistence.ts'

const envelope = () => structuredClone(createEnhancedWorkspaceStore().create().getSnapshot())
const handle = (call: ReturnType<typeof vi.fn>) => ({ rpc: { call } }) as unknown as ConnectionHandle

beforeEach(() => { localStorage.clear() })

describe('durable favorites across a running host upgrade', () => {
  it('retries an old exact-key host using its existing map and restores on a fresh client', async () => {
    let disk = envelope()
    const call = vi.fn(async (_channel: string, endpoint: string, payload: { state?: ReturnType<typeof envelope> }) => {
      if (endpoint === 'load') return { ok: true, value: structuredClone(disk) }
      if ('favoriteSessionIds' in payload.state!) {
        return { ok: false, error: { message: 'dsh-enhanced-workspace: envelope validation rejected the save' } }
      }
      disk = structuredClone(payload.state!)
      return { ok: true, value: null }
    })
    const state = envelope()
    state.favoriteSessionIds = ['session:one', 'session/two']
    await createPersistence(() => handle(call)).save(state)
    expect(localStorage.getItem(PERSISTENCE_LOCAL_FALLBACK_KEY)).toBeNull()
    const refreshed = await createPersistence(() => handle(call)).load()
    expect(refreshed?.favoriteSessionIds).toEqual(state.favoriteSessionIds)
    expect(refreshed?.groupExpansion).toEqual(state.groupExpansion)
    refreshed!.favoriteSessionIds = []
    await createPersistence(() => handle(call)).save(refreshed!)
    expect((await createPersistence(() => handle(call)).load())?.favoriteSessionIds ?? []).toEqual([])
  })

  it('rejects disk/transport failures instead of claiming a local fallback was saved', async () => {
    const call = vi.fn(async () => ({ ok: false, error: { message: 'disk read-only' } }))
    await expect(createPersistence(() => handle(call)).save(envelope())).rejects.toThrow('disk read-only')
    expect(call).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(PERSISTENCE_LOCAL_FALLBACK_KEY)).toBeNull()
  })
})

describe('durable TODO and favorite compatibility', () => {
  const favoritePrefix = '__enhanced_workspace_session_favorite__:'
  const todoPrefix = '__enhanced_workspace_session_todo__:'
  const rejected = { ok: false, error: { message: 'dsh-enhanced-workspace: envelope validation rejected the save' } }

  it.each(['pre-favorites', 'favorites-only'])('round-trips both memberships through a %s host and upgrades to standard fields', async generation => {
    let disk = envelope()
    let upgraded = false
    const call = vi.fn(async (_channel: string, endpoint: string, payload: { state?: ReturnType<typeof envelope> }) => {
      if (endpoint === 'load') return { ok: true, value: structuredClone(disk) }
      if (!upgraded && ('todoSessionIds' in payload.state! || (generation === 'pre-favorites' && 'favoriteSessionIds' in payload.state!))) return rejected
      disk = structuredClone(payload.state!)
      return { ok: true, value: null }
    })
    const persistence = createPersistence(() => handle(call))
    const state = envelope()
    state.favoriteSessionIds = ['favorite', 'shared']
    state.todoSessionIds = ['todo:one', 'shared', 'todo/two']
    state.groupExpansion = { w1: true, 'recent:w1': false }
    await persistence.save(state)
    expect(disk).not.toHaveProperty('todoSessionIds')
    expect(disk).not.toHaveProperty('favoriteSessionIds')
    expect(disk.groupExpansion[favoritePrefix + 'favorite']).toBe(true)
    expect(disk.groupExpansion[todoPrefix + 'todo:one']).toBe(true)
    const loaded = (await persistence.load())!
    expect(loaded.favoriteSessionIds).toEqual(state.favoriteSessionIds)
    expect(loaded.todoSessionIds).toEqual(state.todoSessionIds)
    expect(loaded.groupExpansion).toEqual(state.groupExpansion)
    loaded.todoSessionIds = []
    await persistence.save(loaded)
    expect((await persistence.load())?.favoriteSessionIds).toEqual(state.favoriteSessionIds)
    expect((await persistence.load())?.todoSessionIds).toEqual([])
    upgraded = true
    await persistence.save((await persistence.load())!)
    expect(disk.favoriteSessionIds).toEqual(state.favoriteSessionIds)
    expect(disk.todoSessionIds).toEqual([])
    expect(disk.groupExpansion).toEqual(state.groupExpansion)
    expect(localStorage.getItem(PERSISTENCE_LOCAL_FALLBACK_KEY)).toBeNull()
  })

  it('decodes existing favorite-only wire data without losing favorites when adding TODO', async () => {
    const disk = envelope()
    delete disk.favoriteSessionIds
    delete disk.todoSessionIds
    disk.groupExpansion = { [favoritePrefix + 'saved']: true, [todoPrefix + 'inactive']: false, w1: true }
    const call = vi.fn(async () => ({ ok: true, value: disk }))
    const loaded = (await createPersistence(() => handle(call)).load())!
    expect(loaded.favoriteSessionIds).toEqual(['saved'])
    expect(loaded.todoSessionIds).toEqual([])
    expect(loaded.groupExpansion).toEqual({ w1: true })
    expect(disk.groupExpansion).toHaveProperty(todoPrefix + 'inactive', false)
  })

  it('preserves existing wire favorites when directly saving TODO on an old envelope', async () => {
    const state = envelope()
    delete state.favoriteSessionIds
    state.todoSessionIds = ['new-todo']
    state.groupExpansion = { [favoritePrefix + 'existing']: true, w1: false }
    const call = vi.fn().mockResolvedValueOnce(rejected).mockResolvedValueOnce({ ok: true, value: null })
    await createPersistence(() => handle(call)).save(state)
    const saved = call.mock.calls[1]![2].state
    expect(saved.groupExpansion).toEqual({ [favoritePrefix + 'existing']: true, [todoPrefix + 'new-todo']: true, w1: false })
    expect(state.groupExpansion).toEqual({ [favoritePrefix + 'existing']: true, w1: false })
  })

  it('decodes compatibility memberships during confirmed-empty-host local migration', async () => {
    const state = envelope()
    delete state.favoriteSessionIds
    delete state.todoSessionIds
    state.groupExpansion = { [favoritePrefix + 'favorite']: true, [todoPrefix + 'todo']: true }
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, JSON.stringify(state))
    const persistence = createPersistence(() => handle(vi.fn(async () => ({ ok: true, value: null }))))
    const loaded = await persistence.load()
    expect(loaded?.favoriteSessionIds).toEqual(['favorite'])
    expect(loaded?.todoSessionIds).toEqual(['todo'])
    expect(loaded?.groupExpansion).toEqual({})
  })

  it('keeps explicit standard fields authoritative and cleans all reserved keys including false entries', async () => {
    const disk = envelope()
    disk.favoriteSessionIds = []
    disk.todoSessionIds = ['standard']
    disk.groupExpansion = { [favoritePrefix + 'stale']: true, [todoPrefix + 'stale']: true, [todoPrefix + 'false']: false, w1: true }
    const loaded = await createPersistence(() => handle(vi.fn(async () => ({ ok: true, value: disk })))).load()
    expect(loaded?.favoriteSessionIds).toEqual([])
    expect(loaded?.todoSessionIds).toEqual(['standard'])
    expect(loaded?.groupExpansion).toEqual({ w1: true })
  })

  it('rejects malformed TODO/favorite accounts before compatibility could hide validation failures', async () => {
    const call = vi.fn(async () => rejected)
    for (const key of ['favoriteSessionIds', 'todoSessionIds'] as const) {
      for (const invalid of [['s1', 's1'], ['s1', 1], null]) {
        const state = { ...envelope(), [key]: invalid }
        await expect(createPersistence(() => handle(call)).save(state as ReturnType<typeof envelope>)).rejects.toThrow('Invalid workspace envelope save')
      }
    }
    expect(call).not.toHaveBeenCalled()
  })

  it.each(['disk failed', 'dsh-enhanced-workspace: envelope validation rejected the save'])('propagates fallback rejection: %s', async message => {
    const call = vi.fn().mockResolvedValueOnce(rejected).mockResolvedValueOnce({ ok: false, error: { message } })
    await expect(createPersistence(() => handle(call)).save(envelope())).rejects.toThrow(message)
    expect(call).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(PERSISTENCE_LOCAL_FALLBACK_KEY)).toBeNull()
  })

  it('does not retry thrown transport failures or inexact validation messages', async () => {
    const thrown = vi.fn(async () => { throw new Error('transport failed') })
    await expect(createPersistence(() => handle(thrown)).save(envelope())).rejects.toThrow('transport failed')
    expect(thrown).toHaveBeenCalledTimes(1)
    const inexact = vi.fn(async () => ({ ok: false, error: { message: 'validation rejected' } }))
    await expect(createPersistence(() => handle(inexact)).save(envelope())).rejects.toThrow('validation rejected')
    expect(inexact).toHaveBeenCalledTimes(1)
  })
})

describe('durable archived-session filter across a running host upgrade', () => {
  const filterPrefix = '__enhanced_workspace_archived_filter__:'
  const rejected = { ok: false, error: { message: 'dsh-enhanced-workspace: envelope validation rejected the save' } }

  it('round-trips through an old exact-key host and upgrades to the standard field', async () => {
    let disk = envelope()
    let upgraded = false
    const call = vi.fn(async (_channel: string, endpoint: string, payload: { state?: ReturnType<typeof envelope> }) => {
      if (endpoint === 'load') return { ok: true, value: structuredClone(disk) }
      if (!upgraded && 'archivedFilter' in payload.state!) return rejected
      disk = structuredClone(payload.state!)
      return { ok: true, value: null }
    })
    const persistence = createPersistence(() => handle(call))
    const state = envelope()
    state.archivedFilter = 'show'
    state.groupExpansion = { w1: true }
    await persistence.save(state)
    expect(disk).not.toHaveProperty('archivedFilter')
    expect(disk.groupExpansion).toEqual({ w1: true, [filterPrefix + 'show']: true })
    const loaded = (await persistence.load())!
    expect(loaded.archivedFilter).toBe('show')
    expect(loaded.groupExpansion).toEqual({ w1: true })
    upgraded = true
    await persistence.save(loaded)
    expect(disk.archivedFilter).toBe('show')
    expect(disk.groupExpansion).toEqual({ w1: true })
  })

  it('strips the always-present default field for an old host without encoding a key', async () => {
    let disk = envelope()
    const call = vi.fn(async (_channel: string, endpoint: string, payload: { state?: ReturnType<typeof envelope> }) => {
      if (endpoint === 'load') return { ok: true, value: structuredClone(disk) }
      if ('archivedFilter' in payload.state!) return rejected
      disk = structuredClone(payload.state!)
      return { ok: true, value: null }
    })
    const persistence = createPersistence(() => handle(call))
    const state = envelope()
    expect(state.archivedFilter).toBe('default')
    await persistence.save(state)
    expect(call).toHaveBeenCalledTimes(2)
    expect(disk).not.toHaveProperty('archivedFilter')
    expect(Object.keys(disk.groupExpansion)).toEqual([])
    // The field stays absent on disk (the legacy read fallback is the default).
    expect((await persistence.load())?.archivedFilter ?? 'default').toBe('default')
  })
})

describe('authoritative persistence reads', () => {
  it.each([
    ['transport failure', () => Promise.reject(new Error('offline'))],
    ['RPC rejection', async () => ({ ok: false, error: { message: 'unavailable' } })],
    ['invalid payload', async () => ({ ok: true, value: {} })],
    ['missing payload', async () => ({ ok: true })],
  ])('rejects %s even when a valid older fallback exists', async (_name, response) => {
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, JSON.stringify(envelope()))
    const persistence = createPersistence(() => handle(vi.fn(response)))
    await expect(persistence.load()).rejects.toThrow()
  })

  it('resolves the connection for each operation, and rejects an absent service', async () => {
    let connection: ConnectionHandle | undefined
    const persistence = createPersistence(() => connection)
    await expect(persistence.load()).rejects.toThrow('Connection unavailable')
    const saved = envelope()
    connection = handle(vi.fn(async () => ({ ok: true, value: saved })))
    await expect(persistence.load()).resolves.toEqual(saved)
  })

  it('prefers the host envelope over a local fallback', async () => {
    const saved = envelope()
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, '{broken')
    const persistence = createPersistence(() => handle(vi.fn(async () => ({ ok: true, value: saved }))))
    await expect(persistence.load()).resolves.toEqual(saved)
  })

  it('returns null only for confirmed empty host and local storage', async () => {
    const persistence = createPersistence(() => handle(vi.fn(async () => ({ ok: true, value: null }))))
    await expect(persistence.load()).resolves.toBeNull()
    const saved = envelope()
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, JSON.stringify(saved))
    await expect(persistence.load()).resolves.toEqual(saved)
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, '{broken')
    await expect(persistence.load()).rejects.toThrow()
    localStorage.setItem(PERSISTENCE_LOCAL_FALLBACK_KEY, '{}')
    await expect(persistence.load()).rejects.toThrow('Invalid fallback')
  })
})

describe('durable work root compatibility', () => {
  const workRootPrefix = '__enhanced_workspace_work_root__:'
  const rejected = { ok: false, error: { message: 'dsh-enhanced-workspace: envelope validation rejected the save' } }

  it('round-trips workRoot through an older exact-key host and upgrades to the standard field', async () => {
    let disk = envelope()
    let upgraded = false
    const call = vi.fn(async (_channel: string, endpoint: string, payload: { state?: ReturnType<typeof envelope> }) => {
      if (endpoint === 'load') return { ok: true, value: structuredClone(disk) }
      if (!upgraded && 'workRoot' in payload.state!) return rejected
      disk = structuredClone(payload.state!)
      return { ok: true, value: null }
    })
    const persistence = createPersistence(() => handle(call))
    const state = envelope()
    state.workRoot = '/Users/me/Documents/deepseek-harness/default-workspace'
    await persistence.save(state)
    expect(disk).not.toHaveProperty('workRoot')
    expect(disk.groupExpansion[workRootPrefix + state.workRoot]).toBe(true)
    const loaded = (await persistence.load())!
    expect(loaded.workRoot).toBe(state.workRoot)
    expect(loaded.groupExpansion).toEqual(state.groupExpansion)
    upgraded = true
    await persistence.save(loaded)
    expect(disk.workRoot).toBe(state.workRoot)
    expect(disk.groupExpansion).toEqual(state.groupExpansion)
  })
})
