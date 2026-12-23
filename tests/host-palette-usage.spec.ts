import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import {
  PALETTE_USAGE_LOAD_ENDPOINT,
  PALETTE_USAGE_RECORD_ENDPOINT,
} from '../src/shared/palette-usage.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('host palette usage RPC', () => {
  it('serves load and record through the plugin channel and validates ids', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-palette-usage-rpc-'))
    roots.push(root)
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = root
    let handler: ((endpoint: string, payload: unknown) => Promise<{ ok: boolean; value?: unknown }>) | undefined
    const ctx = {
      get: (name: string) => name === 'connection' ? {
        rpc: {
          handle: (_channel: string, callback: typeof handler) => {
            handler = callback
            return () => {}
          },
        },
      } : undefined,
      logger: { warn: () => {} },
      on: () => () => {},
    }
    try {
      apply(ctx as never)
      expect(handler).toBeDefined()
      expect(await handler!(PALETTE_USAGE_LOAD_ENDPOINT, {})).toEqual({
        ok: true,
        value: { version: 1, entries: [] },
      })
      const recorded = await handler!(PALETTE_USAGE_RECORD_ENDPOINT, { id: 'workspace-a' })
      expect(recorded).toMatchObject({
        ok: true,
        value: { version: 1, entries: [{ id: 'workspace-a' }] },
      })
      const loaded = await handler!(PALETTE_USAGE_LOAD_ENDPOINT, {})
      expect(loaded).toMatchObject({
        ok: true,
        value: { version: 1, entries: [{ id: 'workspace-a' }] },
      })
      expect(await handler!(PALETTE_USAGE_RECORD_ENDPOINT, { id: '' })).toMatchObject({ ok: false })
      expect(await handler!(PALETTE_USAGE_RECORD_ENDPOINT, {})).toMatchObject({ ok: false })
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  })
})
