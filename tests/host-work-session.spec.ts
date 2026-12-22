import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  prepareWorkSessionDirectory,
  workSessionDate,
  workSessionTitle,
} from '../src/host/work-session.ts'
import { isWorkSessionSessionId } from '../src/shared/work-session.ts'
import { apply } from '../src/index.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('host work-session directory preparation', () => {
  it('formats the Host-local date and HH:mm title', () => {
    const now = new Date(2026, 11, 22, 9, 5, 0)
    expect(workSessionDate(now)).toBe('2026-12-22')
    expect(workSessionTitle(now)).toBe('09:05')
  })

  it('creates <root>/<date>/<sessionId> and returns the canonical paths', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'dsh-work-session-'))
    roots.push(parent)
    const root = join(parent, 'root')
    const now = new Date(2026, 11, 22, 15, 49, 0)
    const prepared = await prepareWorkSessionDirectory(
      { root, sessionId: 'session-abc' },
      now,
    )
    expect(prepared.date).toBe('2026-12-22')
    expect(prepared.title).toBe('15:49')
    expect(prepared.path).toBe(join(prepared.root, '2026-12-22', 'session-abc'))
    expect((await stat(prepared.path)).isDirectory()).toBe(true)
    // Idempotent: a repeated request reuses the same directory.
    const again = await prepareWorkSessionDirectory({ root, sessionId: 'session-abc' }, now)
    expect(again.path).toBe(prepared.path)
  })

  it('rejects relative roots and unsafe session ids', async () => {
    await expect(prepareWorkSessionDirectory({ root: 'relative/root', sessionId: 'session-abc' }))
      .rejects.toThrow('fully qualified')
    for (const sessionId of ['', '.', '..', '../escape', 'a/b', 'a\\b', 'a b']) {
      expect(isWorkSessionSessionId(sessionId), sessionId).toBe(false)
      await expect(prepareWorkSessionDirectory({ root: join(tmpdir(), 'dsh-work-session-x'), sessionId }))
        .rejects.toThrow('one safe path segment')
    }
  })

  it('accepts only registered Workspace paths at the Host RPC boundary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-work-session-rpc-'))
    roots.push(root)
    let handler: ((endpoint: string, payload: unknown) => Promise<{ ok: boolean }>) | undefined
    const ctx = {
      get: (name: string) => {
        if (name === 'connection') {
          return {
            rpc: {
              handle: (_channel: string, callback: typeof handler) => {
                handler = callback
                return () => {}
              },
            },
          }
        }
        if (name === 'workspaceRegistry') return { list: () => [{ path: root }] }
        return undefined
      },
      logger: { warn: () => {} },
      on: () => () => {},
    }
    apply(ctx as never)
    expect(handler).toBeDefined()
    const accepted = await handler!('work-session/prepare', { root, sessionId: 'session-abc' })
    expect(accepted.ok).toBe(true)
    const rejected = await handler!('work-session/prepare', { root: join(root, 'unregistered'), sessionId: 'session-abc' })
    expect(rejected.ok).toBe(false)
  })
})
