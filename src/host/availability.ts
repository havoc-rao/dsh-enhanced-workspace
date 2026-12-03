/**
 * Workspace directory availability over the canonical registry paths. A
 * directory that cannot be opened right now is reported missing; the record
 * itself is never touched, so restoring the directory clears the state on the
 * next probe.
 * @module dsh-enhanced-workspace/host/availability
 */

import { stat } from 'node:fs/promises'
import {
  AVAILABILITY_MAX_PATHS,
  type AvailabilityResult,
} from '../shared/availability.ts'

/**
 * A stat that may hang (an unmounted network share) must not hold the probe
 * open: a timeout is reported as unknown, never as missing, so a slow volume
 * can never auto-archive a Workspace that still exists.
 */
const STAT_TIMEOUT_MS = 2000

/**
 * Whether `path` is a usable directory right now.
 * @param path - canonical Workspace path.
 * @returns `true` usable, `false` missing, `undefined` unknown (stat timed out).
 */
async function usableDirectory(path: string): Promise<boolean | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      stat(path).then(info => info.isDirectory(), () => false),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), STAT_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Which of `paths` no longer names a usable directory.
 * @param paths - canonical Workspace paths (deduplicated, bounded).
 * @returns the missing subset, in request order.
 */
export async function probeMissingPaths(paths: readonly string[]): Promise<AvailabilityResult> {
  const unique = [...new Set(paths)].slice(0, AVAILABILITY_MAX_PATHS)
  const checks = await Promise.all(unique.map(async path => ({ path, usable: await usableDirectory(path) })))
  return { missing: checks.filter(check => check.usable === false).map(check => check.path) }
}
