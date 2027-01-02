import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LayoutService, emptyLayoutEnvelope } from '../src/host/layout-service.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function filePath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-layout-service-'))
  roots.push(root)
  return join(root, 'layout.json')
}

describe('LayoutService', () => {
  it('serves an empty snapshot until the first save, then persists atomically', async () => {
    const file = await filePath()
    const service = new LayoutService(file)
    expect(await service.snapshot()).toEqual({ revision: 0, envelope: null })
    const envelope = emptyLayoutEnvelope()
    envelope.folders.root.children = [{ kind: 'workspace', id: 'w1' }]
    const saved = await service.saveFromClient(envelope, 0)
    expect(saved).toMatchObject({ applied: true, revision: 1 })
    expect(JSON.parse(await readFile(file, 'utf8')).folders.root.children).toEqual([{ kind: 'workspace', id: 'w1' }])
    expect(await service.snapshot()).toMatchObject({ revision: 1, envelope: { folders: { root: { children: [{ kind: 'workspace', id: 'w1' }] } } } })
  })

  it('rejects a stale browser save without writing and returns the current snapshot', async () => {
    const file = await filePath()
    const service = new LayoutService(file)
    const first = emptyLayoutEnvelope()
    await service.saveFromClient(first, 0)
    const second = emptyLayoutEnvelope()
    second.favoriteSessionIds = ['s1']
    const stale = await service.saveFromClient(second, 0)
    expect(stale).toMatchObject({ applied: false, revision: 1 })
    expect((await service.snapshot()).envelope?.favoriteSessionIds).toEqual([])
    const applied = await service.saveFromClient(second, 1)
    expect(applied).toMatchObject({ applied: true, revision: 2 })
  })

  it('serializes in-process mutations and wakes waiters', async () => {
    const file = await filePath()
    const service = new LayoutService(file)
    const waiting = service.wait(0, 5_000)
    const mutation = await service.mutate((draft) => {
      draft.favoriteSessionIds = ['s1']
    })
    expect(mutation.revision).toBe(1)
    await expect(waiting).resolves.toMatchObject({ revision: 1 })
    const next = await service.wait(1, 10)
    expect(next.revision).toBe(1)
    expect(next.envelope?.favoriteSessionIds).toEqual(['s1'])
  })

  it('does not advance the revision when a mutation or write fails', async () => {
    const file = await filePath()
    const service = new LayoutService(file)
    await expect(service.mutate(() => {
      throw new Error('boom')
    })).rejects.toThrow('boom')
    expect(await service.snapshot()).toEqual({ revision: 0, envelope: null })
    await expect(service.saveFromClient({ broken: true }, 0)).rejects.toThrow('validation rejected')
    expect(await service.snapshot()).toEqual({ revision: 0, envelope: null })
  })

  it('closes writes after an unreadable existing envelope', async () => {
    const file = await filePath()
    await writeFile(file, '{broken', 'utf8')
    const service = new LayoutService(file)
    await expect(service.snapshot()).rejects.toThrow()
    await expect(service.mutate(() => undefined)).rejects.toThrow()
    await expect(service.saveFromClient(emptyLayoutEnvelope(), 0)).rejects.toThrow()
  })
})
