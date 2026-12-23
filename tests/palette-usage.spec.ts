import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PALETTE_USAGE_DAY_MS,
  PALETTE_USAGE_MAX_DAILY_COUNT,
  PALETTE_USAGE_MAX_ENTRIES,
  emptyPaletteUsage,
  isPaletteUsageId,
  paletteUsageLastUsed,
  paletteUsageScore,
  parsePaletteUsage,
  recordPaletteUsage,
  type PaletteUsageSnapshot,
} from '../src/shared/palette-usage.ts'
import { createPaletteUsageFile, paletteUsageFilePath } from '../src/host/palette-usage.ts'

const DAY = PALETTE_USAGE_DAY_MS
const NOW = Date.UTC(2026, 11, 23, 9, 0, 0)
const TODAY = Math.floor(NOW / DAY)
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('workspace palette usage model', () => {
  it('records daily counts, updates last-used and decays with a seven-day half-life', () => {
    let snapshot = emptyPaletteUsage()
    snapshot = recordPaletteUsage(snapshot, 'a', NOW)
    snapshot = recordPaletteUsage(snapshot, 'a', NOW + 1000)
    snapshot = recordPaletteUsage(snapshot, 'b', NOW + 1000)
    expect(paletteUsageScore(snapshot, 'a', NOW)).toBe(2)
    expect(paletteUsageScore(snapshot, 'b', NOW)).toBe(1)
    expect(paletteUsageLastUsed(snapshot, 'a')).toBe(NOW + 1000)
    expect(paletteUsageScore(snapshot, 'a', NOW + 7 * DAY)).toBeCloseTo(1, 6)
    expect(paletteUsageScore(snapshot, 'b', NOW + 7 * DAY)).toBeCloseTo(0.5, 6)
    expect(paletteUsageScore(snapshot, 'missing', NOW)).toBe(0)
    expect(paletteUsageLastUsed(snapshot, 'missing')).toBe(0)
  })

  it('prunes expired days, caps history and never mutates the input', () => {
    let old = emptyPaletteUsage()
    old = recordPaletteUsage(old, 'old', NOW - 40 * DAY)
    const next = recordPaletteUsage(old, 'new', NOW)
    expect(next.entries.map(entry => entry.id)).toEqual(['new'])
    expect(old.entries.map(entry => entry.id)).toEqual(['old'])

    let many = emptyPaletteUsage()
    for (let index = 0; index < PALETTE_USAGE_MAX_ENTRIES + 5; index += 1) {
      many = recordPaletteUsage(many, `w${index}`, NOW + index)
    }
    expect(many.entries).toHaveLength(PALETTE_USAGE_MAX_ENTRIES)
    expect(many.entries[0]?.id).toBe(`w${PALETTE_USAGE_MAX_ENTRIES + 4}`)

    const maxed: PaletteUsageSnapshot = {
      version: 1,
      entries: [{ id: 'a', lastUsedAt: NOW, days: [{ day: TODAY, count: PALETTE_USAGE_MAX_DAILY_COUNT }] }],
    }
    expect(recordPaletteUsage(maxed, 'a', NOW).entries[0]?.days[0]?.count).toBe(PALETTE_USAGE_MAX_DAILY_COUNT)
  })

  it('validates persisted snapshots, drops malformed entries and merges duplicate days', () => {
    expect(parsePaletteUsage(null, NOW)).toBeNull()
    expect(parsePaletteUsage({ version: 2, entries: [] }, NOW)).toBeNull()
    expect(parsePaletteUsage({ version: 1, entries: 'bad' }, NOW)).toBeNull()
    const parsed = parsePaletteUsage({
      version: 1,
      entries: [
        { id: 'a', lastUsedAt: NOW, days: [{ day: TODAY, count: 2 }] },
        { id: 'b', days: [{ day: TODAY, count: 1 }] },
        { id: '', lastUsedAt: NOW, days: [{ day: TODAY, count: 1 }] },
        { id: 'expired', lastUsedAt: NOW, days: [{ day: TODAY - 40, count: 1 }] },
        { id: 'future', lastUsedAt: NOW, days: [{ day: TODAY + 1, count: 1 }] },
        { id: 'd', lastUsedAt: NOW - 1000, days: [
          { day: TODAY, count: 1 },
          { day: TODAY, count: 2 },
          { day: 'bad', count: 1 },
        ] },
      ],
    }, NOW)
    expect(parsed).not.toBeNull()
    const byId = new Map(parsed!.entries.map(entry => [entry.id, entry]))
    expect(byId.get('a')?.days).toEqual([{ day: TODAY, count: 2 }])
    expect(byId.get('b')?.lastUsedAt).toBe(TODAY * DAY)
    expect(byId.get('d')?.days).toEqual([{ day: TODAY, count: 3 }])
    expect(byId.has('expired')).toBe(false)
    expect(byId.has('future')).toBe(false)
    expect(byId.has('')).toBe(false)
    expect(parsed!.entries[0]?.id).toBe('a')
  })

  it('accepts only bounded non-empty identities', () => {
    expect(isPaletteUsageId('workspace-id')).toBe(true)
    expect(isPaletteUsageId('')).toBe(false)
    expect(isPaletteUsageId('x'.repeat(513))).toBe(false)
    expect(isPaletteUsageId(42)).toBe(false)
  })
})

describe('host workspace palette usage file', () => {
  it('serializes read-modify-write requests and round-trips through the storages directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-palette-usage-'))
    roots.push(root)
    const file = paletteUsageFilePath(root)
    let clock = NOW
    const store = createPaletteUsageFile(file, { now: () => clock, log: () => {} })
    expect(await store.load()).toEqual(emptyPaletteUsage())
    await store.record('a')
    clock = NOW + 1000
    await store.record('b')
    clock = NOW + 2000
    await store.record('c')
    clock = NOW + 3000
    await Promise.all([store.record('a'), store.record('a'), store.record('b')])
    const snapshot = await store.load()
    expect(snapshot.entries.map(entry => entry.id)).toEqual(['a', 'b', 'c'])
    const counts = Object.fromEntries(snapshot.entries.map(entry => [
      entry.id, entry.days.reduce((sum, day) => sum + day.count, 0),
    ]))
    expect(counts).toEqual({ a: 3, b: 2, c: 1 })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(snapshot)
  })

  it('rejects an unreadable history on load and repairs it on the next successful record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-palette-usage-'))
    roots.push(root)
    const file = paletteUsageFilePath(root)
    await mkdir(join(root, 'storages'), { recursive: true })
    await writeFile(file, '{not json')
    const warn = vi.fn()
    const store = createPaletteUsageFile(file, { now: () => NOW, log: warn })
    await expect(store.load()).rejects.toThrow()
    const recovered = await store.record('z')
    expect(recovered.entries.map(entry => entry.id)).toEqual(['z'])
    expect(warn).toHaveBeenCalledOnce()
    await expect(store.record('')).rejects.toThrow('invalid palette usage id')
  })
})
