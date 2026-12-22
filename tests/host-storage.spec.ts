/**
 * Unit spec of the host-side durable envelope (src/host/storage.ts): the
 * strict structural validation a client write must pass before it touches
 * the envelope file, the atomic file round-trip, and the DSH-home
 * resolution. Pure node environment — no jsdom, no DSH boot.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MAX_FOLDER_DEPTH,
  envelopeByteSize,
  envelopeFilePath,
  readEnvelopeFile,
  resolveDshHome,
  validateEnvelope,
  writeEnvelopeFile,
  type PersistedEnvelope,
  type PersistedFolderRecord,
} from '../src/host/storage.ts'

const HOME = '/Users/tester'
const ROOT_RECORD: PersistedFolderRecord = {
  folderId: 'root',
  name: 'Root',
  parentFolderId: null,
  children: [
    { kind: 'folder', id: 'f1' },
    { kind: 'workspace', id: 'w0' },
  ],
  createdAt: '0',
  updatedAt: '0',
}

/** One structurally valid envelope: root + two nested folders + typed maps. */
function validEnvelope(): PersistedEnvelope {
  return {
    folders: {
      root: ROOT_RECORD,
      f1: {
        folderId: 'f1',
        name: '团队',
        parentFolderId: 'root',
        children: [
          { kind: 'folder', id: 'f2' },
          { kind: 'workspace', id: 'w1' },
        ],
        createdAt: '2026-09-04T00:00:00.000Z',
        updatedAt: '2026-09-04T00:00:00.000Z',
      },
      f2: {
        folderId: 'f2',
        name: '产品',
        parentFolderId: 'f1',
        children: [{ kind: 'workspace', id: 'w2' }],
        createdAt: '2026-09-04T00:00:00.000Z',
        updatedAt: '2026-09-04T00:00:00.000Z',
      },
    },
    folderExpansion: { f1: true, 'f2': false, dead: true },
    recentTouchById: { w1: 1788514153563 },
    groupBy: 'workspace',
    orderBy: 'manual',
    groupExpansion: { w1: true, 'recent:w1': true },
    sessionOrderByAccount: { w1: ['s1', 's2'], __flat_session_order__: [] },
    sessionUpdatedAtByAccount: { w1: { s1: 1, s2: 2 } },
  }
}

/** Rewrite a unified-shape record onto the legacy two-account shape. */
function toLegacy(record: { children?: Array<{ kind: 'folder' | 'workspace'; id: string }> }): Record<string, unknown> {
  const pf = (record.children ?? []).filter(child => child.kind === 'folder').map(child => child.id)
  const pw = (record.children ?? []).filter(child => child.kind === 'workspace').map(child => child.id)
  return {
    ...record,
    folderIds: pf,
    workspaceIds: pw,
    children: undefined,
  }
}

/** Deep-clone so tests can mutate a fixture without cross-test bleed. */
function envelope(): PersistedEnvelope {
  return structuredClone(validEnvelope())
}

describe('completion acknowledgement envelope validation', () => {
  it('accepts legacy envelopes and finite session revision maps on host and client', async () => {
    const { isPersistedViewState, restoredState } = await import('../src/client/model.ts')
    const legacy = envelope()
    expect(validateEnvelope(legacy)).toBe(true)
    expect(isPersistedViewState(legacy)).toBe(true)
    expect(restoredState(legacy, [], '0').completionReadAtById).toEqual({})
    const current = { ...legacy, completionReadAtById: { s1: 0, s2: 12345 } }
    expect(validateEnvelope(current)).toBe(true)
    expect(isPersistedViewState(current)).toBe(true)
    const restored = restoredState(current, [], '0')
    expect(restored.completionReadAtById).toEqual(current.completionReadAtById)
    expect(restored.completionReadAtById).not.toBe(current.completionReadAtById)
  })

  it.each([null, undefined, [], 'bad', { s1: '100' }, { s1: NaN }, { s1: Infinity }, { s1: -Infinity }])(
    'rejects malformed completion revision map %j at both validation boundaries',
    async completionReadAtById => {
      const { isPersistedViewState } = await import('../src/client/model.ts')
      const candidate = { ...envelope(), completionReadAtById }
      expect(validateEnvelope(candidate)).toBe(false)
      expect(isPersistedViewState(candidate)).toBe(false)
    },
  )
})

let scratch: string | undefined

afterEach(async () => {
  if (scratch !== undefined) {
    await rm(scratch, { recursive: true, force: true })
    scratch = undefined
  }
})

/** Fresh temp dir for file tests, tracked for cleanup. */
async function tempDir(): Promise<string> {
  scratch = await mkdtemp(join(tmpdir(), 'dsh-enhanced-workspace-storage-'))
  return scratch
}

describe('resolveDshHome', () => {
  it('defaults to ~/.dsh', () => {
    expect(resolveDshHome({}, HOME)).toBe(join(HOME, '.dsh'))
  })

  it('prefers a non-blank $DSH_HOME and expands ~ prefixes', () => {
    expect(resolveDshHome({ DSH_HOME: '/custom/home' }, HOME)).toBe(resolve('/custom/home'))
    expect(resolveDshHome({ DSH_HOME: '~/dev/dsh' }, HOME)).toBe(join(HOME, 'dev', 'dsh'))
    expect(resolveDshHome({ DSH_HOME: '~' }, HOME)).toBe(HOME)
  })

  it('treats a whitespace-only $DSH_HOME as unset', () => {
    expect(resolveDshHome({ DSH_HOME: '   ' }, HOME)).toBe(join(HOME, '.dsh'))
  })

  it('places the envelope file under the storages dir', () => {
    expect(envelopeFilePath(resolveDshHome({}, HOME))).toBe(join(HOME, '.dsh', 'storages', 'dsh-enhanced-workspace.json'))
  })
})

describe('validateEnvelope', () => {
  it('accepts a well-formed envelope', () => {
    expect(validateEnvelope(envelope())).toBe(true)
  })

  it('rejects non-objects and unknown / missing top-level keys', () => {
    expect(validateEnvelope(null)).toBe(false)
    expect(validateEnvelope(42)).toBe(false)
    expect(validateEnvelope({ ...envelope(), surprise: true })).toBe(false)
    const missing = envelope()
    delete (missing as Partial<PersistedEnvelope>).folders
    expect(validateEnvelope(missing)).toBe(false)
  })

  it('rejects the wrong groupBy / orderBy enums', () => {
    expect(validateEnvelope({ ...envelope(), groupBy: 'tree' })).toBe(false)
    expect(validateEnvelope({ ...envelope(), orderBy: 'alphabetical' })).toBe(false)
  })

  it('accepts the git-repo grouping mode', () => {
    expect(validateEnvelope({ ...envelope(), groupBy: 'repo' })).toBe(true)
    expect(validateEnvelope({ ...envelope(), groupBy: 'flat' })).toBe(true)
  })

  it('accepts the optional archived-session filter and nothing outside its union', () => {
    expect(validateEnvelope(envelope()), 'legacy envelopes omit the field').toBe(true)
    expect(validateEnvelope({ ...envelope(), archivedFilter: 'default' })).toBe(true)
    expect(validateEnvelope({ ...envelope(), archivedFilter: 'show' })).toBe(true)
    expect(validateEnvelope({ ...envelope(), archivedFilter: 'only' })).toBe(true)
    expect(validateEnvelope({ ...envelope(), archivedFilter: 'hidden' })).toBe(false)
    expect(validateEnvelope({ ...envelope(), archivedFilter: true })).toBe(false)
  })

  it('accepts the optional work root and rejects non-string / empty values at both boundaries', async () => {
    const { isPersistedViewState } = await import('../src/client/model.ts')
    const withRoot = { ...envelope(), workRoot: '/Users/tester/Documents/deepseek-harness/default-workspace' }
    expect(validateEnvelope(withRoot)).toBe(true)
    expect(isPersistedViewState(withRoot)).toBe(true)
    for (const workRoot of ['', 42, null, {}]) {
      const candidate = { ...envelope(), workRoot }
      expect(validateEnvelope(candidate)).toBe(false)
      expect(isPersistedViewState(candidate)).toBe(false)
    }
  })

  it('rejects a missing or mislinked root', () => {
    const orphan = envelope()
    delete orphan.folders.root
    expect(validateEnvelope(orphan)).toBe(false)
    const parentedRoot = envelope()
    parentedRoot.folders.root = { ...ROOT_RECORD, parentFolderId: 'f1' }
    expect(validateEnvelope(parentedRoot)).toBe(false)
  })

  it('rejects records whose id does not match their key or whose name is blank', () => {
    const mismatched = envelope()
    mismatched.folders.f1 = { ...mismatched.folders.f1!, folderId: 'other' }
    expect(validateEnvelope(mismatched)).toBe(false)
    const blank = envelope()
    blank.folders.f1 = { ...blank.folders.f1!, name: '  ' }
    expect(validateEnvelope(blank)).toBe(false)
  })

  it('rejects a child that does not exist, that names the wrong parent, or that the parent does not list', () => {
    const ghost = envelope()
    ghost.folders.f1 = { ...ghost.folders.f1!, children: [{ kind: 'folder', id: 'ghost' }] }
    expect(validateEnvelope(ghost)).toBe(false)
    const wrongParent = envelope()
    wrongParent.folders.f2 = { ...wrongParent.folders.f2!, parentFolderId: 'root' }
    expect(validateEnvelope(wrongParent)).toBe(false)
    // root does not list f1, but f1 claims root: both sides must agree.
    const unlisted = envelope()
    unlisted.folders.root = { ...unlisted.folders.root!, children: [{ kind: 'workspace', id: 'w0' }] }
    expect(validateEnvelope(unlisted)).toBe(false)
  })

  it('accepts a legacy two-account envelope (pre-upgrade files stay readable)', () => {
    const legacy = envelope()
    for (const [folderId, record] of Object.entries(legacy.folders)) {
      legacy.folders[folderId as keyof PersistedEnvelope['folders']] = toLegacy(record) as never
    }
    expect(validateEnvelope(legacy)).toBe(true)
  })

  it('rejects records mixing or missing both child-account shapes, and malformed children entries', () => {
    const mixed = envelope()
    mixed.folders.f1 = {
      ...mixed.folders.f1!,
      children: [],
      workspaceIds: ['w1'],
      folderIds: [],
    } as unknown as PersistedEnvelope['folders'][string]
    expect(validateEnvelope(mixed)).toBe(false)
    const none = envelope()
    delete (none.folders.f1 as Partial<PersistedEnvelope['folders'][string]>).children
    expect(validateEnvelope(none)).toBe(false)
    const anonymous = envelope()
    anonymous.folders.f1 = { ...anonymous.folders.f1!, children: [{ id: 'x' }] } as unknown as PersistedEnvelope['folders'][string]
    expect(validateEnvelope(anonymous)).toBe(false)
    const duplicated = envelope()
    duplicated.folders.f1 = {
      ...duplicated.folders.f1!,
      children: [
        { kind: 'folder', id: 'f2' },
        { kind: 'workspace', id: 'w1' },
        { kind: 'workspace', id: 'w1' },
      ],
    } as unknown as PersistedEnvelope['folders'][string]
    expect(validateEnvelope(duplicated)).toBe(false)
  })

  it('rejects a folder cycle', () => {
    const cycle = envelope()
    cycle.folders.root = { ...ROOT_RECORD, children: [{ kind: 'folder', id: 'f1' }] }
    cycle.folders.f1 = { ...cycle.folders.f1!, parentFolderId: 'f2', children: [{ kind: 'folder', id: 'f2' }] }
    cycle.folders.f2 = { ...cycle.folders.f2!, parentFolderId: 'f1', children: [{ kind: 'folder', id: 'f1' }] }
    expect(validateEnvelope(cycle)).toBe(false)
  })

  it('rejects nesting beyond the depth cap (a bidirectionally sound chain lets the walk reject)', () => {
    // Chain helper: root + `count` folders, every parent listing its child.
    const chain = (count: number): PersistedEnvelope => {
      const next = envelope()
      // The fixture tree's f1/f2 do not exist in the chain: drop them so
      // the bidirectional account checks pass and the walk decides.
      delete next.folders.f1
      delete next.folders.f2
      next.folders.root = { ...ROOT_RECORD, children: [{ kind: 'folder', id: 'd1' }] }
      for (let level = 1; level <= count; level++) {
        const id = `d${level}`
        next.folders[id as keyof PersistedEnvelope['folders']] = {
          folderId: id,
          name: `lvl-${level}`,
          parentFolderId: level === 1 ? 'root' : `d${level - 1}`,
          children: level === count ? [] : [{ kind: 'folder', id: `d${level + 1}` }],
          createdAt: '0',
          updatedAt: '0',
        } as PersistedEnvelope['folders'][string]
      }
      return next
    }
    // Root + 5 folders = depth 6 (the cap, root included): accepted.
    expect(validateEnvelope(chain(MAX_FOLDER_DEPTH - 1))).toBe(true)
    // One folder deeper than the cap: the walk rejects it.
    expect(validateEnvelope(chain(MAX_FOLDER_DEPTH))).toBe(false)
  })

  it('rejects mistyped maps', () => {
    expect(validateEnvelope({ ...envelope(), folderExpansion: { f1: 'yes' } })).toBe(false)
    expect(validateEnvelope({ ...envelope(), recentTouchById: { w1: Number.NaN } })).toBe(false)
    expect(validateEnvelope({ ...envelope(), groupExpansion: { w1: 1 } })).toBe(false)
    expect(validateEnvelope({ ...envelope(), sessionOrderByAccount: { w1: 's1' } })).toBe(false)
    expect(validateEnvelope({ ...envelope(), sessionUpdatedAtByAccount: { w1: { s1: 'x' } } })).toBe(false)
  })
})

describe('envelopeByteSize', () => {
  it('measures the serialized envelope', () => {
    const bytes = envelopeByteSize(envelope())
    expect(bytes).toBeGreaterThan(100)
    expect(bytes).toBeLessThan(10_000)
  })

  it('reports Infinity for an unstringifiable value', () => {
    const circular = envelope() as unknown as PersistedEnvelope
    ;(circular as unknown as { loop?: unknown }).loop = circular
    expect(envelopeByteSize(circular)).toBe(Infinity)
  })
})

describe('envelope file round-trip', () => {
  it('reads null for a missing file', async () => {
    const dir = await tempDir()
    expect(await readEnvelopeFile(join(dir, 'absent.json'))).toBeNull()
  })

  it('rejects corrupt or invalid JSON without changing the file', async () => {
    const dir = await tempDir()
    const corrupt = join(dir, 'corrupt.json')
    await writeFile(corrupt, '{not json')
    await expect(readEnvelopeFile(corrupt)).rejects.toThrow()
    expect(await readFile(corrupt, 'utf8')).toBe('{not json')
    const invalid = join(dir, 'invalid.json')
    await writeFile(invalid, JSON.stringify({ folders: {}, groupBy: 'bogus' }))
    await expect(readEnvelopeFile(invalid)).rejects.toThrow('invalid persisted workspace envelope')
    expect(JSON.parse(await readFile(invalid, 'utf8'))).toEqual({ folders: {}, groupBy: 'bogus' })
  })

  it('writes atomically (parent dirs created, no temp leftovers) and round-trips', async () => {
    const dir = await tempDir()
    const file = join(dir, 'storages', 'dsh-enhanced-workspace.json')
    await writeEnvelopeFile(file, envelope())
    expect(await readEnvelopeFile(file)).toEqual(validEnvelope())
    const names = await readdir(join(dir, 'storages'))
    expect(names).toEqual(['dsh-enhanced-workspace.json'])
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(validEnvelope())
  })

  it('round-trips ordered workspace pins through the host file boundary', async () => {
    const dir = await tempDir()
    const file = join(dir, 'pins.json')
    const next = { ...envelope(), pinnedWorkspaceIds: ['w2', 'w0', 'w1'] }
    await writeEnvelopeFile(file, next)
    expect(await readEnvelopeFile(file)).toEqual(next)
    expect(JSON.parse(await readFile(file, 'utf8')).pinnedWorkspaceIds).toEqual(['w2', 'w0', 'w1'])
  })

  it('round-trips favorite additions and cancellation in the existing plugin envelope', async () => {
    const dir = await tempDir()
    const file = envelopeFilePath(dir)
    const next = { ...envelope(), favoriteSessionIds: ['s2', 's1'] }
    await writeEnvelopeFile(file, next)
    expect((await readEnvelopeFile(file))?.favoriteSessionIds).toEqual(['s2', 's1'])
    next.favoriteSessionIds = ['s1']
    await writeEnvelopeFile(file, next)
    expect((await readEnvelopeFile(file))?.favoriteSessionIds).toEqual(['s1'])
  })

  it('rejects invalid favorite data on disk without overwriting it', async () => {
    const dir = await tempDir()
    const file = join(dir, 'invalid-favorites.json')
    const raw = JSON.stringify({ ...envelope(), favoriteSessionIds: ['s1', 's1'] })
    await writeFile(file, raw)
    await expect(readEnvelopeFile(file)).rejects.toThrow('invalid persisted workspace envelope')
    expect(await readFile(file, 'utf8')).toBe(raw)
  })

  it('overwrites the previous envelope', async () => {
    const dir = await tempDir()
    const file = join(dir, 'e.json')
    await writeEnvelopeFile(file, envelope())
    const next = envelope()
    next.folders.f1 = { ...next.folders.f1!, name: '重命名' }
    await writeEnvelopeFile(file, next)
    expect((await readEnvelopeFile(file))?.folders.f1?.name).toBe('重命名')
  })
})
