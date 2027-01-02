import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'
import { emptyLayoutEnvelope } from '../src/host/layout-service.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('host layout RPC', () => {
  it('serves revisioned load/save/wait and refuses the legacy wholesale save', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-layout-rpc-'))
    roots.push(root)
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = root
    let handler: ((endpoint: string, payload: unknown) => Promise<any>) | undefined
    const groups: any[] = []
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
        if (name === 'tools') {
          return {
            register: vi.fn(() => () => {}),
            registerGroup: vi.fn((group: any) => {
              groups.push(group)
              return () => {}
            }),
          }
        }
        return undefined
      },
      logger: { warn: () => {} },
      on: () => () => {},
    }
    try {
      apply(ctx as never)
      expect(handler).toBeDefined()
      expect(groups).toHaveLength(1)
      expect(await handler!('layout/load', {})).toEqual({
        ok: true,
        value: { revision: 0, envelope: null },
      })
      const envelope = emptyLayoutEnvelope()
      const saved = await handler!('layout/save', { state: envelope, expectedRevision: 0 })
      expect(saved).toMatchObject({ ok: true, value: { applied: true, revision: 1 } })
      const stale = await handler!('layout/save', { state: envelope, expectedRevision: 0 })
      expect(stale).toMatchObject({ ok: true, value: { applied: false, revision: 1 } })
      const waited = await handler!('layout/wait', { sinceRevision: 1, timeoutMs: 5 })
      expect(waited).toMatchObject({ ok: true, value: { revision: 1 } })
      const legacy = await handler!('save', { state: envelope })
      expect(legacy).toMatchObject({ ok: false })
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  })
})
