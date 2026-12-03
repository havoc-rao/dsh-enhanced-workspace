/**
 * Host availability probe: a directory that is there is available, anything
 * that cannot be opened as a directory is missing, and the answer keeps the
 * request order with duplicates removed.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { probeMissingPaths } from '../src/host/availability.ts'
import { AVAILABILITY_MAX_PATHS } from '../src/shared/availability.ts'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-workspace-availability-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('probeMissingPaths', () => {
  it('reports nothing missing when every path is a directory', async () => {
    const result = await probeMissingPaths([root, tmpdir()])
    expect(result.missing).toEqual([])
  })

  it('reports an absent path, a plain file, and keeps request order without duplicates', async () => {
    const file = join(root, 'not-a-directory')
    await writeFile(file, 'x')
    const absent = join(root, 'gone')
    const result = await probeMissingPaths([absent, file, root, absent])
    expect(result.missing).toEqual([absent, file])
  })

  it('treats a path under a missing parent as missing', async () => {
    const deep = join(root, 'nope', 'deeper')
    expect((await probeMissingPaths([deep])).missing).toEqual([deep])
  })

  it('bounds the number of probed paths', async () => {
    const paths = Array.from({ length: AVAILABILITY_MAX_PATHS + 5 }, (_, index) => join(root, `missing-${index}`))
    expect((await probeMissingPaths(paths)).missing).toHaveLength(AVAILABILITY_MAX_PATHS)
  })
})
