import { describe, expect, it, vi } from 'vitest'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { PERSISTENCE_CHANNEL } from '../src/shared/persistence.ts'
import {
  MAX_SESSION_KILL_IDS,
  SESSION_KILL_ENDPOINT,
  isSessionKillRequest,
  isSessionKillValue,
} from '../src/shared/session-kill.ts'
import {
  SessionKillError,
  SessionKillUnavailableError,
  createSessionKiller,
} from '../src/client/session-kill.ts'

describe('session-kill wire validation', () => {
  it('accepts bounded non-empty session id lists', () => {
    expect(isSessionKillRequest({ sessionIds: ['s1', 's2'] })).toBe(true)
    expect(isSessionKillRequest({ sessionIds: [] })).toBe(true)
    expect(isSessionKillRequest({ sessionIds: [''] })).toBe(false)
    expect(isSessionKillRequest({ sessionIds: ['s1', 2] })).toBe(false)
    expect(isSessionKillRequest({ sessionIds: new Array(MAX_SESSION_KILL_IDS + 1).fill('s1') })).toBe(false)
    expect(isSessionKillRequest({ sessionIds: 's1' })).toBe(false)
    expect(isSessionKillRequest(null)).toBe(false)
  })

  it('accepts the Host outcome shape', () => {
    expect(isSessionKillValue({ killed: ['s1'], remaining: [] })).toBe(true)
    expect(isSessionKillValue({
      killed: [],
      remaining: [{ sessionId: 's1', reason: 'live' }],
    })).toBe(true)
    expect(isSessionKillValue({ killed: [1], remaining: [] })).toBe(false)
    expect(isSessionKillValue({ killed: [], remaining: [{ sessionId: 's1' }] })).toBe(false)
    expect(isSessionKillValue({ killed: [] })).toBe(false)
  })
})

describe('createSessionKiller', () => {
  it('calls the Host endpoint on the plugin channel and resolves when nothing remains', async () => {
    const call = vi.fn(async () => ({ ok: true as const, value: { killed: ['s1'], remaining: [] } }))
    const connection = { rpc: { call } } as unknown as ConnectionHandle
    const kill = createSessionKiller(() => connection)
    await kill(['s1'])
    expect(call).toHaveBeenCalledWith(PERSISTENCE_CHANNEL, SESSION_KILL_ENDPOINT, { sessionIds: ['s1'] })
  })

  it('skips the RPC for an empty list', async () => {
    const call = vi.fn()
    const connection = { rpc: { call } } as unknown as ConnectionHandle
    await createSessionKiller(() => connection)([])
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects with the remaining sessions when the Host could not release all of them', async () => {
    const connection = {
      rpc: {
        call: vi.fn(async () => ({
          ok: true as const,
          value: { killed: [], remaining: [{ sessionId: 's1', reason: 'live' }] },
        })),
      },
    } as unknown as ConnectionHandle
    await expect(createSessionKiller(() => connection)(['s1'])).rejects.toBeInstanceOf(SessionKillError)
  })

  it('rejects as unavailable when the Host half predates the endpoint or the factory switch', async () => {
    const unknownEndpoint = {
      rpc: {
        call: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'internal', message: 'dsh-enhanced-workspace: unknown endpoint "workspace/kill-sessions"', details: {} },
        })),
      },
    } as unknown as ConnectionHandle
    await expect(createSessionKiller(() => unknownEndpoint)(['s1']))
      .rejects.toBeInstanceOf(SessionKillUnavailableError)

    const unsupported = {
      rpc: {
        call: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'internal', message: 'unsupported', details: { reason: 'unsupported' } },
        })),
      },
    } as unknown as ConnectionHandle
    await expect(createSessionKiller(() => unsupported)(['s1']))
      .rejects.toBeInstanceOf(SessionKillUnavailableError)
  })

  it('rejects a malformed reply and a missing connection', async () => {
    const malformed = {
      rpc: { call: vi.fn(async () => ({ ok: true as const, value: { killed: 's1' } })) },
    } as unknown as ConnectionHandle
    await expect(createSessionKiller(() => malformed)(['s1'])).rejects.toBeInstanceOf(TypeError)
    await expect(createSessionKiller(() => undefined)(['s1'])).rejects.toThrow('Connection unavailable')
  })
})
