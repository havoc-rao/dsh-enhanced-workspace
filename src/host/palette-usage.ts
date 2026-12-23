/**
 * Host-side durable workspace usage history for the command palette.
 *
 * The file is separate from the view-state envelope because usage is not
 * viewing state and is written from palette actions, not from the browser
 * store. Read-modify-write requests are serialized here so concurrent palette
 * actions cannot lose one another's counters; writes remain atomic.
 * @module dsh-enhanced-workspace/host/palette-usage
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  PALETTE_USAGE_FILE_NAME,
  emptyPaletteUsage,
  isPaletteUsageId,
  parsePaletteUsage,
  recordPaletteUsage,
  type PaletteUsageSnapshot,
} from '../shared/palette-usage.ts'

export interface PaletteUsageFileOptions {
  /** Injectable clock for deterministic tests. */
  now?: () => number
  /** Injectable warning sink for corrupt or unreadable history. */
  log?: (error: unknown) => void
}

export interface PaletteUsageFile {
  load(): Promise<PaletteUsageSnapshot>
  record(id: string): Promise<PaletteUsageSnapshot>
}

/** Absolute path of the usage history file for a DSH home. */
export function paletteUsageFilePath(dshHome: string): string {
  return join(dshHome, 'storages', PALETTE_USAGE_FILE_NAME)
}

/**
 * Open the Host-side usage history. The store owns one serialized queue, so
 * callers can share it across requests without coordinating writes.
 * @param filePath - absolute history file path.
 * @param options - clock and warning sink.
 */
export function createPaletteUsageFile(filePath: string, options: PaletteUsageFileOptions = {}): PaletteUsageFile {
  const now = options.now ?? Date.now
  const log = options.log ?? (error => console.warn('dsh-enhanced-workspace: palette usage', error))
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task)
    queue = run.then(() => undefined, () => undefined)
    return run
  }
  const read = async (): Promise<PaletteUsageSnapshot> => {
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyPaletteUsage()
      throw error
    }
    const parsed: unknown = JSON.parse(raw)
    const snapshot = parsePaletteUsage(parsed, now())
    if (snapshot === null) throw new TypeError('invalid palette usage file')
    return snapshot
  }
  const write = async (snapshot: PaletteUsageSnapshot): Promise<void> => {
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
    const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    await writeFile(tmp, JSON.stringify(snapshot), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, filePath)
  }
  return {
    load: () => enqueue(async () => read()),
    record: id => {
      if (!isPaletteUsageId(id)) return Promise.reject(new TypeError('invalid palette usage id'))
      return enqueue(async () => {
        let current: PaletteUsageSnapshot
        try {
          current = await read()
        } catch (error) {
          // Usage is best-effort: a corrupt history is replaced by the next
          // successful operation instead of disabling the feature forever.
          log(error)
          current = emptyPaletteUsage()
        }
        const next = recordPaletteUsage(current, id, now())
        await write(next)
        return next
      })
    },
  }
}
